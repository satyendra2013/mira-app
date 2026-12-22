"""
Unit tests for planner.py.

Run from the mira-app directory:
    python -m pytest resources/nae_context/tests/test_planner.py
"""
from __future__ import annotations

from unittest.mock import MagicMock

import pytest

from ..nae_types import NAEConfig, Step, StepResult, TaskState
from ..planner import Planner


def _planner(llm_return: str = "") -> Planner:
    cfg = NAEConfig()
    llm = MagicMock()
    llm.complete.return_value = llm_return
    return Planner(llm, cfg)


class TestCreatePlan:
    def test_parses_llm_json_plan(self) -> None:
        raw = """
        {
          "steps": [
            {"id": "s1", "goal": "Load data", "description": "Read CSV"},
            {"id": "s2", "goal": "Analyse", "depends_on": ["s1"]}
          ]
        }
        """
        planner = _planner(raw)
        state = planner.create_plan("analyse sales")

        assert state.status == "planning"
        assert len(state.plan) == 2
        assert state.plan[0].id == "s1"
        assert state.plan[1].depends_on == ["s1"]

    def test_parses_json_inside_markdown_fences(self) -> None:
        raw = """```json
        {"steps": [{"id": "s1", "goal": "Do thing"}]}
        ```"""
        planner = _planner(raw)
        state = planner.create_plan("do thing")
        assert len(state.plan) == 1
        assert state.plan[0].goal == "Do thing"

    def test_falls_back_to_single_step_on_bad_json(self) -> None:
        planner = _planner("not json")
        state = planner.create_plan("do thing")
        assert len(state.plan) == 1
        assert state.plan[0].goal == "do thing"

    def test_caps_max_steps(self) -> None:
        steps = [{"id": f"s{i}", "goal": f"step {i}"} for i in range(1, 15)]
        import json
        planner = _planner(json.dumps({"steps": steps}))
        state = planner.create_plan("big task")
        assert len(state.plan) == 10

    def test_assigns_ids_when_missing(self) -> None:
        import json
        planner = _planner(json.dumps({"steps": [{"goal": "a"}, {"goal": "b"}]}))
        state = planner.create_plan("task")
        assert state.plan[0].id == "s1"
        assert state.plan[1].id == "s2"

    def test_drops_invalid_dependencies(self) -> None:
        import json
        planner = _planner(json.dumps({
            "steps": [
                {"id": "s1", "goal": "a"},
                {"id": "s2", "goal": "b", "depends_on": ["s1", "ghost"]}
            ]
        }))
        state = planner.create_plan("task")
        assert state.plan[1].depends_on == ["s1"]


class TestPlanExecution:
    def test_advance_returns_first_runnable_step(self) -> None:
        planner = _planner("")
        state = TaskState(
            task_id="t1",
            original_goal="x",
            plan=[
                Step(id="s1", goal="first"),
                Step(id="s2", goal="second", depends_on=["s1"]),
            ],
        )
        next_step = Planner.advance(state)
        assert next_step is not None
        assert next_step.id == "s1"

    def test_advance_honours_dependencies(self) -> None:
        planner = _planner("")
        state = TaskState(
            task_id="t1",
            original_goal="x",
            plan=[
                Step(id="s1", goal="first", status="pending"),
                Step(id="s2", goal="second", depends_on=["s1"]),
            ],
        )
        # s1 still pending, so s2 is not runnable.
        assert Planner.advance(state) is None or Planner.advance(state).id == "s1"

    def test_mark_step_completed_updates_status(self) -> None:
        planner = _planner("")
        state = TaskState(
            task_id="t1",
            original_goal="x",
            plan=[Step(id="s1", goal="first")],
        )
        Planner.mark_step_running(state, "s1")
        Planner.mark_step_completed(state, StepResult(step_id="s1", success=True, output="done"))
        assert state.plan[0].status == "completed"
        assert len(state.completed_steps) == 1

    def test_is_complete_all_done(self) -> None:
        state = TaskState(
            task_id="t1",
            original_goal="x",
            plan=[Step(id="s1", goal="first", status="completed")],
        )
        assert Planner.is_complete(state)
