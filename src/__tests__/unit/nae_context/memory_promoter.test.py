"""
Unit tests for memory_promoter.py.
Run with: python -m pytest src/__tests__/unit/nae_context/memory_promoter.test.py
"""
import json
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "resources"))

from nae_context.memory_promoter import MemoryPromoter, _episodes_from_dicts
from nae_context.user_memory import UserMemory
from nae_context.reflection_memory import ReflectionMemory
from nae_context.nae_types import NAEConfig


def _make_promoter():
    tmpdir = tempfile.mkdtemp()
    cfg = NAEConfig(user_data_dir=tmpdir)
    user_memory = UserMemory(tmpdir)
    reflection_memory = ReflectionMemory(cfg)
    return MemoryPromoter(user_memory, reflection_memory), tmpdir


def test_extract_always_use_preference():
    promoter, tmpdir = _make_promoter()
    summary = "The user said to always use red charts for reports."
    result = promoter.promote_session("s1", summary, "[]", [])
    assert result.preferences_added >= 1
    # Promotion uses a low signal strength (0.25) so a single signal stays
    # below the default confidence threshold (0.7). Verify it is stored.
    all_prefs = promoter._user_memory._preferences
    assert any("red" in p.value for p in all_prefs.values())


def test_extract_format_preference_from_text():
    promoter, tmpdir = _make_promoter()
    summary = "Download the report as a PDF."
    result = promoter.promote_session("s1", summary, "[]", [])
    assert result.preferences_added >= 1
    all_prefs = promoter._user_memory._preferences
    assert any(p.value == "pdf" for p in all_prefs.values())


def test_extract_factual_email_preference():
    promoter, tmpdir = _make_promoter()
    summary = "Send updates to alice@example.com."
    result = promoter.promote_session("s1", summary, "[]", [])
    assert result.preferences_added >= 1
    all_prefs = promoter._user_memory._preferences
    assert any("alice@example.com" in p.value for p in all_prefs.values())


def test_extract_workflow():
    promoter, tmpdir = _make_promoter()
    turns = [
        {"role": "user", "content": "Generate the quarterly report"},
        {"role": "assistant", "content": "Done."},
        {"role": "user", "content": "Email it"},
    ]
    result = promoter.promote_session("s1", "", json.dumps(turns), [])
    assert result.workflows_added >= 1
    workflows = promoter._user_memory.find_workflows("quarterly report")
    assert any("email" in wf.follow_ups[0].lower() for wf in workflows)


def test_extract_lesson_from_correction_signal():
    promoter, tmpdir = _make_promoter()
    summary = "We were building a sales dashboard."
    signals = [{"type": "user_correction", "text": "Use bar charts, not line charts.", "context": summary}]
    result = promoter.promote_session("s1", summary, "[]", [], signals)
    assert result.lessons_added == 1
    lessons = promoter._reflection_memory.retrieve_lessons("sales dashboard")
    assert any("bar charts" in l.correction for l in lessons)


def test_episodes_promoted_to_facts():
    promoter, tmpdir = _make_promoter()
    episodes = _episodes_from_dicts([
        {"entity": "user", "predicate": "team name", "value": "Alpha Squad", "confidence": 0.8, "turn_index": 0},
    ])
    result = promoter.promote_session("s1", "", "[]", episodes)
    assert result.preferences_added >= 1
    all_prefs = promoter._user_memory._preferences
    assert any("Alpha Squad" in p.value for p in all_prefs.values())


def test_idempotent_promotion():
    promoter, tmpdir = _make_promoter()
    summary = "Always use blue themes."
    result1 = promoter.promote_session("s1", summary, "[]", [])
    result2 = promoter.promote_session("s1", summary, "[]", [])
    # Second run should match first; confidence may increase but preference count stays.
    assert result2.preferences_added == result1.preferences_added
    all_prefs = promoter._user_memory._preferences
    assert any("blue" in p.value for p in all_prefs.values())
