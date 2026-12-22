"""
Memory Promotion Pipeline — Phase 4
====================================
Moves durable facts from ephemeral session memory into global memory stores:
  - UserMemory      → preferences, learned workflows
  - ReflectionMemory → lessons from corrections / failures / regenerations

Design decisions:
  - Heuristic-first: no LLM call required for common signals.
  - Idempotent: running promotion twice on the same session is safe.
  - Compaction: after promotion the per-session episodic file is cleared.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from .logger import get_logger
from .nae_types import EpisodeEntry
from .reflection_memory import LearnedLesson, ReflectionMemory
from .user_memory import UserMemory

_log = get_logger("memory_promoter")


@dataclass
class PromotionResult:
    """Result of promoting one session's memory."""

    preferences_added: int = 0
    workflows_added: int = 0
    lessons_added: int = 0
    episodes_compacted: int = 0
    errors: List[str] = field(default_factory=list)

    def as_dict(self) -> Dict[str, Any]:
        return {
            "preferences_added": self.preferences_added,
            "workflows_added": self.workflows_added,
            "lessons_added": self.lessons_added,
            "episodes_compacted": self.episodes_compacted,
            "errors": list(self.errors),
        }


class MemoryPromoter:
    """
    Promote durable facts from a session snapshot into global memory.

    The promoter is intentionally lightweight: it uses regex/heuristic rules so
    promotion can run on every session delete and app shutdown without an extra
    LLM call. Future iterations can add an LLM-based distillation path behind a
    feature flag.
    """

    # Patterns ordered from most specific to least specific.
    _ALWAYS_USE_PATTERNS = [
        re.compile(r"(?:always|prefer)\s+(?:to\s+)?use\s+([^.\n]+)", re.IGNORECASE),
        re.compile(r"(?:make sure|ensure)\s+(?:to\s+)?use\s+([^.\n]+)", re.IGNORECASE),
        re.compile(r"use\s+([^.\n]+?)\s+(?:from now on|going forward|by default)", re.IGNORECASE),
    ]

    _FILE_FORMAT_PATTERNS = [
        re.compile(r"(?:export|save|download|generate)\s+(?:it|the\s+\w+\s+)?(?:as|in)\s+(?:a\s+|an\s+)?([a-z]+)", re.IGNORECASE),
        re.compile(r"\b(pdf|xlsx|xls|docx|pptx|csv|md|json)\s+format\b", re.IGNORECASE),
        re.compile(r"\bformat\s+(?:is\s+)?(pdf|xlsx|xls|docx|pptx|csv|md|json)\b", re.IGNORECASE),
    ]

    _EMAIL_PATTERN = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b")
    _TEAM_PATTERN = re.compile(r"\b(team\s+[A-Za-z0-9]+)\b", re.IGNORECASE)
    _NAME_PATTERN = re.compile(
        r"\b(?:my name is|call me|i am|i'm)\s+([A-Za-z][A-Za-z\s\-']{0,30})(?:\s+and\s+not\s+|\s*$|\.)",
        re.IGNORECASE,
    )

    _STOP_WORDS = {
        "a", "an", "the", "or", "to", "for", "of", "in", "on", "at", "by",
        "with", "from", "as", "is", "are", "was", "were", "be", "been", "being",
        "my", "your", "our", "me", "you", "us", "i", "we", "they", "them", "it",
        "please", "can", "could", "would", "should", "will", "shall", "may", "might",
        "make", "sure", "use", "using", "used", "colors", "color", "colour", "colours",
    }

    def __init__(
        self,
        user_memory: UserMemory,
        reflection_memory: ReflectionMemory,
    ) -> None:
        self._user_memory = user_memory
        self._reflection_memory = reflection_memory

    def promote_session(
        self,
        session_id: str,
        rolling_summary: str,
        recent_turns_json: str,
        episodes: List[EpisodeEntry],
        signals: Optional[List[Dict[str, Any]]] = None,
    ) -> PromotionResult:
        """
        Promote durable facts from one session into global memory.

        Args:
            session_id: Identifier for logging only.
            rolling_summary: Rolling summary text from ContextManager.
            recent_turns_json: JSON string of recent turns (used for workflow mining).
            episodes: Episodic facts extracted during the session.
            signals: Optional structured signals (corrections, regenerations, etc.).
        """
        result = PromotionResult()
        text = rolling_summary or ""
        signals = signals or []

        try:
            recent_turns = json.loads(recent_turns_json) if recent_turns_json else []
        except Exception as e:
            _log.warn(f"[promote] Failed to parse recent_turns_json: {e}")
            recent_turns = []
            result.errors.append(f"recent_turns_json parse error: {e}")

        # ── Heuristic preference extraction ──────────────────────────────────
        result.preferences_added += self._extract_always_use_preferences(text)
        result.preferences_added += self._extract_format_preferences(text, episodes)
        result.preferences_added += self._extract_factual_preferences(text, episodes)

        # ── Workflow learning ────────────────────────────────────────────────
        workflow_result = self._extract_workflows(recent_turns)
        result.workflows_added += workflow_result

        # ── Reflection lessons from explicit signals ─────────────────────────
        lesson_result = self._extract_lessons_from_signals(session_id, text, signals)
        result.lessons_added += lesson_result

        # ── Compact episodic memory after promotion ──────────────────────────
        result.episodes_compacted = len(episodes)

        _log.info(
            f"[promote] session={session_id} prefs={result.preferences_added} "
            f"workflows={result.workflows_added} lessons={result.lessons_added} "
            f"compacted={result.episodes_compacted}"
        )
        return result

    def _extract_always_use_preferences(self, text: str) -> int:
        """Extract 'always use X' style preferences."""
        added = 0
        for pattern in self._ALWAYS_USE_PATTERNS:
            for match in pattern.finditer(text):
                raw = match.group(1).strip()
                value = self._clean_preference_value(raw)
                if not value or len(value) < 2 or len(value) > 120:
                    continue
                key = self._classify_preference_key(value)
                # Strong explicit directives get a high initial boost so a single
                # clear instruction crosses the recall threshold.
                self._user_memory.update_preference(key, value, signal_strength=0.7)
                added += 1
        return added

    def _extract_format_preferences(self, text: str, episodes: List[EpisodeEntry]) -> int:
        """Extract default export/file format preferences."""
        added = 0
        for pattern in self._FILE_FORMAT_PATTERNS:
            for match in pattern.finditer(text):
                fmt = match.group(1).strip().lower()
                fmt = self._normalise_format(fmt)
                if not fmt:
                    continue
                self._user_memory.update_preference("default_export_format", fmt, signal_strength=0.15)
                added += 1

        # Also look at high-confidence episode values that mention formats.
        for ep in episodes:
            if ep.confidence < 0.7:
                continue
            fmt = self._normalise_format(ep.value)
            if fmt and "format" in f"{ep.predicate} {ep.value}".lower():
                self._user_memory.update_preference("default_export_format", fmt, signal_strength=0.1)
                added += 1
        return added

    def _extract_factual_preferences(self, text: str, episodes: List[EpisodeEntry]) -> int:
        """Extract stable contact/team/email/name facts."""
        added = 0
        # Stronger signal strength for explicit facts so they cross the recall
        # threshold after one clear mention.
        for email in self._EMAIL_PATTERN.findall(text):
            self._user_memory.update_preference(
                "user_fact:email", email, signal_strength=0.8
            )
            added += 1

        for match in self._TEAM_PATTERN.finditer(text):
            team = match.group(1).strip()
            self._user_memory.update_preference(
                "user_fact:team", team, signal_strength=0.75
            )
            added += 1

        for match in self._NAME_PATTERN.finditer(text):
            name = match.group(1).strip().title()
            self._user_memory.update_preference(
                "user_fact:name", name, signal_strength=0.9
            )
            added += 1

        # From episodes
        for ep in episodes:
            if ep.confidence < 0.6:
                continue
            predicate = ep.predicate.lower()
            if any(k in predicate for k in ("email", "contact", "team", "name")):
                key = f"user_fact:{predicate.replace(' ', '_')}"
                self._user_memory.update_preference(key, ep.value, signal_strength=0.7)
                added += 1
        return added

    def _extract_workflows(self, recent_turns: List[Dict[str, Any]]) -> int:
        """
        Mine simple trigger → follow-up workflow patterns.

        Looks for a user turn that asked for something followed by a later user
        turn with a short follow-up request (e.g. "email it", "convert to pptx").
        """
        added = 0
        follow_up_phrases = {
            "email it", "send it", "share it", "export it", "download it",
            "convert to pdf", "convert to pptx", "convert to xlsx",
            "make it a pdf", "make it a pptx", "make it an xlsx",
        }

        user_turns = [
            t for t in recent_turns
            if isinstance(t, dict) and t.get("role") == "user"
        ]
        if len(user_turns) < 2:
            return 0

        for i in range(len(user_turns) - 1):
            trigger_text = str(user_turns[i].get("content", "")).strip()
            follow_text = str(user_turns[i + 1].get("content", "")).strip().lower()
            if len(trigger_text) < 8:
                continue
            trigger_norm = trigger_text.lower()
            # Only treat the follow-up as a workflow step if it looks like a
            # known follow-up phrase and the trigger produced something.
            if any(fu in follow_text for fu in follow_up_phrases):
                # Trim trigger to a concise representative phrase.
                trigger_phrase = self._summarise_trigger(trigger_text)
                self._user_memory.record_workflow(
                    trigger=trigger_phrase,
                    follow_ups=[follow_text],
                    success=True,
                )
                added += 1
        return added

    def _extract_lessons_from_signals(
        self,
        session_id: str,
        text: str,
        signals: List[Dict[str, Any]],
    ) -> int:
        """Convert explicit signals into reflection lessons."""
        added = 0
        for sig in signals:
            sig_type = sig.get("type")
            if sig_type == "user_correction":
                lesson = LearnedLesson(
                    situation=sig.get("context") or text[:500] or f"session {session_id}",
                    action="previous response",
                    outcome="user_correction",
                    correction=str(sig.get("text", "")),
                    confidence=0.95,
                )
                self._reflection_memory.store_lesson(lesson)
                added += 1

            elif sig_type == "artifact_regenerated":
                lesson = LearnedLesson(
                    situation=sig.get("context") or text[:500] or f"session {session_id}",
                    action="generated artifact",
                    outcome="regenerated",
                    correction=str(sig.get("reason", "User requested a different version.")),
                    confidence=0.75,
                )
                self._reflection_memory.store_lesson(lesson)
                added += 1

            elif sig_type == "tool_failure":
                lesson = LearnedLesson(
                    situation=sig.get("context") or text[:500] or f"session {session_id}",
                    action=f"used tool {sig.get('tool', 'unknown')}",
                    outcome="failure",
                    correction=f"Avoid or adjust usage of {sig.get('tool', 'unknown')}: {sig.get('reason', '')}",
                    confidence=0.7,
                )
                self._reflection_memory.store_lesson(lesson)
                added += 1
        return added

    def _clean_preference_value(self, value: str) -> str:
        """
        Normalise a free-text preference value: strip punctuation, remove stop
        words, and preserve simple "X and Y" / "X, Y and Z" lists.
        """
        cleaned = re.sub(r"[^\w\s,]", " ", value)
        words = [w.strip().lower() for w in cleaned.split() if w.strip()]

        # Preserve conjunction/comma-separated descriptive lists (e.g.
        # "orange and green", "formal and professional tone").
        if "and" in words or "," in words:
            filtered = [w for w in words if w not in self._STOP_WORDS]
            if filtered:
                return " ".join(filtered)
            return " ".join(words)

        filtered = [w for w in words if w not in self._STOP_WORDS]
        if not filtered:
            return " ".join(words).lower()
        return " ".join(filtered)

    @staticmethod
    def _classify_preference_key(value: str) -> str:
        """Map a free-text preference value to a stable preference key."""
        value_lower = value.lower()
        if any(k in value_lower for k in ("chart", "color", "colour", "theme")):
            return "chart_color_scheme"
        if any(k in value_lower for k in ("tone", "formal", "casual", "friendly", "professional")):
            return "communication_tone"
        if any(k in value_lower for k in ("python", "pandas", "polars", "sql")):
            return "preferred_tool"
        if any(k in value_lower for k in ("pdf", "xlsx", "docx", "pptx", "csv", "markdown", "json")):
            return "default_export_format"
        return "general_preference"

    @staticmethod
    def _normalise_format(value: str) -> str:
        """Normalise a format string to one of the supported export types."""
        value = value.lower().strip().lstrip(".")
        mapping = {
            "pdf": "pdf", "xlsx": "xlsx", "xls": "xlsx", "excel": "xlsx",
            "docx": "docx", "word": "docx", "pptx": "pptx", "ppt": "pptx",
            "powerpoint": "pptx", "csv": "csv", "md": "markdown", "json": "json",
        }
        return mapping.get(value, "")

    @staticmethod
    def _summarise_trigger(text: str, max_words: int = 8) -> str:
        """Reduce a trigger sentence to a short phrase suitable for workflow matching."""
        cleaned = re.sub(r"[^\w\s]", " ", text)
        words = [w for w in cleaned.lower().split() if w]
        stop_words = {"the", "a", "an", "and", "or", "to", "for", "of", "in", "on", "me"}
        filtered = [w for w in words if w not in stop_words]
        return " ".join(filtered[:max_words]) or " ".join(words[:max_words]) or text


def _episodes_from_dicts(data: List[Dict[str, Any]]) -> List[EpisodeEntry]:
    """Helper: convert raw dicts to EpisodeEntry objects."""
    episodes: List[EpisodeEntry] = []
    for e in data:
        if not isinstance(e, dict):
            continue
        episodes.append(
            EpisodeEntry(
                entity=str(e.get("entity", "")),
                predicate=str(e.get("predicate", "")),
                value=str(e.get("value", "")),
                confidence=float(e.get("confidence", 0.5)),
                turn_index=int(e.get("turn_index", 0)),
            )
        )
    return episodes
