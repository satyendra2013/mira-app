"""Tests for convention_reader.py — Phase 10 project-level memory."""
from __future__ import annotations

import tempfile
from pathlib import Path

import pytest

from ..convention_reader import (
    _extract_relevant_lines,
    _find_convention_files,
    read_conventions,
    read_conventions_from_paths,
)


class TestFindConventionFiles:
    def test_finds_files_in_priority_order(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, "CLAUDE.md").write_text("AI assistant rules")
            Path(tmp, ".cursorrules").write_text("Cursor rules")
            found = _find_convention_files(tmp)
            assert [p.name for p in found] == ["CLAUDE.md", ".cursorrules"]

    def test_empty_directory_returns_empty(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            assert _find_convention_files(tmp) == []

    def test_nonexistent_directory_returns_empty(self) -> None:
        assert _find_convention_files("/definitely/not/a/dir") == []


class TestExtractRelevantLines:
    def test_keeps_style_sections(self) -> None:
        text = (
            "# Project\n\n"
            "## Style guide\n"
            "- Use red charts\n"
            "- Prefer bullets\n\n"
            "## Setup\n"
            "pip install\n"
        )
        result = _extract_relevant_lines(text)
        assert "Style guide" in result
        assert "Use red charts" in result

    def test_fallback_to_first_lines(self) -> None:
        text = "Just a plain README\nWith no headers\nAnd more text\n"
        result = _extract_relevant_lines(text, max_lines=2)
        assert "Just a plain README" in result


class TestReadConventions:
    def test_returns_empty_when_no_files(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            assert read_conventions(tmp) == ""

    def test_includes_found_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, "CLAUDE.md").write_text(
                "# CLAUDE.md\n\n## Style\nAlways cite sources using [file:N].\n"
            )
            block = read_conventions(tmp)
            assert "[PROJECT CONVENTIONS]" in block
            assert "cite sources" in block
            assert "[/PROJECT CONVENTIONS]" in block

    def test_limits_file_length(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            long_text = "line\n" * 5_000
            Path(tmp, "README.md").write_text(long_text)
            block = read_conventions(tmp)
            assert len(block) < len(long_text)

    def test_from_paths_filters_missing_files(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp, "CLAUDE.md")
            path.write_text("Use PPTX exports.")
            block = read_conventions_from_paths(
                [str(path), "/does/not/exist.md"]
            )
            assert "PPTX exports" in block
            assert "does/not/exist" not in block
