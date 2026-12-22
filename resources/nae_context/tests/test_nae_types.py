"""Tests for NAE core data types, especially TaskState (de)serialisation."""
from __future__ import annotations

import json

from nae_context.nae_types import Step, StepResult, TaskState


def test_task_state_round_trip():
    """as_dict -> from_dict should reconstruct an equivalent TaskState."""
    state = TaskState(
        task_id="task-123",
        original_goal="Analyse sales",
        current_intent="find top products",
        status="executing",
        plan=[
            Step(id="s1", goal="Load data", description="load csv", status="completed", result="ok"),
            Step(id="s2", goal="Summarise", depends_on=["s1"], status="running"),
        ],
        current_step_index=1,
        completed_steps=[StepResult(step_id="s1", success=True, output="loaded")],
        findings={"rows": 1000},
        active_files=["/tmp/data.csv"],
        generated_artifacts=[{"type": "csv", "path": "/tmp/out.csv"}],
        pending_questions=["Which region?"],
        error="",
        created_at="2024-01-01T00:00:00Z",
        updated_at="2024-01-01T01:00:00Z",
    )

    restored = TaskState.from_dict(state.as_dict())

    assert restored.task_id == state.task_id
    assert restored.original_goal == state.original_goal
    assert restored.current_intent == state.current_intent
    assert restored.status == state.status
    assert restored.current_step_index == state.current_step_index
    assert restored.findings == state.findings
    assert restored.active_files == state.active_files
    assert restored.generated_artifacts == state.generated_artifacts
    assert restored.pending_questions == state.pending_questions
    assert restored.error == state.error
    assert restored.created_at == state.created_at
    assert restored.updated_at == state.updated_at

    assert len(restored.plan) == 2
    assert restored.plan[0].id == "s1"
    assert restored.plan[0].status == "completed"
    assert restored.plan[0].result == "ok"
    assert restored.plan[1].depends_on == ["s1"]

    assert len(restored.completed_steps) == 1
    assert restored.completed_steps[0].step_id == "s1"
    assert restored.completed_steps[0].success is True
    assert restored.completed_steps[0].output == "loaded"


def test_from_dict_missing_fields_uses_defaults():
    """A minimal dict should not crash and should yield sensible defaults."""
    state = TaskState.from_dict({"task_id": "minimal"})

    assert state.task_id == "minimal"
    assert state.original_goal == ""
    assert state.current_intent == "idle"
    assert state.status == "idle"
    assert state.plan == []
    assert state.completed_steps == []
    assert state.current_step_index == 0
    assert state.findings == {}
    assert state.active_files == []
    assert state.generated_artifacts == []
    assert state.pending_questions == []
    assert state.error == ""


def test_from_dict_preserves_step_status_and_result():
    """Step status and result fields are preserved across serialisation."""
    data = {
        "task_id": "t",
        "original_goal": "g",
        "plan": [
            {"id": "a", "goal": "A", "status": "error", "result": "failed"},
            {"id": "b", "goal": "B", "status": "skipped"},
        ],
        "completed_steps": [
            {"step_id": "a", "success": False, "output": "boom", "is_error": True},
        ],
    }
    state = TaskState.from_dict(data)

    assert state.plan[0].status == "error"
    assert state.plan[0].result == "failed"
    assert state.plan[1].status == "skipped"
    assert state.completed_steps[0].success is False
    assert state.completed_steps[0].is_error is True


def test_task_state_dict_is_json_serialisable():
    """as_dict output must be JSON-serialisable so the bridge can send it."""
    state = TaskState(
        task_id="task-json",
        original_goal="goal",
        plan=[Step(id="s1", goal="step")],
        findings={"answer": 42},
    )
    raw = json.dumps(state.as_dict())
    restored = TaskState.from_dict(json.loads(raw))
    assert restored.task_id == "task-json"
    assert restored.findings["answer"] == 42
