"""
Reflection Memory — Phase 7
===========================
Records lessons learned from task execution outcomes so future similar tasks
benefit from implicit feedback (tool success/failure, artifact edits,
regeneration, etc.). Lessons are stored locally and retrieved before planning.
"""
from __future__ import annotations

import json
import re
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

from .logger import get_logger
from .nae_types import NAEConfig, TaskState

_log = get_logger("reflection_memory")


@dataclass
class LearnedLesson:
    """One distilled lesson learned from a task outcome."""

    situation: str
    action: str
    outcome: str
    correction: str
    confidence: float
    timestamp: float = field(default_factory=time.time)

    def as_dict(self) -> Dict[str, Any]:
        return {
            "situation": self.situation,
            "action": self.action,
            "outcome": self.outcome,
            "correction": self.correction,
            "confidence": self.confidence,
            "timestamp": self.timestamp,
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "LearnedLesson":
        return cls(
            situation=str(data.get("situation", "")),
            action=str(data.get("action", "")),
            outcome=str(data.get("outcome", "")),
            correction=str(data.get("correction", "")),
            confidence=float(data.get("confidence", 0.5)),
            timestamp=float(data.get("timestamp", time.time())),
        )


def _normalise_text(text: str) -> str:
    """Lowercase, strip punctuation, collapse whitespace for matching."""
    text = text.lower()
    text = re.sub(r"[^\w\s]", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def _situation_score(query: str, lesson: LearnedLesson) -> float:
    """Simple keyword overlap score between query and lesson situation."""
    q_tokens = set(_normalise_text(query).split())
    s_tokens = set(_normalise_text(lesson.situation).split())
    if not q_tokens or not s_tokens:
        return 0.0
    intersection = q_tokens & s_tokens
    return len(intersection) / max(len(q_tokens), len(s_tokens))


class ReflectionMemory:
    """
    In-memory + JSON-backed store for learned lessons.

    Lessons survive process restart via a JSON file under the user data dir.
    No cloud sync; purely local.
    """

    def __init__(self, config: NAEConfig) -> None:
        self._config = config
        self._lessons: List[LearnedLesson] = []
        self._lock = threading.Lock()
        self._path = self._resolve_path()
        self.load()

    def _resolve_path(self) -> Path:
        base = self._config.user_data_dir or "/tmp"
        path = Path(base) / "memory" / "reflection_lessons.json"
        return path

    def load(self) -> None:
        """Load lessons from disk. Safe to call multiple times."""
        path = self._resolve_path()
        if not path.exists():
            return
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            lessons = [LearnedLesson.from_dict(item) for item in data.get("lessons", [])]
            with self._lock:
                self._lessons = lessons
            _log.info(f"Loaded {len(lessons)} reflection lessons from {path}")
        except Exception as e:
            _log.warn(f"Failed to load reflection memory from {path}: {e}")

    def persist(self) -> None:
        """Persist lessons to disk."""
        path = self._resolve_path()
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            with self._lock:
                payload = {"lessons": [l.as_dict() for l in self._lessons]}
            with open(path, "w", encoding="utf-8") as f:
                json.dump(payload, f, ensure_ascii=False, indent=2)
        except Exception as e:
            _log.warn(f"Failed to persist reflection memory to {path}: {e}")

    def store_lesson(self, lesson: LearnedLesson) -> None:
        """Store a new lesson, promoting confidence if a matching one exists."""
        should_persist = False
        with self._lock:
            # Look for an existing similar lesson and promote its confidence
            for existing in self._lessons:
                if (
                    _normalise_text(existing.situation)
                    == _normalise_text(lesson.situation)
                    and _normalise_text(existing.action)
                    == _normalise_text(lesson.action)
                    and _normalise_text(existing.correction)
                    == _normalise_text(lesson.correction)
                ):
                    existing.confidence = min(1.0, existing.confidence + lesson.confidence)
                    existing.timestamp = time.time()
                    existing.outcome = lesson.outcome
                    should_persist = True
                    break
            else:
                self._lessons.append(lesson)
                # Keep newest first, cap total size
                self._lessons.sort(key=lambda l: l.timestamp, reverse=True)
                self._lessons = self._lessons[: self._config.episodic_memory_max_episodes]
                should_persist = True
        if should_persist:
            self.persist()

    def retrieve_lessons(self, query: str, top_k: int = 5) -> List[LearnedLesson]:
        """Return the most relevant lessons for the given query."""
        with self._lock:
            scored = [(l, _situation_score(query, l)) for l in self._lessons]
        scored.sort(key=lambda x: (x[1], x[0].confidence), reverse=True)
        return [l for l, score in scored[:top_k] if score > 0]

    def reflect_on_task(
        self,
        task_state: TaskState,
        implicit_signals: Optional[List[Dict[str, Any]]] = None,
    ) -> Optional[LearnedLesson]:
        """
        Derive a lesson from the completed (or failed) task state.

        `implicit_signals` can carry structured feedback such as:
          - {"type": "tool_success", "tool": "..."}
          - {"type": "tool_failure", "tool": "...", "reason": "..."}
          - {"type": "artifact_edited", "original": "...", "edited": "..."}
          - {"type": "artifact_regenerated", "reason": "..."}
          - {"type": "user_correction", "text": "..."}
        """
        signals = implicit_signals or []
        failures = [s for s in signals if s.get("type") == "tool_failure"]
        successes = [s for s in signals if s.get("type") == "tool_success"]
        edits = [s for s in signals if s.get("type") == "artifact_edited"]
        regenerations = [s for s in signals if s.get("type") == "artifact_regenerated"]
        corrections = [s for s in signals if s.get("type") == "user_correction"]

        # Highest-confidence signal first
        if corrections:
            sig = corrections[0]
            return LearnedLesson(
                situation=task_state.original_goal,
                action="previous response",
                outcome="user_correction",
                correction=str(sig.get("text", "")),
                confidence=0.95,
            )

        if edits:
            sig = edits[0]
            original = str(sig.get("original", ""))[:500]
            edited = str(sig.get("edited", ""))[:500]
            correction = self._infer_edit_correction(original, edited)
            return LearnedLesson(
                situation=task_state.original_goal,
                action="generated artifact",
                outcome="user_edited",
                correction=correction,
                confidence=0.9,
            )

        if regenerations:
            sig = regenerations[0]
            return LearnedLesson(
                situation=task_state.original_goal,
                action="generated artifact",
                outcome="regenerated",
                correction=str(sig.get("reason", "User requested a different version.")),
                confidence=0.75,
            )

        if failures:
            # Prefer the first failing tool; suggest trying a different approach
            sig = failures[0]
            return LearnedLesson(
                situation=task_state.original_goal,
                action=f"used tool {sig.get('tool', 'unknown')}",
                outcome="failure",
                correction=f"Avoid or adjust usage of {sig.get('tool', 'unknown')}: {sig.get('reason', '')}",
                confidence=0.7,
            )

        if successes and task_state.status == "completed":
            sig = successes[0]
            return LearnedLesson(
                situation=task_state.original_goal,
                action=f"used tool {sig.get('tool', 'unknown')}",
                outcome="success",
                correction="This tool/approach worked well for this task; consider reusing it.",
                confidence=0.6,
            )

        return None

    def _infer_edit_correction(self, original: str, edited: str) -> str:
        """Infer a textual correction from an artifact edit diff."""
        # Very lightweight: mention that user changed the artifact and include a
        # short prefix of the edited version as the preferred form.
        if not edited:
            return "User edited the generated artifact; exact preference unknown."
        return f"User preferred version: {edited[:200].strip()}{'…' if len(edited) > 200 else ''}"


def format_lessons(lessons: List[LearnedLesson]) -> str:
    """Format lessons for injection into a system prompt."""
    if not lessons:
        return ""
    lines = ["[LEARNED LESSONS]"]
    for i, lesson in enumerate(lessons, 1):
        lines.append(
            f"{i}. Situation: {lesson.situation}\n"
            f"   Action: {lesson.action}\n"
            f"   Outcome: {lesson.outcome}\n"
            f"   Correction: {lesson.correction}"
        )
    lines.append("[/LEARNED LESSONS]")
    return "\n".join(lines)
