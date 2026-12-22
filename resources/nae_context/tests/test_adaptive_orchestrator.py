"""
Unit tests for adaptive_orchestrator.py.

Run from the mira-app directory:
    python -m pytest resources/nae_context/tests/test_adaptive_orchestrator.py
"""
from __future__ import annotations

from unittest.mock import MagicMock

import pytest

from ..adaptive_orchestrator import (
    AdaptiveOrchestrator,
    AgentState,
    GuardrailResult,
    ReflectionDecision,
)
from ..nae_types import NAEConfig, Step, TaskState
from ..planner import Planner


def _orch(llm_return: str = '{"decision": "continue", "explanation": "ok"}') -> AdaptiveOrchestrator:
    cfg = NAEConfig(context_budget_ceiling=10_000)
    llm = MagicMock()
    llm.complete.return_value = llm_return
    planner = Planner(llm, cfg)
    return AdaptiveOrchestrator(llm, planner, cfg)


def _task(steps: int = 2) -> TaskState:
    return TaskState(
        task_id="t1",
        original_goal=" analyse sales",
        plan=[Step(id=f"s{i}", goal=f"step {i}") for i in range(1, steps + 1)],
    )


class TestStateTransitions:
    def test_start_sets_planning_state(self) -> None:
        orch = _orch()
        state = _task()
        orch.start(state)
        assert orch.state == AgentState.PLANNING
        assert state.status == "planning"

    def test_mark_step_running_sets_executing(self) -> None:
        orch = _orch()
        state = _task()
        orch.start(state)
        orch.mark_step_running(state, "s1")
        assert orch.state == AgentState.EXECUTING
        assert state.plan[0].status == "running"


class TestGuardrails:
    def test_budget_exceeded(self) -> None:
        orch = _orch()
        state = _task()
        result = orch.check_guardrails(state, budget_used=10_001, iteration_count=0)
        assert not result.ok
        assert "exhausted" in result.reason

    def test_high_utilisation(self) -> None:
        orch = _orch()
        state = _task()
        result = orch.check_guardrails(state, budget_used=9_600, iteration_count=0)
        assert not result.ok
        assert "utilisation" in result.reason.lower()

    def test_iteration_limit(self) -> None:
        orch = _orch()
        state = _task()
        result = orch.check_guardrails(state, budget_used=100, iteration_count=10)
        assert not result.ok
        assert "iteration" in result.reason

    def test_retry_limit(self) -> None:
        orch = _orch()
        state = _task()
        orch._retry_counts["s1"] = 3
        result = orch.check_guardrails(state, budget_used=100, iteration_count=0)
        assert not result.ok
        assert "retries" in result.reason

    def test_ok(self) -> None:
        orch = _orch()
        state = _task()
        result = orch.check_guardrails(state, budget_used=100, iteration_count=0)
        assert result.ok


class TestReflection:
    def test_parse_continue(self) -> None:
        orch = _orch('{"decision": "continue", "explanation": "done"}')
        state = _task()
        decision, explanation = orch.reflect(state, "output", [])
        assert decision == ReflectionDecision.CONTINUE
        assert "done" in explanation

    def test_parse_retry_increments_counter(self) -> None:
        orch = _orch('{"decision": "retry", "explanation": "again"}')
        state = _task()
        orch.start(state)
        orch.mark_step_running(state, "s1")
        decision, _ = orch.reflect(state, "output", [])
        assert decision == ReflectionDecision.RETRY
        assert orch._retry_counts["s1"] == 1

    def test_retry_limit_escalates(self) -> None:
        orch = _orch('{"decision": "retry", "explanation": "again"}')
        state = _task()
        orch.start(state)
        orch.mark_step_running(state, "s1")
        orch._retry_counts["s1"] = 3
        decision, explanation = orch.reflect(state, "output", [])
        assert decision == ReflectionDecision.ESCALATE
        assert "Retry limit" in explanation

    def test_replan_limit_escalates(self) -> None:
        orch = _orch('{"decision": "replan", "explanation": "new plan"}')
        state = _task()
        orch.start(state)
        orch.mark_step_running(state, "s1")
        orch._replans = 2
        decision, explanation = orch.reflect(state, "output", [])
        assert decision == ReflectionDecision.ESCALATE
        assert "Replan limit" in explanation

    def test_fallback_to_keyword(self) -> None:
        orch = _orch("The model thinks we should retry because of timeout.")
        state = _task()
        decision, _ = orch.reflect(state, "output", [])
        assert decision == ReflectionDecision.RETRY


class TestApplyDecision:
    def test_continue_marks_completed(self) -> None:
        orch = _orch()
        state = _task()
        orch.start(state)
        orch.mark_step_running(state, "s1")
        orch.apply_decision(state, ReflectionDecision.CONTINUE, "done")
        assert state.plan[0].status == "completed"
        assert orch.state == AgentState.EXECUTING  # s2 still pending

    def test_continue_completes_task(self) -> None:
        orch = _orch()
        state = _task(steps=1)
        orch.start(state)
        orch.mark_step_running(state, "s1")
        orch.apply_decision(state, ReflectionDecision.CONTINUE, "done")
        assert state.status == "completed"
        assert orch.state == AgentState.COMPLETED

    def test_replan_sets_planning(self) -> None:
        orch = _orch()
        state = _task()
        orch.start(state)
        orch.mark_step_running(state, "s1")
        orch.apply_decision(state, ReflectionDecision.REPLAN, "blocked")
        assert state.status == "planning"
        assert orch.state == AgentState.PLANNING

    def test_escalate_sets_error(self) -> None:
        orch = _orch()
        state = _task()
        orch.start(state)
        orch.mark_step_running(state, "s1")
        orch.apply_decision(state, ReflectionDecision.ESCALATE, "failed")
        assert state.status == "error"
        assert orch.state == AgentState.ERROR
