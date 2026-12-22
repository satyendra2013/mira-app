"""Tests for Phase 10 self-improvement wiring in nae.py."""
from __future__ import annotations

import json
import tempfile
from typing import Any, Dict, List
from unittest.mock import MagicMock

import pytest

from ..nae import NativeAgentEngine
from ..nae_types import NAEConfig


class FakeLLM:
    def __init__(self) -> None:
        self._responses: List[Any] = []
        self._index = 0
        self.calls: List[Dict[str, Any]] = []

    def queue(self, response: Any) -> None:
        self._responses.append(response)

    def _next(self) -> Any:
        if self._index >= len(self._responses):
            return "Fallback."
        resp = self._responses[self._index]
        self._index += 1
        return resp

    def stream(self, **kwargs: Any):
        self.calls.append({"method": "stream", **kwargs})
        yield self._next()

    def complete(self, **kwargs: Any) -> str:
        self.calls.append({"method": "complete", **kwargs})
        resp = self._next()
        return resp if isinstance(resp, str) else json.dumps(resp)

    def complete_structured(self, **kwargs: Any) -> str:
        self.calls.append({"method": "complete_structured", **kwargs})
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
    engine._ctx.set_summariser(None)
    engine._memory.extract = lambda _turn_content: None  # type: ignore[method-assign]
    return engine


class TestImplicitSignals:
    def test_user_correction_creates_lesson(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            engine = _engine(tmp)
            engine._apply_implicit_signals(
                "What is 2+2?",
                [{"type": "user_correction", "text": "Use bullets."}],
            )
            # Retrieval is keyword-based; the situation was the query itself.
            lessons = engine._reflection_memory.retrieve_lessons("what is 2+2")
            assert len(lessons) == 1
            assert lessons[0].outcome == "user_correction"

    def test_artifact_download_updates_preference(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            engine = _engine(tmp)
            # Provide enough repeated signals to exceed the 0.7 confidence threshold.
            for _ in range(5):
                engine._apply_implicit_signals(
                    "Generate report",
                    [{"type": "artifact_downloaded", "file_type": "pptx"}],
                )
            pref = engine._user_memory.get_preference("default_export_format")
            assert pref is not None
            assert pref.value == "pptx"

    def test_name_correction_updates_preference(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            engine = _engine(tmp)
            engine._apply_implicit_signals(
                "What is my name?",
                [{"type": "user_correction", "text": "My name is Steve and not Dell"}],
            )
            pref = engine._user_memory.get_preference("user_fact:name")
            assert pref is not None
            assert pref.value == "Steve"

    def test_generic_directive_updates_preference(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            engine = _engine(tmp)
            engine._apply_implicit_signals(
                "Summarize this",
                [{"type": "user_correction", "text": "Always use a formal tone"}],
            )
            pref = engine._user_memory.get_preference("communication_tone")
            assert pref is not None
            assert "formal" in pref.value


class TestProjectConventions:
    def test_conventions_injected_into_system_prompt(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            from pathlib import Path

            Path(tmp, "CLAUDE.md").write_text("## Style\nAlways export to PDF.\n")
            engine = _engine(tmp)
            fake = engine._llm  # type: ignore[attr-defined]
            fake.queue('{"steps": [{"id": "s1", "goal": "answer", "status": "pending"}]}')
            fake.queue("Answer.")
            list(engine.run(query="Hi"))
            # The convention should be loaded and cached.
            assert "Always export to PDF" in engine._project_conventions


class TestUserPreferencesInPrompt:
    def test_preference_appears_in_system_prompt(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            engine = _engine(tmp)
            engine.update_preference("summary_style", "bullets", 1.0)
            fake = engine._llm  # type: ignore[attr-defined]
            fake.queue('{"steps": [{"id": "s1", "goal": "answer", "status": "pending"}]}')
            fake.queue("Answer.")
            list(engine.run(query="Hi"))
            system = engine._ctx._system_prompt
            assert "[MEMORY]" in system
            assert "summary_style: bullets" in system


class TestLearnedWorkflows:
    def test_workflow_recorded_and_formatted(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            engine = _engine(tmp)
            engine.record_workflow("generate report", ["email it"])
            block = engine._user_memory.format_workflows("generate a report")
            assert "email it" in block
