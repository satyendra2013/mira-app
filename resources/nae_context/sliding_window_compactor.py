"""
NAE Sliding Window Compactor
============================
Evicts the oldest turns until token utilisation drops below the recovery target.
"""
from __future__ import annotations

from typing import List, Tuple

from .logger import get_logger
from .nae_types import CompactionReport, NAEConfig, Turn

_log = get_logger("sliding_window")


class SlidingWindowCompactor:
    """
    Simple FIFO eviction strategy.
    Removes the oldest conversation turns (but never the most recent
    `keep_recent` turns) until the token budget is below the recovery target.
    """

    def __init__(self, config: NAEConfig) -> None:
        self._config = config

    def compact(
        self,
        history: List[Turn],
        current_tokens: int,
        keep_recent: int = 4,
    ) -> Tuple[List[Turn], CompactionReport]:
        """
        Compact `history` by evicting oldest turns first.

        Returns (new_history, report) where new_history is the trimmed list
        and report describes what was done.
        """
        ceiling = self._config.context_budget_ceiling
        target_tokens = int(ceiling * self._config.compaction_recovery_target)

        if current_tokens <= target_tokens or len(history) <= keep_recent:
            return history, CompactionReport(
                strategy="sliding-window",
                turns_evicted=0,
                tokens_freed=0,
                new_utilisation=current_tokens / max(ceiling, 1),
            )

        evicted_count = 0
        freed_tokens = 0
        remaining = current_tokens

        # Never touch the most recent `keep_recent` turns
        evict_candidates = history[:-keep_recent] if len(history) > keep_recent else []
        kept_tail = history[-keep_recent:] if len(history) > keep_recent else history

        new_head: List[Turn] = []
        for turn in evict_candidates:
            if remaining <= target_tokens:
                new_head.append(turn)
            else:
                freed_tokens += turn.token_count
                remaining -= turn.token_count
                evicted_count += 1
                _log.debug(f"Evicted turn role={turn.role} tokens={turn.token_count}")

        new_history = new_head + kept_tail
        new_utilisation = remaining / max(ceiling, 1)

        _log.info(
            f"Sliding window: evicted={evicted_count} freed={freed_tokens}tok "
            f"new_util={new_utilisation:.2%}"
        )
        return new_history, CompactionReport(
            strategy="sliding-window",
            turns_evicted=evicted_count,
            tokens_freed=freed_tokens,
            new_utilisation=new_utilisation,
        )
