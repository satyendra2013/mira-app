"""
Unit tests for tool_result_digest.py.

Run from the mira-app directory:
    python -m pytest resources/nae_context/tests/test_tool_result_digest.py
"""
from __future__ import annotations

from typing import List
from unittest.mock import MagicMock

import pytest

from ..nae_types import NAEConfig
from ..tool_result_digest import ToolResultDigest


def _digest() -> ToolResultDigest:
    cfg = NAEConfig(context_budget_ceiling=10_000, output_reserve=2_000)
    llm = MagicMock()
    # Prevent the MagicMock from accidentally being called as a method chain.
    llm.complete.return_value = ""
    return ToolResultDigest(llm, cfg, output_dir="/tmp")


class TestFits:
    def test_small_content_returned_unchanged(self) -> None:
        td = _digest()
        content = "This is a small result."
        result = td.fit(content, "query", "goal")
        assert result == content

    def test_empty_content(self) -> None:
        td = _digest()
        assert td.fit("", "query", "goal") == ""


class TestTruncation:
    def test_medium_content_truncated(self) -> None:
        td = _digest()
        # 12k tokens will exceed 10% default budget (~1000 tokens).
        content = "word " * 50_000
        result = td.fit(content, "find word", "count words", max_tokens=500)
        assert len(result) < len(content)
        assert "truncated" in result.lower() or "Result truncated" in result

    def test_truncation_preserves_relevant_section(self) -> None:
        td = _digest()
        parts: List[str] = [f"section {i}: irrelevant text about cars" for i in range(40)]
        parts[25] = "section 25: the answer about revenue is 42"
        content = "\n\n".join(parts)
        result = td.fit(content, "revenue", "find revenue", max_tokens=200)
        assert "42" in result or "revenue" in result.lower()


class TestLLMDigest:
    def test_large_content_calls_llm(self) -> None:
        cfg = NAEConfig(context_budget_ceiling=10_000, output_reserve=2_000)
        llm = MagicMock()
        llm.complete.return_value = "LLM digest: revenue = 42"
        td = ToolResultDigest(llm, cfg, output_dir="/tmp")

        content = "word " * 200_000
        result = td.fit(content, "revenue", "find revenue", max_tokens=500)

        assert result == "LLM digest: revenue = 42"
        assert llm.complete.call_count == 1

    def test_llm_failure_falls_back(self) -> None:
        cfg = NAEConfig(context_budget_ceiling=10_000, output_reserve=2_000)
        llm = MagicMock()
        llm.complete.side_effect = Exception("LLM error")
        td = ToolResultDigest(llm, cfg, output_dir="/tmp")

        content = "word " * 200_000
        result = td.fit(content, "revenue", "find revenue", max_tokens=500)

        assert result != ""
        assert len(result) < len(content)
