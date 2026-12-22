"""
NAE Planner
===========
Turns a user query into a locked, executable plan represented by a `TaskState`.
The planner is conservative: it produces at most 10 steps, validates IDs and
dependencies, and always returns a usable plan (falling back to a single-step
plan if the LLM returns malformed JSON).
"""
from __future__ import annotations

import json
import re
import uuid
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Any, Dict, List, Optional

from .logger import get_logger
from .nae_prompts import PLANNING_PROMPT
from .nae_types import NAEConfig, Step, StepResult, TaskState

if TYPE_CHECKING:
    from .llm_client import LLMClient

_log = get_logger("planner")

_MAX_STEPS = 10


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


class Planner:
    """
    LLM-driven planner for multi-step tasks.

    Args:
        llm_client: client used to request the plan.
        config: NAE config (used for budget awareness).
    """

    def __init__(self, llm_client: "LLMClient", config: NAEConfig) -> None:
        self._llm = llm_client
        self._config = config

    def create_plan(
        self,
        query: str,
        context: str = "",
        file_paths: Optional[List[str]] = None,
        memory: Optional[List[str]] = None,
    ) -> TaskState:
        """
        Generate a TaskState from a user query.

        Args:
            query: the user's current request.
            context: optional extra context (skill instructions, prior summary).
            file_paths: attached document paths.
            memory: optional list of memory snippets.

        Returns:
            A TaskState with a validated plan and status='planning'.
        """
        task_id = f"task_{uuid.uuid4().hex[:12]}"
        prompt = PLANNING_PROMPT.format(
            query=query[:3000],
            context=context[:2000] or "None",
            file_paths=(", ".join(file_paths) if file_paths else "None"),
            memory=("\n- ".join([""] + memory) if memory else "None"),
            max_steps=_MAX_STEPS,
        )

        try:
            raw = self._llm.complete(
                messages=[{"role": "user", "content": prompt}],
                max_tokens=2048,
                temperature=0.2,
            )
            plan_steps = self._parse_llm_plan(raw)
        except Exception as e:
            _log.warn(f"Planning LLM call failed: {e}; falling back to single-step plan")
            plan_steps = [Step(id="s1", goal=query, description="Execute the user request.")]

        plan_steps = self._normalise_steps(plan_steps)

        return TaskState(
            task_id=task_id,
            original_goal=query,
            current_intent="planning",
            status="planning",
            plan=plan_steps,
            current_step_index=0,
            completed_steps=[],
            created_at=_now(),
            updated_at=_now(),
        )

    def _parse_llm_plan(self, raw: str) -> List[Step]:
        """Extract a list of Step objects from LLM JSON output."""
        text = raw.strip()
        fence_match = re.search(r"```(?:json)?\s*(.*?)\s*```", text, re.DOTALL)
        if fence_match:
            text = fence_match.group(1)

        data = json.loads(text)
        if not isinstance(data, dict):
            raise ValueError("Plan JSON is not an object")

        steps_data = data.get("steps", data.get("plan", []))
        if not isinstance(steps_data, list):
            raise ValueError("Plan 'steps' field is not a list")

        steps: List[Step] = []
        for item in steps_data:
            if not isinstance(item, dict):
                continue
            steps.append(Step(
                id=str(item.get("id", "")),
                goal=str(item.get("goal", item.get("description", ""))),
                description=str(item.get("description", "")),
                depends_on=[str(d) for d in item.get("depends_on", []) if d],
            ))
        return steps

    def _normalise_steps(self, steps: List[Step]) -> List[Step]:
        """
        Validate and repair a plan:
        - Assign deterministic IDs if missing.
        - Cap to _MAX_STEPS.
        - Ensure dependencies point to existing IDs.
        """
        if not steps:
            return []

        # Assign IDs sequentially if missing/duplicate.
        seen: set = set()
        for i, step in enumerate(steps):
            if not step.id or step.id in seen:
                step.id = f"s{i+1}"
            seen.add(step.id)

        steps = steps[:_MAX_STEPS]
        valid_ids = {s.id for s in steps}

        for step in steps:
            # Drop dependencies that don't exist in the plan.
            step.depends_on = [d for d in step.depends_on if d in valid_ids]
            # Ensure first step has no dependencies.
            if step == steps[0]:
                step.depends_on = []
            step.status = "pending"

        return steps

    @staticmethod
    def mark_step_running(state: TaskState, step_id: str) -> None:
        """Update a step's status to running."""
        for step in state.plan:
            if step.id == step_id:
                step.status = "running"
        state.status = "executing"
        state.updated_at = _now()

    @staticmethod
    def mark_step_completed(state: TaskState, result: StepResult) -> None:
        """Record a step result and mark the step completed (or error)."""
        for step in state.plan:
            if step.id == result.step_id:
                step.status = "error" if result.is_error or not result.success else "completed"
                step.result = result.output[:2000]
        state.completed_steps.append(result)
        state.updated_at = _now()

    @staticmethod
    def advance(state: TaskState) -> Optional[Step]:
        """
        Return the next runnable step (all dependencies completed), or None.
        """
        completed_ids = {r.step_id for r in state.completed_steps if r.success}
        # Map step IDs to Step objects for dependency checks.
        step_by_id = {s.id: s for s in state.plan}

        for i, step in enumerate(state.plan):
            if step.status not in ("pending", "running"):
                continue
            if all(dep in completed_ids for dep in step.depends_on):
                state.current_step_index = i
                return step
        return None

    @staticmethod
    def is_complete(state: TaskState) -> bool:
        """True when every step is completed, skipped, or errored."""
        return all(s.status in ("completed", "skipped", "error") for s in state.plan)

    @staticmethod
    def set_error(state: TaskState, error: str) -> None:
        state.status = "error"
        state.error = error
        state.updated_at = _now()
