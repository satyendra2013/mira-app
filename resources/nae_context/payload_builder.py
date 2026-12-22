"""
NAE Payload Builder
===================
Provider-aware payload formatting, token accounting, and context budget enforcement.

Guarantees that every outbound LLM payload fits within the active model's context
window. If the assembled prompt exceeds the ceiling, the builder shrinks it
deterministically and reports what was removed.
"""
from __future__ import annotations

import json
import re
from typing import Any, Dict, List, Optional, Tuple

from .logger import get_logger
from .nae_types import NAEConfig
from .token_counter import count_messages_tokens, count_tokens, count_tools_tokens

_log = get_logger("payload_builder")

# Fallback ceiling for unknown providers/models.
_DEFAULT_CONTEXT_CEILING = 128_000

# Known model limits. This is a fallback/safety net only — user config takes
# precedence, and observed provider errors update the real limit dynamically.
_KNOWN_LIMITS: Dict[Tuple[str, str], Dict[str, int]] = {
    # Anthropic
    ("anthropic", "claude-3-5-sonnet"): {"context": 200_000, "max_output": 8_192},
    ("anthropic", "claude-3-5-haiku"):  {"context": 200_000, "max_output": 8_192},
    ("anthropic", "claude-3-opus"):     {"context": 200_000, "max_output": 4_096},
    ("anthropic", "claude-3-sonnet"):   {"context": 200_000, "max_output": 4_096},
    ("anthropic", "claude-3-haiku"):    {"context": 200_000, "max_output": 4_096},
    # OpenAI
    ("openai", "gpt-4o"):               {"context": 128_000, "max_output": 16_384},
    ("openai", "gpt-4o-mini"):          {"context": 128_000, "max_output": 16_384},
    ("openai", "gpt-4-turbo"):          {"context": 128_000, "max_output": 4_096},
    ("openai", "gpt-4"):                {"context": 8_192,   "max_output": 4_096},
    ("openai", "gpt-3.5-turbo"):        {"context": 16_385,  "max_output": 4_096},
    # Bedrock (Anthropic models)
    ("bedrock", "claude-3-5-sonnet"):   {"context": 200_000, "max_output": 8_192},
    ("bedrock", "claude-3-5-haiku"):    {"context": 200_000, "max_output": 8_192},
    ("bedrock", "claude-3-opus"):       {"context": 200_000, "max_output": 4_096},
    ("bedrock", "claude-3-sonnet"):     {"context": 200_000, "max_output": 4_096},
    ("bedrock", "claude-3-haiku"):      {"context": 200_000, "max_output": 4_096},
    # Ollama
    ("ollama", "llama3.1"):             {"context": 128_000, "max_output": 8_192},
    ("ollama", "llama3"):               {"context": 8_192,   "max_output": 4_096},
}


class ContextTooLargeError(Exception):
    """Raised when a prompt cannot be made to fit the model's context window."""
    def __init__(self, message: str, estimated_tokens: int, ceiling: int) -> None:
        super().__init__(message)
        self.estimated_tokens = estimated_tokens
        self.ceiling = ceiling


def _normalize_model_id(model_id: str) -> str:
    """
    Strip version suffixes so we can match family names.
    E.g. gpt-4o-2024-08-06 -> gpt-4o
         anthropic.claude-3-5-sonnet-20241022-v2:0 -> claude-3-5-sonnet
    """
    normalized = model_id.lower().strip()
    # Remove AWS ARN-style prefixes and suffixes
    normalized = re.sub(r"^arn:aws:bedrock:[^:]+:.*?foundation-model/", "", normalized)
    normalized = re.sub(r"^amazon\.|^anthropic\.", "", normalized)
    normalized = re.sub(r"-v\d+(:\d+)?$", "", normalized)
    normalized = re.sub(r"-\d{6,}$", "", normalized)
    normalized = re.sub(r"-\d{4}-\d{2}-\d{2}$", "", normalized)
    return normalized


class ModelLimitResolver:
    """
    Resolves the effective context ceiling for a provider/model pair.

    Priority:
      1. User-provided config (`context_budget_ceiling`).
      2. Provider-reported limits observed from past errors.
      3. Built-in known-model registry.
      4. Conservative default.

    Observed limits are not persisted across process restarts in this first
    iteration; they keep the current session safe. Persistence can be added
    later via MemoryManager.
    """

    def __init__(self) -> None:
        self._observed: Dict[Tuple[str, str], int] = {}

    def resolve(
        self,
        provider: str,
        model_id: str,
        user_ceiling: Optional[int] = None,
    ) -> int:
        provider = provider.lower()
        normalized = _normalize_model_id(model_id)
        key = (provider, normalized)

        # 1. Observed real-world limit (from provider errors) is the hard ceiling.
        base_limit: Optional[int] = None
        if key in self._observed:
            base_limit = self._observed[key]

        # 2. Known-model registry fallback.
        if base_limit is None and key in _KNOWN_LIMITS:
            base_limit = _KNOWN_LIMITS[key]["context"]

        # 3. Try family match (e.g. gpt-4 matches openai/gpt-4).
        if base_limit is None:
            for (p, m), limits in _KNOWN_LIMITS.items():
                if p == provider and (normalized.startswith(m) or m in normalized):
                    base_limit = limits["context"]
                    break

        # 4. Conservative default.
        if base_limit is None:
            _log.warn(f"Unknown model {provider}/{model_id}; using default ceiling {_DEFAULT_CONTEXT_CEILING}")
            base_limit = _DEFAULT_CONTEXT_CEILING

        # 5. User config wins as a tighter cap, but never exceeds the hard limit.
        if user_ceiling:
            return min(user_ceiling, base_limit)
        return base_limit

    def record_observed(self, provider: str, model_id: str, limit: int) -> None:
        """Record a limit learned from a provider error message."""
        key = (provider.lower(), _normalize_model_id(model_id))
        current = self._observed.get(key)
        if current is None or limit < current:
            self._observed[key] = limit
            _log.info(f"Recorded observed context limit for {key}: {limit}")


class PayloadBuilder:
    """
    Builds provider-formatted LLM payloads and enforces context budgets.
    """

    def __init__(
        self,
        config: NAEConfig,
        provider: str,
        model_id: str,
        limit_resolver: Optional[ModelLimitResolver] = None,
    ) -> None:
        self._config = config
        self._provider = provider.lower()
        self._model_id = model_id
        self._limit_resolver = limit_resolver or ModelLimitResolver()
        self._ceiling = self._limit_resolver.resolve(
            self._provider,
            self._model_id,
            self._config.context_budget_ceiling,
        )

    @property
    def context_ceiling(self) -> int:
        return self._ceiling

    def record_context_length_error(self, reported_limit: Optional[int] = None) -> None:
        """
        Learn a lower context ceiling from a provider context-length error.
        Applies a 5% safety margin so the next payload is not right at the edge.
        """
        if reported_limit is None:
            reported_limit = int(self._ceiling * 0.9)
        safe_limit = max(1, int(reported_limit * 0.95))
        self._limit_resolver.record_observed(
            self._provider, self._model_id, safe_limit
        )
        self._ceiling = self._limit_resolver.resolve(
            self._provider,
            self._model_id,
            self._config.context_budget_ceiling,
        )
        _log.info(
            f"PayloadBuilder ceiling updated to {self._ceiling} after "
            f"context-length error (reported {reported_limit})"
        )

    def _max_output_tokens(self, requested: Optional[int] = None) -> int:
        requested = requested or self._config.max_output_tokens
        # Do not allow output to consume context budget.
        return min(requested, max(1, self._ceiling // 4))

    def estimate_tokens(
        self,
        system: Optional[str],
        messages: List[Dict[str, Any]],
        tools: Optional[List[Dict[str, Any]]] = None,
    ) -> int:
        """Estimate total tokens for a would-be payload."""
        total = count_tokens(system or "")
        total += count_messages_tokens(messages)
        if tools:
            total += count_tools_tokens(tools)
        return total

    def build_payload(
        self,
        system: Optional[str],
        messages: List[Dict[str, Any]],
        tools: Optional[List[Dict[str, Any]]] = None,
        max_tokens: Optional[int] = None,
        temperature: float = 0.7,
        stream: bool = False,
        stop: Optional[List[str]] = None,
    ) -> Tuple[Dict[str, Any], int]:
        """
        Build a provider-specific payload. Does NOT shrink.
        Returns (payload, estimated_tokens).
        """
        max_tokens = self._max_output_tokens(max_tokens)

        if self._provider == "anthropic":
            payload = self._build_anthropic_payload(
                system, messages, tools, max_tokens, temperature, stream, stop
            )
        elif self._provider == "ollama":
            payload = self._build_ollama_payload(
                system, messages, tools, max_tokens, temperature, stream, stop
            )
        elif self._provider == "bedrock":
            payload = self._build_bedrock_payload(
                system, messages, tools, max_tokens, temperature, stream, stop
            )
        else:
            # openai + default
            payload = self._build_openai_payload(
                system, messages, tools, max_tokens, temperature, stream, stop
            )

        estimated = self.estimate_tokens(system, messages, tools)
        return payload, estimated

    def fit_payload(
        self,
        system: Optional[str],
        messages: List[Dict[str, Any]],
        tools: Optional[List[Dict[str, Any]]] = None,
        max_tokens: Optional[int] = None,
        temperature: float = 0.7,
        stream: bool = False,
        stop: Optional[List[str]] = None,
    ) -> Tuple[Dict[str, Any], int, Dict[str, Any]]:
        """
        Build a payload and shrink it until it fits the context ceiling.

        Returns (payload, estimated_tokens, truncation_report).

        Shrinking order:
          1. Drop non-built-in tools.
          2. Drop oldest messages (preserve the last user message).
          3. Truncate system prompt documents.
          4. Compress rolling summary further.
          5. Truncate current user message with a note.
          6. If still impossible, raise ContextTooLargeError.
        """
        report: Dict[str, Any] = {
            "original_tokens": self.estimate_tokens(system, messages, tools),
            "actions": [],
        }

        working_system = system
        working_messages = list(messages)
        working_tools = tools

        # Reserve output tokens so we do not consume the entire context window.
        output_reserve = self._max_output_tokens(max_tokens)
        effective_ceiling = self._ceiling - output_reserve
        effective_ceiling = max(effective_ceiling, 1)

        def _estimate() -> int:
            return self.estimate_tokens(working_system, working_messages, working_tools)

        # Iteratively shrink until we fit.
        while _estimate() > effective_ceiling:
            tokens_before = _estimate()

            # Step 1: Drop non-essential tools.
            if working_tools and len(working_tools) > 1:
                # Keep code_interpreter if present; drop everything else first.
                preserved = [
                    t for t in working_tools
                    if self._is_builtin_code_interpreter(t)
                ]
                if len(preserved) < len(working_tools):
                    dropped = len(working_tools) - len(preserved)
                    working_tools = preserved or None
                    report["actions"].append({
                        "action": "drop_tools",
                        "count": dropped,
                        "kept": [self._tool_name(t) for t in (working_tools or [])],
                    })
                    continue

            # Step 2: Drop oldest messages, but never the last user message.
            user_idx = self._find_last_user_message_index(working_messages)
            if user_idx is not None and user_idx > 0:
                dropped = working_messages.pop(0)
                report["actions"].append({
                    "action": "drop_message",
                    "role": dropped.get("role"),
                    "reason": "budget",
                })
                continue

            # Step 3: Truncate attached documents in system prompt.
            if working_system and self._has_document_block(working_system):
                working_system = self._truncate_document_block(working_system)
                report["actions"].append({
                    "action": "truncate_documents",
                    "reason": "budget",
                })
                continue

            # Step 4: Summarize/compress rolling summary in system prompt.
            if working_system and self._has_rolling_summary(working_system):
                working_system = self._compress_rolling_summary(working_system)
                report["actions"].append({
                    "action": "compress_summary",
                    "reason": "budget",
                })
                continue

            # Step 5: Truncate current user message with a note.
            if user_idx is not None:
                user_msg = working_messages[user_idx]
                content = user_msg.get("content", "")
                if isinstance(content, str) and len(content) > 200:
                    working_messages[user_idx] = {
                        **user_msg,
                        "content": (
                            "[Message truncated to fit model context window]\n\n"
                            + content[:200]
                        ),
                    }
                    report["actions"].append({
                        "action": "truncate_user_message",
                        "reason": "budget",
                    })
                    if _estimate() <= effective_ceiling:
                        break

            # If we made no progress, give up with a clear error.
            if _estimate() == tokens_before:
                raise ContextTooLargeError(
                    f"Cannot fit prompt into model context window. "
                    f"Estimated {_estimate()} tokens, ceiling {self._ceiling} "
                    f"(output reserve {output_reserve}).",
                    estimated_tokens=_estimate(),
                    ceiling=self._ceiling,
                )

        payload, estimated = self.build_payload(
            working_system,
            working_messages,
            working_tools,
            max_tokens=max_tokens,
            temperature=temperature,
            stream=stream,
            stop=stop,
        )

        report["final_tokens"] = estimated
        report["ceiling"] = self._ceiling
        report["output_reserve"] = output_reserve
        report["fit"] = estimated <= self._ceiling

        if report["actions"]:
            _log.info(
                f"Payload shrunk to fit budget: {estimated} <= {self._ceiling} "
                f"(actions={report['actions']})"
            )

        return payload, estimated, report

    # ── Provider-specific payload builders ───────────────────────────────────

    def _build_anthropic_payload(
        self,
        system: Optional[str],
        messages: List[Dict[str, Any]],
        tools: Optional[List[Dict[str, Any]]],
        max_tokens: int,
        temperature: float,
        stream: bool,
        stop: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "model": self._model_id,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "messages": messages,
            "stream": stream,
        }
        if system:
            payload["system"] = system
        if tools:
            payload["tools"] = tools
        if stop:
            payload["stop_sequences"] = stop
        return payload

    def _build_openai_payload(
        self,
        system: Optional[str],
        messages: List[Dict[str, Any]],
        tools: Optional[List[Dict[str, Any]]],
        max_tokens: int,
        temperature: float,
        stream: bool,
        stop: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        msgs = messages[:]
        if system:
            msgs = [{"role": "system", "content": system}] + msgs
        payload: Dict[str, Any] = {
            "model": self._model_id,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "messages": msgs,
            "stream": stream,
        }
        if tools:
            payload["tools"] = [{"type": "function", "function": t} for t in tools]
        if stop:
            payload["stop"] = stop
        if stream and self._provider not in ("ollama",):
            payload["stream_options"] = {"include_usage": True}
        return payload

    def _build_bedrock_payload(
        self,
        system: Optional[str],
        messages: List[Dict[str, Any]],
        tools: Optional[List[Dict[str, Any]]],
        max_tokens: int,
        temperature: float,
        stream: bool,
        stop: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "anthropic_version": "bedrock-2023-05-31",
            "max_tokens": max_tokens,
            "temperature": temperature,
            "messages": messages,
        }
        if system:
            payload["system"] = system
        if tools:
            payload["tools"] = tools
        if stop:
            payload["stop_sequences"] = stop
        # Note: Bedrock's invoke_model_with_response_stream does NOT accept a
        # "stream" field in the request body; streaming is controlled by the
        # API operation itself. Including it causes ValidationException.
        return payload

    def _build_ollama_payload(
        self,
        system: Optional[str],
        messages: List[Dict[str, Any]],
        tools: Optional[List[Dict[str, Any]]],
        max_tokens: int,
        temperature: float,
        stream: bool,
        stop: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        msgs = messages[:]
        if system:
            msgs = [{"role": "system", "content": system}] + msgs
        payload: Dict[str, Any] = {
            "model": self._model_id,
            "messages": msgs,
            "stream": stream,
            "options": {"temperature": temperature, "num_predict": max_tokens},
        }
        if tools:
            payload["tools"] = [{"type": "function", "function": t} for t in tools]
        if stop:
            payload["options"]["stop"] = stop
        return payload

    # ── Helpers ──────────────────────────────────────────────────────────────

    @staticmethod
    def _tool_name(tool: Dict[str, Any]) -> str:
        if "function" in tool:
            return tool["function"].get("name", "unknown")
        return tool.get("name", tool.get("function", {}).get("name", "unknown"))

    @staticmethod
    def _is_builtin_code_interpreter(tool: Dict[str, Any]) -> bool:
        name = PayloadBuilder._tool_name(tool)
        return name == "code_interpreter"

    @staticmethod
    def _find_last_user_message_index(messages: List[Dict[str, Any]]) -> Optional[int]:
        for i in range(len(messages) - 1, -1, -1):
            if messages[i].get("role") == "user":
                return i
        return None

    @staticmethod
    def _has_document_block(system: str) -> bool:
        return "[ATTACHED DOCUMENTS]" in system or "[FILE:" in system

    @staticmethod
    def _truncate_document_block(system: str) -> str:
        # Find the attached documents block and truncate it roughly in half.
        start = system.find("[ATTACHED DOCUMENTS]")
        if start == -1:
            return system
        end = system.find("[/ATTACHED DOCUMENTS]", start)
        if end == -1:
            end = len(system)
        else:
            end += len("[/ATTACHED DOCUMENTS]")

        before = system[:start]
        block = system[start:end]
        # Simple half truncation; a smarter version can use sentence/chunk boundaries.
        truncated = block[: len(block) // 2]
        return before + truncated + "\n\n[NOTE: Attached documents truncated to fit context window.]"

    @staticmethod
    def _has_rolling_summary(system: str) -> bool:
        return "[CONVERSATION SUMMARY]" in system

    @staticmethod
    def _compress_rolling_summary(system: str) -> str:
        start = system.find("[CONVERSATION SUMMARY]")
        if start == -1:
            return system
        end = system.find("[/CONVERSATION SUMMARY]", start)
        if end == -1:
            end = len(system)
        else:
            end += len("[/CONVERSATION SUMMARY]")

        before = system[:start]
        after = system[end:]
        summary = system[start:end]
        compressed = summary[: len(summary) // 2]
        return before + compressed + "\n\n[NOTE: Conversation summary compressed.]" + after
