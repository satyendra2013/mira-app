"""Tests for user_memory.py — Phase 10 global user memory."""
from __future__ import annotations

import json
import tempfile
from pathlib import Path

import pytest

from ..user_memory import UserMemory


@pytest.fixture
def tmp_memory_dir():
    with tempfile.TemporaryDirectory() as tmpdir:
        yield tmpdir


class TestPreferences:
    def test_new_preference_stored(self, tmp_memory_dir) -> None:
        um = UserMemory(tmp_memory_dir, confidence_threshold=0.0)
        um.update_preference("default_report_format", "pdf", 0.8)
        prefs = um.list_preferences()
        assert prefs["default_report_format"].value == "pdf"
        assert prefs["default_report_format"].confidence == pytest.approx(0.8)

    def test_matching_value_increases_confidence(self, tmp_memory_dir) -> None:
        um = UserMemory(tmp_memory_dir, confidence_threshold=0.0)
        um.update_preference("chart_color_scheme", "red", 0.4)
        um.update_preference("chart_color_scheme", "red", 0.4)
        assert um.list_preferences()["chart_color_scheme"].confidence == pytest.approx(0.8)

    def test_conflicting_value_decreases_confidence(self, tmp_memory_dir) -> None:
        um = UserMemory(tmp_memory_dir, confidence_threshold=0.0)
        um.update_preference("chart_color_scheme", "red", 0.5)
        um.update_preference("chart_color_scheme", "blue", 0.6)
        prefs = um.list_preferences()
        assert prefs["chart_color_scheme"].value == "blue"

    def test_threshold_filters_weak_preferences(self, tmp_memory_dir) -> None:
        um = UserMemory(tmp_memory_dir, confidence_threshold=0.5)
        um.update_preference("summary_style", "bullets", 0.2)
        assert um.list_preferences() == {}
        um.update_preference("summary_style", "bullets", 0.4)
        assert "summary_style" in um.list_preferences()

    def test_persistence(self, tmp_memory_dir) -> None:
        um1 = UserMemory(tmp_memory_dir, confidence_threshold=0.0)
        um1.update_preference("default_report_format", "pptx", 0.8)

        um2 = UserMemory(tmp_memory_dir, confidence_threshold=0.0)
        prefs = um2.list_preferences()
        assert prefs["default_report_format"].value == "pptx"

    def test_format_preferences_skips_empty(self, tmp_memory_dir) -> None:
        um = UserMemory(tmp_memory_dir, confidence_threshold=0.0)
        assert um.format_preferences() == ""

    def test_format_preferences_includes_confident(self, tmp_memory_dir) -> None:
        um = UserMemory(tmp_memory_dir, confidence_threshold=0.0)
        um.update_preference("default_report_format", "pdf", 0.9)
        text = um.format_preferences()
        assert "[USER PREFERENCES]" in text
        assert "default_report_format: pdf" in text


class TestWorkflows:
    def test_record_new_workflow(self, tmp_memory_dir) -> None:
        um = UserMemory(tmp_memory_dir)
        um.record_workflow("generate report", ["email it", "convert to pptx"])
        results = um.find_workflows("generate a report")
        assert len(results) == 1
        assert "email it" in results[0].follow_ups

    def test_update_existing_workflow(self, tmp_memory_dir) -> None:
        um = UserMemory(tmp_memory_dir)
        um.record_workflow("generate report", ["email it"])
        um.record_workflow("generate report", ["convert to pptx"], success=True)
        wf = um.find_workflows("generate report")[0]
        assert wf.used_count == 2
        assert wf.success_count == 2
        assert "convert to pptx" in wf.follow_ups

    def test_format_workflows_relevant_only(self, tmp_memory_dir) -> None:
        um = UserMemory(tmp_memory_dir)
        um.record_workflow("generate report", ["email it"])
        block = um.format_workflows("analyse sales")
        assert block == ""
        block = um.format_workflows("generate a report")
        assert "[LEARNED WORKFLOWS]" in block
        assert "email it" in block


class TestClear:
    def test_clears_memory_and_file(self, tmp_memory_dir) -> None:
        um = UserMemory(tmp_memory_dir, confidence_threshold=0.0)
        um.update_preference("x", "y", 1.0)
        um.clear()
        assert um.list_preferences() == {}
        assert not (Path(tmp_memory_dir) / "memory" / "user_memory.json").exists()
