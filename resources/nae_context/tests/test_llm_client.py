"""
Unit tests for llm_client.py integration with PayloadBuilder.

Run from the mira-app directory:
    python -m pytest resources/nae_context/tests/test_llm_client.py
"""
from __future__ import annotations

import pytest

from ..llm_client import LLMClient, LLMError
from ..nae_types import NAEConfig


def _client(provider: str = "openai", ceiling: int = 10_000) -> LLMClient:
    cfg = NAEConfig(
        provider=provider,
        model_id="gpt-4o" if provider == "openai" else "claude-3-5-sonnet",
        context_budget_ceiling=ceiling,
        max_output_tokens=2_000,
    )
    return LLMClient(cfg)


class TestContextLengthDetection:
    def test_detects_openai_error(self) -> None:
        err = LLMError("context_length_exceeded: too many tokens", 400)
        assert LLMClient._is_context_length_error(err) is True

    def test_detects_anthropic_error(self) -> None:
        err = LLMError("Input is too long: exceeds max context length", 400)
        assert LLMClient._is_context_length_error(err) is True

    def test_detects_bedrock_error(self) -> None:
        err = LLMError("prompt is too long for model", 400)
        assert LLMClient._is_context_length_error(err) is True

    def test_ignores_other_errors(self) -> None:
        err = LLMError("rate limit exceeded", 429)
        assert LLMClient._is_context_length_error(err) is False

    def test_extracts_reported_limit(self) -> None:
        err = LLMError("context_length_exceeded: 15000 tokens requested, 10000 max", 400)
        assert LLMClient._extract_reported_limit(err) == 15000

    def test_extracts_limit_prefers_largest(self) -> None:
        err = LLMError("max 8192; you sent 9000", 400)
        assert LLMClient._extract_reported_limit(err) == 9000


class TestCompleteRetry:
    def test_retries_context_length_error_and_learns(self) -> None:
        client = _client("openai", ceiling=2000)
        calls: list[bool] = []

        def fake_invoke(payload: dict, stream: bool = False) -> dict:
            calls.append(stream)
            if len(calls) == 1:
                raise LLMError("context_length_exceeded: 1500 tokens", 400)
            return {"choices": [{"message": {"content": "ok"}}]}

        client._invoke_http = fake_invoke  # type: ignore[method-assign]
        result = client.complete([{"role": "user", "content": "hi"}])

        assert result == "ok"
        assert len(calls) == 2
        # The observed limit should now cap the effective ceiling.
        assert client._payload_builder.context_ceiling < 2000

    def test_propagates_non_context_errors(self) -> None:
        client = _client("openai", ceiling=2000)

        def fake_invoke(_payload: dict, stream: bool = False) -> dict:
            raise LLMError("invalid api key", 401)

        client._invoke_http = fake_invoke  # type: ignore[method-assign]
        with pytest.raises(LLMError, match="invalid api key"):
            client.complete([{"role": "user", "content": "hi"}])

    def test_gives_up_after_exhausting_retries(self) -> None:
        client = _client("openai", ceiling=2000)

        def fake_invoke(_payload: dict, stream: bool = False) -> dict:
            raise LLMError("context_length_exceeded", 400)

        client._invoke_http = fake_invoke  # type: ignore[method-assign]
        with pytest.raises(LLMError, match="Exhausted context-length retries"):
            client.complete([{"role": "user", "content": "hi"}])
