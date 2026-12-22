"""
User Memory — Phase 10
======================
Persists global user preferences learned from implicit signals across all
sessions. Preferences only influence prompts once their confidence exceeds a
tunable threshold, preventing one-off behaviour from becoming permanent.

Storage:
    <user_data_dir>/memory/user_memory.json

Structure:
{
  "preferences": {
    "default_report_format": {"value": "pdf", "confidence": 0.85},
    "chart_color_scheme": {"value": "corporate", "confidence": 0.6}
  },
  "learned_workflows": [
    {
      "trigger": "generate report from excel",
      "follow_ups": ["email it", "convert to pptx"],
      "used_count": 5,
      "success_count": 4
    }
  ]
}
"""
from __future__ import annotations

import json
import os
import tempfile
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

from .logger import get_logger

_log = get_logger("user_memory")

_DEFAULT_CONFIDENCE_THRESHOLD = 0.6


@dataclass
class UserPreference:
    value: str
    confidence: float
    updated_at: float = field(default_factory=time.time)

    def as_dict(self) -> Dict[str, Any]:
        return {
            "value": self.value,
            "confidence": self.confidence,
            "updated_at": self.updated_at,
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "UserPreference":
        return cls(
            value=str(data.get("value", "")),
            confidence=float(data.get("confidence", 0.0)),
            updated_at=float(data.get("updated_at", time.time())),
        )


@dataclass
class LearnedWorkflow:
    trigger: str
    follow_ups: List[str]
    used_count: int = 1
    success_count: int = 0

    def as_dict(self) -> Dict[str, Any]:
        return {
            "trigger": self.trigger,
            "follow_ups": list(self.follow_ups),
            "used_count": self.used_count,
            "success_count": self.success_count,
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "LearnedWorkflow":
        return cls(
            trigger=str(data.get("trigger", "")),
            follow_ups=list(data.get("follow_ups", [])),
            used_count=int(data.get("used_count", 1)),
            success_count=int(data.get("success_count", 0)),
        )


class UserMemory:
    """Global user memory store backed by a local JSON file."""

    def __init__(
        self,
        user_data_dir: str = "",
        confidence_threshold: float = _DEFAULT_CONFIDENCE_THRESHOLD,
    ) -> None:
        self._user_data_dir = user_data_dir or tempfile.gettempdir()
        self._confidence_threshold = confidence_threshold
        self._lock = threading.Lock()
        self._preferences: Dict[str, UserPreference] = {}
        self._workflows: List[LearnedWorkflow] = []
        self._path = self._resolve_path()
        self.load()

    def _resolve_path(self) -> Path:
        return Path(self._user_data_dir) / "memory" / "user_memory.json"

    def load(self) -> None:
        """Load user memory from disk; safe to call multiple times."""
        path = self._path
        if not path.exists():
            return
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            prefs = {
                k: UserPreference.from_dict(v)
                for k, v in data.get("preferences", {}).items()
            }
            workflows = [
                LearnedWorkflow.from_dict(w) for w in data.get("learned_workflows", [])
            ]
            with self._lock:
                self._preferences = prefs
                self._workflows = workflows
            _log.info(f"Loaded {len(prefs)} preferences and {len(workflows)} workflows from {path}")
        except Exception as e:
            _log.warn(f"Failed to load user memory from {path}: {e}")

    def persist(self) -> None:
        """Persist user memory to disk."""
        path = self._path
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            with self._lock:
                payload = {
                    "preferences": {
                        k: v.as_dict() for k, v in self._preferences.items()
                    },
                    "learned_workflows": [w.as_dict() for w in self._workflows],
                }
            tmp = path.with_suffix(".tmp")
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(payload, f, ensure_ascii=False, indent=2)
            os.replace(tmp, path)
        except Exception as e:
            _log.warn(f"Failed to persist user memory to {path}: {e}")

    def update_preference(
        self,
        key: str,
        value: str,
        signal_strength: float,
    ) -> None:
        """
        Update a global preference with a new signal.

        Matching values increase confidence; conflicting values decrease it.
        Preferences at or above the threshold are injected into prompts.
        """
        with self._lock:
            current = self._preferences.get(key)
            if current is None:
                self._preferences[key] = UserPreference(
                    value=value,
                    confidence=max(0.0, min(1.0, signal_strength)),
                )
            elif current.value == value:
                current.confidence = min(1.0, current.confidence + signal_strength)
                current.updated_at = time.time()
            else:
                current.confidence -= signal_strength
                current.updated_at = time.time()
                if current.confidence <= 0:
                    self._preferences[key] = UserPreference(
                        value=value,
                        confidence=max(0.0, min(1.0, signal_strength)),
                    )
        self.persist()

    def get_preference(self, key: str) -> Optional[UserPreference]:
        """Return a preference only if it meets the confidence threshold."""
        with self._lock:
            pref = self._preferences.get(key)
        if pref and pref.confidence >= self._confidence_threshold:
            return pref
        return None

    def list_preferences(self) -> Dict[str, UserPreference]:
        """Return all preferences that meet the confidence threshold."""
        with self._lock:
            return {
                k: v for k, v in self._preferences.items()
                if v.confidence >= self._confidence_threshold
            }

    def record_workflow(
        self,
        trigger: str,
        follow_ups: List[str],
        success: bool = True,
    ) -> None:
        """Record or update a learned follow-up workflow pattern."""
        trigger_norm = trigger.lower().strip()
        with self._lock:
            for wf in self._workflows:
                if wf.trigger.lower().strip() == trigger_norm:
                    wf.used_count += 1
                    if success:
                        wf.success_count += 1
                    for fu in follow_ups:
                        if fu.lower().strip() not in {x.lower().strip() for x in wf.follow_ups}:
                            wf.follow_ups.append(fu)
                    break
            else:
                self._workflows.append(
                    LearnedWorkflow(
                        trigger=trigger,
                        follow_ups=list(follow_ups),
                        used_count=1,
                        success_count=1 if success else 0,
                    )
                )
        self.persist()

    def find_workflows(self, query: str, top_k: int = 3) -> List[LearnedWorkflow]:
        """Return learned workflows whose trigger overlaps with the query."""
        query_tokens = set(query.lower().split())
        scored: List[tuple] = []
        with self._lock:
            for wf in self._workflows:
                trigger_tokens = set(wf.trigger.lower().split())
                overlap = query_tokens & trigger_tokens
                score = len(overlap) / max(len(query_tokens), 1)
                scored.append((score, wf))
        scored.sort(key=lambda x: x[0], reverse=True)
        return [wf for score, wf in scored[:top_k] if score > 0]

    def format_preferences(self) -> str:
        """Return a system-prompt block of confident preferences."""
        prefs = self.list_preferences()
        if not prefs:
            return ""
        lines = ["[USER PREFERENCES]"]
        for key, pref in prefs.items():
            lines.append(f"- {key}: {pref.value} (confidence {pref.confidence:.0%})")
        lines.append("[/USER PREFERENCES]")
        return "\n".join(lines)

    def format_workflows(self, query: str = "") -> str:
        """Return a system-prompt block of relevant learned workflows."""
        workflows = self.find_workflows(query) if query else []
        if not workflows:
            return ""
        lines = ["[LEARNED WORKFLOWS]"]
        for wf in workflows:
            follow = ", ".join(wf.follow_ups) if wf.follow_ups else "none recorded"
            rate = wf.success_count / max(wf.used_count, 1)
            lines.append(
                f"- After '{wf.trigger}', users often ask: {follow} "
                f"(success rate {rate:.0%})"
            )
        lines.append("[/LEARNED WORKFLOWS]")
        return "\n".join(lines)

    def clear(self) -> None:
        """Remove all stored user memory from memory and disk."""
        with self._lock:
            self._preferences.clear()
            self._workflows.clear()
        try:
            if self._path.exists():
                self._path.unlink()
        except Exception:
            pass
