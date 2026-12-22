"""
NAE — Native Agent Engine Orchestrator
=======================================
Top-level class consumed by nae-bridge.py.
Manages the full per-turn agent loop: skill injection, workflow resolution,
MCP tool discovery, context management, memory, streaming, sub-agent orchestration.
"""
from __future__ import annotations

import json
import re
import threading
import time
from datetime import datetime, timezone
from typing import Any, Callable, Dict, Generator, Iterator, List, Optional, Union

from .complexity_assessor import ComplexityAssessor
from .context_manager import ContextManager
from .convention_reader import read_conventions
from .document_injector import DocumentInjector, smart_truncate_tool_result
from .llm_client import LLMClient, LLMError
from .tool_result_digest import ToolResultDigest
from .logger import get_logger
from .mcp_dispatcher import MCPDispatcher
from .memory_manager import MemoryManager
from .memory_retriever import MemoryRetriever
from .adaptive_orchestrator import AdaptiveOrchestrator
from .reflection_memory import ReflectionMemory, format_lessons
from .user_memory import UserMemory
from .nae_prompts import BASE_SYSTEM_PROMPT
from .planner import Planner
from .nae_types import (
    ComplexityDecision,
    NAEConfig,
    NAEResponse,
    NAEStatus,
    NAETurn,
    SubTaskSpec,
    TaskState,
    TokenBudget,
    ToolCall,
    ToolInfo,
)
from .code_executor import NAECodeExecutor
from .sub_agent_pool import SubAgentPool
from .summariser import Summariser
from .synthesiser import Synthesiser
from .tool_registry import ToolRegistry

_log = get_logger("nae")

# ── generate_document built-in tool schemas ───────────────────────────────────
_GENERATE_DOCUMENT_DESC = (
    "Generate a downloadable document (PDF, XLSX, DOCX, or PPTX) from structured data. "
    "The file is saved locally and displayed inline in the chat — the user can preview and "
    "download it. Use this instead of code_interpreter when the user explicitly asks for a "
    "file/document/report/spreadsheet/presentation to be created.\n\n"
    "spec fields:\n"
    "  file_type   (str)   — 'pdf' | 'xlsx' | 'docx' | 'pptx'\n"
    "  filename    (str)   — e.g. 'Q1_Report.xlsx'\n"
    "  title       (str)   — document / presentation title\n"
    "  --- PDF/DOCX ---\n"
    "  subtitle    (str, optional)\n"
    "  author      (str, optional)\n"
    "  sections    (list)  — [{heading, body, table: {headers, rows}}]\n"
    "  --- XLSX ---\n"
    "  sheets      (list)  — [{name, title, summary, headers, rows, charts}]\n"
    "    charts    (list)  — [{type('bar'|'line'|'pie'|'scatter'), title, x_label, y_labels}]\n"
    "  --- PPTX ---\n"
    "  theme_color (str, optional) — dark slide background hex, e.g. '0D1117' (default). "
    "Title/accent color on white slides auto-derives as blue #1F6FEB when theme is dark.\n"
    "  slides      (list)  — [{layout('title'|'content'|'section'|'two_col'), title, body,\n"
    "                           bullets, left_body, right_body}]"
)

_GENERATE_DOCUMENT_INPUT_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "properties": {
        "spec": {
            "type": "object",
            "description": "Document spec. Must include file_type and filename.",
            "properties": {
                "file_type": {"type": "string", "enum": ["pdf", "xlsx", "docx", "pptx"]},
                "filename": {"type": "string"},
            },
            "required": ["file_type", "filename"],
        }
    },
    "required": ["spec"],
}

_GENERATE_DOCUMENT_ANTHROPIC_SCHEMA: Dict[str, Any] = {
    "name": "generate_document",
    "description": _GENERATE_DOCUMENT_DESC,
    "input_schema": _GENERATE_DOCUMENT_INPUT_SCHEMA,
}

_GENERATE_DOCUMENT_OPENAI_SCHEMA: Dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "generate_document",
        "description": _GENERATE_DOCUMENT_DESC,
        "parameters": _GENERATE_DOCUMENT_INPUT_SCHEMA,
    },
}

# ToolInfo descriptor for the generate_document built-in — module-level singleton
# so it isn't re-created on every run() call. Must be defined after the
# _GENERATE_DOCUMENT_DESC / _GENERATE_DOCUMENT_INPUT_SCHEMA constants above.
_GENERATE_DOCUMENT_TOOL_INFO = ToolInfo(
    name="generate_document",
    description=_GENERATE_DOCUMENT_DESC,
    server_id="__builtin__",
    input_schema=_GENERATE_DOCUMENT_INPUT_SCHEMA,
)

# Number of times to retry a transient LLM streaming failure before giving up.
_STREAM_RETRY_LIMIT = 3
_RETRYABLE_LLM_STATUS_CODES = frozenset({429, 500, 502, 503, 504})

# Stop the tool loop if code_interpreter fails this many times in a row.
_MAX_CONSECUTIVE_CODE_ERRORS = 3


def _is_retryable_llm_error(error: LLMError) -> bool:
    """Return True for transient LLM errors that merit a quick retry."""
    status = getattr(error, "status_code", None)
    if status in _RETRYABLE_LLM_STATUS_CODES:
        return True
    msg = str(error).lower()
    return any(
        term in msg
        for term in (
            "timed out",
            "timeout",
            "read timed out",
            "connection error",
            "temporary",
        )
    )


class NativeAgentEngine:
    """
    Single entry point for the Native Agent Engine.
    Instantiated once per session; reused across turns (persistent context).
    """

    def __init__(
        self,
        config: NAEConfig,
        _is_sub_agent: bool = False,
        _session_id: str = "",
    ) -> None:
        self._config = config
        self._is_sub_agent = _is_sub_agent

        # Core components
        self._llm = LLMClient(config)
        self._ctx = ContextManager(config, is_sub_agent=_is_sub_agent)
        self._memory = MemoryManager(config, self._llm, session_id=_session_id)
        self._doc_injector = DocumentInjector(config)
        self._tool_digest = ToolResultDigest(self._llm, config)
        self._planner = Planner(self._llm, config)
        self._orchestrator = AdaptiveOrchestrator(self._llm, self._planner, config)
        self._reflection_memory = ReflectionMemory(config)
        self._user_memory = UserMemory(config.user_data_dir)
        self._memory_retriever = MemoryRetriever(
            memory_manager=self._memory,
            reflection_memory=self._reflection_memory,
            user_memory=self._user_memory,
        )
        self._summariser = Summariser(self._llm)
        self._last_task_state: Optional[TaskState] = None
        self._ctx.set_summariser(self._summariser)
        self._synthesiser = Synthesiser(self._llm, config)

        # Convention block learned from project files (lazy-loaded once per turn).
        self._project_conventions: Optional[str] = None
        self._conventions_loaded_for_dir: Optional[str] = None

        # Multi-agent (only for top-level orchestrator)
        self._complexity_assessor = (
            ComplexityAssessor(self._llm) if not _is_sub_agent else None
        )

        # Built-in code executor — always available in NAE mode
        self._code_executor = NAECodeExecutor()
        # Cached file paths from the most recent document attachment — persisted
        # across turns so the LLM always sees the real paths in every call.
        self._session_file_paths: List[str] = []

        # MCP — created lazily per session_id in bridge
        self._mcp: Optional[MCPDispatcher] = None
        # Last mcp_servers list passed to run() — forwarded to sub-agent pool
        self._last_mcp_servers: Optional[List[Dict[str, Any]]] = None

        # Base system prompt (without datetime prefix — added per-query)
        self._base_system_prompt = BASE_SYSTEM_PROMPT

        # Track last skill instructions for clean removal
        self._last_skill_instructions: Optional[str] = None

        # Resume banner should only be shown once per engine lifetime (e.g. after
        # an app restart / session eviction). Subsequent turns in the same live
        # session must not repeat it, even if ContextManager compacts recent_turns.
        self._welcome_back_shown = False

    # ── Public API ────────────────────────────────────────────────────────────

    def get_usage(self) -> dict:
        """Return accumulated input/output token counts from the LLM client."""
        return self._llm.get_usage()

    def get_last_task_state(self) -> Optional[TaskState]:
        """Return the most recent task state, or None if no plan was used."""
        return self._last_task_state

    def run(
        self,
        query: str,
        context: Optional[str] = None,
        mcp_servers: Optional[List[Dict[str, Any]]] = None,
        document_paths: Optional[List[str]] = None,
        cancel_event: Optional[threading.Event] = None,
        skill_instructions: Optional[str] = None,
        skill_model_overrides: Optional[Dict[str, Any]] = None,
        workflow_step: Optional[Dict[str, Any]] = None,
        workflow_prev_output: Optional[str] = None,
        force_mode: Optional[str] = None,
        prior_messages: Optional[List[Dict[str, str]]] = None,
        conversation_summary: Optional[Dict[str, Any]] = None,
        initial_task_state: Optional[TaskState] = None,
        on_turn: Optional[Callable[[NAETurn], None]] = None,
        implicit_signals: Optional[List[Dict[str, Any]]] = None,
    ) -> Iterator[Union[NAETurn, NAEResponse]]:
        """
        Execute one user turn. Yields NAETurn streaming updates, then NAEResponse.
        `on_turn` callback is optional — the generator also yields NAETurn objects.

        `prior_messages` is a list of {role, content} dicts loaded from the DB.
        They are used to seed the ContextManager when this is a fresh session
        (e.g. after process restart or session eviction) so the LLM has the full
        conversation history. Seeding is skipped when history is already populated
        (i.e. the session is live and continuous — normal multi-turn case).
        """
        t_start = time.perf_counter()

        def emit(turn: NAETurn) -> None:
            if on_turn:
                on_turn(turn)

        # ── Seed context from DB history when session is fresh ────────────────
        # Only applied when ContextManager has no recent turns (new session,
        # process restart, or session eviction). Continuous in-process turns are skipped.
        if prior_messages and not self._ctx._recent_turns:
            _log.info(f"Seeding context from {len(prior_messages)} prior DB messages")
            for msg in prior_messages:
                role = msg.get("role", "user")
                content = msg.get("content", "")
                if content and role in ("user", "assistant"):
                    self._ctx.append(role, content)

        # ── Restore persisted conversation summary when resuming a session ────
        # The main process saved the rolling summary + recent turns after the
        # previous turn. If no recent turns are in memory, restore from the
        # snapshot rather than replaying raw DB messages (better fidelity and
        # avoids duplicating history that was already summarised).
        if conversation_summary and not self._ctx._recent_turns:
            _log.info("Restoring conversation summary from persisted snapshot")
            self._ctx.restore_conversation_summary(conversation_summary)
            if initial_task_state is not None and not self._welcome_back_shown:
                self._welcome_back_shown = True
                resume_turn = NAETurn(
                    type="status",
                    status=NAEStatus.THINKING,
                    metadata={
                        "event": "welcome_back",
                        "message": f"Resuming task {initial_task_state.task_id} at step {initial_task_state.current_step_index + 1}",
                        "task_state": initial_task_state.as_dict(),
                    },
                )
                emit(resume_turn)
                yield resume_turn

        # ── Skill injection ───────────────────────────────────────────────────
        system_prompt_base = self._build_system_prompt(skill_instructions)

        # ── Model overrides (from skill) ──────────────────────────────────────
        override_temperature: Optional[float] = None
        override_max_tokens: Optional[int] = None
        if skill_model_overrides:
            if skill_model_overrides.get("temperatureEnabled"):
                override_temperature = float(skill_model_overrides.get("temperature", 0.7))
            if skill_model_overrides.get("maxTokensEnabled"):
                override_max_tokens = int(skill_model_overrides.get("maxTokens", self._config.max_output_tokens))

        # ── Workflow template resolution ──────────────────────────────────────
        effective_query = query
        if workflow_step:
            effective_query = self._resolve_workflow_template(
                workflow_step, query, workflow_prev_output or "", context or ""
            )

        # Remember mcp_servers for sub-agent pool (so sub-agents can discover idempotently)
        self._last_mcp_servers = mcp_servers

        # ── MCP tool discovery ────────────────────────────────────────────────
        # Always include the built-in code_interpreter and generate_document tools
        # first so they appear in the system-prompt tool list regardless of MCP
        # availability. Both tools are available to parent and sub-agents equally.
        tool_infos = [self._code_executor.tool_info(), _GENERATE_DOCUMENT_TOOL_INFO]
        if mcp_servers and self._mcp:
            try:
                mcp_tool_infos = self._mcp.discover(mcp_servers)
                # If discover returned empty (servers already connected from a
                # previous query), fall back to the registry's current tools so
                # mcp_tools_ready still fires with the correct tool list.
                if not mcp_tool_infos:
                    mcp_tool_infos = self._mcp.registry.available_tools()
                tool_infos.extend(mcp_tool_infos)
                if tool_infos:
                    turn = NAETurn(
                        type="status",
                        status=NAEStatus.THINKING,
                        metadata={
                            "event": "mcp_tools_ready",
                            "tools": [t.as_dict() for t in tool_infos],
                        },
                    )
                    emit(turn)
                    yield turn
            except Exception as e:
                _log.warn(f"MCP discovery error: {e}")

        # ── Build final system prompt (with live tool list) ───────────────────
        now_str = datetime.now().astimezone().strftime("%A, %B %d, %Y %H:%M:%S %Z")
        system_prompt = self._build_system_prompt_with_tools(system_prompt_base, tool_infos, now_str)

        # ── Inject project conventions and global user preferences ────────────
        # These are learned over time and help the model match user/project style.
        conventions = self._load_project_conventions()
        if conventions:
            system_prompt = system_prompt + "\n\n" + conventions

        # ── Unified memory retrieval ──────────────────────────────────────────
        # Combine reflection lessons, user preferences, and episodic facts into
        # a single ranked [MEMORY] block. This runs once per turn so the prompt
        # always contains the most relevant durable context without manual
        # formatting of each source.
        memory_block = self._memory_retriever.format_memory_block(
            query,
            top_k=self._config.episodic_memory_inject_top_k,
            include_episodes=True,
            include_lessons=True,
            include_preferences=True,
        )
        if memory_block:
            system_prompt = system_prompt + "\n\n" + memory_block

        self._ctx.set_system_prompt(system_prompt)

        # ── Record implicit signals from the previous turn / UI ───────────────
        # Signals such as tool_failure, artifact_edited, or user_correction are
        # passed in from nae-bridge.py so ReflectionMemory can learn from them.
        if implicit_signals:
            self._apply_implicit_signals(effective_query, implicit_signals)

        # ── Check cancel ──────────────────────────────────────────────────────
        if cancel_event and cancel_event.is_set():
            return

        # ── Complexity assessment ─────────────────────────────────────────────
        decision: Optional[ComplexityDecision] = None
        effective_mode = force_mode or "single-agent"
        if not self._is_sub_agent and not workflow_step and self._complexity_assessor:
            if force_mode is None:
                try:
                    decision = self._complexity_assessor.assess(effective_query)
                    effective_mode = decision.mode
                except Exception as e:
                    _log.warn(f"Complexity assessor error: {e}")
                    effective_mode = "single-agent"
            else:
                effective_mode = force_mode

        if effective_mode == "multi-agent" and decision and decision.task_plan:
            # ── Multi-agent path ──────────────────────────────────────────────
            yield from self._run_multi_agent(
                effective_query, decision.task_plan, context, document_paths,
                cancel_event, emit, t_start,
                override_temperature, override_max_tokens
            )
            return

        # ── Single-agent path ─────────────────────────────────────────────────
        yield from self._run_single_agent(
            effective_query, context, document_paths, cancel_event, emit, t_start,
            override_temperature, override_max_tokens, workflow_step,
            initial_task_state=initial_task_state,
        )

    # ── Single-agent execution ────────────────────────────────────────────────

    def _run_single_agent(
        self,
        query: str,
        context: Optional[str],
        document_paths: Optional[List[str]],
        cancel_event: Optional[threading.Event],
        emit: Callable,
        t_start: float,
        override_temperature: Optional[float],
        override_max_tokens: Optional[int],
        workflow_step: Optional[Dict[str, Any]],
        initial_task_state: Optional[TaskState] = None,
    ) -> Iterator[Union[NAETurn, NAEResponse]]:

        # ── Document injection ────────────────────────────────────────────────
        budget = self._ctx.get_budget()
        doc_context: Optional[str] = context  # explicit string context takes precedence
        if not doc_context and document_paths:
            doc_context = self._doc_injector.inject(
                document_paths, query, budget.ceiling - budget.used
            )

        # ── File path injection into REPL namespace ───────────────────────────
        # document_paths reflects ALL currently active docs on every turn, so
        # always sync — empty means the user removed all documents.
        self._session_file_paths = list(document_paths) if document_paths else []
        if self._session_file_paths:
            self._code_executor.inject_file_paths(self._session_file_paths)
            paths_hint = "\n".join(
                f"  file_paths[{i}] = {p}"
                for i, p in enumerate(self._session_file_paths)
            )
            file_paths_note = (
                f"[Session file paths — always use these variables in code_interpreter]\n"
                f"{paths_hint}\n"
                f"  file_path = {self._session_file_paths[0]}"
            )
            doc_context = f"{file_paths_note}\n\n{doc_context}" if doc_context else file_paths_note

        # ── Memory injection ──────────────────────────────────────────────────
        memory_context = self._memory.inject(query)
        memory_facts = len(memory_context.splitlines()) if memory_context else 0
        if memory_facts > 0:
            mem_turn = NAETurn(
                type="status",
                status=NAEStatus.THINKING,
                metadata={"event": "memory_loaded", "fact_count": memory_facts},
            )
            emit(mem_turn)
            yield mem_turn

        # ── Compaction ────────────────────────────────────────────────────────
        report = self._ctx.check_and_compact(query)
        if report:
            budget = self._ctx.get_budget()
            dropped = getattr(report, "dropped_turns", 0)
            compaction_turn = NAETurn(
                type="status",
                status=NAEStatus.COMPACTING,
                token_budget=budget,
                metadata={
                    "event": "context_truncated",
                    "dropped": f"{dropped} older turns" if dropped else "older context",
                    "compaction": report.__dict__,
                },
            )
            emit(compaction_turn)
            yield compaction_turn

        # ── Emit status: thinking ─────────────────────────────────────────────
        budget = self._ctx.get_budget()
        status_turn = NAETurn(type="status", status=NAEStatus.THINKING, token_budget=budget)
        emit(status_turn)
        yield status_turn

        if cancel_event and cancel_event.is_set():
            return

        # ── Plan generation / resume for chat-driven tasks ──────────────────
        # Create a lightweight plan so the model knows the intended sequence of
        # steps. Sub-agents and workflow steps skip planning — their scope is
        # already fixed by the orchestrator or template.
        # If a prior task_state was provided (e.g. multi-day resume), resume it
        # instead of generating a fresh plan.
        task_state = None
        if not self._is_sub_agent and not workflow_step:
            try:
                if initial_task_state is not None and not self._welcome_back_shown:
                    self._welcome_back_shown = True
                    task_state = initial_task_state
                    _log.info(f"Resuming task {task_state.task_id} at step {task_state.current_step_index}")
                    resume_turn = NAETurn(
                        type="status",
                        status=NAEStatus.THINKING,
                        metadata={
                            "event": "welcome_back",
                            "message": f"Resuming task from step {task_state.current_step_index + 1} of {len(task_state.plan)}",
                            "task_state": task_state.as_dict(),
                        },
                    )
                    emit(resume_turn)
                    yield resume_turn
                else:
                    memory_lines = memory_context.split("\n") if memory_context else []
                    # Reuse the unified memory retriever for planning context.
                    # This includes reflection lessons, global preferences, and
                    # any relevant episodic facts already ranked by the query.
                    plan_memory_block = self._memory_retriever.format_memory_block(
                        query,
                        top_k=self._config.episodic_memory_inject_top_k,
                    )
                    lesson_block = self._build_lesson_block(query)
                    combined_context = context or ""
                    if plan_memory_block:
                        combined_context = (
                            f"{combined_context}\n\n{plan_memory_block}".strip()
                            if combined_context
                            else plan_memory_block
                        )
                    if lesson_block:
                        combined_context = (
                            f"{combined_context}\n\n{lesson_block}".strip()
                            if combined_context
                            else lesson_block
                        )
                    task_state = self._planner.create_plan(
                        query=query,
                        context=combined_context,
                        file_paths=list(document_paths) if document_paths else [],
                        memory=memory_lines,
                    )
                task_state = self._orchestrator.start(task_state)
                plan_turn = NAETurn(
                    type="agent_plan",
                    content=f"Plan: {len(task_state.plan)} steps",
                    metadata={"task_state": task_state.as_dict()},
                )
                emit(plan_turn)
                yield plan_turn
                state_turn = NAETurn(
                    type="agent_state",
                    content="planning",
                    status=NAEStatus.THINKING,
                    metadata={"state": "planning", "task_state": task_state.as_dict()},
                )
                emit(state_turn)
                yield state_turn
            except Exception as e:
                _log.warn(f"Planner failed: {e}")

        # ── Append user turn ──────────────────────────────────────────────────
        # If doc_context has citation chunks, append a brief reminder to the
        # user message so it's the last thing the model sees before generating.
        user_msg = query
        if doc_context and '\u00abCHUNK' in doc_context:
            user_msg = (
                query
                + "\n\n(Remember: cite sources using [filename:N] where N is a «CHUNK N» header number from the attached documents. "
                + "Do not use page numbers.)"
            )
        self._ctx.append("user", user_msg)

        # ── Build snapshot & stream LLM ───────────────────────────────────────
        # Inject relevant learned lessons into the system prompt before snapshot.
        # Planning already received lessons; here we refresh for the current step
        # in case new signals arrived after planning.
        lesson_block = self._build_lesson_block(query)

        system, messages = self._ctx.snapshot(
            doc_context=doc_context,
            memory_context=memory_context,
            task_state=task_state,
        )

        if lesson_block:
            system = system + "\n\n" + lesson_block

        # Inject the current step goal into the system prompt so the model
        # focuses on one plan step at a time.
        # Also refresh the unified memory block here in case new signals arrived
        # after planning and updated global memory.
        if task_state is not None:
            refreshed_memory = self._memory_retriever.format_memory_block(
                query,
                top_k=self._config.episodic_memory_inject_top_k,
            )
            if refreshed_memory:
                system = system + "\n\n" + refreshed_memory
            step_prompt = self._orchestrator.build_step_system_prompt(task_state)
            if step_prompt:
                system = system + "\n\n" + step_prompt
            current_step = self._orchestrator.current_step(task_state)
            if current_step is not None:
                self._orchestrator.mark_step_running(task_state, current_step.id)
                state_turn = NAETurn(
                    type="agent_state",
                    content="executing",
                    status=NAEStatus.EXECUTING,
                    metadata={
                        "state": "executing",
                        "step_id": current_step.id,
                        "step_goal": current_step.goal,
                    },
                )
                emit(state_turn)
                yield state_turn

        # Guardrails: stop early if budget or iteration limits are blown.
        tool_loop_limit = 10  # prevent infinite tool-call loops
        budget = self._ctx.get_budget()
        guardrail = self._orchestrator.check_guardrails(
            task_state or TaskState(task_id="noop", original_goal=query),
            budget.used,
            iteration_count=0,
            max_iterations=tool_loop_limit,
        )
        if not guardrail.ok:
            _log.warn(f"Guardrail hit before streaming: {guardrail.reason}")
            err_turn = NAETurn(
                type="status",
                status=NAEStatus.ERROR,
                metadata={"error": guardrail.reason},
            )
            emit(err_turn)
            yield err_turn
            return

        # Build tool schemas — always include the built-in code_interpreter tool
        # and the generate_document tool for PDF/XLSX/DOCX/PPTX generation.
        provider = self._config.provider.lower()
        if provider == "anthropic" or provider == "bedrock":
            builtin_schema = [
                self._code_executor.as_anthropic_schema(),
                _GENERATE_DOCUMENT_ANTHROPIC_SCHEMA,
            ]
        else:
            builtin_schema = [
                self._code_executor.as_openai_schema(),
                _GENERATE_DOCUMENT_OPENAI_SCHEMA,
            ]

        tools = list(builtin_schema)  # start with built-ins
        if self._mcp:
            registry = self._mcp.registry
            if provider == "anthropic" or provider == "bedrock":
                mcp_schema = registry.as_anthropic_tools()
            else:
                mcp_schema = registry.as_openai_functions()
            tools.extend(mcp_schema)
        tools = tools if tools else None

        full_response = ""
        iteration_count = 0
        broke_on_all_error = False  # set when every tool in an iteration errored
        consecutive_code_errors = 0
        last_tool_results: List[Dict[str, Any]] = []

        while iteration_count < tool_loop_limit:
            if cancel_event and cancel_event.is_set():
                return

            chunk_text = ""
            # Structured tool calls returned by the LLM API (OpenAI / Anthropic native)
            api_tool_calls: List[ToolCall] = []
            stream_attempt = 0
            while stream_attempt < _STREAM_RETRY_LIMIT:
                chunk_text = ""
                api_tool_calls.clear()
                try:
                    for item in self._llm.stream(
                        messages=messages,
                        system=system,
                        max_tokens=override_max_tokens or self._config.max_output_tokens,
                        temperature=override_temperature or 0.7,
                        tools=tools,
                    ):
                        if cancel_event and cancel_event.is_set():
                            return
                        if isinstance(item, list):
                            # List[ToolCall] emitted at end of stream by LLM client
                            api_tool_calls.extend(item)
                        else:
                            chunk_text += item
                            chunk_turn = NAETurn(type="chunk", content=item)
                            emit(chunk_turn)
                            yield chunk_turn
                    break
                except LLMError as e:
                    if _is_retryable_llm_error(e) and stream_attempt < _STREAM_RETRY_LIMIT - 1:
                        _log.warn(
                            f"LLM stream failed (attempt {stream_attempt + 1}), retrying: {e}"
                        )
                        stream_attempt += 1
                        continue
                    err_turn = NAETurn(
                        type="status",
                        status=NAEStatus.ERROR,
                        metadata={"error": str(e)},
                    )
                    emit(err_turn)
                    yield err_turn
                    return

            full_response += chunk_text

            # ── Tool call detection ───────────────────────────────────────────
            # Prefer API-structured tool calls (OpenAI / Anthropic native tool_use);
            # fall back to regex extraction for models that embed <tool_call> XML in text.
            tool_calls = api_tool_calls or self._extract_tool_calls(chunk_text)
            if not tool_calls:
                break  # no tool calls — turn is complete

            # Validate tool names against the actual available tools. Some models
            # hallucinate step goals as tool names; treat those as plain text so
            # they don't show up as fake wrench/tool-call lines in the UI.
            valid_builtin_tools = {"code_interpreter", "generate_document"}
            valid_tool_names: set = set(valid_builtin_tools)
            if self._mcp:
                valid_tool_names.update(
                    t.name for t in self._mcp.registry.available_tools()
                )
            real_tool_calls: List[ToolCall] = []
            for tc in tool_calls:
                if tc.tool_name in valid_tool_names:
                    real_tool_calls.append(tc)
                else:
                    fake_notice = (
                        f"\n\n[Note: tool '{tc.tool_name}' was requested but is not available.]"
                    )
                    full_response += fake_notice
            if not real_tool_calls:
                # All detected calls were fake — finish the turn as text only.
                break
            tool_calls = real_tool_calls

            provider = self._config.provider.lower()
            is_anthropic = provider in ("anthropic", "bedrock")

            # ── Emit turn events and dispatch all tool calls ──────────────────
            dispatched: List[tuple] = []  # (tc, result)
            for tc in tool_calls:
                if cancel_event and cancel_event.is_set():
                    return
                tool_turn = NAETurn(
                    type="tool_call",
                    content=tc.tool_name,
                    status=NAEStatus.TOOL_CALL,
                    metadata={"tool_name": tc.tool_name, "tool_input": tc.tool_input},
                )
                emit(tool_turn)
                yield tool_turn

                # ── Built-in tool dispatch ────────────────────────────────
                if tc.tool_name == "code_interpreter":
                    code = tc.tool_input.get("code", "")
                    exec_result = self._code_executor.execute(code)
                    result = exec_result.tool_result
                    _plots = exec_result.plots
                    _files = exec_result.files
                elif tc.tool_name == "generate_document":
                    _plots = []
                    _files = []
                    try:
                        from .doc_generator import generate_document as _gen_doc
                        _output_dir = self._code_executor._repl.temp_dir
                        _spec = tc.tool_input.get("spec") or {}
                        _gen_result = _gen_doc(_spec, _output_dir)
                        if "error" in _gen_result:
                            from .nae_types import ToolResult as _TR
                            result = _TR(
                                tool_name="generate_document",
                                content=f"Document generation failed: {_gen_result['error']}",
                                is_error=True,
                            )
                        else:
                            _files = [{
                                "abs_path": _gen_result["abs_path"],
                                "file_type": _spec.get("file_type", ""),
                                "filename": _spec.get("filename", ""),
                                "size_bytes": _gen_result["size_bytes"],
                            }]
                            from .nae_types import ToolResult as _TR
                            result = _TR(
                                tool_name="generate_document",
                                content=(
                                    f"Document generated: {_spec.get('filename', '')} "
                                    f"({_gen_result['size_bytes']} bytes). "
                                    "It is now displayed in the chat for the user to view and download."
                                ),
                                is_error=False,
                            )
                    except Exception as _e:
                        from .nae_types import ToolResult as _TR
                        result = _TR(
                            tool_name="generate_document",
                            content=f"generate_document error: {_e}",
                            is_error=True,
                        )
                elif self._mcp:
                    result = self._mcp.dispatch(tc)
                    _plots = []
                    _files = []
                else:
                    # No MCP dispatcher available and not a built-in tool
                    from .nae_types import ToolResult as _ToolResult
                    result = _ToolResult(
                        tool_name=tc.tool_name,
                        content=f"Tool '{tc.tool_name}' is not available.",
                        is_error=True,
                    )
                    _plots = []
                    _files = []

                # Digest oversized tool results before they re-enter context.
                # Small/error results pass through unchanged; large results are
                # summarised or BM25-truncated and the raw output is saved to disk.
                if result and result.content:
                    digested = self._tool_digest.fit(
                        result.content,
                        query=query,
                        step_goal=tc.tool_name,
                    )
                    if digested != result.content:
                        result = type(result)(
                            tool_name=result.tool_name,
                            content=digested,
                            is_error=result.is_error,
                        )

                dispatched.append((tc, result, _plots))

                result_turn = NAETurn(
                    type="tool_result",
                    content=result.content,
                    metadata={"tool_name": result.tool_name, "is_error": result.is_error,
                              "plots": _plots, "files": _files},
                )
                emit(result_turn)
                yield result_turn

            # Capture the most recent tool results for reflection / state tracking.
            last_tool_results = [
                {
                    "tool_name": result.tool_name,
                    "content": result.content[:1000],
                    "is_error": result.is_error,
                }
                for _, result, _p in dispatched
            ]

            # ── Break early if every tool call in this iteration errored ─────
            # Avoids Claude retrying the same failing tool (e.g. 429 rate-limit)
            # up to tool_loop_limit times in a row, which would spam the API.
            # code_interpreter errors are intentional feedback — the LLM should
            # see the stderr and self-correct on the next iteration, so we
            # exclude it from this check entirely.
            has_code_call = any(
                result.tool_name == "code_interpreter"
                for _, result, _p in dispatched
            )
            all_errored = not has_code_call and all(
                result.is_error for _, result, _p in dispatched
            )

            # ── Track consecutive code_interpreter failures ───────────────────
            # If the LLM is stuck in a loop writing bad code, break after
            # _MAX_CONSECUTIVE_CODE_ERRORS in a row and let it explain the failure.
            # Reset to 0 on any successful code execution.
            if has_code_call:
                code_errored = all(
                    result.is_error
                    for _, result, _p in dispatched
                    if result.tool_name == "code_interpreter"
                )
                if code_errored:
                    consecutive_code_errors += 1
                else:
                    consecutive_code_errors = 0
                if consecutive_code_errors >= _MAX_CONSECUTIVE_CODE_ERRORS:
                    broke_on_all_error = True
                    break

            # ── Inject tool calls + results in proper API format ──────────────
            if is_anthropic:
                # Anthropic: ONE assistant message with all tool_use blocks,
                # then ONE user message with all tool_result blocks.
                assistant_content = []
                user_content = []
                for i, (tc, result, _p) in enumerate(dispatched):
                    call_id = tc.call_id or f"call_{iteration_count}_{i}"
                    assistant_content.append({
                        "type": "tool_use",
                        "id": call_id,
                        "name": tc.tool_name,
                        "input": tc.tool_input,
                    })
                    user_content.append({
                        "type": "tool_result",
                        "tool_use_id": call_id,
                        "content": result.content,
                    })
                messages.append({"role": "assistant", "content": assistant_content})
                messages.append({"role": "user", "content": user_content})
            elif provider == "ollama":
                # Ollama: assistant message with tool_calls (no "type"/"id",
                # arguments as object), then role="tool" messages without
                # tool_call_id (Ollama rejects unknown fields → 400).
                tool_calls_payload = []
                for tc, _result, _p in dispatched:
                    tool_calls_payload.append({
                        "function": {
                            "name": tc.tool_name,
                            "arguments": tc.tool_input,  # object, not JSON string
                        },
                    })
                messages.append({
                    "role": "assistant",
                    "content": "",
                    "tool_calls": tool_calls_payload,
                })
                for _tc, result, _p in dispatched:
                    messages.append({
                        "role": "tool",
                        "content": result.content,
                    })
            else:
                # OpenAI-compatible: assistant message with tool_calls array,
                # then one tool message per result.
                tool_calls_payload = []
                for i, (tc, _result, _p) in enumerate(dispatched):
                    call_id = tc.call_id or f"call_{iteration_count}_{i}"
                    tool_calls_payload.append({
                        "type": "function",
                        "id": call_id,
                        "function": {
                            "name": tc.tool_name,
                            "arguments": json.dumps(tc.tool_input),
                        },
                    })
                messages.append({"role": "assistant", "tool_calls": tool_calls_payload})
                for i, (tc, result, _p) in enumerate(dispatched):
                    call_id = tc.call_id or f"call_{iteration_count}_{i}"
                    messages.append({
                        "role": "tool",
                        "tool_call_id": call_id,
                        "content": result.content,
                    })

            iteration_count += 1

            # All tools errored — inject results so Claude can explain the
            # failure, then do one final LLM pass and stop looping.
            if all_errored:
                broke_on_all_error = True
                break

        # ── Final LLM pass after all-error break ──────────────────────────────
        # The tool results (with error details) are already in `messages`.
        # Run one more streaming call WITHOUT tools so Claude explains the failure
        # to the user instead of returning an empty response.
        if broke_on_all_error and not (cancel_event and cancel_event.is_set()):
            try:
                for item in self._llm.stream(
                    messages=messages,
                    system=system,
                    max_tokens=override_max_tokens or self._config.max_output_tokens,
                    temperature=override_temperature or 0.7,
                    tools=None,  # no tools — prevent further retries
                ):
                    if cancel_event and cancel_event.is_set():
                        break
                    if isinstance(item, str):
                        full_response += item
                        chunk_turn = NAETurn(type="chunk", content=item)
                        emit(chunk_turn)
                        yield chunk_turn
            except LLMError:
                pass  # best-effort — fall through to empty response handling

        # ── Reflect on the step outcome ─────────────────────────────────────
        # The orchestrator decides whether the current step succeeded, needs a
        # retry, a replan, or escalation. State transitions are emitted so the
        # UI can show progress.
        if task_state is not None:
            reflect_turn = NAETurn(
                type="agent_state",
                content="reflecting",
                status=NAEStatus.REFLECTING,
                metadata={"state": "reflecting"},
            )
            emit(reflect_turn)
            yield reflect_turn

            try:
                decision, explanation = self._orchestrator.reflect(
                    task_state,
                    step_output=full_response,
                    tool_results=last_tool_results,
                )
                prev_step_index = task_state.current_step_index
                task_state = self._orchestrator.apply_decision(
                    task_state,
                    decision,
                    step_output=full_response,
                    is_error=broke_on_all_error,
                )
                new_state = self._orchestrator.state.value
                # Re-emit the plan after every reflection so the UI always has
                # the latest step statuses. Step statuses may change even when
                # current_step_index does not advance (e.g. a step completes
                # but the next step uses the same index due to dependency
                # ordering), so we emit unconditionally.
                plan_turn = NAETurn(
                    type="agent_plan",
                    content=f"Plan: {len(task_state.plan)} steps",
                    metadata={"task_state": task_state.as_dict()},
                )
                emit(plan_turn)
                yield plan_turn
                state_turn = NAETurn(
                    type="agent_state",
                    content=new_state,
                    status=NAEStatus.THINKING if new_state == "planning" else (
                        NAEStatus.ERROR if new_state == "error" else NAEStatus.EXECUTING
                    ),
                    metadata={
                        "state": new_state,
                        "decision": decision.value,
                        "explanation": explanation,
                        "task_state": task_state.as_dict(),
                    },
                )
                emit(state_turn)
                yield state_turn

                # Emit a dedicated retry notice so the UI can show a spinner/banner
                if decision.value == "retry":
                    retries = task_state.metadata.get("retry_count", 0) if task_state.metadata else 0
                    retry_turn = NAETurn(
                        type="status",
                        status=NAEStatus.THINKING,
                        metadata={
                            "event": "retry",
                            "reason": explanation or "Retrying current step",
                            "attempt": int(retries) + 1,
                        },
                    )
                    emit(retry_turn)
                    yield retry_turn
            except Exception as e:
                _log.warn(f"Reflection failed: {e}")

        # ── Append assistant turn & update memory ─────────────────────────────
        # Always store an assistant turn — even if the model emitted zero text
        # (e.g. it hit the tool_loop_limit while only making tool calls).
        # Skipping this append would leave consecutive user turns in _ctx._recent_turns,
        # which Anthropic's Messages API rejects with a 400 on the *next* query.
        assistant_text = full_response or "[Tool execution completed]"
        self._ctx.append("assistant", assistant_text)
        if full_response:
            try:
                self._memory.extract(full_response)
            except Exception:
                pass

        # ── Non-empty response guarantee ─────────────────────────────────────
        # If the model produced no usable text and no tool was invoked, give the
        # user an explanation instead of silence.
        if not full_response.strip():
            if task_state is not None and task_state.status == "error":
                full_response = (
                    f"I encountered an error while working on this task: {task_state.error}\n\n"
                    "Please check the details above or try rephrasing your request."
                )
            elif broke_on_all_error:
                full_response = (
                    "I tried to run the requested tools, but every attempt failed. "
                    "Please check the tool errors above or try a different approach."
                )
            else:
                full_response = (
                    "I wasn't able to generate a response. Here's what I tried:\n"
                    "- Analysed your request\n"
                    "- Checked available tools and context\n"
                    "- Attempted to formulate an answer\n\n"
                    "Try rephrasing or providing more details."
                )
            # Emit the fallback as a single chunk so the renderer shows it.
            fallback_turn = NAETurn(type="chunk", content=full_response)
            emit(fallback_turn)
            yield fallback_turn

        # ── Finalise task state before emitting final ────────────────────────
        # The final response is the authoritative end of the query. If the
        # orchestrator is still "executing" because the model compressed work
        # or skipped planned steps, force completion so the UI marks the plan
        # as done and does not leave steps hanging.
        if task_state is not None:
            if task_state.status not in ("completed", "error"):
                for step in task_state.plan:
                    if step.status in ("pending", "running"):
                        step.status = "completed"
                task_state.status = "completed"
                task_state.updated_at = datetime.now(timezone.utc).isoformat()
            # Re-emit the corrected plan so the UI reflects the final state.
            plan_turn = NAETurn(
                type="agent_plan",
                content=f"Plan: {len(task_state.plan)} steps",
                metadata={"task_state": task_state.as_dict()},
            )
            emit(plan_turn)
            yield plan_turn

        # ── Task completion / error status event ─────────────────────────────
        if task_state is not None:
            if task_state.status == "completed":
                done_turn = NAETurn(
                    type="status",
                    status=NAEStatus.THINKING,
                    metadata={"event": "task_completed", "task_state": task_state.as_dict()},
                )
                emit(done_turn)
                yield done_turn
            elif task_state.status == "error":
                err_turn = NAETurn(
                    type="status",
                    status=NAEStatus.ERROR,
                    metadata={
                        "event": "error",
                        "message": task_state.error or "Task failed",
                        "task_state": task_state.as_dict(),
                    },
                )
                emit(err_turn)
                yield err_turn

        # ── Learn from this turn ─────────────────────────────────────────────
        # Store a lesson from completed/failed tasks for future retrieval.
        if task_state is not None and self._reflection_memory is not None:
            try:
                signals: List[Dict[str, Any]] = []
                if broke_on_all_error:
                    signals.append({
                        "type": "tool_failure",
                        "tool": last_tool_results[0]["tool_name"] if last_tool_results else "unknown",
                        "reason": "all tools in the final iteration errored",
                    })
                elif task_state.status == "completed":
                    # Mark the overall approach as successful.
                    signals.append({
                        "type": "task_success",
                        "goal": task_state.original_goal,
                    })
                lesson = self._reflection_memory.reflect_on_task(task_state, signals)
                if lesson is not None:
                    self._reflection_memory.store_lesson(lesson)
            except Exception:
                pass

        # ── Conversation summary snapshot ─────────────────────────────────────
        # Persist the rolling summary + recent turns so the session can resume
        # efficiently after the app restarts. This is emitted as a status event
        # so the main process can save it to SQLite.
        try:
            summary = self._ctx.get_conversation_summary()
            summary_turn = NAETurn(
                type="status",
                status=NAEStatus.THINKING,
                metadata={
                    "event": "conversation_summary",
                    "rolling_summary": summary["rolling_summary"],
                    "recent_turns_json": json.dumps(summary["recent_turns"]),
                },
            )
            emit(summary_turn)
            yield summary_turn
        except Exception as e:
            _log.warn(f"Failed to emit conversation summary: {e}")

        # ── Final budget ──────────────────────────────────────────────────────
        elapsed_ms = int((time.perf_counter() - t_start) * 1000)
        final_budget = self._ctx.get_budget()

        response = NAEResponse(
            answer=full_response,
            token_budget=final_budget,
            iteration_count=iteration_count + 1,
            execution_time_ms=elapsed_ms,
            sub_agents_used=0,
        )
        # Persist the final task state so multi-turn sessions can resume.
        if task_state is not None:
            response.metadata = {"task_state": task_state.as_dict()}
            self._last_task_state = task_state
        yield response

    # ── Multi-agent execution ─────────────────────────────────────────────────

    def _run_multi_agent(
        self,
        query: str,
        task_plan: List[SubTaskSpec],
        context: Optional[str],
        document_paths: Optional[List[str]],
        cancel_event: Optional[threading.Event],
        emit: Callable,
        t_start: float,
        override_temperature: Optional[float],
        override_max_tokens: Optional[int],
    ) -> Iterator[Union[NAETurn, NAEResponse]]:
        spawning_turn = NAETurn(type="status", status=NAEStatus.SPAWNING_AGENTS, metadata={
            "task_count": len(task_plan)
        })
        emit(spawning_turn)
        yield spawning_turn

        # Capture context and document_paths in closure for sub-agent use
        _shared_context = context
        _shared_doc_paths = document_paths
        _mcp = self._mcp  # share the dispatcher with sub-agents so tool calls execute

        def make_sub_engine() -> NativeAgentEngine:
            engine = NativeAgentEngine(self._config, _is_sub_agent=True)
            if _mcp:
                engine.set_mcp_dispatcher(_mcp)
            return engine

        pool = SubAgentPool(self._config, make_sub_engine, _shared_context, _shared_doc_paths, self._last_mcp_servers)
        total = len(task_plan)

        def on_progress(idx: int, total: int, status: str, task_id: str, description: str, output: str) -> None:
            turn = NAETurn(
                type="sub_agent",
                metadata={
                    "agent_index": idx,
                    "agent_total": total,
                    "sub_status": status,
                    "task_id": task_id,
                    "task_description": description,
                    "task_output": output,
                },
            )
            emit(turn)

        def on_sub_turn(idx: int, task_id: str, turn: NAETurn) -> None:
            """Forward tool_call / tool_result events from sub-agents to the renderer."""
            if turn.type not in ("tool_call", "tool_result"):
                return
            # Tag the event with sub-agent identity so the UI can nest it correctly
            meta = dict(turn.metadata or {})
            meta["agent_index"] = idx
            meta["task_id"] = task_id
            forwarded = NAETurn(
                type=turn.type,
                content=turn.content,
                status=turn.status,
                metadata=meta,
            )
            emit(forwarded)

        sub_results = pool.execute(task_plan, query, on_progress=on_progress, on_sub_turn=on_sub_turn)

        # Build a summary of each sub-agent's output for the UI (truncated with ellipsis)
        def _truncate(text: str, limit: int = 800) -> str:
            return text[:limit] + "\n…(truncated)" if len(text) > limit else text

        results_summary = "\n\n".join(
            f"[{r['task_id']}]\n{_truncate(str(r.get('output', '')))}"
            for r in sub_results
            if r.get("output")
        )

        # Synthesise
        synthesis_turn = NAETurn(
            type="status",
            status=NAEStatus.THINKING,
            metadata={"event": "synthesising", "results_summary": results_summary},
        )
        emit(synthesis_turn)
        yield synthesis_turn

        final_text = self._synthesiser.synthesise(query, sub_results)

        # Emit chunks for streaming UX
        chunk_size = 200
        for i in range(0, len(final_text), chunk_size):
            chunk = final_text[i:i + chunk_size]
            chunk_turn = NAETurn(type="chunk", content=chunk)
            emit(chunk_turn)
            yield chunk_turn

        self._ctx.append("user", query)
        self._ctx.append("assistant", final_text)

        elapsed_ms = int((time.perf_counter() - t_start) * 1000)
        final_budget = self._ctx.get_budget()
        yield NAEResponse(
            answer=final_text,
            token_budget=final_budget,
            iteration_count=1,
            execution_time_ms=elapsed_ms,
            sub_agents_used=len(sub_results),
        )

    # ── Helpers ───────────────────────────────────────────────────────────────

    def _build_system_prompt(self, skill_instructions: Optional[str]) -> str:
        if skill_instructions:
            self._last_skill_instructions = skill_instructions
            return (
                f"## Active Skill Mode\n\n{skill_instructions}\n\n---\n\n"
                f"{self._base_system_prompt}"
            )
        if self._last_skill_instructions is not None:
            # Skill was removed — restore clean base prompt
            self._last_skill_instructions = None
        return self._base_system_prompt

    def _build_system_prompt_with_tools(
        self,
        base: str,
        tool_infos: List,
        now_str: str,
    ) -> str:
        """Append datetime and a live tool manifest to the base system prompt."""
        parts = [f"Current date and time: {now_str}", "", base]

        if tool_infos:
            lines = [
                "",
                "## Available MCP Tools",
                "Use the most suitable tool for each sub-task. Each tool is described below "
                "with its name, what it does, and what parameters it accepts.",
                "",
            ]
            for t in tool_infos:
                lines.append(f"### {t.name}")
                lines.append(f"{t.description}")
                # Extract parameter names from input schema so LLM knows what to pass
                props = (t.input_schema or {}).get("properties", {})
                required = (t.input_schema or {}).get("required", [])
                if props:
                    param_parts = []
                    for param_name, param_def in props.items():
                        req = " (required)" if param_name in required else " (optional)"
                        desc = param_def.get("description", param_def.get("type", ""))
                        param_parts.append(f"  - `{param_name}`{req}: {desc}")
                    lines.append("Parameters:")
                    lines.extend(param_parts)
                lines.append("")
            parts.append("\n".join(lines))

        return "\n".join(parts)

    def _resolve_workflow_template(
        self,
        step: Dict[str, Any],
        query: str,
        prev_output: str,
        doc_context: str,
    ) -> str:
        template = step.get("promptTemplate", "") or ""
        if not template:
            return query
        resolved = template
        resolved = resolved.replace("{{input}}", query)
        resolved = resolved.replace("{{prev_output}}", prev_output)
        resolved = resolved.replace("{{document}}", doc_context)
        return resolved

    def _extract_tool_calls(self, text: str) -> List[ToolCall]:
        """
        Extract tool calls from assistant text.
        Looks for JSON blocks tagged with <tool_call>...</tool_call> or
        standard OpenAI function call patterns embedded in the response.
        """
        calls: List[ToolCall] = []

        # Pattern 1: <tool_call>{"name": "...", "input": {...}}</tool_call>
        for match in re.finditer(r"<tool_call>(.*?)</tool_call>", text, re.DOTALL):
            try:
                data = json.loads(match.group(1))
                calls.append(ToolCall(
                    tool_name=str(data.get("name", "")),
                    tool_input=data.get("input", data.get("parameters", {})),
                ))
            except Exception:
                pass

        # Pattern 2: ```json\n{"tool": "...", "input": {...}}\n```
        for match in re.finditer(r"```json\s*(\{.*?\})\s*```", text, re.DOTALL):
            try:
                data = json.loads(match.group(1))
                if "tool" in data or "function" in data:
                    name = data.get("tool") or data.get("function") or ""
                    calls.append(ToolCall(
                        tool_name=str(name),
                        tool_input=data.get("input", data.get("parameters", {})),
                    ))
            except Exception:
                pass

        return calls

    def set_mcp_dispatcher(self, mcp: MCPDispatcher) -> None:
        self._mcp = mcp

    def update_preference(
        self,
        key: str,
        value: str,
        signal_strength: float = 0.3,
    ) -> None:
        """Public hook for the renderer/bridge to record a learned preference."""
        self._user_memory.update_preference(key, value, signal_strength)

    def record_workflow(
        self,
        trigger: str,
        follow_ups: List[str],
        success: bool = True,
    ) -> None:
        """Public hook for the renderer/bridge to record a learned workflow."""
        self._user_memory.record_workflow(trigger, follow_ups, success)

    def reset_session(self) -> None:
        """Clear session state (called by bridge on session_reset)."""
        self._ctx.clear()
        self._memory.clear_session()
        self._last_skill_instructions = None
        self._session_file_paths = []
        self._project_conventions = None
        self._conventions_loaded_for_dir = None
        # Wipe REPL namespace so stale variables don't leak into the new session
        self._code_executor.reset()

    def close(self) -> None:
        """Release resources."""
        self._code_executor.close()
        if self._mcp:
            try:
                self._mcp.shutdown()
            except Exception:
                pass

    # ── Phase 10 self-improvement helpers ────────────────────────────────────

    def _build_lesson_block(self, query: str) -> str:
        """Retrieve relevant reflection lessons and format them for planning."""
        if self._reflection_memory is None:
            return ""
        try:
            lessons = self._reflection_memory.retrieve_lessons(query, top_k=3)
            if lessons:
                return format_lessons(lessons)
        except Exception as e:
            _log.warn(f"Failed to retrieve lessons: {e}")
        return ""

    def _load_project_conventions(self) -> str:
        """Load project convention files once per project directory."""
        user_dir = self._config.user_data_dir or ""
        if not user_dir:
            return ""
        if self._conventions_loaded_for_dir == user_dir and self._project_conventions is not None:
            return self._project_conventions
        conventions = read_conventions(user_dir)
        self._project_conventions = conventions
        self._conventions_loaded_for_dir = user_dir
        return conventions

    def _apply_implicit_signals(
        self,
        query: str,
        signals: List[Dict[str, Any]],
    ) -> None:
        """Learn from signals reported by the bridge or renderer."""
        task_state = self.get_last_task_state()
        if task_state is None:
            # Build a minimal synthetic task state so reflection still has context.
            task_state = TaskState(
                task_id="synthetic",
                original_goal=query,
                status="completed",
            )
        try:
            lesson = self._reflection_memory.reflect_on_task(task_state, signals)
            if lesson is not None:
                self._reflection_memory.store_lesson(lesson)
        except Exception as e:
            _log.warn(f"Failed to apply implicit learning signals: {e}")

        self._update_memory_preferences(signals)

    def _update_memory_preferences(self, signals: List[Dict[str, Any]]) -> None:
        """Derive user-memory preferences from implicit signals."""
        for sig in signals:
            sig_type = sig.get("type")
            if sig_type == "artifact_downloaded":
                artifact_type = str(sig.get("file_type", "file"))
                self._user_memory.update_preference(
                    "default_export_format", artifact_type, 0.25
                )
            elif sig_type == "artifact_regenerated":
                self._user_memory.update_preference(
                    "artifact_regeneration_pattern",
                    str(sig.get("artifact_type", "unknown")),
                    0.3,
                )
            elif sig_type == "user_correction":
                correction = str(sig.get("text", "")).strip()
                self._apply_correction_as_preference(correction)

    def _apply_correction_as_preference(self, correction: str) -> None:
        """
        Convert a short user correction into a durable preference.

        Handles explicit factual corrections ("my name is Steve and not Dell"),
        explicit directives ("always use a formal tone"), and common summary
        style requests. The classifier is keyword-driven, not hardcoded to colors.
        """
        lower = correction.lower()

        # ── Factual identity corrections ─────────────────────────────────────
        name_match = re.search(
            r"(?:my name is|call me|i am|i'm)\s+([A-Za-z][A-Za-z\s\-']*?)(?:\s+and\s+not\s+|\s*$|\.)",
            lower,
        )
        if name_match:
            name = name_match.group(1).strip().title()
            self._user_memory.update_preference("user_fact:name", name, 0.9)
            return

        email_match = re.search(
            r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b", correction
        )
        if email_match:
            self._user_memory.update_preference(
                "user_fact:email", email_match.group(0), 0.9
            )
            return

        team_match = re.search(r"\bteam\s+([A-Za-z0-9]+)\b", lower)
        if team_match:
            self._user_memory.update_preference(
                "user_fact:team", f"team {team_match.group(1)}".lower(), 0.8
            )
            return

        # ── Summary style keywords ───────────────────────────────────────────
        if "bullet" in lower or "list" in lower:
            self._user_memory.update_preference("summary_style", "bullets", 0.35)
            return
        if "summary" in lower or "executive" in lower:
            self._user_memory.update_preference(
                "summary_style", "executive_summary_top", 0.35
            )
            return

        # ── Generic directive extraction ─────────────────────────────────────
        # "always use X", "use X from now on", "make it X", "prefer X", etc.
        directive_match = re.search(
            r"(?:always|prefer|use|make it|make sure|ensure|change to|switch to)\s+(?:to\s+)?(.+?)(?:\s+(?:from now on|going forward|by default|instead)|$|\.)",
            lower,
        )
        if directive_match:
            value = self._clean_preference_value(directive_match.group(1).strip())
            if value:
                key = self._classify_preference_key(value)
                # A single explicit directive should cross the recall threshold.
                self._user_memory.update_preference(key, value, 0.7)
                return

        # ── Fallback: capture simple "make it X" / "X instead" fragments ─────
        fallback_match = re.search(r"(?:make it|use|set it to)\s+(.{2,60})", lower)
        if fallback_match:
            value = self._clean_preference_value(fallback_match.group(1).strip())
            if value:
                key = self._classify_preference_key(value)
                self._user_memory.update_preference(key, value, 0.5)

    @staticmethod
    def _clean_preference_value(value: str) -> str:
        """Strip punctuation and filler words from a preference value."""
        stop_words = {
            "a", "an", "the", "and", "or", "to", "for", "of", "in", "on", "at",
            "by", "with", "from", "as", "is", "are", "was", "were", "be", "been",
            "being", "my", "your", "our", "me", "you", "us", "i", "we", "they",
            "them", "it", "please", "can", "could", "would", "should", "will",
            "shall", "may", "might", "make", "sure", "use", "using", "used",
        }
        cleaned = re.sub(r"[^\w\s,]", " ", value)
        words = [w.strip().lower() for w in cleaned.split() if w.strip()]
        filtered = [w for w in words if w not in stop_words]
        if not filtered:
            return " ".join(words).lower()
        # Preserve simple "X and Y" / "X, Y and Z" lists when conjunctions remain.
        joined = " ".join(filtered)
        if " and " in joined or ", " in joined:
            return joined
        return joined

    @staticmethod
    def _classify_preference_key(value: str) -> str:
        """Map a free-text preference value to a stable preference key."""
        value_lower = value.lower()
        if any(k in value_lower for k in ("chart", "color", "colour", "theme")):
            return "chart_color_scheme"
        if any(k in value_lower for k in ("tone", "formal", "casual", "friendly", "professional")):
            return "communication_tone"
        if any(k in value_lower for k in ("python", "pandas", "polars", "sql")):
            return "preferred_tool"
        if any(k in value_lower for k in ("pdf", "xlsx", "xls", "docx", "pptx", "csv", "markdown", "json")):
            return "default_export_format"
        return "general_preference"
