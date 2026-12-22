"""Tests for reflection_memory.py — Phase 7 learning layer."""
from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path

import pytest

from nae_context.nae_types import NAEConfig, TaskState
from nae_context.reflection_memory import (
    LearnedLesson,
    ReflectionMemory,
    format_lessons,
    _normalise_text,
    _situation_score,
)


@pytest.fixture
def tmp_memory_dir():
    with tempfile.TemporaryDirectory() as tmpdir:
        yield tmpdir


@pytest.fixture
def config(tmp_memory_dir):
    return NAEConfig(user_data_dir=tmp_memory_dir, episodic_memory_max_episodes=50)


class TestHelpers:
    def test_normalise_text_lowercases_and_strips_punctuation(self):
        assert _normalise_text("Hello, World!") == "hello world"
        assert _normalise_text("  Multiple   spaces  ") == "multiple spaces"

    def test_situation_score_prefers_overlap(self):
        lesson = LearnedLesson(
            situation="analyse sales csv",
            action="a",
            outcome="success",
            correction="c",
            confidence=0.5,
        )
        assert _situation_score("analyse sales", lesson) > 0
        assert _situation_score("completely unrelated", lesson) == 0.0


class TestLearnedLesson:
    def test_round_trip(self):
        lesson = LearnedLesson(
            situation="s", action="a", outcome="o", correction="c", confidence=0.8
        )
        restored = LearnedLesson.from_dict(lesson.as_dict())
        assert restored.situation == lesson.situation
        assert restored.confidence == pytest.approx(lesson.confidence)


class TestPersistence:
    def test_load_empty_when_file_missing(self, config):
        rm = ReflectionMemory(config)
        assert rm.retrieve_lessons("x") == []

    def test_store_and_retrieve(self, config):
        rm = ReflectionMemory(config)
        lesson = LearnedLesson(
            situation="generate q3 report",
            action="used python",
            outcome="success",
            correction="reuse python",
            confidence=0.7,
        )
        rm.store_lesson(lesson)

        # Force fresh load
        rm2 = ReflectionMemory(config)
        results = rm2.retrieve_lessons("q3 report")
        assert len(results) == 1
        assert results[0].situation == "generate q3 report"

    def test_confidence_promotion_for_duplicate(self, config):
        rm = ReflectionMemory(config)
        base = LearnedLesson(
            situation="generate report",
            action="used python",
            outcome="success",
            correction="reuse python",
            confidence=0.3,
        )
        rm.store_lesson(base)
        rm.store_lesson(base)
        results = rm.retrieve_lessons("generate report")
        assert results[0].confidence == pytest.approx(0.6)

    def test_cap_max_lessons(self, config):
        cfg = NAEConfig(user_data_dir=config.user_data_dir, episodic_memory_max_episodes=3)
        rm = ReflectionMemory(cfg)
        for i in range(5):
            rm.store_lesson(
                LearnedLesson(
                    situation=f"task {i}",
                    action="a",
                    outcome="success",
                    correction="c",
                    confidence=0.5,
                    timestamp=float(i),
                )
            )
        assert len(rm._lessons) == 3
        # Newest first
        assert rm._lessons[0].situation == "task 4"


class TestReflectOnTask:
    def test_user_correction_highest_priority(self, config):
        rm = ReflectionMemory(config)
        ts = TaskState(task_id="t", original_goal="g", status="completed")
        signals = [{"type": "user_correction", "text": "Use red charts."}]
        lesson = rm.reflect_on_task(ts, signals)
        assert lesson is not None
        assert lesson.outcome == "user_correction"
        assert "red charts" in lesson.correction

    def test_artifact_edit(self, config):
        rm = ReflectionMemory(config)
        ts = TaskState(task_id="t", original_goal="g", status="completed")
        signals = [{"type": "artifact_edited", "original": "blue", "edited": "red"}]
        lesson = rm.reflect_on_task(ts, signals)
        assert lesson is not None
        assert lesson.outcome == "user_edited"
        assert "red" in lesson.correction

    def test_tool_failure(self, config):
        rm = ReflectionMemory(config)
        ts = TaskState(task_id="t", original_goal="g", status="error")
        signals = [{"type": "tool_failure", "tool": "bad_tool", "reason": "timeout"}]
        lesson = rm.reflect_on_task(ts, signals)
        assert lesson is not None
        assert lesson.outcome == "failure"
        assert "bad_tool" in lesson.action

    def test_task_success(self, config):
        rm = ReflectionMemory(config)
        ts = TaskState(task_id="t", original_goal="g", status="completed")
        signals = [{"type": "tool_success", "tool": "python"}]
        lesson = rm.reflect_on_task(ts, signals)
        assert lesson is not None
        assert lesson.outcome == "success"

    def test_no_signals_returns_none(self, config):
        rm = ReflectionMemory(config)
        ts = TaskState(task_id="t", original_goal="g", status="completed")
        assert rm.reflect_on_task(ts) is None


class TestFormatLessons:
    def test_empty_returns_empty_string(self):
        assert format_lessons([]) == ""

    def test_formats_lessons(self):
        lessons = [
            LearnedLesson(
                situation="generate report",
                action="used python",
                outcome="success",
                correction="reuse python",
                confidence=0.8,
            )
        ]
        text = format_lessons(lessons)
        assert "[LEARNED LESSONS]" in text
        assert "generate report" in text
        assert "[/LEARNED LESSONS]" in text
