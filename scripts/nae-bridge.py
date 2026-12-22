#!/usr/bin/env python3
"""
MIRA-NAE Bridge Script
======================
Bridges the Electron MIRA application with the Native Agent Engine Python package.

Protocol: Newline-delimited JSON (JSON-Lines) over stdin/stdout
  - Input:  One JSON object per line on stdin (from MIRA main process)
  - Output: One JSON object per line on stdout (to MIRA main process)
  - Debug:  stderr only — never stdout, never parsed by the manager

This script mirrors rlm-bridge.py in structure and protocol.
The NAE bridge is a strict superset of the RLM bridge protocol.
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
# Stdout / stderr helpers (same pattern as rlm-bridge.py)
# ──────────────────────────────────────────────────────────────────────────────

_stdout_lock = threading.Lock()


def send(msg: dict) -> None:
    """Write a JSON-Lines message to stdout (thread-safe)."""
    try:
        line = json.dumps(msg, ensure_ascii=False, default=str)
        with _stdout_lock:
            sys.stdout.write(line + "\n")
            sys.stdout.flush()
    except Exception as e:
        log_err(f"Failed to serialize message: {e}")


def log_err(msg: str, exc: Optional[BaseException] = None) -> None:
    """Write a debug / error message to stderr."""
    try:
        sys.stderr.write(f"[nae-bridge] {msg}\n")
        if exc:
            sys.stderr.write(traceback.format_exc() + "\n")
        sys.stderr.flush()
    except Exception:
        pass


# ──────────────────────────────────────────────────────────────────────────────
# NAE package import — path resolution mirrors rlm-bridge.py exactly
# ──────────────────────────────────────────────────────────────────────────────

NAE_AVAILABLE = False
IMPORT_ERROR: str = ""


def _prepend_path(p: str) -> None:
    if p and os.path.isdir(p) and p not in sys.path:
        sys.path.insert(0, p)
        log_err(f"sys.path prepended: {p}")


# (1) NAE_CONTEXT_PATH — set by NAEManager (resources/ in dev, resourcesPath in prod)
_ctx_path = os.environ.get("NAE_CONTEXT_PATH", "").strip()
if _ctx_path:
    _prepend_path(_ctx_path)

# (2) Script-adjacent: scripts/nae-bridge.py → parent contains nae_context/
_script_dir = os.path.dirname(os.path.abspath(__file__))
_resources_dir = os.path.dirname(_script_dir)
if os.path.isdir(os.path.join(_resources_dir, "nae_context")):
    _prepend_path(_resources_dir)
    log_err(f"Auto-detected adjacent nae_context at: {_resources_dir}")

log_err(f"sys.path = {sys.path[:4]}")

try:
    from nae_context import NativeAgentEngine, NAEConfig, NAEStatus  # type: ignore
    from nae_context.mcp_dispatcher import MCPDispatcher              # type: ignore
    NAE_AVAILABLE = True
    log_err("nae_context loaded successfully")
except ImportError as _e:
    IMPORT_ERROR = str(_e)
    log_err(f"Failed to import nae_context: {IMPORT_ERROR}")

# doc_generator is always importable (pure stdlib + optional reportlab/openpyxl/etc.)
try:
    from nae_context.doc_generator import generate_document, pptx_to_svgs  # type: ignore
    DOC_GEN_AVAILABLE = True
    log_err("doc_generator loaded successfully")
except ImportError as _dg_e:
    DOC_GEN_AVAILABLE = False
    log_err(f"doc_generator not available: {_dg_e}")


# ──────────────────────────────────────────────────────────────────────────────
# NAE Bridge
# ──────────────────────────────────────────────────────────────────────────────


class NAEBridge:
    """
    Main bridge class.

    Manages a pool of NAE sessions (one NativeAgentEngine per session_id),
    receives JSON-Lines from MIRA, and streams responses back.
    Mirrors RLMBridge in structure and session management.
    """

    BRIDGE_VERSION = "1.0.0"
    _MAX_SESSIONS: int = 20

    def __init__(self) -> None:
        # session_id → NativeAgentEngine
        self._sessions: dict[str, Any] = {}
        self._sessions_lock = threading.Lock()

        # Current NAE init config
        self._config: dict[str, Any] = {}
        self._initialized = False

        # Active query threads: query_id → Thread
        self._query_threads: dict[str, threading.Thread] = {}
        self._query_threads_lock = threading.Lock()

        # Cancel signals: query_id → Event
        self._cancel_events: dict[str, threading.Event] = {}
        self._cancel_lock = threading.Lock()

        # MCP dispatchers: session_id → MCPDispatcher
        self._mcp_dispatchers: dict[str, Any] = {}

        # MCP header secrets from mcp_init: server_id → {header: value}
        self._header_secrets: dict[str, dict] = {}

        # Pending implicit learning signals: session_id → list of signals.
        # Renderer/main can emit signals between queries; they are flushed into
        # the next engine.run() call for that session.
        self._pending_signals: dict[str, list[dict]] = {}
        self._pending_signals_lock = threading.Lock()

    # ── Session management ────────────────────────────────────────────────────

    def _build_nae_config(self) -> "NAEConfig":
        cfg = self._config
        return NAEConfig(
            provider=cfg.get("provider", "openai"),
            model_id=cfg.get("model_id", "gpt-4o"),
            base_url=cfg.get("base_url") or None,
            context_budget_ceiling=int(cfg.get("context_budget_ceiling", 120_000)),
            output_reserve=int(cfg.get("output_reserve", 8_000)),
            max_output_tokens=int(cfg.get("max_output_tokens", 8_000)),
            sub_agent_budget_ceiling=int(cfg.get("sub_agent_budget_ceiling", 40_000)),
            sub_agent_max_output=int(cfg.get("sub_agent_max_output", 4_000)),
            compaction_warn_threshold=float(cfg.get("compaction_warn_threshold", 0.75)),
            compaction_recovery_target=float(cfg.get("compaction_recovery_target", 0.55)),
            summarisation_turn_threshold=int(cfg.get("summarisation_turn_threshold", 30)),
            summarisation_window=int(cfg.get("summarisation_window", 20)),
            summarisation_keep_recent=int(cfg.get("summarisation_keep_recent", 10)),
            episodic_memory_max_episodes=int(cfg.get("episodic_memory_max_episodes", 50)),
            episodic_memory_inject_top_k=int(cfg.get("episodic_memory_inject_top_k", 10)),
            max_sub_agents=int(cfg.get("max_sub_agents", 4)),
            sub_agent_parallelism=int(cfg.get("sub_agent_parallelism", 2)),
            mcp_tool_timeout=int(cfg.get("mcp_tool_timeout", 10)),
            document_chunk_size=int(cfg.get("document_chunk_size", 2_000)),
            user_data_dir=str(cfg.get("user_data_dir", "")),
        )

    def _get_or_create_session(self, session_id: str) -> Any:
        if not NAE_AVAILABLE:
            raise RuntimeError(f"NAE library not available: {IMPORT_ERROR}")

        with self._sessions_lock:
            if session_id in self._sessions:
                return self._sessions[session_id]
            cfg_ref = self._config

        # Construct outside lock
        nae_cfg = self._build_nae_config()
        new_instance = NativeAgentEngine(nae_cfg, _session_id=session_id)

        instance_to_close: Any = None
        evicted: Any = None
        winner: Any = None

        with self._sessions_lock:
            if session_id in self._sessions:
                instance_to_close = new_instance
                winner = self._sessions[session_id]
            elif self._config is not cfg_ref:
                instance_to_close = new_instance
                winner = None
            else:
                if len(self._sessions) >= self._MAX_SESSIONS:
                    oldest_id = next(iter(self._sessions))
                    evicted = self._sessions.pop(oldest_id)
                    self._mcp_dispatchers.pop(oldest_id, None)
                self._sessions[session_id] = new_instance
                winner = new_instance
                log_err(f"Created new NAE session: {session_id}")

        # Cleanup outside lock
        for inst in [instance_to_close, evicted]:
            if inst is not None:
                try:
                    inst.close()
                except Exception:
                    pass

        if winner is None:
            raise RuntimeError(
                f"Bridge was re-initialized while creating session {session_id}. "
                "Please retry."
            )
        return winner

    def _get_or_create_mcp(self, session_id: str, nae_cfg: Any) -> Any:
        """Lazily create a MCPDispatcher for a session."""
        if not NAE_AVAILABLE:
            return None
        dispatcher = self._mcp_dispatchers.get(session_id)
        if dispatcher is None:
            dispatcher = MCPDispatcher(
                config=nae_cfg,
                session_id=session_id,
                header_secrets=self._header_secrets,
            )
            self._mcp_dispatchers[session_id] = dispatcher
        # Update header secrets on existing dispatchers
        dispatcher._header_secrets = self._header_secrets
        return dispatcher

    def _reset_session(self, session_id: str) -> None:
        with self._sessions_lock:
            engine = self._sessions.pop(session_id, None)
        if engine:
            try:
                engine.close()
            except Exception:
                pass
        dispatcher = self._mcp_dispatchers.pop(session_id, None)
        if dispatcher:
            try:
                dispatcher.shutdown()
            except Exception:
                pass
        with self._pending_signals_lock:
            self._pending_signals.pop(session_id, None)

    def _reset_all_sessions(self) -> None:
        with self._sessions_lock:
            sessions = dict(self._sessions)
            self._sessions.clear()
        for engine in sessions.values():
            try:
                engine.close()
            except Exception:
                pass
        for dispatcher in list(self._mcp_dispatchers.values()):
            try:
                dispatcher.shutdown()
            except Exception:
                pass
        self._mcp_dispatchers.clear()

    # ── Query processing ──────────────────────────────────────────────────────

    def _process_query(
        self,
        session_id: str,
        query_id: str,
        query: str,
        context: Optional[str],
        mcp_servers: Optional[list],
        skill_instructions: Optional[str],
        skill_model_overrides: Optional[dict],
        workflow_step: Optional[dict],
        workflow_prev_output: Optional[str],
        force_mode: Optional[str],
        document_paths: Optional[list],
        prior_messages: Optional[list],
        conversation_summary: Optional[dict],
        task_state: Optional[dict],
        implicit_signals: Optional[list],
        cancel_event: Optional[threading.Event],
    ) -> None:
        """Execute one NAE query and stream results to MIRA. Runs in daemon thread."""
        try:
            if cancel_event and cancel_event.is_set():
                return

            engine = self._get_or_create_session(session_id)
            nae_cfg = self._build_nae_config()

            # Attach MCP dispatcher
            if mcp_servers:
                dispatcher = self._get_or_create_mcp(session_id, nae_cfg)
                engine.set_mcp_dispatcher(dispatcher)

            # Resume previous task state if provided.
            initial_task_state = None
            if task_state:
                try:
                    from nae_context.nae_types import TaskState as _TaskState
                    initial_task_state = _TaskState.from_dict(task_state)
                    log_err(f"Resumed task state for {session_id}: {initial_task_state.task_id}")
                except Exception as _ts_err:
                    log_err(f"Failed to resume task state: {_ts_err}")

            # Emit initial thinking status
            send({
                "type": "status",
                "session_id": session_id,
                "query_id": query_id,
                "status": NAEStatus.THINKING.value,
            })

            t_start = time.perf_counter()

            # Collect any signals queued between queries and merge with signals
            # supplied inline by the main process for this query.
            with self._pending_signals_lock:
                queued = self._pending_signals.pop(session_id, []) or []
            effective_signals = list(queued)
            if implicit_signals:
                effective_signals.extend(implicit_signals)
            if effective_signals:
                log_err(f"Applying {len(effective_signals)} implicit signal(s) for {session_id}")

            # Snapshot token counters before the run so we can compute a per-turn delta.
            # The LLMClient accumulates across the whole session (engine is reused for
            # multi-turn conversations), so without this we'd report a growing cumulative
            # total instead of the tokens consumed by just this query.
            _usage_before = engine.get_usage() if hasattr(engine, "get_usage") else {}

            def on_turn(turn: Any) -> None:
                """Stream NAETurn events back to MIRA."""
                if turn.type == "chunk":
                    send({
                        "type": "chunk",
                        "session_id": session_id,
                        "query_id": query_id,
                        "text": turn.content,
                    })
                elif turn.type == "status":
                    payload: dict = {
                        "type": "status",
                        "session_id": session_id,
                        "query_id": query_id,
                        "status": turn.status.value if turn.status else "thinking",
                    }
                    if turn.token_budget:
                        payload["token_budget"] = turn.token_budget.as_dict()

                    # Handle mcp_tools_ready embedded in status
                    meta = turn.metadata or {}
                    if meta.get("event") == "mcp_tools_ready":
                        send({
                            "type": "mcp_tools_ready",
                            "session_id": session_id,
                            "query_id": query_id,
                            "tools": meta.get("tools", []),
                        })
                        return
                    # Forward conversation_summary to main process for persistence
                    if meta.get("event") == "conversation_summary":
                        send({
                            "type": "conversation_summary",
                            "session_id": session_id,
                            "query_id": query_id,
                            "rolling_summary": meta.get("rolling_summary", ""),
                            "recent_turns_json": meta.get("recent_turns_json", "[]"),
                        })
                        return
                    # Forward metadata so downstream events (e.g. synthesising) reach the renderer
                    if meta:
                        payload["metadata"] = meta
                    send(payload)

                elif turn.type == "tool_call":
                    payload = {
                        "type": "tool_call",
                        "session_id": session_id,
                        "query_id": query_id,
                        "tool_name": turn.metadata.get("tool_name", ""),
                        "tool_input": turn.metadata.get("tool_input", {}),
                    }
                    # Tag sub-agent tool calls so the UI can nest them correctly
                    if turn.metadata.get("agent_index") is not None:
                        payload["agent_index"] = turn.metadata["agent_index"]
                        payload["task_id"] = turn.metadata.get("task_id", "")
                    send(payload)
                elif turn.type == "tool_result":
                    payload = {
                        "type": "tool_result",
                        "session_id": session_id,
                        "query_id": query_id,
                        "tool_name": turn.metadata.get("tool_name", ""),
                        "result": turn.content,
                    }
                    if turn.metadata.get("agent_index") is not None:
                        payload["agent_index"] = turn.metadata["agent_index"]
                        payload["task_id"] = turn.metadata.get("task_id", "")
                    send(payload)
                    # ── Plot passthrough ──────────────────────────────────────
                    # Emit one `plot` message per captured figure so the renderer
                    # can display them inline in the chat bubble.
                    for plot_data in (turn.metadata.get("plots") or []):
                        # Detect format: Plotly JSON starts with '{', PNG is base64
                        fmt = "plotly_json" if isinstance(plot_data, str) and plot_data.lstrip().startswith("{") else "png_base64"
                        send({
                            "type": "plot",
                            "session_id": session_id,
                            "query_id": query_id,
                            "format": fmt,
                            "data": plot_data,
                        })
                    # ── File passthrough ──────────────────────────────────────
                    # Emit one `file_ready` message per generated document so
                    # NAEManager can register it in the fileRegistry and the
                    # renderer can display inline previews.
                    for file_info in (turn.metadata.get("files") or []):
                        send({
                            "type": "file_ready",
                            "session_id": session_id,
                            "query_id": query_id,
                            "file_type": file_info.get("file_type", ""),
                            "filename": file_info.get("filename", ""),
                            "abs_path": file_info.get("abs_path", ""),
                            "size_bytes": file_info.get("size_bytes", 0),
                        })
                elif turn.type == "sub_agent":
                    send({
                        "type": "sub_agent",
                        "session_id": session_id,
                        "query_id": query_id,
                        "agent_index": turn.metadata.get("agent_index", 0),
                        "agent_total": turn.metadata.get("agent_total", 1),
                        "sub_status": turn.metadata.get("sub_status", "running"),
                        "task_id": turn.metadata.get("task_id", ""),
                        "task_description": turn.metadata.get("task_description", ""),
                        "task_output": turn.metadata.get("task_output", ""),
                    })
                elif turn.type == "agent_plan":
                    send({
                        "type": "agent_plan",
                        "session_id": session_id,
                        "query_id": query_id,
                        "task_state": turn.metadata.get("task_state", {}),
                    })
                elif turn.type == "agent_state":
                    send({
                        "type": "agent_state",
                        "session_id": session_id,
                        "query_id": query_id,
                        "state": turn.content,
                        "status": turn.status.value if turn.status else "thinking",
                        "metadata": turn.metadata or {},
                    })

            # ── Run the engine ────────────────────────────────────────────────
            final_response: Any = None
            for event in engine.run(
                query=query,
                context=context,
                mcp_servers=mcp_servers,
                document_paths=document_paths,
                cancel_event=cancel_event,
                skill_instructions=skill_instructions,
                skill_model_overrides=skill_model_overrides,
                workflow_step=workflow_step,
                workflow_prev_output=workflow_prev_output,
                force_mode=force_mode,
                prior_messages=prior_messages,
                conversation_summary=conversation_summary,
                initial_task_state=initial_task_state,
                on_turn=on_turn,
                implicit_signals=effective_signals or None,
            ):
                if hasattr(event, "answer"):
                    # NAEResponse — final
                    final_response = event
                # NAETurn events are already streamed via on_turn callback

            if cancel_event and cancel_event.is_set():
                send({
                    "type": "error",
                    "session_id": session_id,
                    "query_id": query_id,
                    "message": "Query cancelled by user",
                    "code": "CANCELLED",
                })
                return

            elapsed = time.perf_counter() - t_start
            answer = final_response.answer if final_response else ""
            budget = final_response.token_budget if final_response else None
            sub_agents_used = getattr(final_response, "sub_agents_used", 0)

            # ── Post-process: strip invalid citations ─────────────────────────
            # If the LLM hallucinated chunk numbers that don't exist in the
            # registry, remove them from the response to prevent broken UI badges.
            if answer and context:
                import re as _re_pp
                _chunk_hdr_pattern = _re_pp.compile(r'\u00abCHUNK (\d+)\u00bb')
                valid_chunks = set(int(m.group(1)) for m in _chunk_hdr_pattern.finditer(context))
                if not valid_chunks:
                    # Fallback: parse [filename:N] headers
                    _old_hdr = _re_pp.compile(r'\[([^\]]+?):(\d+)\]\n')
                    valid_chunks = set(int(m.group(2)) for m in _old_hdr.finditer(context))
                if valid_chunks:
                    max_valid = max(valid_chunks)
                    def _fix_citation(m):
                        nums = [int(n.strip()) for n in m.group(2).split(',')]
                        valid_nums = [n for n in nums if n <= max_valid]
                        if not valid_nums:
                            return ""  # Remove entirely if all are invalid
                        if valid_nums == nums:
                            return m.group(0)  # All valid, keep as-is
                        return f"[{m.group(1)}:{','.join(str(n) for n in valid_nums)}]"
                    _cit_pattern = _re_pp.compile(r'\[([^\]\n]+?):(\d+(?:\s*,\s*\d+)*)\]')
                    answer = _cit_pattern.sub(_fix_citation, answer)

            # Compute per-turn token delta (current totals minus pre-query snapshot).
            # This ensures multi-turn conversations show per-message token cost, not
            # a growing session cumulative total.
            _usage_after = engine.get_usage() if hasattr(engine, "get_usage") else {}
            _turn_input = _usage_after.get("input_tokens", 0) - _usage_before.get("input_tokens", 0)
            _turn_output = _usage_after.get("output_tokens", 0) - _usage_before.get("output_tokens", 0)

            # Send final (same shape as rlm-bridge.py final — EvalCapture works unchanged)
            send({
                "type": "final",
                "session_id": session_id,
                "query_id": query_id,
                "content": answer,
                "usage": {
                    "nae": {
                        "input_tokens": max(0, _turn_input),
                        "output_tokens": max(0, _turn_output),
                        "calls": final_response.iteration_count if final_response else 1,
                    }
                },
                "execution_time": round(elapsed, 3),
                "iterations": final_response.iteration_count if final_response else 1,
                "model": self._config.get("model_id", ""),
                "token_budget": budget.as_dict() if budget else None,
                "sub_agents_used": sub_agents_used,
                "task_state": getattr(final_response, "metadata", {}).get("task_state"),
            })

            # ── Post-generation claim verification ───────────────────────────
            # If the response contains citations ([filename:N]), verify them
            # against the document context and send a verification report.
            try:
                from rlm_context.claim_verifier import verify_response, extract_citations
                citations = extract_citations(answer)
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
                        report = verify_response(answer, chunk_registry)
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

            # Workflow step complete notification (same shape as rlm-bridge.py)
            if workflow_step:
                send({
                    "type": "workflow_step_complete",
                    "session_id": session_id,
                    "query_id": query_id,
                    "step_id": workflow_step.get("id"),
                    "step_order": workflow_step.get("stepOrder"),
                    "output": answer,
                    "output_format": workflow_step.get("outputFormat", "text"),
                })

        except Exception as exc:
            log_err(f"Query processing failed [{query_id}]: {exc}", exc)
            send({
                "type": "error",
                "session_id": session_id,
                "query_id": query_id,
                "message": str(exc),
                "code": type(exc).__name__,
            })
        finally:
            with self._query_threads_lock:
                self._query_threads.pop(query_id, None)
            with self._cancel_lock:
                self._cancel_events.pop(query_id, None)

    # ── Message handlers ──────────────────────────────────────────────────────

    def _handle_ping(self, _msg: dict) -> None:
        send({"type": "pong"})

    def _handle_init(self, msg: dict) -> None:
        if not NAE_AVAILABLE:
            send({
                "type": "error",
                "message": f"NAE library not available: {IMPORT_ERROR}",
                "code": "IMPORT_ERROR",
            })
            return

        # Apply API provider credentials into os.environ (same pattern as rlm-bridge)
        provider = msg.get("provider", "openai").lower()
        if provider == "openai":
            key = msg.get("openai_api_key")
            if key:
                os.environ["OPENAI_API_KEY"] = str(key)
        elif provider == "anthropic":
            key = msg.get("anthropic_api_key")
            if key:
                os.environ["ANTHROPIC_API_KEY"] = str(key)
        elif provider in ("bedrock", "aws"):
            for env, field in [
                ("AWS_ACCESS_KEY_ID", "aws_access_key_id"),
                ("AWS_SECRET_ACCESS_KEY", "aws_secret_access_key"),
                ("AWS_SESSION_TOKEN", "aws_session_token"),
                ("AWS_DEFAULT_REGION", "aws_region"),
            ]:
                val = msg.get(field)
                if val:
                    os.environ[env] = str(val)

        log_err(f"NAE init: provider={provider} model={msg.get('model_id')}")
        self._config = msg
        self._initialized = True
        self._reset_all_sessions()
        send({"type": "ready", "version": self.BRIDGE_VERSION})

    def _handle_query(self, msg: dict) -> None:
        session_id: str = msg.get("session_id", "default")
        query_id: str = msg.get("query_id", session_id)
        query: str = msg.get("query", "")
        context: Optional[str] = msg.get("context") or None
        mcp_servers: Optional[list] = msg.get("mcp_servers") or None
        skill_instructions: Optional[str] = msg.get("skill_instructions") or None
        skill_model_overrides: Optional[dict] = msg.get("skill_model_overrides") or None
        workflow_step: Optional[dict] = msg.get("workflow_step") or None
        workflow_prev_output: Optional[str] = msg.get("workflow_prev_output") or None
        force_mode: Optional[str] = msg.get("force_mode") or None
        document_paths: Optional[list] = msg.get("document_paths") or None
        prior_messages: Optional[list] = msg.get("prior_messages") or None
        conversation_summary: Optional[dict] = msg.get("conversation_summary") or None
        task_state: Optional[dict] = msg.get("task_state") or None
        implicit_signals: Optional[list] = msg.get("implicit_signals") or None

        if not self._initialized:
            send({
                "type": "error",
                "session_id": session_id,
                "query_id": query_id,
                "message": "Bridge not initialized. Send 'init' message first.",
                "code": "NOT_INITIALIZED",
            })
            return

        if not query.strip():
            send({
                "type": "error",
                "session_id": session_id,
                "query_id": query_id,
                "message": "Empty query",
                "code": "EMPTY_QUERY",
            })
            return

        cancel_event = threading.Event()
        with self._cancel_lock:
            self._cancel_events[query_id] = cancel_event

        thread = threading.Thread(
            target=self._process_query,
            args=(
                session_id, query_id, query, context, mcp_servers,
                skill_instructions, skill_model_overrides, workflow_step,
                workflow_prev_output, force_mode, document_paths, prior_messages,
                conversation_summary, task_state, implicit_signals,
                cancel_event,
            ),
            daemon=True,
            name=f"nae-query-{query_id[:8]}",
        )
        with self._query_threads_lock:
            self._query_threads[query_id] = thread
        thread.start()

    def _handle_cancel(self, msg: dict) -> None:
        query_id: str = msg.get("query_id", "")
        with self._cancel_lock:
            event = self._cancel_events.get(query_id)
        if event:
            event.set()
            log_err(f"Cancel signal sent for query {query_id}")
        else:
            log_err(f"Cancel: query {query_id} not found (may have finished)")

    def _handle_reset_session(self, msg: dict) -> None:
        session_id: str = msg.get("session_id", "default")
        self._reset_session(session_id)
        send({"type": "session_reset", "session_id": session_id})

    def _handle_mcp_init(self, msg: dict) -> None:
        raw: dict = msg.get("header_secrets") or {}
        self._header_secrets = {k: dict(v) for k, v in raw.items()}
        log_err(
            f"mcp_init: {len(self._header_secrets)} server(s) "
            f"({list(self._header_secrets.keys())})"
        )
        send({"type": "mcp_init_ack"})

    def _handle_signal(self, msg: dict) -> None:
        session_id: str = msg.get("session_id", "default")
        signals: list = msg.get("signals") or []
        if not signals:
            return
        with self._pending_signals_lock:
            queue = self._pending_signals.setdefault(session_id, [])
            queue.extend(signals)
        log_err(f"Queued {len(signals)} implicit signal(s) for session {session_id}")

    def _handle_shutdown(self, _msg: dict) -> None:
        log_err("Shutdown requested")
        self._reset_all_sessions()
        send({"type": "shutdown_ack"})
        sys.exit(0)

    def _handle_generate_document(self, msg: dict) -> None:
        """
        Generate a PDF/XLSX/DOCX/PPTX file and emit a `file_ready` message.

        Expected message fields:
          session_id  (str)
          query_id    (str)
          spec        (dict)  — passed directly to generate_document()
          output_dir  (str)   — session-scoped output directory set by main process

        On success emits:
          { type: "file_ready", session_id, query_id,
            file_type, filename, abs_path, size_bytes }

        On failure emits:
          { type: "error", session_id, query_id, message, code: "DOC_GEN_ERROR" }
        """
        session_id: str = msg.get("session_id", "default")
        query_id: str   = msg.get("query_id", session_id)

        if not DOC_GEN_AVAILABLE:
            send({
                "type": "error",
                "session_id": session_id,
                "query_id": query_id,
                "message": "doc_generator module not available",
                "code": "DOC_GEN_ERROR",
            })
            return

        spec: dict = msg.get("spec") or {}
        output_dir: str = msg.get("output_dir", "")

        if not output_dir:
            send({
                "type": "error",
                "session_id": session_id,
                "query_id": query_id,
                "message": "output_dir is required for generate_document",
                "code": "DOC_GEN_ERROR",
            })
            return

        result = generate_document(spec, output_dir)

        if "error" in result:
            log_err(f"doc_generator error: {result['error']}")
            send({
                "type": "error",
                "session_id": session_id,
                "query_id": query_id,
                "message": result["error"],
                "code": "DOC_GEN_ERROR",
            })
            return

        send({
            "type": "file_ready",
            "session_id": session_id,
            "query_id": query_id,
            "file_type": spec.get("file_type", ""),
            "filename": spec.get("filename", ""),
            "abs_path": result["abs_path"],
            "size_bytes": result["size_bytes"],
        })

    def _handle_pptx_slides(self, msg: dict) -> None:
        """
        Convert a PPTX file to SVG slides.

        Expected fields:
          session_id  (str)
          query_id    (str)
          abs_path    (str)  — absolute path set by main process after fileId resolution

        Emits:
          { type: "pptx_slides_ready", session_id, query_id,
            slides: [ { index: int, svg: "<base64 SVG>" }, ... ] }
        """
        session_id: str  = msg.get("session_id", "default")
        query_id: str    = msg.get("query_id", session_id)
        abs_path: str    = msg.get("abs_path", "")

        if not DOC_GEN_AVAILABLE:
            send({
                "type": "error",
                "session_id": session_id,
                "query_id": query_id,
                "message": "doc_generator module not available",
                "code": "PPTX_RENDER_ERROR",
            })
            return

        if not abs_path or not os.path.isfile(abs_path):
            send({
                "type": "error",
                "session_id": session_id,
                "query_id": query_id,
                "message": f"PPTX file not found: {abs_path}",
                "code": "PPTX_RENDER_ERROR",
            })
            return

        result = pptx_to_svgs(abs_path)

        if "error" in result:
            log_err(f"pptx_to_svgs error: {result['error']}")
            send({
                "type": "error",
                "session_id": session_id,
                "query_id": query_id,
                "message": result["error"],
                "code": "PPTX_RENDER_ERROR",
            })
            return

        send({
            "type": "pptx_slides_ready",
            "session_id": session_id,
            "query_id": query_id,
            "slides": result["slides"],
        })

    def _dispatch(self, msg: dict) -> None:
        msg_type = msg.get("type", "")
        handlers = {
            "ping":              self._handle_ping,
            "init":              self._handle_init,
            "mcp_init":          self._handle_mcp_init,
            "query":             self._handle_query,
            "signal":            self._handle_signal,
            "cancel":            self._handle_cancel,
            "reset_session":     self._handle_reset_session,
            "shutdown":          self._handle_shutdown,
            "generate_document": self._handle_generate_document,
            "pptx_slides":       self._handle_pptx_slides,
        }
        handler = handlers.get(msg_type)
        if handler:
            handler(msg)
        else:
            send({
                "type": "error",
                "message": f"Unknown message type: '{msg_type}'",
                "code": "UNKNOWN_MESSAGE_TYPE",
            })

    # ── Main loop ─────────────────────────────────────────────────────────────

    def run(self) -> None:
        """Read JSON-Lines from stdin; dispatch each message."""
        send({"type": "bridge_started", "nae_available": NAE_AVAILABLE})
        if not NAE_AVAILABLE:
            send({
                "type": "bridge_started",
                "nae_available": False,
                "import_error": IMPORT_ERROR,
            })

        log_err(
            f"NAE Bridge started. Available: {NAE_AVAILABLE}. "
            f"Python {sys.version.split()[0]}. PID {os.getpid()}"
        )

        for raw_line in sys.stdin:
            raw_line = raw_line.strip()
            if not raw_line:
                continue
            try:
                msg = json.loads(raw_line)
            except json.JSONDecodeError as exc:
                log_err(f"JSON parse error on stdin: {exc}")
                send({
                    "type": "error",
                    "message": f"Invalid JSON: {exc}",
                    "code": "JSON_PARSE_ERROR",
                })
                continue
            try:
                self._dispatch(msg)
            except Exception as exc:
                log_err(f"Dispatch error: {exc}", exc)
                send({
                    "type": "error",
                    "message": str(exc),
                    "code": "INTERNAL_ERROR",
                })


# ──────────────────────────────────────────────────────────────────────────────
# Entry point
# ──────────────────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    # Unbuffered stdout — essential for JSON-Lines streaming
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(line_buffering=True)  # type: ignore[attr-defined]
    elif hasattr(sys.stdout, "buffer"):
        import io
        sys.stdout = io.TextIOWrapper(sys.stdout.buffer, line_buffering=True)

    bridge = NAEBridge()
    bridge.run()
