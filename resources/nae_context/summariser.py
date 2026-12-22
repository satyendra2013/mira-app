"""
NAE Summariser
==============
Collapses a span of conversation history into a compact narrative summary
via a dedicated low-temperature LLM call.
"""
from __future__ import annotations

from typing import TYPE_CHECKING

from .logger import get_logger
from .nae_prompts import SUMMARISATION_PROMPT

if TYPE_CHECKING:
    from .llm_client import LLMClient

_log = get_logger("summariser")


class Summariser:
    """
    Issues a single LLM call to compress conversation history.
    Uses the same LLMClient as the main agent — no extra API key needed.
    """

    def __init__(self, llm_client: "LLMClient") -> None:
        self._llm = llm_client

    def summarise(self, turns_text: str) -> str:
        """
        Summarise a block of conversation turns.
        Returns the summary as plain text.
        """
        prompt = SUMMARISATION_PROMPT.format(turns_text=turns_text)
        try:
            summary = self._llm.complete(
                messages=[{"role": "user", "content": prompt}],
                max_tokens=1024,
                temperature=0.3,
            )
            _log.info(f"Summarisation complete: {len(summary)} chars")
            return summary.strip()
        except Exception as e:
            _log.error(f"Summarisation LLM call failed: {e}", exc=e)
            raise
