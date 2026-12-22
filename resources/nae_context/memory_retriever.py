"""
Memory Retriever
==========================
Retrieves and ranks the most relevant global memories for the current query.

Combines:
  - Reflection lessons
  - User preferences
  - Episodic session facts
  - Project conventions

Outputs a single formatted [MEMORY] block for the system prompt. Uses a simple
BM25-style keyword score for ranking and a confidence threshold for preferences.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

from .logger import get_logger
from .memory_manager import MemoryManager
from .reflection_memory import ReflectionMemory
from .user_memory import UserMemory

_log = get_logger("memory_retriever")


@dataclass
class MemoryItem:
    """One ranked memory item ready for formatting."""

    source: str  # 'lesson' | 'preference' | 'episode' | 'convention'
    text: str
    score: float
    metadata: Dict[str, Any] = field(default_factory=dict)


def _normalise(text: str) -> str:
    text = text.lower()
    text = re.sub(r"[^\w\s]", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def _keyword_score(query: str, text: str) -> float:
    """Simple keyword overlap score between query and text."""
    q_tokens = set(_normalise(query).split())
    t_tokens = set(_normalise(text).split())
    if not q_tokens or not t_tokens:
        return 0.0
    stop_words = {"the", "a", "an", "and", "or", "to", "of", "in", "on", "is", "it", "for"}
    q_tokens -= stop_words
    t_tokens -= stop_words
    if not q_tokens:
        return 0.0
    overlap = q_tokens & t_tokens
    return len(overlap) / len(q_tokens)


def _combine_scores(query: str, memory_text: str, base_confidence: float) -> float:
    """Combine keyword relevance with stored confidence."""
    relevance = _keyword_score(query, memory_text)
    # Confidence acts as a minimum floor and a multiplier.
    return max(relevance, base_confidence * 0.5) + (relevance * base_confidence * 0.5)


class MemoryRetriever:
    """
    Unified retrieval for global memory sources.

    Mirrors the combined-score approach: rank by
    relevance to the current query, deduplicate near-identical items, and keep
    only the top-K most useful memories so the context window is not bloated.
    """

    def __init__(
        self,
        memory_manager: MemoryManager,
        reflection_memory: ReflectionMemory,
        user_memory: UserMemory,
    ) -> None:
        self._memory = memory_manager
        self._reflection = reflection_memory
        self._user_memory = user_memory

    def retrieve(
        self,
        query: str,
        top_k: int = 10,
        include_episodes: bool = True,
        include_lessons: bool = True,
        include_preferences: bool = True,
    ) -> List[MemoryItem]:
        """
        Return a ranked, deduplicated list of memory items for the query.
        """
        items: List[MemoryItem] = []

        if include_lessons:
            try:
                lessons = self._reflection.retrieve_lessons(query, top_k=top_k)
                for lesson in lessons:
                    text = (
                        f"Situation: {lesson.situation}\n"
                        f"Action: {lesson.action}\n"
                        f"Outcome: {lesson.outcome}\n"
                        f"Correction: {lesson.correction}"
                    )
                    score = _combine_scores(query, text, lesson.confidence)
                    items.append(
                        MemoryItem(
                            source="lesson",
                            text=text,
                            score=score,
                            metadata={"confidence": lesson.confidence},
                        )
                    )
            except Exception as e:
                _log.warn(f"Memory retrieval: reflection lessons failed: {e}")

        if include_preferences:
            try:
                prefs = self._user_memory.list_preferences()
                for key, pref in prefs.items():
                    text = f"{key}: {pref.value}"
                    score = _combine_scores(query, text, pref.confidence)
                    items.append(
                        MemoryItem(
                            source="preference",
                            text=text,
                            score=score,
                            metadata={"confidence": pref.confidence},
                        )
                    )

                workflows = self._user_memory.find_workflows(query, top_k=3)
                for wf in workflows:
                    rate = wf.success_count / max(wf.used_count, 1)
                    text = f"After '{wf.trigger}', users often ask: {', '.join(wf.follow_ups)}"
                    score = _keyword_score(query, wf.trigger) * rate
                    items.append(
                        MemoryItem(
                            source="preference",
                            text=text,
                            score=score,
                            metadata={"success_rate": rate},
                        )
                    )
            except Exception as e:
                _log.warn(f"Memory retrieval: user preferences failed: {e}")

        if include_episodes:
            try:
                episode_block = self._memory.inject(query)
                if episode_block:
                    for line in episode_block.splitlines():
                        line = line.strip()
                        if line.startswith("-"):
                            line = line[1:].strip()
                        if not line:
                            continue
                        score = _keyword_score(query, line)
                        items.append(
                            MemoryItem(
                                source="episode",
                                text=line,
                                score=score,
                            )
                        )
            except Exception as e:
                _log.warn(f"Memory retrieval: episodes failed: {e}")

        # Rank by combined score.
        items.sort(key=lambda x: x.score, reverse=True)

        # Deduplicate near-identical text.
        seen: set[str] = set()
        deduped: List[MemoryItem] = []
        for item in items:
            normalised = _normalise(item.text)
            if normalised and normalised not in seen:
                seen.add(normalised)
                deduped.append(item)

        return deduped[:top_k]

    def format_memory_block(
        self,
        query: str,
        top_k: int = 10,
        include_episodes: bool = True,
        include_lessons: bool = True,
        include_preferences: bool = True,
    ) -> Optional[str]:
        """
        Return a single formatted [MEMORY] block, or None if nothing relevant.
        """
        items = self.retrieve(
            query,
            top_k=top_k,
            include_episodes=include_episodes,
            include_lessons=include_lessons,
            include_preferences=include_preferences,
        )
        if not items:
            return None

        lines: List[str] = ["[MEMORY]"]
        for item in items:
            prefix = item.source.capitalize()
            lines.append(f"- [{prefix}] {item.text}")
        lines.append("[/MEMORY]")
        return "\n".join(lines)
