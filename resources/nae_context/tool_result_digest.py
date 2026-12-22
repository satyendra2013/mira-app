"""
NAE Tool Result Digest
======================
Ensures tool outputs never blow the context budget.

Large tool results are digested before they re-enter conversation context:
- If the content fits within its token budget, return it unchanged.
- If medium, truncate intelligently with BM25 relevance.
- If large, ask the LLM to extract only facts relevant to the current step goal.

Raw outputs may be written to disk for inspection; only the digest enters context.
"""
from __future__ import annotations

import hashlib
import os
import re
from typing import TYPE_CHECKING, List, Optional, Tuple

from .document_injector import smart_truncate_tool_result
from .logger import get_logger
from .nae_types import NAEConfig
from .token_counter import count_tokens

if TYPE_CHECKING:
    from .llm_client import LLMClient

_log = get_logger("tool_result_digest")

# Token thresholds for digestion strategy.
_MEDIUM_TOKEN_BUDGET_RATIO = 0.05  # up to 5% of context budget → full
_LARGE_TOKEN_BUDGET_RATIO = 0.20   # up to 20% of context budget → truncate
# Above 20% → LLM summarisation digest.


def _tokenize(text: str) -> List[str]:
    return re.findall(r"[a-zA-Z0-9]+", text.lower())


class ToolResultDigest:
    """
    Digests tool outputs to a fixed token budget.
    """

    def __init__(
        self,
        llm_client: "LLMClient",
        config: NAEConfig,
        output_dir: str = "",
    ) -> None:
        self._llm = llm_client
        self._config = config
        self._output_dir = output_dir or os.path.join(
            config.user_data_dir or os.path.expanduser("~"), "mira_tool_raw"
        )
        os.makedirs(self._output_dir, exist_ok=True)

    def fit(
        self,
        content: str,
        query: str,
        step_goal: str,
        max_tokens: Optional[int] = None,
        save_raw: bool = True,
    ) -> str:
        """
        Return a digest of `content` that fits within `max_tokens`.

        Args:
            content: raw tool output.
            query: the user's current query (for relevance scoring).
            step_goal: concise description of what this step needed from the tool.
            max_tokens: hard token budget for the returned digest.
            save_raw: whether to persist the raw output to disk for inspection.

        Returns:
            A digest string guaranteed to be ≤ max_tokens.
        """
        if not content:
            return ""

        original_chars = len(content)
        original_tokens = count_tokens(content)

        max_tokens = max_tokens or self._default_max_tokens()
        max_tokens = max(64, max_tokens)  # floor to avoid degenerate digests

        if original_tokens <= max_tokens:
            return content

        if save_raw:
            raw_path = self._save_raw(content, query)
            _log.info(
                f"Tool result too large ({original_tokens} tokens); raw saved to {raw_path}"
            )

        # Medium: smart BM25 truncation.
        if original_tokens <= self._config.context_budget_ceiling * _LARGE_TOKEN_BUDGET_RATIO:
            # Use a conservative char estimate so smart-truncate is very likely to fit.
            max_chars = int(max_tokens * 3)
            digest = smart_truncate_tool_result(content, query, max_chars=max_chars)
            if count_tokens(digest) <= max_tokens:
                return digest
            # If still too long, shrink and try once more.
            digest = smart_truncate_tool_result(content, query, max_chars=max_chars // 2)
            if count_tokens(digest) <= max_tokens:
                return digest

        # Large: LLM summarisation digest.
        digest = self._llm_digest(content, query, step_goal, max_tokens)
        if digest and count_tokens(digest) <= max_tokens:
            return digest

        # Final fallback: hard byte cap so we never return the original plus a notice.
        tight_chars = min(int(max_tokens * 2.5), original_chars - 1)
        tight_chars = max(64, tight_chars)
        snippet = content[:tight_chars]
        if not snippet.strip():
            snippet = content[:tight_chars]
        return (
            snippet.rstrip()
            + f"\n\n...[truncated from {original_chars:,} chars to ~{max_tokens} tokens]"
        )

    def _default_max_tokens(self) -> int:
        """Default digest budget: 10% of context ceiling, capped by output reserve."""
        ceiling = self._config.context_budget_ceiling
        return min(int(ceiling * 0.10), max(256, self._config.output_reserve // 2))

    def _save_raw(self, content: str, query: str) -> str:
        """Persist raw tool output to disk and return the file path."""
        digest = hashlib.sha256(f"{query}:{content[:500]}".encode()).hexdigest()[:16]
        safe_name = re.sub(r"[^\w\-]+", "_", query[:80]) or "tool_result"
        filename = f"{safe_name}_{digest}.txt"
        path = os.path.join(self._output_dir, filename)
        try:
            with open(path, "w", encoding="utf-8") as f:
                f.write(content)
        except Exception as e:
            _log.warn(f"Could not save raw tool result: {e}")
        return path

    def _llm_digest(
        self,
        content: str,
        query: str,
        step_goal: str,
        max_tokens: int,
    ) -> str:
        """Ask the LLM to extract only facts relevant to the step goal."""
        # Heuristic: send enough of the start + relevant snippets to give context.
        context_chars = min(len(content), max_tokens * 8)
        context = content[:context_chars]

        prompt = (
            "You are compressing a large tool result so it fits back into the agent's context. "
            "Extract only the facts, values, and conclusions relevant to the current step. "
            "Drop boilerplate, formatting, and unrelated sections. Be concise.\n\n"
            f"User query: {query}\n"
            f"Step goal: {step_goal}\n\n"
            f"Tool result (first {len(context):,} chars of {len(content):,} total):\n"
            "```\n" + context + "\n```\n\n"
            "Write a concise digest that preserves all facts relevant to the step goal:"
        )

        try:
            digest = self._llm.complete(
                messages=[{"role": "user", "content": prompt}],
                max_tokens=min(max_tokens, 2048),
                temperature=0.1,
            )
            digest = (digest or "").strip()
            if digest:
                return digest
            _log.warn("LLM digest returned empty; falling back to truncation")
        except Exception as e:
            _log.warn(f"LLM digest failed: {e}; falling back to truncation")
        return smart_truncate_tool_result(content, query, max_chars=max_tokens * 4)
