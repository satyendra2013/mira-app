"""
Unit tests for payload_builder.py

Run from the mira-app directory:
    python -m pytest resources/nae_context/tests/test_payload_builder.py
"""
from __future__ import annotations

import pytest

from ..payload_builder import (
    ContextTooLargeError,
    ModelLimitResolver,
    PayloadBuilder,
    _normalize_model_id,
)
from ..nae_types import NAEConfig


def _config(ceiling: int = 10_000, max_output: int = 2_000) -> NAEConfig:
    return NAEConfig(
        context_budget_ceiling=ceiling,
        max_output_tokens=max_output,
    )


class TestNormalizeModelId:
    def test_openai_version_stripped(self) -> None:
        assert _normalize_model_id("gpt-4o-2024-08-06") == "gpt-4o"

    def test_bedrock_arn_stripped(self) -> None:
        arn = "arn:aws:bedrock:us-east-1:123456789012:foundation-model/anthropic.claude-3-5-sonnet-20241022-v2:0"
        assert _normalize_model_id(arn) == "claude-3-5-sonnet"


class TestModelLimitResolver:
    def test_user_config_wins(self) -> None:
        resolver = ModelLimitResolver()
        assert resolver.resolve("openai", "gpt-4o", user_ceiling=5_000) == 5_000

    def test_user_config_capped_by_observed(self) -> None:
        resolver = ModelLimitResolver()
        resolver.record_observed("openai", "gpt-4o", 100_000)
        # User config is a tighter cap.
        assert resolver.resolve("openai", "gpt-4o", user_ceiling=50_000) == 50_000

    def test_observed_wins_when_user_config_high(self) -> None:
        resolver = ModelLimitResolver()
        resolver.record_observed("openai", "gpt-4o", 100_000)
        # User config exceeds observed hard limit → observed wins.
        assert resolver.resolve("openai", "gpt-4o", user_ceiling=200_000) == 100_000

    def test_known_registry_fallback(self) -> None:
        resolver = ModelLimitResolver()
        assert resolver.resolve("openai", "gpt-4o-2024-08-06", None) == 128_000

    def test_observed_updates_to_lower_value(self) -> None:
        resolver = ModelLimitResolver()
        resolver.record_observed("openai", "gpt-4o", 100_000)
        resolver.record_observed("openai", "gpt-4o", 90_000)
        assert resolver.resolve("openai", "gpt-4o", None) == 90_000


class TestPayloadBuilderBasic:
    def test_openai_payload_format(self) -> None:
        pb = PayloadBuilder(_config(), "openai", "gpt-4o")
        payload, _ = pb.build_payload(
            "system",
            [{"role": "user", "content": "hi"}],
            None,
        )
        assert payload["model"] == "gpt-4o"
        assert payload["messages"][0]["role"] == "system"
        assert payload["messages"][1]["role"] == "user"

    def test_anthropic_payload_format(self) -> None:
        pb = PayloadBuilder(_config(), "anthropic", "claude-3-5-sonnet")
        payload, _ = pb.build_payload(
            "system",
            [{"role": "user", "content": "hi"}],
            None,
        )
        assert payload["model"] == "claude-3-5-sonnet"
        assert payload["system"] == "system"
        assert payload["messages"][0]["role"] == "user"

    def test_bedrock_payload_format(self) -> None:
        pb = PayloadBuilder(_config(), "bedrock", "anthropic.claude-3-5-sonnet-20241022-v2:0")
        payload, _ = pb.build_payload(
            "system",
            [{"role": "user", "content": "hi"}],
            None,
        )
        assert payload["anthropic_version"] == "bedrock-2023-05-31"
        assert payload["system"] == "system"

    def test_ollama_payload_format(self) -> None:
        pb = PayloadBuilder(_config(), "ollama", "llama3.1")
        payload, _ = pb.build_payload(
            "system",
            [{"role": "user", "content": "hi"}],
            None,
        )
        assert payload["model"] == "llama3.1"
        assert payload["messages"][0]["role"] == "system"

    def test_stop_sequences_openai(self) -> None:
        pb = PayloadBuilder(_config(), "openai", "gpt-4o")
        payload, _ = pb.build_payload(
            None,
            [{"role": "user", "content": "hi"}],
            None,
            stop=["END"],
        )
        assert payload["stop"] == ["END"]

    def test_stop_sequences_bedrock(self) -> None:
        pb = PayloadBuilder(_config(), "bedrock", "anthropic.claude-3-5-sonnet")
        payload, _ = pb.build_payload(
            None,
            [{"role": "user", "content": "hi"}],
            None,
            stop=["END"],
        )
        assert payload["stop_sequences"] == ["END"]


class TestPayloadBuilderFitting:
    def test_small_payload_fits_without_changes(self) -> None:
        pb = PayloadBuilder(_config(2000), "openai", "gpt-4o")
        payload, estimated, report = pb.fit_payload(
            "system",
            [{"role": "user", "content": "hello"}],
            None,
        )
        assert estimated <= pb.context_ceiling
        assert report["actions"] == []

    def test_drops_oldest_messages_to_fit(self) -> None:
        pb = PayloadBuilder(_config(2000), "openai", "gpt-4o")
        big_msgs = [
            {"role": "user", "content": f"message {i} " * 200}
            for i in range(10)
        ]
        payload, estimated, report = pb.fit_payload("system", big_msgs, None)
        assert estimated <= pb.context_ceiling
        dropped = [a for a in report["actions"] if a["action"] == "drop_message"]
        assert len(dropped) > 0
        # Last user message preserved.
        assert payload["messages"][-1]["content"].startswith("message 9")

    def test_drops_non_builtin_tools_first(self) -> None:
        pb = PayloadBuilder(_config(1000), "openai", "gpt-4o")
        # Tools are passed as raw function dicts; the builder wraps them for OpenAI.
        tools = [
            {"name": "code_interpreter", "description": "x"},
            {"name": "web_search", "description": "y"},
        ]
        payload, _estimated, report = pb.fit_payload(
            "system",
            [{"role": "user", "content": "hello " * 2000}],
            tools,
        )
        tool_names = [t["function"]["name"] for t in payload.get("tools", [])]
        assert "code_interpreter" in tool_names
        assert "web_search" not in tool_names
        drop_tools = [a for a in report["actions"] if a["action"] == "drop_tools"]
        assert len(drop_tools) == 1

    def test_raises_when_impossible(self) -> None:
        pb = PayloadBuilder(_config(50), "openai", "gpt-4o")
        with pytest.raises(ContextTooLargeError):
            pb.fit_payload(
                "system " * 100,
                [{"role": "user", "content": "user " * 100}],
                None,
            )

    def test_records_context_length_error(self) -> None:
        pb = PayloadBuilder(_config(2000), "openai", "gpt-4o")
        pb.record_context_length_error(1500)
        assert pb.context_ceiling < 2000
