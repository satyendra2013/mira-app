"""
Unit tests for memory_retriever.py.
"""
import json
import os
import sys
import tempfile

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "resources"))

from nae_context.memory_retriever import MemoryRetriever, _keyword_score
from nae_context.memory_manager import MemoryManager
from nae_context.reflection_memory import ReflectionMemory
from nae_context.user_memory import UserMemory
from nae_context.nae_types import NAEConfig


def _make_retriever():
    tmpdir = tempfile.mkdtemp()
    cfg = NAEConfig(user_data_dir=tmpdir)
    llm = object()  # MemoryManager.extract() won't be called in these tests
    memory = MemoryManager(cfg, llm, session_id="s1")  # type: ignore[arg-type]
    reflection = ReflectionMemory(cfg)
    user_memory = UserMemory(tmpdir)
    return MemoryRetriever(memory, reflection, user_memory), memory, reflection, user_memory


def test_keyword_score_basic():
    assert _keyword_score("sales report", "sales data for q1 report") > 0
    assert _keyword_score("sales report", "unrelated physics text") == 0


def test_retrieve_reflection_lesson():
    retriever, memory, reflection, user_memory = _make_retriever()
    from nae_context.reflection_memory import LearnedLesson
    reflection.store_lesson(
        LearnedLesson(
            situation="sales report",
            action="generated pdf",
            outcome="user wanted xlsx",
            correction="Prefer Excel for tabular data.",
            confidence=0.9,
        )
    )
    items = retriever.retrieve("create a sales report", top_k=5)
    assert any("Excel" in item.text for item in items)


def test_retrieve_user_preference():
    retriever, memory, reflection, user_memory = _make_retriever()
    user_memory.update_preference("default_export_format", "xlsx", signal_strength=0.8)
    items = retriever.retrieve("export the report", top_k=5)
    assert any("xlsx" in item.text for item in items)


def test_retrieve_episodes():
    retriever, memory, reflection, user_memory = _make_retriever()
    memory._episodes.append(
        memory._make_entry("user", "team", "Alpha Squad", 0.8, 0)
    )
    items = retriever.retrieve("who is on the team", top_k=5)
    assert any("Alpha Squad" in item.text for item in items)


def test_deduplication():
    retriever, memory, reflection, user_memory = _make_retriever()
    user_memory.update_preference("default_export_format", "pdf", signal_strength=0.8)
    memory._episodes.append(
        memory._make_entry("user", "default_export_format", "pdf", 0.8, 0)
    )
    items = retriever.retrieve("export as pdf", top_k=5)
    texts = [item.text for item in items]
    # Should keep only one of the near-duplicate entries.
    assert texts.count("default_export_format: pdf") == 1


def test_format_memory_block():
    retriever, memory, reflection, user_memory = _make_retriever()
    user_memory.update_preference("chart_color_scheme", "red", signal_strength=0.8)
    block = retriever.format_memory_block("use red charts")
    assert block is not None
    assert "[MEMORY]" in block
    assert "[/MEMORY]" in block
    assert "red" in block


def test_retrieve_respects_top_k():
    retriever, memory, reflection, user_memory = _make_retriever()
    for i in range(20):
        memory._episodes.append(
            memory._make_entry("entity", f"predicate_{i}", f"value_{i}", 0.9, i)
        )
    items = retriever.retrieve("entity", top_k=5)
    assert len(items) <= 5
