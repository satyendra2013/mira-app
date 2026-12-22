#!/usr/bin/env python3
"""
MIRA-RLM Bridge Script
======================
Bridges the Electron MIRA application with the RLM Python library.

Protocol: Newline-delimited JSON (JSON-Lines) over stdin/stdout
  - Input:  One JSON object per line on stdin (from MIRA)
  - Output: One JSON object per line on stdout (to MIRA)
  - Debug:  stderr only — never stdout

See RLM_INTEGRATION_CONTRACT.md for full protocol specification.
"""

from __future__ import annotations

import json
import os
import sys
import threading
import time
import traceback
from datetime import datetime
from typing import Any, Optional

# ──────────────────────────────────────────────────────────────────────────────
# Stdout/stderr helpers
# All application output to stdout MUST go through send() to stay JSON-Lines.
# Use log_err() for debug/error messages to stderr.
# ──────────────────────────────────────────────────────────────────────────────

_stdout_lock = threading.Lock()


def send(msg: dict) -> None:
    """Write a JSON message to stdout (thread-safe)."""
    try:
        line = json.dumps(msg, ensure_ascii=False, default=str)
        with _stdout_lock:
            sys.stdout.write(line + "\n")
            sys.stdout.flush()
    except Exception as e:
        log_err(f"Failed to serialize message: {e}")


def log_err(msg: str, exc: Optional[BaseException] = None) -> None:
    """Write a debug/error message to stderr."""
    try:
        sys.stderr.write(f"[rlm-bridge] {msg}\n")
        if exc:
            sys.stderr.write(traceback.format_exc() + "\n")
        sys.stderr.flush()
    except Exception:
        pass


# ──────────────────────────────────────────────────────────────────────────────
# RLM import — add RLM_PATH to sys.path if provided
# ──────────────────────────────────────────────────────────────────────────────

RLM_AVAILABLE = False
IMPORT_ERROR: str = ""


def _prepend_path(p: str) -> None:
    """Add directory to sys.path front if it exists and isn't already there."""
    if p and os.path.isdir(p) and p not in sys.path:
        sys.path.insert(0, p)
        log_err(f"sys.path prepended: {p}")


# ── Path resolution order ──────────────────────────────────────────────────
# 1. RLM_CONTEXT_PATH  — directory that *contains* the rlm_context/ package
#    (set by MIRA's RLMManager to resources/ in dev, process.resourcesPath in prod)
# 2. RLM_PATH          — legacy env var (directory containing rlm_context/)
# 3. Script-adjacent   — in packaged app, scripts/ and rlm_context/ are siblings
#                        both under Contents/Resources/

# (1) Bundled path set by Electron main process
_ctx_path = os.environ.get("RLM_CONTEXT_PATH", "").strip()
if _ctx_path:
    _prepend_path(_ctx_path)

# (2) Legacy RLM_PATH
_rlm_path = os.environ.get("RLM_PATH", "").strip()
if _rlm_path:
    _prepend_path(_rlm_path)

# (3) Script-adjacent: <resources>/scripts/rlm-bridge.py → <resources>/rlm_context/
_script_dir = os.path.dirname(os.path.abspath(__file__))
_resources_dir = os.path.dirname(_script_dir)  # one level up from scripts/
if os.path.isdir(os.path.join(_resources_dir, "rlm_context")):
    _prepend_path(_resources_dir)
    log_err(f"Auto-detected adjacent rlm_context at: {_resources_dir}")

log_err(f"sys.path = {sys.path[:4]}")  # log first 4 entries for debugging

try:
    from rlm_context import RLM  # type: ignore
    from rlm_context.logger import (  # type: ignore
        RLMMetadata,
        VerbosePrinter,
    )
    from rlm_context.rlm_types import RLMIteration  # type: ignore
    from rlm_context.mcp_injector import McpToolInjector  # type: ignore

    RLM_AVAILABLE = True
    log_err("rlm_context loaded successfully")
except ImportError as _e:
    IMPORT_ERROR = str(_e)
    log_err(f"Failed to import rlm_context: {IMPORT_ERROR}")


# ──────────────────────────────────────────────────────────────────────────────
# Streaming VerbosePrinter — intercepts RLM iteration callbacks
# ──────────────────────────────────────────────────────────────────────────────


class _StreamingPrinter(VerbosePrinter if RLM_AVAILABLE else object):
    """
    Subclass of VerbosePrinter that streams iteration data back to MIRA
    as JSON messages over stdout instead of printing to the terminal.
    """

    def __init__(self, session_id: str, query_id: str,
                 cancel_event: Optional[threading.Event] = None) -> None:
        if RLM_AVAILABLE:
            super().__init__(enabled=True)
        self.session_id = session_id
        self.query_id = query_id
        self.iteration_count: int = 0
        self._cancel_event = cancel_event

    def print_iteration(self, iteration: "RLMIteration", iteration_num: int) -> None:
        # Check cancel signal between REPL iterations — this is the earliest
        # safe point to interrupt without corrupting the RLM session state.
        if self._cancel_event and self._cancel_event.is_set():
            raise KeyboardInterrupt("Query cancelled by user")

        self.iteration_count += 1
        code_blocks: list[str] = []
        outputs: list[str] = []
        plots: list[str] = []
        try:
            code_blocks = [cb.code for cb in (iteration.code_blocks or [])]
            outputs = list(iteration.outputs or [])
            for cb in (iteration.code_blocks or []):
                plots.extend(getattr(cb.result, 'plots', []) or [])
        except Exception:
            pass

        send(
            {
                "type": "iteration",
                "session_id": self.session_id,
                "query_id": self.query_id,
                "num": iteration_num,
                "response_preview": (iteration.response or "")[:1200],
                "code_blocks": code_blocks,
                "outputs": outputs,
                "plots": plots,
                "has_final": iteration.final_answer is not None,
                "iteration_time": getattr(iteration, "iteration_time", 0.0),
            }
        )

    def print_final_answer(self, answer: str) -> None:
        # Handled separately in process_query
        pass

    def print_summary(self, *args: Any, **kwargs: Any) -> None:
        pass  # Handled in process_query

    def print_metadata(self, metadata: "RLMMetadata") -> None:
        pass  # Not needed in bridge mode

    def print_warning(self, msg: str) -> None:
        send(
            {
                "type": "warning",
                "session_id": self.session_id,
                "query_id": self.query_id,
                "message": msg,
            }
        )

    # No-op remaining VerbosePrinter methods
    def print_header(self, *a: Any, **k: Any) -> None:
        pass

    def print_code_block(self, *a: Any, **k: Any) -> None:
        pass

    def print_repl_output(self, *a: Any, **k: Any) -> None:
        pass

    def print_error(self, *a: Any, **k: Any) -> None:
        pass


# ──────────────────────────────────────────────────────────────────────────────
# RLM Bridge
# ──────────────────────────────────────────────────────────────────────────────


class RLMBridge:
    """
    Main bridge class.

    Manages a pool of RLM sessions (one RLM instance per session_id),
    receives JSON-Lines messages from MIRA via stdin, and streams
    responses back via stdout.
    """

    BRIDGE_VERSION = "1.0.0"
    # Maximum number of concurrent RLM sessions kept in memory.
    # The oldest session is evicted (and its MCP injector shut down) when
    # this limit is reached.  Suitable for a desktop app where the number
    # of chat sessions is bounded.
    _MAX_SESSIONS: int = 20

    def __init__(self) -> None:
        # session_id → RLM instance (insertion-ordered for LRU eviction)
        self._sessions: dict[str, Any] = {}
        self._sessions_lock = threading.Lock()

        # Current RLM init config
        self._config: dict[str, Any] = {}
        self._initialized = False

        # Active query threads (query_id → Thread)
        self._query_threads: dict[str, threading.Thread] = {}
        self._query_threads_lock = threading.Lock()

        # Cancel signals: query_id → threading.Event
        self._cancel_events: dict[str, threading.Event] = {}
        self._cancel_lock = threading.Lock()

        # MCP: session_id → McpToolInjector
        self._mcp_injectors: dict[str, Any] = {}
        # MCP header secrets received from mcp_init: server_id → {header: value}
        self._header_secrets: dict[str, dict] = {}

    # ── Public send helper ──────────────────────────────────────────────────

    @staticmethod
    def send(msg: dict) -> None:
        send(msg)

    # ── Session management ──────────────────────────────────────────────────

    def _get_or_create_session(self, session_id: str) -> Any:
        """Return (or create) the persistent RLM instance for a session.

        Two-phase locking pattern — allows parallel construction of new sessions
        while keeping the sessions dict itself fully serialised:

          Phase 1 (fast path, lock held):
            - Return immediately if the session already exists.
            - Snapshot the config reference so we can detect a re-init later.

          Phase 2 (slow path, lock released):
            - Build RLM() outside the lock so 5 new sessions can be constructed
              in parallel instead of one-at-a-time.

          Phase 3 (lock re-acquired, double-check):
            - If another thread beat us for the same session_id, discard ours
              and return the winner (close() is deferred outside the lock).
            - If _handle_init replaced self._config while we were constructing,
              discard our stale-config instance and raise — the caller's
              except block sends an error to the renderer; the user retries
              and gets a fresh session with the new config on the next query.
            - Otherwise: evict if at cap, then insert.

          Any close() of a discarded instance is always done AFTER releasing
          the lock to avoid holding it during potentially slow cleanup.
        """
        if not RLM_AVAILABLE:
            raise RuntimeError(f"RLM library not available: {IMPORT_ERROR}")

        # ── Phase 1: fast path ───────────────────────────────────────────────
        # Snapshot the config object reference under the lock so Phase 3 can
        # detect whether _handle_init replaced it while we were constructing.
        with self._sessions_lock:
            if session_id in self._sessions:
                return self._sessions[session_id]
            cfg_ref = self._config  # reference snapshot — NOT a copy

        # ── Phase 2: slow path — construct outside the lock ──────────────────
        cfg = cfg_ref
        new_instance = RLM(
            model_id=cfg.get("model_id", "eu.anthropic.claude-sonnet-4-20250514-v1:0"),
            region=cfg.get("region", "eu-west-1"),
            temperature=float(cfg.get("temperature", 0.7)),
            max_tokens=int(cfg.get("max_tokens", 4096)),
            max_iterations=int(cfg.get("max_iterations", 30)),
            max_depth=int(cfg.get("max_depth", 1)),
            recursive_model_id=cfg.get("recursive_model_id") or None,
            provider=cfg.get("provider", "bedrock"),
            api_key=cfg.get("api_key") or None,
            base_url=cfg.get("base_url") or None,
            logger=None,
            verbose=False,
            persistent=True,
        )

        # ── Phase 3: re-acquire to insert with double-check ──────────────────
        # We determine whether to close new_instance here but defer the actual
        # close() call to AFTER releasing the lock (close can be slow).
        instance_to_close: Any = None
        winner: Any = None
        evicted: Any = None
        evicted_injector: Any = None

        with self._sessions_lock:
            if session_id in self._sessions:
                # Another thread beat us — use theirs, discard ours.
                instance_to_close = new_instance
                winner = self._sessions[session_id]

            elif self._config is not cfg_ref:
                # _handle_init replaced the config while we were constructing.
                # Inserting now would leave a stale-config session in the cache.
                # Discard and raise so _process_query can send a clean error;
                # the next query will create a fresh session with new config.
                instance_to_close = new_instance
                winner = None  # signals post-lock error handling below

            else:
                # Safe to insert — evict oldest if at cap first.
                if len(self._sessions) >= self._MAX_SESSIONS:
                    oldest_id = next(iter(self._sessions))
                    evicted = self._sessions.pop(oldest_id)
                    evicted_injector = self._mcp_injectors.pop(oldest_id, None)
                    log_err(f"Evicted oldest session (cap={self._MAX_SESSIONS}): {oldest_id}")

                self._sessions[session_id] = new_instance
                winner = new_instance
                log_err(f"Created new RLM session: {session_id}")

        # ── Post-lock cleanup (never done under the lock) ────────────────────
        if instance_to_close is not None:
            try:
                instance_to_close.close()
            except Exception:
                pass
        if evicted is not None:
            try:
                evicted.close()
            except Exception:
                pass
        if evicted_injector is not None:
            try:
                evicted_injector.shutdown()
            except Exception as _e:
                log_err(f"Error shutting down evicted MCP injector: {_e}")

        if winner is None:
            raise RuntimeError(
                f"Bridge was re-initialized while creating session {session_id}. "
                "Please retry your query."
            )
        return winner

    def _reset_session(self, session_id: str) -> None:
        with self._sessions_lock:
            if session_id in self._sessions:
                try:
                    self._sessions[session_id].close()
                except Exception as e:
                    log_err(f"Error closing session {session_id}: {e}")
                del self._sessions[session_id]
                log_err(f"Reset session: {session_id}")

    def _reset_all_sessions(self) -> None:
        with self._sessions_lock:
            for sid, rlm_inst in list(self._sessions.items()):
                try:
                    rlm_inst.close()
                except Exception:
                    pass
            self._sessions.clear()

    # ── Query processing ────────────────────────────────────────────────────

    def _process_query(
        self,
        session_id: str,
        query_id: str,
        query: str,
        context: Optional[str],
        mcp_servers: Optional[list[dict]] = None,
        skill_instructions: Optional[str] = None,
        skill_model_overrides: Optional[dict] = None,
        workflow_step: Optional[dict] = None,
        workflow_prev_output: Optional[str] = None,
        cancel_event: Optional[threading.Event] = None,
        large_document_paths: Optional[list[str]] = None,
    ) -> None:
        """
        Execute one RLM completion and stream results back to MIRA.
        Runs in its own daemon thread so the main loop stays responsive.
        """
        try:
            # Bail out immediately if already cancelled
            if cancel_event and cancel_event.is_set():
                log_err(f"Query {query_id} was cancelled before execution started")
                return
            rlm = self._get_or_create_session(session_id)

            # ── Structured log: session start ────────────────────────────────
            _provider = (self._config.get("provider", "bedrock") or "bedrock").lower()
            _region = (
                self._config.get("region")
                or self._config.get("aws_region")
                or "eu-west-1"
            ) if _provider == "bedrock" else None
            send(
                {
                    "type": "session_start",
                    "session_id": session_id,
                    "query_id": query_id,
                    "model": self._config.get("model_id", ""),
                    "backend": _provider,
                    "region": _region,
                    "max_iterations": int(self._config.get("max_iterations", 30)),
                    "max_depth": int(self._config.get("max_depth", 1)),
                    "temperature": float(self._config.get("temperature", 0.7)),
                    "max_tokens": int(self._config.get("max_tokens", 4096)),
                    "input_text": query,
                    "input_chars": len(query),
                }
            )

            # ── Skill injection ──────────────────────────────────────────────
            # Skill instructions are placed BEFORE the RLM system prompt so
            # the model sees them at the top of the context and gives them
            # full attention (instructions buried at the end of long prompts
            # are often under-weighted by the model).
            #
            # We re-apply on every query (not just on change) so that state
            # drift or persistent-env resets can never silently lose the skill.
            if not hasattr(rlm, "_base_system_prompt"):
                rlm._base_system_prompt = (
                    getattr(rlm, "system_prompt", "") or ""
                )

            if skill_instructions and RLM_AVAILABLE:
                try:
                    skill_block = (
                        "## Active Skill Mode\n\n"
                        + skill_instructions
                        + "\n\n---\n\n"
                    )
                    _mcp_sfx = getattr(rlm, "_mcp_prompt_suffix", "")
                    rlm._prompt_static = skill_block + rlm._base_system_prompt + _mcp_sfx
                    rlm._last_skill_instructions = skill_instructions
                    log_err(f"Skill instructions applied (prefix) for session {session_id}")
                except Exception as sk_err:
                    log_err(f"Failed to inject skill for session {session_id}: {sk_err}")
            elif RLM_AVAILABLE and getattr(rlm, "_last_skill_instructions", None) is not None:
                # Skill was detached — restore base + any MCP suffix
                try:
                    _mcp_sfx = getattr(rlm, "_mcp_prompt_suffix", "")
                    rlm._prompt_static = rlm._base_system_prompt + _mcp_sfx
                    rlm._last_skill_instructions = None
                    log_err(f"Skill instructions removed for session {session_id}")
                except Exception as sk_err:
                    log_err(f"Failed to remove skill for session {session_id}: {sk_err}")

            # ── Skill model overrides ────────────────────────────────────────
            if skill_model_overrides and RLM_AVAILABLE:
                try:
                    if skill_model_overrides.get("temperatureEnabled") and "temperature" in skill_model_overrides:
                        rlm.temperature = float(skill_model_overrides["temperature"])
                    if skill_model_overrides.get("maxIterationsEnabled") and "maxIterations" in skill_model_overrides:
                        rlm.max_iterations = int(skill_model_overrides["maxIterations"])
                    if skill_model_overrides.get("maxTokensEnabled") and "maxTokens" in skill_model_overrides:
                        rlm.max_tokens = int(skill_model_overrides["maxTokens"])
                except Exception as mo_err:
                    log_err(f"Failed to apply model overrides: {mo_err}")

            # ── Workflow step template resolution ────────────────────────────
            if workflow_step:
                template: str = workflow_step.get("promptTemplate", "") or ""
                if template:
                    resolved = template
                    resolved = resolved.replace("{{input}}", query)
                    resolved = resolved.replace("{{prev_output}}", workflow_prev_output or "")
                    resolved = resolved.replace("{{document}}", context or "")
                    query = resolved

            # Inject MCP tools if any servers are provided
            if mcp_servers and RLM_AVAILABLE:
                try:
                    injector = self._mcp_injectors.get(session_id)
                    if injector is None:
                        injector = McpToolInjector(
                            session_id=session_id,
                            header_secrets=self._header_secrets,
                        )
                        self._mcp_injectors[session_id] = injector

                    # Propagate freshly-updated header secrets (e.g. after a new
                    # SSE server's API key was saved) into the existing injector.
                    injector.header_secrets = self._header_secrets

                    tool_infos = injector.connect_servers(mcp_servers)

                    # Store tool functions on the RLM instance so they get
                    # injected into the REPL environment when completion() runs.
                    # (The REPL is created inside completion() and is not
                    # accessible here as an attribute on the RLM instance.)
                    rlm._pending_mcp_tool_fns = dict(injector._tool_fns)

                    # Rebuild the system prompt whenever new servers are added.
                    # Use per-server tracking instead of a one-time flag so that
                    # servers added mid-session are also announced to the agent.
                    applied_ids: set = getattr(rlm, "_applied_server_ids", set())
                    current_server_ids = {s["id"] for s in (mcp_servers or [])}
                    new_server_ids = current_server_ids - applied_ids

                    if new_server_ids:
                        try:
                            full_suffix = injector.get_prompt_suffix()
                            if full_suffix:
                                # Save the MCP suffix separately so the skill
                                # injection block can always reconstruct the
                                # correct ordering: skill → base → mcp
                                rlm._mcp_prompt_suffix = full_suffix
                                _active_skill = getattr(rlm, "_last_skill_instructions", None)
                                if _active_skill:
                                    skill_block = (
                                        "## Active Skill Mode\n\n"
                                        + _active_skill
                                        + "\n\n---\n\n"
                                    )
                                    rlm._prompt_static = skill_block + rlm._base_system_prompt + full_suffix
                                else:
                                    rlm._prompt_static = rlm._base_system_prompt + full_suffix
                                rlm.system_prompt = rlm._prompt_static
                                log_err(
                                    f"MCP system prompt updated for session {session_id} "
                                    f"({len(injector._tool_fns)} tools, new servers: {new_server_ids})"
                                )
                                # Patch persistent history so mid-session additions
                                # are visible in the ongoing conversation.
                                try:
                                    env = getattr(rlm, "_persistent_env", None)
                                    if env is not None:
                                        hist = getattr(env, "locals", {}).get("history_0")
                                        if (
                                            isinstance(hist, list)
                                            and hist
                                            and hist[0].get("role") == "system"
                                        ):
                                            hist[0]["content"] = rlm.system_prompt
                                            log_err(
                                                f"Patched system message in persistent history "
                                                f"for session {session_id}"
                                            )
                                except Exception as hist_err:
                                    log_err(f"Could not patch persistent history: {hist_err}")
                        except Exception as sp_err:
                            log_err(f"Could not update system prompt: {sp_err}")
                        rlm._applied_server_ids = applied_ids | new_server_ids

                    if tool_infos:
                        send(
                            {
                                "type": "mcp_tools_ready",
                                "session_id": session_id,
                                "query_id": query_id,
                                "tools": tool_infos,
                            }
                        )
                except Exception as mcp_err:
                    log_err(f"MCP injection failed for session {session_id}: {mcp_err}")
                    send(
                        {
                            "type": "mcp_server_error",
                            "session_id": session_id,
                            "server_id": "unknown",
                            "error": str(mcp_err),
                        }
                    )

            # ── Large document file path injection ────────────────────────────
            # For documents too large to load into context (e.g. large CSVs),
            # inject absolute file paths as REPL variables so the LLM can write
            # code to read them on demand instead of dumping all content into context.
            # The sandboxed open() in local_repl.py passes absolute paths through
            # unchanged, so pd.read_csv(file_path) / open(file_path) work out of the box.
            if large_document_paths:
                env = getattr(rlm, '_persistent_env', None)
                if env is not None:
                    env.locals['file_paths'] = list(large_document_paths)
                    env.locals['file_path'] = large_document_paths[0]
                # Build a visible hint so the LLM knows to use these variables
                paths_hint = "\n".join(
                    f"  file_paths[{i}] = {p}"
                    for i, p in enumerate(large_document_paths)
                )
                file_note = (
                    "[Session file paths — use these variables in REPL to read data on demand]\n"
                    f"{paths_hint}\n"
                    f"  file_path = {large_document_paths[0]}\n"
                    "Use pd.read_csv(file_path), pl.read_csv(file_path), or open(file_path) as appropriate."
                )
                context = f"{file_note}\n\n{context}" if context else file_note

            # Build the prompt payload.
            # Pass document content as `prompt` → loaded into the REPL `context` variable.
            # Pass user question as `root_prompt` → shown in the LM user message (small).
            # This keeps the REPL context clean and prevents huge user messages in
            # persistent multi-turn mode where `new_query = prompt` would embed
            # the entire document corpus into every iteration's user message.
            if context:
                prompt: Any = context          # raw document text → REPL context var
                root_prompt: Optional[str] = query   # actual question → user message
            else:
                # No document context: the user message IS the question.
                # Still pass it as `prompt` so the REPL env has a `context` variable
                # (some system-prompt examples reference it), but critically also set
                # `root_prompt` so the model actually receives the question in the
                # user-turn of the conversation — without this it gets `None` and
                # never knows what to answer.
                prompt = query
                root_prompt = query

            # Inject fresh current date/time into system prompt on every query
            # so the agent always has accurate temporal context.
            _now_str = datetime.now().astimezone().strftime('%A, %B %d, %Y %H:%M:%S %Z')
            _dt_prefix = f"Current date and time: {_now_str}\n\n"
            _static = getattr(rlm, '_prompt_static', None)
            if _static is None:
                # First query — capture the current system prompt as the static base
                _static = getattr(rlm, 'system_prompt', '') or ''
                rlm._prompt_static = _static
            rlm.system_prompt = _dt_prefix + _static
            # Keep persistent history's system message in sync with fresh datetime
            try:
                _env = getattr(rlm, '_persistent_env', None)
                if _env is not None:
                    _hist = getattr(_env, 'locals', {}).get('history_0')
                    if (
                        isinstance(_hist, list)
                        and _hist
                        and _hist[0].get('role') == 'system'
                    ):
                        _hist[0]['content'] = rlm.system_prompt
            except Exception:
                pass

            # Attach streaming printer
            printer = _StreamingPrinter(session_id, query_id, cancel_event)
            rlm.verbose_printer = printer

            # Snapshot token counters before the query so we can compute a per-turn
            # delta. The SocketLMHandler and its LLM clients are created once per RLM
            # session (in RLM.__init__) and reused across all turns, so without this
            # the reported count would grow as a cumulative session total.
            _lm = getattr(rlm, '_lm_handler', None)
            _dc = getattr(_lm, 'default_client', None) if _lm else None
            _oc = getattr(_lm, 'other_backend_client', None) if _lm else None
            _snap_in  = (getattr(_dc, '_total_input_tokens',  0) + getattr(_oc, '_total_input_tokens',  0)) if _dc else 0
            _snap_out = (getattr(_dc, '_total_output_tokens', 0) + getattr(_oc, '_total_output_tokens', 0)) if _dc else 0

            t_start = time.perf_counter()
            try:
                result = rlm.completion(prompt=prompt, root_prompt=root_prompt)
            except KeyboardInterrupt:
                # Raised by _StreamingPrinter.print_iteration when cancel_event is set.
                # Treat as a clean user-initiated cancel — NOT a crash.
                log_err(f"Query {query_id} interrupted between iterations (cancelled)")
                send({
                    "type": "error",
                    "session_id": session_id,
                    "query_id": query_id,
                    "message": "Query cancelled by user",
                    "code": "CANCELLED",
                })
                return
            elapsed = time.perf_counter() - t_start

            # If a cancel arrived while we were waiting for the LLM,
            # suppress the final and send a CANCELLED error instead.
            if cancel_event and cancel_event.is_set():
                log_err(f"Query {query_id} cancelled after LLM returned — suppressing final")
                send({
                    "type": "error",
                    "session_id": session_id,
                    "query_id": query_id,
                    "message": "Query cancelled by user",
                    "code": "CANCELLED",
                })
                return

            # Serialize token usage — compute per-turn delta from the pre-query snapshot.
            # result.usage_summary already contains the cumulative totals from the handler
            # clients; subtract the snapshot to isolate tokens used by this turn only.
            usage: dict[str, Any] = {}
            if result.usage_summary:
                for model_name, model_usage in result.usage_summary.model_usage_summaries.items():
                    usage[model_name] = {
                        "calls": model_usage.total_calls,
                        "input_tokens":  max(0, model_usage.total_input_tokens  - _snap_in),
                        "output_tokens": max(0, model_usage.total_output_tokens - _snap_out),
                    }

            send(
                {
                    "type": "final",
                    "session_id": session_id,
                    "query_id": query_id,
                    "content": result.response,
                    "usage": usage,
                    "execution_time": round(elapsed, 3),
                    "iterations": printer.iteration_count,
                    "model": result.root_model,
                }
            )

            # ── Post-generation claim verification ───────────────────────────
            # If the response contains citations ([filename:N]), verify them
            # against the document context and send a verification report.
            try:
                from rlm_context.claim_verifier import verify_response, extract_citations
                citations = extract_citations(result.response or "")
                if citations and context:
                    # Build a chunk registry from the context (chunks are tagged
                    # with «CHUNK N» [filename:N] headers by the budget gate)
                    import re as _re
                    _chunk_pattern = _re.compile(
                        r'(?:\u00abCHUNK \d+\u00bb\s*)?\[([^\]]+?:\d+)\]\n(.*?)(?=\n+(?:\u00abCHUNK \d+\u00bb\s*)?\[[^\]]+?:\d+\]|\Z)',
                        _re.DOTALL
                    )
                    chunk_registry: dict[str, str] = {}
                    for _m in _chunk_pattern.finditer(context):
                        chunk_registry[f"[{_m.group(1)}]"] = _m.group(2).strip()

                    if chunk_registry:
                        report = verify_response(
                            result.response, chunk_registry
                        )
                        send({
                            "type": "citation_verification",
                            "session_id": session_id,
                            "query_id": query_id,
                            "total_citations": report.total_citations,
                            "verified": report.verified_count,
                            "unverified": report.unverified_count,
                            "uncited_factual_claims": report.uncited_claims_detected,
                            "verification_rate": round(report.verification_rate, 2),
                            "details": [
                                {
                                    "citation_id": r.claim.citation_id,
                                    "claim_text": r.claim.text[:200],
                                    "score": round(r.score, 3),
                                    "verified": r.verified,
                                    "reason": r.reason,
                                }
                                for r in report.results[:20]  # Cap at 20 details
                            ],
                        })
            except Exception as _verif_err:
                log_err(f"Citation verification failed (non-fatal): {_verif_err}")

            # Notify MIRA that a workflow step completed
            if workflow_step:
                send(
                    {
                        "type": "workflow_step_complete",
                        "session_id": session_id,
                        "query_id": query_id,
                        "step_id": workflow_step.get("id"),
                        "step_order": workflow_step.get("stepOrder"),
                        "output": result.response,
                        "output_format": workflow_step.get("outputFormat", "text"),
                    }
                )

        except Exception as exc:
            log_err(f"Query processing failed [{query_id}]: {exc}", exc)
            send(
                {
                    "type": "error",
                    "session_id": session_id,
                    "query_id": query_id,
                    "message": str(exc),
                    "code": type(exc).__name__,
                }
            )
        finally:
            with self._query_threads_lock:
                self._query_threads.pop(query_id, None)
            with self._cancel_lock:
                self._cancel_events.pop(query_id, None)

    # ── Message dispatch ─────────────────────────────────────────────────────

    def _handle_ping(self, _msg: dict) -> None:
        send({"type": "pong"})

    def _handle_init(self, msg: dict) -> None:
        if not RLM_AVAILABLE:
            send(
                {
                    "type": "error",
                    "message": f"RLM library not available: {IMPORT_ERROR}",
                    "code": "IMPORT_ERROR",
                }
            )
            return

        # Apply AWS credentials from the init message into os.environ.
        # This guarantees boto3 can find credentials regardless of whether
        # they were present in the process environment at spawn time.
        key_id = msg.get("aws_access_key_id")
        secret = msg.get("aws_secret_access_key")
        token = msg.get("aws_session_token")
        region = msg.get("aws_region") or msg.get("region")

        if key_id:
            os.environ["AWS_ACCESS_KEY_ID"] = str(key_id)
        if secret:
            os.environ["AWS_SECRET_ACCESS_KEY"] = str(secret)
        if token:
            os.environ["AWS_SESSION_TOKEN"] = str(token)
        elif "AWS_SESSION_TOKEN" in os.environ:
            del os.environ["AWS_SESSION_TOKEN"]  # clear stale token
        if region:
            os.environ["AWS_DEFAULT_REGION"] = str(region)
            os.environ["AWS_REGION"] = str(region)

        # Apply provider-specific API key into os.environ so that provider
        # clients can fall back to env vars if api_key is not passed directly.
        provider = (msg.get("provider") or "bedrock").lower()
        api_key = msg.get("api_key")
        if api_key:
            if provider == "anthropic":
                os.environ["ANTHROPIC_API_KEY"] = str(api_key)
            elif provider == "openai":
                os.environ["OPENAI_API_KEY"] = str(api_key)
        base_url = msg.get("base_url")
        if base_url and provider == "ollama":
            os.environ["OLLAMA_BASE_URL"] = str(base_url)

        log_err(
            f"Credentials applied: provider={provider} "
            f"key={'***' if key_id else 'NOT SET'} "
            f"api_key={'***' if api_key else 'NOT SET'} "
            f"region={region}"
        )

        self._config = msg
        self._initialized = True
        # Reset all existing sessions so they pick up new config
        self._reset_all_sessions()
        send({"type": "ready", "version": self.BRIDGE_VERSION})
        log_err(
            f"Initialized with provider={msg.get('provider', 'bedrock')} "
            f"model={msg.get('model_id')} region={msg.get('region')}"
        )

    def _handle_query(self, msg: dict) -> None:
        session_id: str = msg.get("session_id", "default")
        query_id: str = msg.get("query_id", session_id)
        query: str = msg.get("query", "")
        context: Optional[str] = msg.get("context") or None
        mcp_servers: Optional[list[dict]] = msg.get("mcp_servers") or None
        skill_instructions: Optional[str] = msg.get("skill_instructions") or None
        skill_model_overrides: Optional[dict] = msg.get("skill_model_overrides") or None
        workflow_step: Optional[dict] = msg.get("workflow_step") or None
        workflow_prev_output: Optional[str] = msg.get("workflow_prev_output") or None
        large_document_paths: Optional[list[str]] = msg.get("large_document_paths") or None

        if not self._initialized:
            send(
                {
                    "type": "error",
                    "session_id": session_id,
                    "query_id": query_id,
                    "message": "Bridge not initialized. Send 'init' message first.",
                    "code": "NOT_INITIALIZED",
                }
            )
            return

        if not query.strip():
            send(
                {
                    "type": "error",
                    "session_id": session_id,
                    "query_id": query_id,
                    "message": "Empty query",
                    "code": "EMPTY_QUERY",
                }
            )
            return

        # Start query processing in a daemon thread
        cancel_event = threading.Event()
        with self._cancel_lock:
            self._cancel_events[query_id] = cancel_event
        thread = threading.Thread(
            target=self._process_query,
            args=(session_id, query_id, query, context, mcp_servers,
                  skill_instructions, skill_model_overrides, workflow_step,
                  workflow_prev_output, cancel_event, large_document_paths),
            daemon=True,
            name=f"query-{query_id[:8]}",
        )
        with self._query_threads_lock:
            self._query_threads[query_id] = thread
        thread.start()

    def _handle_cancel(self, msg: dict) -> None:
        """Signal the running thread for a query to stop after its current LLM call."""
        query_id: str = msg.get("query_id", "")
        with self._cancel_lock:
            event = self._cancel_events.get(query_id)
        if event:
            event.set()
            log_err(f"Cancel signal sent for query {query_id}")
        else:
            log_err(f"Cancel: query {query_id} not found (may have already finished)")

    def _handle_reset_session(self, msg: dict) -> None:
        session_id: str = msg.get("session_id", "default")
        self._reset_session(session_id)
        # Also shut down any MCP injector for this session
        injector = self._mcp_injectors.pop(session_id, None)
        if injector is not None:
            try:
                injector.shutdown()
            except Exception as e:
                log_err(f"Error shutting down MCP injector for {session_id}: {e}")
        send({"type": "session_reset", "session_id": session_id})

    def _handle_mcp_init(self, msg: dict) -> None:
        """
        Store header secrets delivered by the Electron main process.

        Expected payload:
            {"type": "mcp_init", "header_secrets": {"<server_id>": {"<header>": "<value>"}}}
        """
        raw_secrets: dict = msg.get("header_secrets") or {}
        self._header_secrets = {k: dict(v) for k, v in raw_secrets.items()}
        log_err(
            f"mcp_init received: {len(self._header_secrets)} server(s) with header secrets "
            f"({list(self._header_secrets.keys())})"
        )
        send({"type": "mcp_init_ack"})

    def _handle_shutdown(self, _msg: dict) -> None:
        log_err("Shutdown requested")
        self._reset_all_sessions()
        # Shut down all MCP injectors
        for session_id, injector in list(self._mcp_injectors.items()):
            try:
                injector.shutdown()
            except Exception as e:
                log_err(f"Error shutting down MCP injector for {session_id}: {e}")
        self._mcp_injectors.clear()
        send({"type": "shutdown_ack"})
        sys.exit(0)

    def _dispatch(self, msg: dict) -> None:
        """Route an incoming message to the correct handler."""
        msg_type = msg.get("type", "")
        handlers = {
            "ping": self._handle_ping,
            "init": self._handle_init,
            "mcp_init": self._handle_mcp_init,
            "query": self._handle_query,
            "cancel": self._handle_cancel,
            "reset_session": self._handle_reset_session,
            "shutdown": self._handle_shutdown,
        }
        handler = handlers.get(msg_type)
        if handler:
            handler(msg)
        else:
            send(
                {
                    "type": "error",
                    "message": f"Unknown message type: '{msg_type}'",
                    "code": "UNKNOWN_MESSAGE_TYPE",
                }
            )

    # ── Main loop ────────────────────────────────────────────────────────────

    def run(self) -> None:
        """
        Read JSON-Lines from stdin indefinitely.
        Each line is dispatched to the appropriate handler.
        """
        # Announce readiness
        send({"type": "bridge_started", "rlm_available": RLM_AVAILABLE})
        if not RLM_AVAILABLE:
            send(
                {
                    "type": "bridge_started",
                    "rlm_available": False,
                    "import_error": IMPORT_ERROR,
                }
            )

        log_err(
            f"Bridge started. RLM available: {RLM_AVAILABLE}. "
            f"Python {sys.version.split()[0]}. PID {os.getpid()}"
        )

        for raw_line in sys.stdin:
            raw_line = raw_line.strip()
            if not raw_line:
                continue

            try:
                msg = json.loads(raw_line)
            except json.JSONDecodeError as exc:
                # Do NOT echo raw_line — it could contain credentials from the init message.
                log_err(f"JSON parse error on stdin: {exc}")
                send(
                    {
                        "type": "error",
                        "message": f"Invalid JSON: {exc}",
                        "code": "JSON_PARSE_ERROR",
                    }
                )
                continue

            try:
                self._dispatch(msg)
            except Exception as exc:
                log_err(f"Dispatch error: {exc}", exc)
                send(
                    {
                        "type": "error",
                        "message": str(exc),
                        "code": "INTERNAL_ERROR",
                    }
                )


# ──────────────────────────────────────────────────────────────────────────────
# Entry point
# ──────────────────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    # Unbuffered stdout is essential for JSON-Lines streaming
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(line_buffering=True)  # type: ignore[attr-defined]
    elif hasattr(sys.stdout, "buffer"):
        import io

        sys.stdout = io.TextIOWrapper(sys.stdout.buffer, line_buffering=True)

    bridge = RLMBridge()
    bridge.run()
