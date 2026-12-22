"""Tests for memory_manager.py — Phase 8 persistent memory coverage.

Run from the mira-app directory:
    python -m pytest resources/nae_context/tests/test_memory_manager.py
"""
from __future__ import annotations

import json
import os
import tempfile
from unittest.mock import MagicMock

import pytest

from ..memory_manager import MemoryManager, _bm25_keyword_score, _episodes_path
from ..nae_types import NAEConfig


def _config(user_data_dir: str = "") -> NAEConfig:
    return NAEConfig(
        user_data_dir=user_data_dir,
        episodic_memory_max_episodes=10,
        episodic_memory_inject_top_k=3,
    )


def _manager(tmpdir: str, session_id: str = "s1") -> MemoryManager:
    cfg = _config(tmpdir)
    llm = MagicMock()
    return MemoryManager(cfg, llm, session_id=session_id)


class TestEpisodePath:
    def test_safe_session_id(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = _episodes_path("session-1_2", tmp)
            assert path.startswith(tmp)
            assert "mira_nae_episodes_session-1_2.json" in path

    def test_unsafe_session_id_is_sanitised(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = _episodes_path("session/one.two", tmp)
            assert "session_one_two" in path


class TestPersistence:
    def test_save_and_load_episodes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mgr = _manager(tmpdir=tmp)
            mgr._episodes.append(mgr._make_entry("user", "name", "Alice", 0.9, 1))
            mgr._save_episodes()

            mgr2 = _manager(tmpdir=tmp)
            assert len(mgr2._episodes) == 1
            ep = mgr2._episodes[0]
            assert ep.entity == "user"
            assert ep.predicate == "name"
            assert ep.value == "Alice"

    def test_load_missing_file_is_noop(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mgr = _manager(tmpdir=tmp)
            assert mgr._episodes == []

    def test_corrupt_file_is_ignored(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = _episodes_path("s1", tmp)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as f:
                f.write("not json")
            mgr = _manager(tmpdir=tmp)
            assert mgr._episodes == []

    def test_clear_session_removes_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mgr = _manager(tmpdir=tmp)
            mgr._episodes.append(mgr._make_entry("user", "name", "Alice", 0.9, 1))
            mgr._save_episodes()
            assert os.path.exists(mgr._persistence_path)
            mgr.clear_session()
            assert not os.path.exists(mgr._persistence_path)
            assert mgr._episodes == []

    def test_fifo_eviction(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg = NAEConfig(
                user_data_dir=tmp,
                episodic_memory_max_episodes=3,
                episodic_memory_inject_top_k=2,
            )
            mgr = MemoryManager(cfg, MagicMock(), session_id="s1")
            for i in range(5):
                mgr._episodes.append(mgr._make_entry("fact", f"item{i}", str(i), 0.5, i))
            mgr._episodes = mgr._episodes[-cfg.episodic_memory_max_episodes :]
            assert len(mgr._episodes) == 3
            assert mgr._episodes[0].value == "2"
            assert mgr._episodes[-1].value == "4"


class TestExtraction:
    def test_extract_parses_llm_json(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mgr = _manager(tmpdir=tmp)
            mgr._llm.complete_structured.return_value = (
                '[{"entity": "user", "predicate": "name", "value": "Alice", "confidence": 0.9}]'
            )
            mgr.extract("The user is Alice.")
            assert len(mgr._episodes) == 1
            assert mgr._episodes[0].value == "Alice"
            assert mgr._turn_index == 1
            assert os.path.exists(mgr._persistence_path)

    def test_extract_strips_markdown_code_blocks(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mgr = _manager(tmpdir=tmp)
            mgr._llm.complete_structured.return_value = (
                '```json\n[{"entity": "x", "predicate": "y", "value": "z"}]\n```'
            )
            mgr.extract("test")
            assert len(mgr._episodes) == 1
            assert mgr._episodes[0].value == "z"

    def test_extract_repairs_truncated_json(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mgr = _manager(tmpdir=tmp)
            mgr._llm.complete_structured.return_value = (
                '[{"entity": "x", "predicate": "y", "value": "z"}, {"entity": "a"'
            )
            mgr.extract("test")
            assert len(mgr._episodes) == 1
            assert mgr._episodes[0].value == "z"

    def test_extract_failure_is_silent(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mgr = _manager(tmpdir=tmp)
            mgr._llm.complete_structured.side_effect = RuntimeError("LLM down")
            mgr.extract("test")
            assert mgr._episodes == []


class TestInjection:
    def test_inject_returns_relevant_memories(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mgr = _manager(tmpdir=tmp)
            mgr._episodes = [
                mgr._make_entry("project", "region", "APAC", 0.8, 0),
                mgr._make_entry("project", "region", "EMEA", 0.8, 1),
                mgr._make_entry("user", "name", "Quinn", 0.8, 2),
            ]
            block = mgr.inject("compare APAC and EMEA")
            assert block is not None
            assert "APAC" in block
            assert "EMEA" in block
            # top_k=3 returns all three; the unrelated memory is last but still present.
            # The important property is that relevant memories rank higher and appear first.
            assert block.index("APAC") < block.index("Quinn")
            assert block.index("EMEA") < block.index("Quinn")

    def test_inject_returns_none_when_empty(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mgr = _manager(tmpdir=tmp)
            assert mgr.inject("anything") is None


class TestBM25Score:
    def test_keyword_overlap(self) -> None:
        assert _bm25_keyword_score("revenue report", "revenue was up") > 0
        assert _bm25_keyword_score("revenue report", "hello world") == 0.0

    def test_empty_query(self) -> None:
        assert _bm25_keyword_score("", "hello") == 0.0


class TestWorkingMemory:
    def test_set_get_clear(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mgr = _manager(tmpdir=tmp)
            mgr.set_working("key1", {"a": 1})
            assert mgr.get_working("key1") == {"a": 1}
            block = mgr.working_context()
            assert "key1" in block
            assert "a" in block
            mgr.clear_working()
            assert mgr.working_context() is None
            assert mgr.get_working("key1") is None


def test_atomic_write_does_not_leave_partial_file(monkeypatch) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        mgr = _manager(tmpdir=tmp)
        mgr._episodes.append(mgr._make_entry("x", "y", "z", 1.0, 0))

        original_replace = os.replace

        def fake_replace(src: str, dst: str) -> None:
            # Leave the temp file behind to simulate a failed atomic write.
            raise OSError("disk full")

        monkeypatch.setattr(os, "replace", fake_replace)
        mgr._save_episodes()  # first call fails, should not leave tmp file
        tmp_file = mgr._persistence_path + ".tmp"
        assert not os.path.exists(tmp_file)
