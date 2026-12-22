"""
NAE Selective Pruner
====================
Scores each conversation turn by recency, relevance (BM25 keyword overlap),
and role weight, then evicts the lowest-scoring turns.
Applied when tool results dominate the context.
"""
from __future__ import annotations

import math
from typing import List, Optional, Tuple

from .logger import get_logger
from .nae_types import CompactionReport, NAEConfig, Turn

_log = get_logger("selective_pruner")


def _tokenize(text: str) -> List[str]:
    """Simple whitespace + punctuation tokenizer for BM25."""
    import re
    return re.findall(r"[a-zA-Z0-9]+", text.lower())


def _bm25_score(
    query_tokens: List[str],
    doc_tokens: List[str],
    corpus_size: int,
    avg_dl: float,
    k1: float = 1.5,
    b: float = 0.75,
) -> float:
    """Return BM25 score of doc_tokens against query_tokens."""
    if not query_tokens or not doc_tokens:
        return 0.0
    freq_map: dict = {}
    for t in doc_tokens:
        freq_map[t] = freq_map.get(t, 0) + 1
    dl = len(doc_tokens)
    score = 0.0
    for qt in set(query_tokens):
        tf = freq_map.get(qt, 0)
        if tf == 0:
            continue
        idf = math.log((corpus_size + 1) / (1 + 1))  # simplified; single doc
        tf_norm = (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * dl / max(avg_dl, 1)))
        score += idf * tf_norm
    return score


_ROLE_WEIGHT = {
    "user": 1.0,
    "assistant": 1.0,
    "system": 1.5,         # system turns are precious
    "tool_result": 0.4,    # tool results are lower value (main reason to use selective pruning)
    "tool_call": 0.5,
}


class SelectivePruner:
    """
    Score-based eviction — keeps the turns most relevant to the current query.
    """

    def __init__(self, config: NAEConfig) -> None:
        self._config = config

    def compact(
        self,
        history: List[Turn],
        current_tokens: int,
        current_query: Optional[str] = None,
        keep_recent: int = 4,
    ) -> Tuple[List[Turn], CompactionReport]:
        ceiling = self._config.context_budget_ceiling
        target_tokens = int(ceiling * self._config.compaction_recovery_target)

        if current_tokens <= target_tokens or len(history) <= keep_recent:
            return history, CompactionReport(
                strategy="selective-pruning",
                turns_evicted=0,
                tokens_freed=0,
                new_utilisation=current_tokens / max(ceiling, 1),
            )

        # Protected tail
        protected_tail = history[-keep_recent:] if len(history) > keep_recent else history
        candidates = history[:-keep_recent] if len(history) > keep_recent else []

        if not candidates:
            return history, CompactionReport(
                strategy="selective-pruning",
                turns_evicted=0,
                tokens_freed=0,
                new_utilisation=current_tokens / max(ceiling, 1),
            )

        # Compute scores
        query_tokens = _tokenize(current_query or "")
        avg_dl = sum(len(_tokenize(t.content)) for t in candidates) / max(len(candidates), 1)

        scored: List[Tuple[float, int, Turn]] = []
        for idx, turn in enumerate(candidates):
            recency = idx / max(len(candidates) - 1, 1)  # 0=oldest, 1=most recent
            relevance = _bm25_score(
                query_tokens, _tokenize(turn.content), len(candidates), avg_dl
            )
            role_w = _ROLE_WEIGHT.get(turn.role, 1.0)
            total = recency * 0.5 + min(relevance / 5.0, 1.0) * 0.3 + role_w * 0.2
            scored.append((total, idx, turn))

        # Sort ascending by score (lowest first = evict first)
        scored.sort(key=lambda x: x[0])

        remaining = current_tokens
        evicted_count = 0
        freed_tokens = 0
        evict_set: set = set()

        for score, idx, turn in scored:
            if remaining <= target_tokens:
                break
            evict_set.add(idx)
            freed_tokens += turn.token_count
            remaining -= turn.token_count
            evicted_count += 1
            _log.debug(f"Pruned turn idx={idx} score={score:.3f} role={turn.role}")

        new_history = [t for i, t in enumerate(candidates) if i not in evict_set] + protected_tail
        new_utilisation = remaining / max(ceiling, 1)

        _log.info(
            f"Selective pruning: evicted={evicted_count} freed={freed_tokens}tok "
            f"new_util={new_utilisation:.2%}"
        )
        return new_history, CompactionReport(
            strategy="selective-pruning",
            turns_evicted=evicted_count,
            tokens_freed=freed_tokens,
            new_utilisation=new_utilisation,
        )
