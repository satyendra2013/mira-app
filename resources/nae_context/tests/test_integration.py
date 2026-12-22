"""Integration tests for the Native Agent Engine — Phase 8.

These tests exercise end-to-end behaviour without a real LLM by injecting a
fake LLMClient. Run from the mira-app directory:
    python -m pytest resources/nae_context/tests/test_integration.py
"""
from __future__ import annotations

import json
import os
import tempfile
import threading
import time
from typing import Any, Dict, Iterator, List, Optional
from unittest.mock import MagicMock

import pytest

from ..nae import NativeAgentEngine
from ..nae_types import NAEConfig, NAEResponse, NAETurn, TaskState, TokenBudget, ToolCall


class FakeLLM:
    """Deterministic LLM that returns scripted text / tool-call responses."""

    def __init__(self) -> None:
        self._responses: List[Any] = []
        self.calls: List[Dict[str, Any]] = []
        self._index = 0

    def queue(self, response: Any) -> None:
        self._responses.append(response)

    def _next(self) -> Any:
        if self._index >= len(self._responses):
            return "Fallback response."
        resp = self._responses[self._index]
        self._index += 1
        return resp

    def stream(
        self,
        messages: List[Dict[str, Any]],
        system: str,
        max_tokens: int = 1024,
        temperature: float = 0.7,
        tools: Optional[List[Dict[str, Any]]] = None,
    ) -> Iterator[Any]:
        self.calls.append({"method": "stream", "messages": messages, "system": system, "tools": tools})
        resp = self._next()
        if isinstance(resp, list):
            # Tool call list emitted at end of stream
            tool_calls: List[Any] = []
            for item in resp:
                if isinstance(item, dict):
                    tool_calls.append(
                        ToolCall(
                            tool_name=str(item.get("tool_name", "")),
                            tool_input=dict(item.get("tool_input", {})),
                            call_id=str(item.get("call_id", "")),
                        )
                    )
                else:
                    tool_calls.append(item)
            yield tool_calls
            return
        if isinstance(resp, str):
            yield resp
            return
        raise ValueError(f"Unsupported fake response type: {type(resp)}")

    def complete_structured(self, messages: List[Dict[str, Any]], **kwargs: Any) -> str:
        self.calls.append({"method": "complete_structured", "messages": messages})
        resp = self._next()
        return resp if isinstance(resp, str) else json.dumps(resp)

    def complete(self, messages: List[Dict[str, Any]], **kwargs: Any) -> str:
        self.calls.append({"method": "complete", "messages": messages})
        resp = self._next()
        return resp if isinstance(resp, str) else json.dumps(resp)

    def get_usage(self) -> Dict[str, int]:
        return {"input_tokens": 0, "output_tokens": 0}


def _engine(tmpdir: str) -> NativeAgentEngine:
    cfg = NAEConfig(
        user_data_dir=tmpdir,
        context_budget_ceiling=200_000,
        output_reserve=8_000,
        max_output_tokens=8_000,
        sub_agent_budget_ceiling=40_000,
        sub_agent_max_output=4_000,
        compaction_warn_threshold=0.75,
        compaction_recovery_target=0.55,
        summarisation_turn_threshold=30,
        summarisation_window=20,
        summarisation_keep_recent=10,
        episodic_memory_max_episodes=50,
        episodic_memory_inject_top_k=10,
        mcp_tool_timeout=10,
    )
    engine = NativeAgentEngine(cfg)
    fake_llm = FakeLLM()
    engine._llm = fake_llm  # type: ignore[assignment]
    engine._planner._llm = fake_llm  # type: ignore[assignment]
    engine._orchestrator._llm = fake_llm  # type: ignore[assignment]
    engine._complexity_assessor._llm = fake_llm  # type: ignore[assignment]
    # Disable components that would otherwise call the real LLM and consume the
    # scripted response queue.
    engine._ctx.set_summariser(None)
    engine._memory.extract = lambda _turn_content: None  # type: ignore[method-assign]
    return engine


def _final(events: List[Any]) -> Optional[NAEResponse]:
    return events[-1] if events and isinstance(events[-1], NAEResponse) else None


class TestLongConversation:
    def test_200k_conversation_does_not_overflow(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            engine = _engine(tmp)
            fake = engine._llm  # type: ignore[attr-defined]
            fake.queue("Plan: [{\"id\": \"s1\", \"goal\": \"answer\", \"status\": \"pending\"}]")
            fake.queue("Final answer.")
            fake.queue("[]")

            # Build a large prior history ~200k tokens
            prior: List[Dict[str, str]] = []
            for i in range(600):
                prior.append({"role": "user", "content": f"Message {i}: " + "word " * 60})
                prior.append({"role": "assistant", "content": f"Answer {i}: " + "word " * 60})

            events = list(engine.run(query="Summarize everything", prior_messages=prior))
            response = _final(events)
            assert response is not None
            budget = response.token_budget
            assert budget.used <= budget.ceiling


class TestMultiToolTask:
    def test_multiple_tool_calls_persist_state(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            engine = _engine(tmp)
            fake = engine._llm  # type: ignore[attr-defined]
            plan = [
                {"id": "s1", "goal": "load data", "status": "pending"},
                {"id": "s2", "goal": "analyze", "status": "pending", "dependencies": ["s1"]},
            ]
            fake.queue(json.dumps({"steps": plan}))
            # First LLM call: ask for code_interpreter
            fake.queue([
                {
                    "tool_name": "code_interpreter",
                    "call_id": "c1",
                    "tool_input": {"code": "print('loaded')"},
                }
            ])
            # Second LLM call: analyze
            fake.queue([
                {
                    "tool_name": "code_interpreter",
                    "call_id": "c2",
                    "tool_input": {"code": "print('analyzed')"},
                }
            ])
            # Final answer
            fake.queue("Analysis complete.")

            events = list(engine.run(query="Analyze sales.xlsx"))
            response = _final(events)
            assert response is not None
            assert "Analysis complete" in response.answer

            task_state = engine.get_last_task_state()
            assert task_state is not None
            assert task_state.status in ("completed", "executing")


class TestBedrockRetry:
    def test_read_timeout_retries_then_succeeds(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            engine = _engine(tmp)
            fake = engine._llm  # type: ignore[attr-defined]
            plan = [{"id": "s1", "goal": "answer", "status": "pending"}]
            fake.queue(json.dumps({"steps": plan}))
            # First stream raises a timeout-like error, second succeeds
            fake.queue(_TimeoutError("Read timed out"))
            fake.queue("Final answer after retry.")

            from ..llm_client import LLMError

            events: List[Any] = []
            # Patch stream to raise on the queued exception, then continue normally
            original_stream = fake.stream
            def streaming_with_errors(*args, **kwargs):
                resp = fake._next()
                if isinstance(resp, Exception):
                    raise LLMError(str(resp))
                if isinstance(resp, list):
                    for item in resp:
                        yield item
                    return
                yield resp

            fake.stream = streaming_with_errors  # type: ignore[method-assign]
            events = list(engine.run(query="What is 2+2?"))
            response = _final(events)
            assert response is not None
            assert "after retry" in response.answer


class TestSessionResume:
    def test_task_state_survives_close_reopen(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            engine1 = _engine(tmp)
            fake1 = engine1._llm  # type: ignore[attr-defined]
            plan = [
                {"id": "s1", "goal": "load data", "status": "pending"},
                {"id": "s2", "goal": "summarize", "status": "pending"},
            ]
            fake1.queue(json.dumps({"steps": plan}))
            fake1.queue("Step complete.")
            list(engine1.run(query="Analyze file"))
            saved_state = engine1.get_last_task_state()
            assert saved_state is not None

            # Simulate process restart by creating a fresh engine with same session
            engine2 = _engine(tmp)
            fake2 = engine2._llm  # type: ignore[attr-defined]
            fake2.queue("Resumed answer.")
            fake2.queue("[]")
            events = list(engine2.run(query="Continue", initial_task_state=saved_state))
            response = _final(events)
            assert response is not None
            assert response.answer == "Resumed answer."


class _TimeoutError(Exception):
    pass
