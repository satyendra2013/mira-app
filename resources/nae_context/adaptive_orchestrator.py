"""
NAE Adaptive Orchestrator
=========================
State-machine layer that drives task execution, enforces guardrails, and emits
structured state transitions.

States
------
idle → planning → executing → reflecting → (executing | planning | completed | error)

Decisions from reflection:
  continue  → advance to next runnable step
  retry     → rerun current step (max _MAX_RETRIES per step)
  replan    → regenerate plan (max _MAX_REPLANS)
  escalate  → stop and surface error
"""
from __future__ import annotations

import json
import re
from enum import Enum
from typing import Any, Dict, List, Optional, TYPE_CHECKING, Tuple

from .logger import get_logger
from .nae_prompts import REFLECTION_PROMPT
from .nae_types import NAEConfig, StepResult, TaskState

if TYPE_CHECKING:
    from .llm_client import LLMClient
    from .planner import Planner

_log = get_logger("adaptive_orchestrator")

_MAX_RETRIES = 3
_MAX_REPLANS = 2


class AgentState(str, Enum):
    IDLE = "idle"
    PLANNING = "planning"
    EXECUTING = "executing"
    REFLECTING = "reflecting"
    WAITING = "waiting"
    COMPLETED = "completed"
    ERROR = "error"


class ReflectionDecision(str, Enum):
    CONTINUE = "continue"
    RETRY = "retry"
    REPLAN = "replan"
    ESCALATE = "escalate"


class GuardrailResult:
    """Result of a guardrail check."""

    def __init__(self, ok: bool, reason: str = "") -> None:
        self.ok = ok
        self.reason = reason


class AdaptiveOrchestrator:
    """
    Tracks task execution state and decides what to do after each step.

    The orchestrator is intentionally decoupled from streaming/tool dispatch so
    the main NAE loop can call it at decision points without yielding control.
    """

    def __init__(
        self,
        llm_client: "LLMClient",
        planner: "Planner",
        config: NAEConfig,
    ) -> None:
        self._llm = llm_client
        self._planner = planner
        self._config = config
        self._retry_counts: Dict[str, int] = {}
        self._replans = 0
        self._state = AgentState.IDLE
        self._token_budget_ceiling = config.context_budget_ceiling

    @property
    def state(self) -> AgentState:
        return self._state

    def start(self, task_state: TaskState) -> TaskState:
        """Begin executing a plan."""
        self._state = AgentState.PLANNING
        task_state.status = "planning"
        self._retry_counts = {}
        self._replans = 0
        return task_state

    def transition_to(self, new_state: AgentState) -> None:
        _log.info(f"Agent state transition: {self._state.value} → {new_state.value}")
        self._state = new_state

    def current_step(self, task_state: TaskState) -> Optional[Any]:
        """Return the next runnable step according to dependency order."""
        return self._planner.advance(task_state)

    def mark_step_running(self, task_state: TaskState, step_id: str) -> None:
        self._planner.mark_step_running(task_state, step_id)
        self.transition_to(AgentState.EXECUTING)

    def build_step_system_prompt(self, task_state: TaskState) -> str:
        """
        Return a concise prompt fragment that reminds the model of the overall
        goal and the current step it should focus on.
        """
        step = self.current_step(task_state)
        if step is None:
            return ""
        lines = [
            "[ACTIVE STEP]",
            f"Task: {task_state.original_goal}",
            f"Current step ({step.id}): {step.goal}",
        ]
        if step.description:
            lines.append(f"Details: {step.description}")
        if step.depends_on:
            lines.append(f"Depends on completed steps: {', '.join(step.depends_on)}")
        lines.append("[/ACTIVE STEP]")
        return "\n".join(lines)

    def check_guardrails(
        self,
        task_state: TaskState,
        budget_used: int,
        iteration_count: int,
        max_iterations: int = 10,
    ) -> GuardrailResult:
        """
        Check hard guardrails before continuing execution.

        Returns GuardrailResult(ok=True) if execution may continue, otherwise
        ok=False with a reason string.
        """
        if budget_used >= self._token_budget_ceiling:
            return GuardrailResult(
                False,
                f"Token budget exhausted ({budget_used:,} / {self._token_budget_ceiling:,}).",
            )

        utilisation = budget_used / max(self._token_budget_ceiling, 1)
        if utilisation >= 0.95:
            return GuardrailResult(
                False,
                f"Budget utilisation too high ({utilisation:.0%}); stopping to avoid context overflow.",
            )

        if iteration_count >= max_iterations:
            return GuardrailResult(
                False,
                f"Maximum iteration count ({max_iterations}) reached.",
            )

        # Per-step retry limit
        step = self.current_step(task_state)
        if step is not None:
            retries = self._retry_counts.get(step.id, 0)
            if retries >= _MAX_RETRIES:
                return GuardrailResult(
                    False,
                    f"Step '{step.id}' exceeded {_MAX_RETRIES} retries.",
                )

        return GuardrailResult(True)

    def reflect(
        self,
        task_state: TaskState,
        step_output: str,
        tool_results: List[Dict[str, Any]],
    ) -> Tuple[ReflectionDecision, str]:
        """
        Ask the LLM to decide what to do after a step's output.

        Returns (decision, explanation). On any failure, defaults to CONTINUE.
        """
        step = self.current_step(task_state)
        step_id = step.id if step else "unknown"
        step_goal = step.goal if step else task_state.original_goal

        tool_summary = "\n".join(
            f"- {r.get('tool_name', 'tool')}: {str(r.get('content', ''))[:300]}"
            for r in tool_results
        ) or "No tool results."

        prompt = REFLECTION_PROMPT.format(
            original_goal=task_state.original_goal,
            step_id=step_id,
            step_goal=step_goal,
            step_output=step_output[:4000],
            tool_summary=tool_summary,
        )

        try:
            raw = self._llm.complete(
                messages=[{"role": "user", "content": prompt}],
                max_tokens=512,
                temperature=0.1,
            )
            decision, explanation = self._parse_reflection(raw)
        except Exception as e:
            _log.warn(f"Reflection LLM call failed: {e}; defaulting to continue")
            return ReflectionDecision.CONTINUE, "Reflection failed; continuing cautiously."

        # Enforce replan limit
        if decision == ReflectionDecision.REPLAN:
            if self._replans >= _MAX_REPLANS:
                return (
                    ReflectionDecision.ESCALATE,
                    f"Replan limit ({_MAX_REPLANS}) reached; escalating.",
                )
            self._replans += 1

        # Enforce retry limit
        if decision == ReflectionDecision.RETRY:
            retries = self._retry_counts.get(step_id, 0) + 1
            self._retry_counts[step_id] = retries
            if retries > _MAX_RETRIES:
                return (
                    ReflectionDecision.ESCALATE,
                    f"Retry limit ({_MAX_RETRIES}) exceeded for step '{step_id}'.",
                )

        return decision, explanation

    def _parse_reflection(self, raw: str) -> Tuple[ReflectionDecision, str]:
        """Parse reflection JSON into a decision and explanation."""
        text = raw.strip()
        fence_match = re.search(r"```(?:json)?\s*(.*?)\s*```", text, re.DOTALL)
        if fence_match:
            text = fence_match.group(1)

        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            # Try to find a decision keyword in plain text
            lower = text.lower()
            for dec in ReflectionDecision:
                if dec.value in lower:
                    return dec, raw.strip()
            return ReflectionDecision.CONTINUE, raw.strip()

        decision_str = str(data.get("decision", "continue")).lower()
        explanation = str(data.get("explanation", data.get("reason", "")))

        try:
            decision = ReflectionDecision(decision_str)
        except ValueError:
            decision = ReflectionDecision.CONTINUE

        return decision, explanation

    def apply_decision(
        self,
        task_state: TaskState,
        decision: ReflectionDecision,
        step_output: str,
        is_error: bool = False,
    ) -> TaskState:
        """
        Update task_state based on the reflection decision.

        Returns the updated task_state. May set status to completed/error.
        """
        step = self.current_step(task_state)
        step_id = step.id if step else "unknown"

        if decision == ReflectionDecision.CONTINUE:
            result = StepResult(
                step_id=step_id,
                success=not is_error,
                output=step_output,
                is_error=is_error,
            )
            self._planner.mark_step_completed(task_state, result)
            if self._planner.is_complete(task_state):
                task_state.status = "completed"
                self.transition_to(AgentState.COMPLETED)
            else:
                self.transition_to(AgentState.EXECUTING)

        elif decision == ReflectionDecision.RETRY:
            self.transition_to(AgentState.EXECUTING)

        elif decision == ReflectionDecision.REPLAN:
            task_state.status = "planning"
            self.transition_to(AgentState.PLANNING)

        elif decision == ReflectionDecision.ESCALATE:
            self._planner.set_error(task_state, "Escalated by reflection guardrail.")
            self.transition_to(AgentState.ERROR)

        return task_state
