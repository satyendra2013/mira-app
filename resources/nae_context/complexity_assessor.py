"""
NAE Complexity Assessor
=======================
Issues a single low-cost LLM call to decide single-agent vs. multi-agent mode.
Conservative defaults favour single-agent to control API costs.
"""
from __future__ import annotations

import json
import re
from typing import Optional, TYPE_CHECKING

from .logger import get_logger
from .nae_prompts import COMPLEXITY_ASSESSMENT_PROMPT
from .nae_types import ComplexityDecision, SubTaskSpec

if TYPE_CHECKING:
    from .llm_client import LLMClient

_log = get_logger("complexity_assessor")

# Keywords that strongly signal multi-step / research tasks
_MULTI_AGENT_SIGNALS = re.compile(
    r"\b(compare|contrast|analyse|analyze|research|investigate|across|multiple|each|all|\s+and\s+.{5,}\s+and\s+|versus|vs\.?|simultaneously|in parallel|step.?by.?step|comprehensive|detailed report|full report)\b",
    re.IGNORECASE,
)


def _quick_mode(task: str) -> Optional[str]:
    """
    Fast heuristic: return 'single-agent' or None (= defer to LLM).
    Avoids paying for a complexity-assessment LLM call on trivial queries.
    """
    stripped = task.strip()
    # Very short messages are almost certainly simple
    if len(stripped) < 120:
        return "single-agent"
    # Questions are almost always single-agent
    if stripped.endswith("?") and len(stripped) < 300:
        return "single-agent"
    # No multi-agent signals → single-agent
    if not _MULTI_AGENT_SIGNALS.search(stripped):
        return "single-agent"
    return None  # defer to LLM


class ComplexityAssessor:
    """
    Evaluates incoming tasks and returns a ComplexityDecision.
    Always conservative — prefers single-agent over multi-agent.
    """

    def __init__(self, llm_client: "LLMClient") -> None:
        self._llm = llm_client

    def assess(self, task: str) -> ComplexityDecision:
        """
        Assess the task complexity. Returns single-agent by default on any failure.
        Uses a cheap heuristic first to skip the LLM call for trivially simple queries.
        """
        quick = _quick_mode(task)
        if quick:
            _log.debug(f"Quick mode={quick} (heuristic, no LLM call)")
            return ComplexityDecision(mode=quick)
        try:
            return self._do_assess(task)
        except Exception as e:
            _log.warn(f"Complexity assessment failed, defaulting to single-agent: {e}")
            return ComplexityDecision(mode="single-agent")

    def _do_assess(self, task: str) -> ComplexityDecision:
        prompt = COMPLEXITY_ASSESSMENT_PROMPT.format(task=task[:3000])
        raw = self._llm.complete_structured(
            messages=[{"role": "user", "content": prompt}],
            max_tokens=1024,
            temperature=0.1,
        )

        # Strip markdown code fences if present
        raw_clean = raw.strip()
        fence_match = re.search(r"```(?:json)?\s*(.*?)\s*```", raw_clean, re.DOTALL)
        if fence_match:
            raw_clean = fence_match.group(1)

        data = json.loads(raw_clean)
        mode = data.get("mode", "single-agent")
        if mode not in ("single-agent", "multi-agent"):
            mode = "single-agent"

        task_plan = []
        if mode == "multi-agent":
            for spec in data.get("task_plan", []):
                task_plan.append(SubTaskSpec(
                    task_id=str(spec.get("task_id", f"t{len(task_plan)+1}")),
                    description=str(spec.get("description", "")),
                    input_contract=str(spec.get("input_contract", "")),
                    output_contract=str(spec.get("output_contract", "")),
                ))

        _log.info(f"Complexity decision: {mode} (tasks={len(task_plan)})")
        return ComplexityDecision(
            mode=mode,
            task_plan=task_plan,
            reasoning=data.get("reasoning", ""),
        )
