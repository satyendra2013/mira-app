"""
Unit tests for context_manager.py (hierarchical memory refactor).

Run from the mira-app directory:
    python -m pytest resources/nae_context/tests/test_context_manager.py
"""
from __future__ import annotations

from collections import deque
from typing import List
from unittest.mock import MagicMock

import pytest

from ..context_manager import ContextManager
from ..nae_types import NAEConfig, TaskState, Turn


def _config(
    ceiling: int = 10_000,
    output_reserve: int = 2_000,
    warn_threshold: float = 0.75,
    turn_threshold: int = 6,
    window: int = 4,
    keep_recent: int = 2,
) -> NAEConfig:
    return NAEConfig(
        context_budget_ceiling=ceiling,
        output_reserve=output_reserve,
        compaction_warn_threshold=warn_threshold,
        summarisation_turn_threshold=turn_threshold,
        summarisation_window=window,
        summarisation_keep_recent=keep_recent,
    )


class TestHistoryManagement:
    def test_append_updates_recent_turns(self) -> None:
        ctx = ContextManager(_config())
        ctx.set_system_prompt("base")
        ctx.append("user", "hello")
        assert len(ctx._recent_turns) == 1
        assert ctx._recent_turns[0].role == "user"

    def test_clear_resets_all_layers(self) -> None:
        ctx = ContextManager(_config())
        ctx.set_system_prompt("base")
        ctx.append("user", "hello")
        ctx._rolling_summary = "old stuff"
        ctx.clear()
        assert len(ctx._recent_turns) == 0
        assert ctx._rolling_summary == ""
        assert len(ctx._archive) == 0


class TestSnapshotAssembly:
    def test_basic_snapshot(self) -> None:
        ctx = ContextManager(_config())
        ctx.set_system_prompt("You are MIRA.")
        ctx.append("user", "hi")
        system, messages = ctx.snapshot()
        assert "You are MIRA." in system
        assert len(messages) == 1
        assert messages[0]["role"] == "user"

    def test_system_turns_folded_into_prompt(self) -> None:
        ctx = ContextManager(_config())
        ctx.set_system_prompt("base")
        ctx.append("system", "[SUMMARY] old[/SUMMARY]")
        ctx.append("user", "hi")
        system, messages = ctx.snapshot()
        assert "[SUMMARY] old[/SUMMARY]" in system
        assert all(m["role"] != "system" for m in messages)

    def test_memory_block_in_system(self) -> None:
        ctx = ContextManager(_config())
        ctx.set_system_prompt("base")
        ctx.append("user", "hi")
        system, messages = ctx.snapshot(memory_context="fact: 2+2=4")
        assert "[MEMORY]" in system
        assert "fact: 2+2=4" in system

    def test_doc_context_is_freshest(self) -> None:
        ctx = ContextManager(_config())
        ctx.set_system_prompt("base")
        ctx.append("user", "hi")
        system, messages = ctx.snapshot(doc_context="doc content")
        # Documents should appear after base prompt.
        assert system.index("base") < system.index("[ATTACHED DOCUMENTS]")
        assert "doc content" in system

    def test_task_state_in_system(self) -> None:
        ctx = ContextManager(_config())
        ctx.set_system_prompt("base")
        ctx.append("user", "hi")
        task = TaskState(task_id="t1", original_goal="make report", status="executing")
        system, _ = ctx.snapshot(task_state=task)
        assert "[ACTIVE TASK]" in system
        assert "make report" in system

    def test_rolling_summary_in_system(self) -> None:
        ctx = ContextManager(_config())
        ctx.set_system_prompt("base")
        ctx._rolling_summary = "previous conversation summary"
        ctx.append("user", "hi")
        system, _ = ctx.snapshot()
        assert "[CONVERSATION SUMMARY]" in system
        assert "previous conversation summary" in system

    def test_message_order_chronological(self) -> None:
        ctx = ContextManager(_config())
        ctx.set_system_prompt("base")
        ctx.append("user", "first")
        ctx.append("assistant", "second")
        ctx.append("user", "third")
        _, messages = ctx.snapshot()
        assert [m["role"] for m in messages] == ["user", "assistant", "user"]


class TestSummarisation:
    def test_turn_threshold_triggers_summarisation(self) -> None:
        config = _config(turn_threshold=6, window=4, keep_recent=2)
        ctx = ContextManager(config)
        ctx.set_system_prompt("base")

        summariser = MagicMock()
        summariser.summarise.return_value = "summary of old turns"
        ctx.set_summariser(summariser)

        # Use longer messages so the summary easily passes the 40% quality gate.
        for i in range(6):
            ctx.append("user", f"This is message number {i} with enough content to be summarised. ")

        report = ctx.check_and_compact()

        # Threshold = window + keep_recent = 6. After check_and_compact,
        # summarisation should fire and keep only the 2 most recent.
        assert report is not None
        assert report.strategy == "summarisation"
        assert len(ctx._recent_turns) == 2
        assert ctx._rolling_summary == "summary of old turns"
        assert summariser.summarise.call_count == 1

    def test_summarisation_quality_gate_falls_back_to_sliding(self) -> None:
        config = _config(turn_threshold=6, window=4, keep_recent=2)
        ctx = ContextManager(config)
        ctx.set_system_prompt("base")

        summariser = MagicMock()
        # Return a huge summary to fail the 40% quality gate.
        summariser.summarise.return_value = "x" * 5000
        ctx.set_summariser(summariser)

        for i in range(6):
            ctx.append("user", f"This is message number {i} with enough content to be summarised. ")

        ctx.check_and_compact()

        assert len(ctx._recent_turns) == 2
        assert ctx._rolling_summary == ""

    def test_check_and_compact_calls_summarisation(self) -> None:
        config = _config(turn_threshold=6, window=4, keep_recent=2)
        ctx = ContextManager(config)
        ctx.set_system_prompt("base")

        summariser = MagicMock()
        summariser.summarise.return_value = "rolled"
        ctx.set_summariser(summariser)

        # Append exactly the threshold so summarisation fires in check_and_compact.
        for i in range(6):
            ctx.append("user", f"This is message number {i} with enough content to be summarised. ")

        report = ctx.check_and_compact()
        assert report is not None
        assert report.strategy == "summarisation"


class TestCompaction:
    def test_budget_compaction_evicts_oldest(self) -> None:
        # Small ceiling forces compaction quickly.
        config = _config(ceiling=500, output_reserve=50, warn_threshold=0.5)
        ctx = ContextManager(config)
        ctx.set_system_prompt("base prompt " * 50)

        for i in range(5):
            ctx.append("user", f"message {i} " * 50)

        report = ctx.check_and_compact()
        assert report is not None
        assert len(ctx._archive) > 0

    def test_tool_result_ratio_uses_selective_pruning(self) -> None:
        config = _config(ceiling=500, output_reserve=50, warn_threshold=0.3)
        ctx = ContextManager(config)
        ctx.set_system_prompt("base")

        for i in range(8):
            ctx.append("tool_result", f"large tool output {i} " * 40)

        report = ctx.check_and_compact("find revenue")
        assert report is not None
        assert report.strategy == "selective-pruning"

    def test_rolling_summary_compression(self) -> None:
        config = _config(ceiling=1000, output_reserve=100)
        ctx = ContextManager(config)
        ctx.set_system_prompt("base")
        summariser = MagicMock()
        summariser.summarise.return_value = "short"
        ctx.set_summariser(summariser)

        # Manually set a very long rolling summary.
        ctx._rolling_summary = "word " * 400
        ctx._compress_rolling_summary_if_needed()
        assert ctx._rolling_summary == "short"


class TestBudget:
    def test_utilisation_increases_with_turns(self) -> None:
        ctx = ContextManager(_config())
        ctx.set_system_prompt("base")
        before = ctx.get_budget().utilisation
        ctx.append("user", "hello " * 200)
        after = ctx.get_budget().utilisation
        assert after > before

    def test_budget_includes_output_reserve(self) -> None:
        ctx = ContextManager(_config(output_reserve=2000))
        ctx.set_system_prompt("base")
        budget = ctx.get_budget()
        assert budget.used >= 2000
