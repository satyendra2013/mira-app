"""
NAE Memory Manager
==================
Two-tier memory:
  - Episodic: key facts extracted after each assistant turn, injected top-K next turn
  - Working:  mutable scratchpad cleared at turn boundary once consumed

Episodic memory is persisted to a per-session JSON file so facts survive
process restarts and session evictions.
"""
from __future__ import annotations

import json
import os
import tempfile
import time
from typing import Any, Dict, List, Optional, TYPE_CHECKING

from .logger import get_logger
from .nae_prompts import MEMORY_EXTRACTION_PROMPT
from .nae_types import EpisodeEntry, NAEConfig

if TYPE_CHECKING:
    from .llm_client import LLMClient

_log = get_logger("memory_manager")
_cleanup_done = False  # run orphan cleanup only once per process


def _bm25_keyword_score(query: str, text: str) -> float:
    """Simple keyword overlap score for episode relevance."""
    import re
    qw = set(re.findall(r"[a-zA-Z0-9]+", query.lower()))
    tw = set(re.findall(r"[a-zA-Z0-9]+", text.lower()))
    if not qw:
        return 0.0
    overlap = qw & tw
    return len(overlap) / len(qw)


def _episodes_path(session_id: str, user_data_dir: str = "") -> str:
    """Return the file path used to persist episodes for a given session."""
    safe_id = "".join(c if c.isalnum() or c in "-_" else "_" for c in session_id)
    base_dir = os.path.join(user_data_dir, "memory") if user_data_dir else tempfile.gettempdir()
    os.makedirs(base_dir, exist_ok=True)
    return os.path.join(base_dir, f"mira_nae_episodes_{safe_id}.json")


def _cleanup_old_episode_files(max_age_days: int = 7, user_data_dir: str = "") -> None:
    """Delete episodic memory files older than max_age_days. Called once on startup."""
    try:
        scan_dir = os.path.join(user_data_dir, "memory") if user_data_dir else tempfile.gettempdir()
        cutoff = time.time() - max_age_days * 86400
        for fname in os.listdir(scan_dir):
            if fname.startswith("mira_nae_episodes_") and fname.endswith(".json"):
                fpath = os.path.join(scan_dir, fname)
                try:
                    if os.path.getmtime(fpath) < cutoff:
                        os.remove(fpath)
                        _log.debug(f"Cleaned up old episode file: {fname}")
                except Exception:
                    pass
    except Exception:
        pass


class MemoryManager:
    """
    Manages episodic and working memory for a single NAE session.
    """

    def __init__(self, config: NAEConfig, llm_client: "LLMClient", session_id: str = "") -> None:
        global _cleanup_done
        self._config = config
        self._llm = llm_client
        self._session_id = session_id
        self._user_data_dir = config.user_data_dir or ""
        self._persistence_path = _episodes_path(session_id, self._user_data_dir) if session_id else None
        self._episodes: List[EpisodeEntry] = []
        self._working: Dict[str, Any] = {}
        self._turn_index: int = 0

        if not _cleanup_done:
            _cleanup_done = True
            _cleanup_old_episode_files(user_data_dir=self._user_data_dir)

        # Load persisted episodes if available
        if self._persistence_path:
            self._load_episodes()

    @staticmethod
    def _make_entry(
        entity: str,
        predicate: str,
        value: str,
        confidence: float,
        turn_index: int,
    ) -> EpisodeEntry:
        """Public helper for constructing EpisodeEntry instances in tests."""
        return EpisodeEntry(
            entity=entity,
            predicate=predicate,
            value=value,
            confidence=confidence,
            turn_index=turn_index,
        )

    def _load_episodes(self) -> None:
        """Load episodes from the persistence file (silently ignore if missing/corrupt)."""
        path = self._persistence_path
        if not path or not os.path.exists(path):
            return
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            episodes = []
            for e in data.get("episodes", []):
                episodes.append(EpisodeEntry(
                    entity=str(e.get("entity", "")),
                    predicate=str(e.get("predicate", "")),
                    value=str(e.get("value", "")),
                    confidence=float(e.get("confidence", 0.5)),
                    turn_index=int(e.get("turn_index", 0)),
                ))
            self._episodes = episodes
            self._turn_index = data.get("turn_index", 0)
            _log.info(f"Loaded {len(episodes)} persisted episodes for session {self._session_id}")
        except Exception as exc:
            _log.warn(f"Failed to load persisted episodes (non-fatal): {exc}")

    def _save_episodes(self) -> None:
        """Persist current episodes to disk (silently ignore failures)."""
        path = self._persistence_path
        if not path:
            return
        tmp = path + ".tmp"
        try:
            data = {
                "session_id": self._session_id,
                "turn_index": self._turn_index,
                "episodes": [
                    {
                        "entity": e.entity,
                        "predicate": e.predicate,
                        "value": e.value,
                        "confidence": e.confidence,
                        "turn_index": e.turn_index,
                    }
                    for e in self._episodes
                ],
            }
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False)
            os.replace(tmp, path)  # atomic write
        except Exception as exc:
            _log.warn(f"Failed to persist episodes (non-fatal): {exc}")
        finally:
            # Ensure a failed atomic write does not leave a partial temp file behind.
            try:
                if os.path.exists(tmp):
                    os.remove(tmp)
            except Exception:
                pass

    # ── Episodic memory ───────────────────────────────────────────────────────

    def extract(self, turn_content: str) -> None:
        """
        Extract episodic memory entries from a completed assistant turn.
        Runs a lightweight LLM call; failures are silently swallowed.
        """
        try:
            prompt = MEMORY_EXTRACTION_PROMPT.format(turn_content=turn_content[:3000])
            raw = self._llm.complete_structured(
                messages=[{"role": "user", "content": prompt}],
                max_tokens=1024,  # was 512 — increase to prevent JSON truncation
                temperature=0.1,
            )
            # Strip markdown code blocks if present
            raw_clean = raw.strip()
            if raw_clean.startswith("```"):
                lines = raw_clean.split("\n")
                raw_clean = "\n".join(lines[1:-1]) if len(lines) > 2 else raw_clean

            # Repair truncated JSON arrays: if the LLM hit the token limit mid-array,
            # find the last complete object and close the array.
            raw_clean = raw_clean.strip()
            if raw_clean and not raw_clean.endswith(']'):
                last_close = raw_clean.rfind('}')
                if last_close != -1:
                    raw_clean = raw_clean[:last_close + 1] + ']'
                else:
                    return  # No complete JSON object found

            entries = json.loads(raw_clean)
            if not isinstance(entries, list):
                return

            new_episodes = []
            for e in entries:
                if not isinstance(e, dict):
                    continue
                ep = EpisodeEntry(
                    entity=str(e.get("entity", "")),
                    predicate=str(e.get("predicate", "")),
                    value=str(e.get("value", "")),
                    confidence=float(e.get("confidence", 0.5)),
                    turn_index=self._turn_index,
                )
                new_episodes.append(ep)

            self._episodes.extend(new_episodes)
            # FIFO eviction
            max_ep = self._config.episodic_memory_max_episodes
            if len(self._episodes) > max_ep:
                self._episodes = self._episodes[-max_ep:]

            self._turn_index += 1
            _log.debug(f"Extracted {len(new_episodes)} episodes, total={len(self._episodes)}")
            self._save_episodes()
        except Exception as e:
            _log.warn(f"Memory extraction failed (non-fatal): {e}")

    def inject(self, query: str) -> Optional[str]:
        """
        Return a formatted memory block for the top-K most relevant episodes,
        or None if there are no episodes.
        """
        if not self._episodes:
            return None

        top_k = self._config.episodic_memory_inject_top_k
        scored = [
            (
                _bm25_keyword_score(query, f"{e.entity} {e.predicate} {e.value}"),
                e,
            )
            for e in self._episodes
        ]
        scored.sort(key=lambda x: -x[0])
        top = [e for _, e in scored[:top_k]]

        lines = [f"- {e.entity}: {e.predicate} = {e.value}" for e in top]
        return "Relevant memories from this session:\n" + "\n".join(lines)

    # ── Working memory ────────────────────────────────────────────────────────

    def set_working(self, key: str, value: Any) -> None:
        self._working[key] = value

    def get_working(self, key: str) -> Any:
        return self._working.get(key)

    def clear_working(self) -> None:
        self._working.clear()

    def working_context(self) -> Optional[str]:
        """Return the working memory as a formatted block, or None if empty."""
        if not self._working:
            return None
        lines = [f"- {k}: {json.dumps(v, default=str)[:200]}" for k, v in self._working.items()]
        return "Working memory:\n" + "\n".join(lines)

    def clear_session(self) -> None:
        """Reset everything for a new session and remove the persistence file."""
        self._episodes.clear()
        self._working.clear()
        self._turn_index = 0
        if self._persistence_path and os.path.exists(self._persistence_path):
            try:
                os.remove(self._persistence_path)
            except Exception:
                pass
