"""
Main RLM class implementation.
Based on official RLM repository: https://github.com/alexzhang13/rlm

Implements socket-based architecture with depth routing and structured logging.
"""

import time
from contextlib import contextmanager
from typing import Any

from .llm_client import BedrockLLMClient, create_llm_client
from .socket_handler import SocketLMHandler
from .logger import RLMLogger, VerbosePrinter, RLMMetadata, filter_sensitive_keys
from .rlm_types import RLMChatCompletion, QueryMetadata, UsageSummary
from .rlm_prompts import RLM_SYSTEM_PROMPT, build_rlm_system_prompt, build_user_prompt
from .rlm_parsing import find_code_blocks, find_final_answer, format_iteration
from .rlm_types import RLMIteration, CodeBlock
from .environments.local_repl import LocalREPL
from .budget_gate import (
    estimate_messages_tokens,
    get_model_context_limit,
    compact_message_history,
    should_inject_budget_warning,
    should_compact_history,
    BUDGET_WARNING_MESSAGE,
)


class RLM:
    """
    Recursive Language Model - allows LM to programmatically examine context
    and spawn recursive sub-calls by writing Python code in a REPL environment.
    
    Features:
    - Socket-based LM handler with subprocess isolation
    - Depth-based model routing (different models for root vs recursive calls)
    - Structured logging and rich verbose output
    - Multi-turn conversation support with persistence
    """
    
    def __init__(
        self,
        model_id: str | None = None,
        region: str | None = None,
        temperature: float = 0.7,
        max_tokens: int = 4096,
        max_iterations: int = 30,
        max_depth: int = 1,
        depth: int = 0,
        # Provider selection — supports 'bedrock', 'anthropic', 'openai', 'ollama'
        provider: str = "bedrock",
        api_key: str | None = None,
        base_url: str | None = None,
        # Depth-based routing: different model for recursive calls
        recursive_model_id: str | None = None,
        recursive_model_config: dict[str, Any] | None = None,
        # Logging and output
        custom_system_prompt: str | None = None,
        logger: RLMLogger | None = None,
        verbose: bool = False,
        # Multi-turn support
        persistent: bool = False,
    ):
        """
        Initialize RLM.
        
        Args:
            model_id: Model ID for root calls (provider-specific)
            region: AWS region (Bedrock only, default: eu-west-1)
            temperature: Sampling temperature
            max_tokens: Max tokens to generate
            max_iterations: Maximum number of RLM iterations
            max_depth: Maximum depth of recursive calls
            depth: Current depth of this RLM instance (0-indexed)
            provider: LLM provider — 'bedrock', 'anthropic', 'openai', or 'ollama'
            api_key: API key for Anthropic / OpenAI (ignored for Bedrock / Ollama)
            base_url: Custom endpoint URL (mainly for Ollama or self-hosted APIs)
            recursive_model_id: Optional model ID for recursive calls (depth=1)
            recursive_model_config: Optional config overrides for recursive model
            custom_system_prompt: Custom system prompt (defaults to RLM_SYSTEM_PROMPT)
            logger: Optional structured logger
            verbose: Whether to print rich verbose output
            persistent: If True, reuse environment across completion() calls
        """
        # Provider + credentials
        self.provider = (provider or "bedrock").lower()
        self.api_key = api_key
        self.base_url = base_url

        # Default configuration
        self.region = region or "eu-west-1"
        self.model_id = model_id or (
            "eu.anthropic.claude-sonnet-4-20250514-v1:0"
            if self.provider == "bedrock"
            else "claude-3-5-sonnet-20241022"
            if self.provider == "anthropic"
            else "gpt-4o"
            if self.provider == "openai"
            else "llama3.2"
        )
        self.temperature = temperature
        self.max_tokens = max_tokens
        self.max_iterations = max_iterations
        self.max_depth = max_depth
        self.depth = depth
        
        # Create root client via factory
        self.root_client = create_llm_client(
            provider=self.provider,
            model_id=self.model_id,
            api_key=api_key,
            base_url=base_url,
            region=self.region,
        )
        
        # Create recursive client if specified (for depth-based routing)
        self.recursive_model_id = recursive_model_id
        if recursive_model_id:
            config = recursive_model_config or {}
            self.recursive_client = create_llm_client(
                provider=config.get("provider", self.provider),
                model_id=recursive_model_id,
                api_key=config.get("api_key", api_key),
                base_url=config.get("base_url", base_url),
                region=config.get("region", self.region),
            )
        else:
            self.recursive_client = None
        
        # System prompt
        self.system_prompt = custom_system_prompt if custom_system_prompt else RLM_SYSTEM_PROMPT
        
        # Logging and output
        self.logger = logger
        self.verbose_printer = VerbosePrinter(enabled=verbose)
        
        # Multi-turn support
        self.persistent = persistent
        self._persistent_env = None

        # Persistent socket handler — created once, reused across all completion() calls
        # Avoids the ~500ms server.shutdown() poll-interval cost on every query
        self._lm_handler = SocketLMHandler(
            default_client=self.root_client,
            temperature=self.temperature,
            max_tokens=self.max_tokens,
            other_backend_client=self.recursive_client,
        )
        self._lm_handler.start()

        # Log metadata if logger provided
        if self.logger or verbose:
            metadata = RLMMetadata(
                root_model=self.model_id,
                max_depth=max_depth,
                max_iterations=max_iterations,
                backend=self.provider,
                backend_kwargs=filter_sensitive_keys({
                    "region": self.region,
                    "model_id": self.model_id,
                    "temperature": temperature,
                    "max_tokens": max_tokens,
                }),
                environment_type="local",
                environment_kwargs={},
                recursive_model=recursive_model_id,
            )
            if self.logger:
                self.logger.log_metadata(metadata)
            self.verbose_printer.print_metadata(metadata)
    
    @contextmanager
    def _spawn_completion_context(self, prompt: str | dict[str, Any]):
        """
        Spawn resources for a single completion call (context manager pattern).
        
        Creates:
        - Socket-based LM handler with depth routing (reused from __init__)
        - REPL environment (reused if persistent=True)
        
        Automatically cleans up resources when done.
        """
        # Reuse the persistent handler — no start/stop overhead per query
        lm_handler = self._lm_handler

        # Create or reuse environment
        if self.persistent and self._persistent_env is not None:
            environment = self._persistent_env
            environment.update_handler_address(lm_handler.address)
            environment.add_context(prompt)
        else:
            environment = LocalREPL(
                lm_handler_address=lm_handler.address,
                context_payload=prompt,
            )
            if self.persistent:
                self._persistent_env = environment

        # Inject any MCP tool functions that were registered before this
        # completion() call (stored by the bridge on self._pending_mcp_tool_fns).
        pending_tools = getattr(self, "_pending_mcp_tool_fns", None)
        if pending_tools:
            environment.inject_mcp_tools(pending_tools)

        try:
            yield lm_handler, environment
        finally:
            if not self.persistent:
                environment.cleanup()
    
    def completion(
        self,
        prompt: str | dict[str, Any],
        root_prompt: str | None = None
    ) -> RLMChatCompletion:
        """
        Main RLM completion method.
        
        The LM writes Python code to examine context and make recursive sub-calls.
        
        Args:
            prompt: The context to load into the REPL environment
            root_prompt: Optional shorter version of prompt to show the LM
            
        Returns:
            RLMChatCompletion with the final answer
        """
        time_start = time.perf_counter()
        
        # Reset budget warning flag for this completion call
        self._budget_warning_injected = False
        
        # Fallback at max depth: direct LLM call
        if self.depth >= self.max_depth:
            return self._fallback_answer(prompt, time_start)
        
        # Spawn handler and environment using context manager
        with self._spawn_completion_context(prompt) as (lm_handler, environment):
            # For persistent mode, check if we should continue an existing conversation
            if self.persistent and 'history_0' in environment.locals:
                # Continue from existing conversation history
                message_history = environment.locals['history_0'].copy()
                # Use root_prompt (the actual question) for the user message so it
                # stays small and focused. Fall back to prompt only when root_prompt
                # was not provided (e.g. called without a separate question string).
                new_query = root_prompt if root_prompt is not None else (
                    prompt if isinstance(prompt, str) else str(prompt)
                )
            else:
                # Start fresh conversation
                message_history = self._setup_prompt(prompt)
                new_query = None  # Will use root_prompt parameter or None
            
            for i in range(self.max_iterations):
                # ── Budget enforcement: check context utilisation ─────────────
                # Before each iteration, verify we haven't exceeded the model's
                # context window. If approaching the limit, inject a warning.
                # If at the hard limit, compact history to recover headroom.
                if should_compact_history(message_history, self.model_id):
                    budget_limit = get_model_context_limit(self.model_id)
                    target_tokens = int(budget_limit * 0.55)  # compact to 55%
                    message_history = compact_message_history(
                        message_history, target_tokens
                    )
                    self.verbose_printer.print_warning(
                        f"Context budget exceeded 85% — compacted history "
                        f"(iteration {i+1})"
                    )
                elif should_inject_budget_warning(message_history, self.model_id):
                    # Inject warning only once per session
                    if not getattr(self, '_budget_warning_injected', False):
                        message_history.append({
                            "role": "user",
                            "content": BUDGET_WARNING_MESSAGE,
                        })
                        self._budget_warning_injected = True
                        self.verbose_printer.print_warning(
                            f"Context budget at 70% — warning injected "
                            f"(iteration {i+1})"
                        )

                # Get context and history counts
                context_count = environment.get_context_count()
                history_count = environment.get_history_count()
                
                # For persistent mode continuation, use the new query
                # For fresh conversations, use root_prompt parameter
                query_to_use = new_query if (self.persistent and 'history_0' in environment.locals) else root_prompt
                
                # Build current prompt
                current_prompt = message_history + [build_user_prompt(
                    query_to_use, 
                    i, 
                    context_count, 
                    history_count
                )]
                
                # Execute one iteration
                iteration = self._completion_turn(
                    prompt=current_prompt,
                    handler=lm_handler,
                    environment=environment,
                )
                
                # Check for final answer
                final_answer = find_final_answer(iteration.response, environment=environment)
                iteration.final_answer = final_answer
                
                # Log iteration
                if self.logger:
                    self.logger.log_iteration(iteration, i + 1)
                self.verbose_printer.print_iteration(iteration, i + 1)
                
                if final_answer is not None:
                    time_end = time.perf_counter()
                    usage = lm_handler.get_usage_summary()
                    
                    # Print final answer and summary
                    self.verbose_printer.print_final_answer(final_answer)
                    self.verbose_printer.print_summary(i + 1, time_end - time_start, usage)
                    
                    # Store message history in persistent environment
                    # Always use history_index=0 to update the same history
                    if self.persistent:
                        environment.add_history(message_history, history_index=0)
                    
                    completion = RLMChatCompletion(
                        root_model=self.model_id,
                        prompt=prompt,
                        response=final_answer,
                        usage_summary=usage,
                        execution_time=time_end - time_start,
                    )
                    
                    if self.logger:
                        self.logger.log_completion(
                            str(prompt),
                            final_answer,
                            i + 1,
                            time_end - time_start,
                            usage
                        )
                    
                    return completion
                
                # Format iteration for next prompt
                new_messages = format_iteration(iteration)
                message_history.extend(new_messages)
            
            # Maximum iterations reached - generate intelligent default answer
            return self._default_answer(message_history, lm_handler, prompt, time_start)
    
    def _setup_prompt(self, prompt: str | dict[str, Any]) -> list[dict[str, Any]]:
        """Setup the system prompt for RLM."""
        metadata = QueryMetadata(prompt)
        message_history = build_rlm_system_prompt(
            system_prompt=self.system_prompt,
            query_metadata=metadata
        )
        return message_history
    
    def _completion_turn(
        self,
        prompt: list[dict[str, Any]],
        handler: SocketLMHandler,
        environment: LocalREPL,
    ) -> RLMIteration:
        """Perform a single iteration of RLM."""
        iter_start = time.perf_counter()
        
        # Get LM response using handler (depth=0, uses root client)
        response = handler.completion(prompt)
        
        # Extract outputs from code execution
        outputs = []
        
        # Find and execute code blocks
        code_block_strs = find_code_blocks(response)
        code_blocks = []
        
        for code_block_str in code_block_strs:
            code_result = environment.execute_code(code_block_str)
            code_blocks.append(CodeBlock(code=code_block_str, result=code_result))
            
            # Collect outputs (stdout, variables, etc.)
            if code_result.stdout.strip():
                outputs.append(code_result.stdout.strip())
        
        iteration_time = time.perf_counter() - iter_start
        usage = handler.get_usage_summary()
        
        return RLMIteration(
            prompt=prompt,
            response=response,
            code_blocks=code_blocks,
            outputs=outputs,
            iteration_time=iteration_time,
            usage=usage,
        )
    
    def _fallback_answer(self, prompt: str | dict[str, Any], time_start: float) -> RLMChatCompletion:
        """
        Fallback answer when max depth is reached.
        Makes a direct LLM call without RLM processing.
        """
        self.verbose_printer.print_warning(f"Max depth ({self.max_depth}) reached. Using direct LLM call.")
        
        response = self.root_client.invoke(prompt, self.temperature, self.max_tokens)
        time_end = time.perf_counter()
        
        return RLMChatCompletion(
            root_model=self.model_id,
            prompt=prompt,
            response=response,
            usage_summary=UsageSummary(model_usage_summaries={}),
            execution_time=time_end - time_start,
        )
    
    def _default_answer(
        self,
        message_history: list[dict[str, Any]],
        handler: SocketLMHandler,
        prompt: str | dict[str, Any],
        time_start: float
    ) -> RLMChatCompletion:
        """
        Generate intelligent default answer when max iterations reached.
        Asks the LM to summarize based on the conversation so far.
        """
        self.verbose_printer.print_warning(f"Max iterations ({self.max_iterations}) reached. Generating summary.")
        
        # Ask LM to provide best answer based on conversation
        summary_prompt = message_history + [
            {
                "role": "user",
                "content": "We've reached the maximum number of iterations. Based on our analysis so far, please provide the best answer you can to the original question. Use the FINAL() function to return your answer."
            }
        ]
        
        final_response = handler.completion(summary_prompt)
        final_answer = find_final_answer(final_response, environment=self._persistent_env)
        
        if not final_answer:
            final_answer = "Maximum iterations reached. Unable to determine a final answer."
        
        time_end = time.perf_counter()
        usage = handler.get_usage_summary()
        
        # Store history if persistent
        if self.persistent and self._persistent_env:
            self._persistent_env.add_history(message_history)
        
        completion = RLMChatCompletion(
            root_model=self.model_id,
            prompt=prompt,
            response=final_answer,
            usage_summary=usage,
            execution_time=time_end - time_start,
        )
        
        if self.logger:
            self.logger.log_completion(
                str(prompt),
                final_answer,
                self.max_iterations,
                time_end - time_start,
                usage
            )
        
        return completion
    
    def close(self) -> None:
        """Clean up persistent environment. Call when done with multi-turn conversations."""
        if self._persistent_env is not None:
            self._persistent_env.cleanup()
            self._persistent_env = None
    
    def __enter__(self) -> "RLM":
        return self
    
    def __exit__(self, exc_type, exc_val, exc_tb) -> bool:
        self.close()
        return False
