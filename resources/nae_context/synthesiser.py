"""
NAE Synthesiser
===============
Issues a final Orchestrator LLM call that merges sub-agent results
into a single unified, conflict-resolved response.
"""
from __future__ import annotations

import json
from typing import Any, Dict, List, Optional, TYPE_CHECKING

from .logger import get_logger
from .nae_prompts import SYNTHESIS_PROMPT
from .nae_types import NAEConfig

if TYPE_CHECKING:
    from .llm_client import LLMClient

_log = get_logger("synthesiser")


class Synthesiser:
    """
    Merges sub-agent outputs into one coherent Orchestrator response.
    """

    def __init__(self, llm_client: "LLMClient", config: NAEConfig) -> None:
        self._llm = llm_client
        self._config = config

    def synthesise(
        self,
        original_task: str,
        sub_agent_results: List[Dict[str, Any]],
    ) -> str:
        """
        Synthesise sub-agent outputs.
        `sub_agent_results` is a list of dicts with keys: task_id, output.
        Returns the synthesised response text.
        """
        formatted = self._format_results(sub_agent_results)
        prompt = SYNTHESIS_PROMPT.format(
            original_task=original_task[:2000],
            sub_agent_results=formatted,
        )

        try:
            result = self._llm.complete(
                messages=[{"role": "user", "content": prompt}],
                max_tokens=self._config.max_output_tokens,
                temperature=0.5,
            )
            _log.info(f"Synthesis complete: {len(result)} chars")
            return result.strip()
        except Exception as e:
            _log.error(f"Synthesis failed: {e}", exc=e)
            # Fallback: concatenate sub-agent outputs
            return "\n\n---\n\n".join(
                f"[{r.get('task_id', f'Sub-task {i+1}')}]\n{r.get('output', '')}"
                for i, r in enumerate(sub_agent_results)
            )

    def _format_results(self, results: List[Dict[str, Any]]) -> str:
        lines = []
        for i, r in enumerate(results, 1):
            task_id = r.get("task_id", f"Sub-task {i}")
            output = r.get("output", "")
            lines.append(f"[{task_id}]:\n{output}")
        return "\n\n".join(lines)
