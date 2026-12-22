"""
LLM clients for RLM context management.
Supports AWS Bedrock, Anthropic, OpenAI-compatible APIs, and Ollama.
"""

import json
import logging
import os
from typing import List, Dict, Any, Optional
import boto3
from botocore.exceptions import ClientError


logger = logging.getLogger(__name__)


class BedrockLLMClient:
    """Client for interacting with AWS Bedrock models"""
    
    def __init__(
        self,
        region: str = "us-east-1",
        model_id: str = "eu.anthropic.claude-sonnet-4-20250514-v1:0",
        profile_name: Optional[str] = None
    ):
        """
        Initialize Bedrock client.
        
        Args:
            region: AWS region (default: us-east-1)
            model_id: Bedrock inference profile ID (default: EU Claude Sonnet 4 profile)
            profile_name: AWS profile name (optional)
        """
        self.region = region
        self.model_id = model_id
        
        # Initialize Bedrock runtime client
        session_kwargs = {"region_name": region}
        if profile_name:
            session = boto3.Session(profile_name=profile_name)
            self.client = session.client("bedrock-runtime")
        else:
            self.client = boto3.client("bedrock-runtime", **session_kwargs)
        
        # Token tracking — last call (used by _handle_batched) and cumulative totals
        self._last_input_tokens = 0
        self._last_output_tokens = 0
        self._total_input_tokens = 0
        self._total_output_tokens = 0

        logger.info(f"Initialized Bedrock client with model: {model_id}")
    
    def invoke(
        self,
        prompt: str | list[dict[str, Any]],
        system_prompt: Optional[str] = None,
        temperature: float = 0.7,
        max_tokens: int = 4096,
        stop_sequences: Optional[List[str]] = None,
        **kwargs
    ) -> str:
        """
        Invoke the Bedrock model.
        
        Args:
            prompt: User prompt (string) or list of message dicts
            system_prompt: System prompt (optional, only used if prompt is string)
            temperature: Sampling temperature
            max_tokens: Maximum tokens to generate
            stop_sequences: Stop sequences
            **kwargs: Additional model parameters
            
        Returns:
            Model response text
        """
        try:
            # Handle different prompt formats
            if isinstance(prompt, str):
                messages = [{"role": "user", "content": prompt}]
                system = system_prompt
            elif isinstance(prompt, list):
                # Extract system message if present
                system = None
                messages = []
                for msg in prompt:
                    if msg["role"] == "system":
                        system = msg["content"]
                    else:
                        messages.append({
                            "role": msg["role"],
                            "content": msg["content"]
                        })
            else:
                raise ValueError(f"Invalid prompt type: {type(prompt)}")
            
            # Build request body
            request_body = {
                "anthropic_version": "bedrock-2023-05-31",
                "messages": messages,
                "max_tokens": max_tokens,
                "temperature": temperature,
            }
            
            if system:
                request_body["system"] = system
            
            if stop_sequences:
                request_body["stop_sequences"] = stop_sequences
            
            # Add any additional parameters
            request_body.update(kwargs)
            
            # Invoke model
            logger.debug(f"Invoking model with {len(messages)} message(s)")
            
            # DEBUG: Log what's actually being sent
            total_chars = sum(len(m['content']) for m in messages) + (len(system) if system else 0)
            logger.info(f"🔍 REQUEST DEBUG: Sending {len(messages)} messages + system ({len(system) if system else 0} chars)")
            logger.info(f"🔍 Total characters being sent: {total_chars:,} (est. ~{total_chars//4:,} tokens)")
            
            response = self.client.invoke_model(
                modelId=self.model_id,
                body=json.dumps(request_body),
                contentType="application/json",
                accept="application/json"
            )
            
            # Parse response
            response_body = json.loads(response["body"].read())
            
            # Track usage
            if "usage" in response_body:
                self._last_input_tokens = response_body["usage"].get("input_tokens", 0)
                self._last_output_tokens = response_body["usage"].get("output_tokens", 0)
                self._total_input_tokens += self._last_input_tokens
                self._total_output_tokens += self._last_output_tokens

                # DEBUG: Log what AWS actually counted
                logger.info(f"🔍 RESPONSE DEBUG: AWS counted {self._last_input_tokens:,} input tokens")
                logger.info(f"🔍 Difference: {self._last_input_tokens - (total_chars//4):,} tokens more than estimated!")
            
            # Extract text content
            content = self._extract_content(response_body)
            
            logger.debug(f"Received response with {len(content)} characters")
            
            return content
            
        except ClientError as e:
            logger.error(f"Bedrock API error: {e}")
            raise RuntimeError(f"Bedrock API error: {e}") from e
        except Exception as e:
            logger.error(f"Unexpected error: {e}")
            raise RuntimeError(f"Unexpected error: {e}") from e
    
    def invoke_with_streaming(
        self,
        prompt: str,
        system_prompt: Optional[str] = None,
        temperature: float = 0.7,
        max_tokens: int = 4096,
        **kwargs
    ):
        """
        Invoke model with streaming response.
        
        Args:
            prompt: User prompt
            system_prompt: System prompt (optional)
            temperature: Sampling temperature
            max_tokens: Maximum tokens to generate
            **kwargs: Additional parameters
            
        Yields:
            Streamed content chunks
        """
        try:
            messages = [{"role": "user", "content": prompt}]
            
            request_body = {
                "anthropic_version": "bedrock-2023-05-31",
                "messages": messages,
                "max_tokens": max_tokens,
                "temperature": temperature,
            }
            
            if system_prompt:
                request_body["system"] = system_prompt
            
            request_body.update(kwargs)
            
            response = self.client.invoke_model_with_response_stream(
                modelId=self.model_id,
                body=json.dumps(request_body),
                contentType="application/json",
                accept="application/json"
            )
            
            for event in response["body"]:
                chunk = json.loads(event["chunk"]["bytes"])
                
                if chunk.get("type") == "content_block_delta":
                    delta = chunk.get("delta", {})
                    if "text" in delta:
                        yield delta["text"]
                        
        except ClientError as e:
            logger.error(f"Bedrock streaming error: {e}")
            raise
    
    def _extract_content(self, response_body: Dict[str, Any]) -> str:
        """Extract text content from response"""
        content_blocks = response_body.get("content", [])
        
        text_parts = []
        for block in content_blocks:
            if block.get("type") == "text":
                text_parts.append(block.get("text", ""))
        
        return "".join(text_parts)
    
    def count_tokens(self, text: str) -> int:
        """
        Estimate token count for text.
        
        Args:
            text: Input text
            
        Returns:
            Estimated token count
        """
        # Rough estimation: 1 token ≈ 4 characters for English
        # For more accurate counting, consider using tiktoken or similar
        return len(text) // 4
    
    def calculate_cost(self, input_tokens: int, output_tokens: int) -> float:
        """
        Calculate estimated cost for API call.
        
        Args:
            input_tokens: Number of input tokens
            output_tokens: Number of output tokens
            
        Returns:
            Estimated cost in USD
        """
        # Pricing for Claude 3.5 Sonnet (as of Jan 2026)
        # Input: $3 per million tokens
        # Output: $15 per million tokens
        input_cost = (input_tokens / 1_000_000) * 3.0
        output_cost = (output_tokens / 1_000_000) * 15.0
        
        return input_cost + output_cost


# ──────────────────────────────────────────────────────────────────────────────
# Anthropic client (uses the official anthropic SDK)
# ──────────────────────────────────────────────────────────────────────────────

class AnthropicLLMClient:
    """Client for interacting with Anthropic models via the anthropic SDK."""

    def __init__(
        self,
        model_id: str = "claude-3-5-sonnet-20241022",
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
    ):
        import anthropic as _anthropic  # lazy import — optional dep

        self.model_id = model_id
        self._last_input_tokens = 0
        self._last_output_tokens = 0
        self._total_input_tokens = 0
        self._total_output_tokens = 0

        kwargs: dict = {}
        if api_key:
            kwargs["api_key"] = api_key
        elif os.environ.get("ANTHROPIC_API_KEY"):
            kwargs["api_key"] = os.environ["ANTHROPIC_API_KEY"]
        if base_url:
            kwargs["base_url"] = base_url

        self.client = _anthropic.Anthropic(**kwargs)
        logger.info(f"Initialized Anthropic client with model: {model_id}")

    def invoke(
        self,
        prompt: str | list[dict[str, Any]],
        system_prompt: Optional[str] = None,
        temperature: float = 0.7,
        max_tokens: int = 4096,
        stop_sequences: Optional[List[str]] = None,
        **kwargs,
    ) -> str:
        # Normalise messages — extract system if embedded
        if isinstance(prompt, str):
            messages = [{"role": "user", "content": prompt}]
            system = system_prompt
        else:
            messages = []
            system = system_prompt
            for msg in prompt:
                if msg["role"] == "system":
                    system = msg["content"]
                else:
                    messages.append({"role": msg["role"], "content": msg["content"]})

        params: dict = {
            "model": self.model_id,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "messages": messages,
        }
        if system:
            params["system"] = system
        if stop_sequences:
            params["stop_sequences"] = stop_sequences

        try:
            response = self.client.messages.create(**params)
            self._last_input_tokens = response.usage.input_tokens
            self._last_output_tokens = response.usage.output_tokens
            self._total_input_tokens += self._last_input_tokens
            self._total_output_tokens += self._last_output_tokens
            return response.content[0].text
        except Exception as e:
            logger.error(f"Anthropic API error: {e}")
            raise RuntimeError(f"Anthropic API error: {e}") from e

    def count_tokens(self, text: str) -> int:
        return len(text) // 4


# ──────────────────────────────────────────────────────────────────────────────
# OpenAI-compatible client  (OpenAI, Azure OpenAI, and any compatible API)
# Uses httpx directly — no openai SDK required.
# ──────────────────────────────────────────────────────────────────────────────

class OpenAILLMClient:
    """Client for OpenAI-compatible chat-completion endpoints (httpx-based)."""

    def __init__(
        self,
        model_id: str = "gpt-4o",
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
    ):
        import httpx as _httpx  # lazy import

        self.model_id = model_id
        self._api_key = api_key or os.environ.get("OPENAI_API_KEY", "")
        self._base_url = (base_url or "https://api.openai.com/v1").rstrip("/")
        self._last_input_tokens = 0
        self._last_output_tokens = 0
        self._total_input_tokens = 0
        self._total_output_tokens = 0
        self._http = _httpx.Client(timeout=180.0)
        logger.info(f"Initialized OpenAI client with model: {model_id}")

    def invoke(
        self,
        prompt: str | list[dict[str, Any]],
        system_prompt: Optional[str] = None,
        temperature: float = 0.7,
        max_tokens: int = 4096,
        stop_sequences: Optional[List[str]] = None,
        **kwargs,
    ) -> str:
        if isinstance(prompt, str):
            messages: list = []
            if system_prompt:
                messages.append({"role": "system", "content": system_prompt})
            messages.append({"role": "user", "content": prompt})
        else:
            messages = [{"role": m["role"], "content": m["content"]} for m in prompt]

        body: dict = {
            "model": self.model_id,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        if stop_sequences:
            body["stop"] = stop_sequences

        headers = {
            "Authorization": f"Bearer {self._api_key}",
            "Content-Type": "application/json",
        }

        try:
            resp = self._http.post(
                f"{self._base_url}/chat/completions",
                json=body,
                headers=headers,
            )
            resp.raise_for_status()
            data = resp.json()
            usage = data.get("usage", {})
            self._last_input_tokens = usage.get("prompt_tokens", 0)
            self._last_output_tokens = usage.get("completion_tokens", 0)
            self._total_input_tokens += self._last_input_tokens
            self._total_output_tokens += self._last_output_tokens
            return data["choices"][0]["message"]["content"]
        except Exception as e:
            logger.error(f"OpenAI API error: {e}")
            raise RuntimeError(f"OpenAI API error: {e}") from e

    def count_tokens(self, text: str) -> int:
        return len(text) // 4


# ──────────────────────────────────────────────────────────────────────────────
# Ollama client  (local models via Ollama's REST API)
# ──────────────────────────────────────────────────────────────────────────────

class OllamaLLMClient:
    """Client for locally-running Ollama models."""

    def __init__(
        self,
        model_id: str = "llama3.2",
        api_key: Optional[str] = None,  # unused — Ollama has no auth
        base_url: Optional[str] = None,
    ):
        import httpx as _httpx  # lazy import

        self.model_id = model_id
        self._base_url = (base_url or os.environ.get("OLLAMA_BASE_URL", "http://localhost:11434")).rstrip("/")
        self._last_input_tokens = 0
        self._last_output_tokens = 0
        self._total_input_tokens = 0
        self._total_output_tokens = 0
        self._http = _httpx.Client(timeout=600.0)  # local models can be slow
        logger.info(f"Initialized Ollama client with model: {model_id} @ {self._base_url}")

    def invoke(
        self,
        prompt: str | list[dict[str, Any]],
        system_prompt: Optional[str] = None,
        temperature: float = 0.7,
        max_tokens: int = 4096,
        stop_sequences: Optional[List[str]] = None,
        **kwargs,
    ) -> str:
        if isinstance(prompt, str):
            messages: list = []
            if system_prompt:
                messages.append({"role": "system", "content": system_prompt})
            messages.append({"role": "user", "content": prompt})
        else:
            messages = [{"role": m["role"], "content": m["content"]} for m in prompt]

        body: dict = {
            "model": self.model_id,
            "messages": messages,
            "stream": False,
            "options": {
                "temperature": temperature,
                "num_predict": max_tokens,
            },
        }
        if stop_sequences:
            body["options"]["stop"] = stop_sequences

        try:
            resp = self._http.post(f"{self._base_url}/api/chat", json=body)
            resp.raise_for_status()
            data = resp.json()
            self._last_input_tokens = data.get("prompt_eval_count", 0)
            self._last_output_tokens = data.get("eval_count", 0)
            self._total_input_tokens += self._last_input_tokens
            self._total_output_tokens += self._last_output_tokens
            return data["message"]["content"]
        except Exception as e:
            logger.error(f"Ollama API error: {e}")
            raise RuntimeError(f"Ollama API error: {e}") from e

    def count_tokens(self, text: str) -> int:
        return len(text) // 4


# ──────────────────────────────────────────────────────────────────────────────
# Factory
# ──────────────────────────────────────────────────────────────────────────────

def create_llm_client(
    provider: str,
    model_id: str,
    api_key: Optional[str] = None,
    base_url: Optional[str] = None,
    region: Optional[str] = None,
    profile_name: Optional[str] = None,
) -> "BedrockLLMClient | AnthropicLLMClient | OpenAILLMClient | OllamaLLMClient":
    """
    Factory that returns the correct LLM client for the given provider.

    Args:
        provider:  'bedrock' | 'anthropic' | 'openai' | 'ollama'
        model_id:  Model identifier string (provider-specific)
        api_key:   API key (Anthropic / OpenAI). Ignored for Bedrock / Ollama.
        base_url:  Custom endpoint (mainly for Ollama or self-hosted APIs).
        region:    AWS region (Bedrock only).
        profile_name: AWS profile (Bedrock only).
    """
    p = (provider or "bedrock").lower()
    if p == "bedrock":
        return BedrockLLMClient(
            region=region or "eu-west-1",
            model_id=model_id,
            profile_name=profile_name,
        )
    elif p == "anthropic":
        return AnthropicLLMClient(model_id=model_id, api_key=api_key, base_url=base_url)
    elif p == "openai":
        return OpenAILLMClient(model_id=model_id, api_key=api_key, base_url=base_url)
    elif p == "ollama":
        return OllamaLLMClient(model_id=model_id, base_url=base_url)
    else:
        raise ValueError(
            f"Unknown provider '{provider}'. "
            "Must be one of: bedrock, anthropic, openai, ollama"
        )
