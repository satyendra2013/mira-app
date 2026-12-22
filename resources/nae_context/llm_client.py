"""
NAE LLM Client
==============
Direct HTTPS LLM client supporting OpenAI, Anthropic, Ollama, and Bedrock.
API keys are read from environment variables — never logged.
"""
from __future__ import annotations

import json
import os
import time
from typing import Any, Dict, Generator, Iterator, List, Optional, Union

from .logger import get_logger
from .nae_types import NAEConfig, ToolCall
from .payload_builder import PayloadBuilder, ContextTooLargeError

_log = get_logger("llm_client")

# ─── Provider constants ───────────────────────────────────────────────────────

_OPENAI_BASE     = "https://api.openai.com/v1"
_ANTHROPIC_BASE  = "https://api.anthropic.com/v1"
_OLLAMA_BASE     = "http://localhost:11434"

_MAX_RETRIES     = 3
_MAX_CONTEXT_RETRIES = 2
_RETRY_BASE_SECS = 1.0
_RETRYABLE_STATUS = frozenset({429, 500, 502, 503, 504})  # 429 = rate limit

# Bedrock can be slow for large prompts; default to 5 minutes (configurable via env).
_BEDROCK_TIMEOUT_SECS = int(os.environ.get("MIRA_BEDROCK_TIMEOUT", "300"))


class LLMError(Exception):
    """Raised when the LLM API returns a non-retryable error."""
    def __init__(self, message: str, status_code: int = 0) -> None:
        super().__init__(message)
        self.status_code = status_code


class LLMClient:
    """
    Thin, provider-agnostic LLM client.

    Supports:
    - Synchronous completion  → complete()
    - Streaming generator     → stream()
    - Exponential back-off    → 5xx retries (max 3)
    - Log sanitisation        → Authorization headers never appear in logs
    """

    def __init__(self, config: NAEConfig) -> None:
        self._config = config
        self._provider = config.provider.lower()

        # Late-bind httpx to allow import without it installed at module level
        try:
            import httpx  # type: ignore
            self._httpx = httpx
        except ImportError as e:
            raise ImportError(
                "httpx is required for the Native Agent Engine. "
                "Run: pip install httpx"
            ) from e

        # Bedrock path uses boto3 (same as RLM engine)
        self._bedrock_client: Any = None
        if self._provider == "bedrock":
            self._bedrock_client = self._build_bedrock_client()

        # Provider-aware payload builder enforces context budgets before every call.
        self._payload_builder = PayloadBuilder(
            config, self._provider, config.model_id
        )

        # Accumulated token counts from model API responses (all calls in this session)
        self._total_input_tokens: int = 0
        self._total_output_tokens: int = 0

    # ── Configuration helpers ─────────────────────────────────────────────────

    def _base_url(self) -> str:
        if self._config.base_url:
            return self._config.base_url.rstrip("/")
        if self._provider == "anthropic":
            return _ANTHROPIC_BASE
        if self._provider == "ollama":
            return _OLLAMA_BASE
        return _OPENAI_BASE  # openai + bedrock-via-openai compat

    def _headers(self) -> Dict[str, str]:
        hdrs: Dict[str, str] = {"Content-Type": "application/json"}
        if self._provider == "openai":
            key = os.environ.get("OPENAI_API_KEY", "")
            if key:
                hdrs["Authorization"] = f"Bearer {key}"
        elif self._provider == "anthropic":
            key = os.environ.get("ANTHROPIC_API_KEY", "")
            if key:
                hdrs["x-api-key"] = key
            hdrs["anthropic-version"] = "2023-06-01"
        # Ollama: no auth
        # Bedrock: uses boto3 signer
        return hdrs

    def _build_bedrock_client(self) -> Any:
        try:
            import boto3  # type: ignore
            from botocore.config import Config  # type: ignore
            region = os.environ.get("AWS_DEFAULT_REGION", "us-east-1")
            config = Config(
                read_timeout=_BEDROCK_TIMEOUT_SECS,
                connect_timeout=30,
                retries={"max_attempts": _MAX_RETRIES, "mode": "adaptive"},
            )
            return boto3.client(
                "bedrock-runtime", region_name=region, config=config
            )
        except Exception as e:
            _log.warn(f"Could not create Bedrock client: {e}")
            return None

    # ── Context-length error handling ─────────────────────────────────────────

    @staticmethod
    def _is_context_length_error(error: Union[LLMError, Exception]) -> bool:
        """Detect whether an exception is a provider context-length rejection."""
        text = ""
        status = 0
        if isinstance(error, LLMError):
            text = str(error)
            status = error.status_code
        else:
            text = str(error)

        # Normalised status set by _post_with_retry / _parse_bedrock_exception.
        if status == 413:
            return True

        lowered = text.lower()
        markers = [
            "context_length_exceeded",
            "context length",
            "maximum context length",
            "too many tokens",
            "input is too long",
            "prompt is too long",
            "exceeds max context length",
        ]
        return any(m in lowered for m in markers)

    def _record_context_length_error(self, error: Union[LLMError, Exception]) -> None:
        """Update PayloadBuilder ceiling from provider-reported limit, if known."""
        limit = self._extract_reported_limit(error)
        self._payload_builder.record_context_length_error(limit)

    @staticmethod
    def _extract_reported_limit(error: Union[LLMError, Exception]) -> Optional[int]:
        """Try to pull a numeric token limit out of an API error message."""
        import re
        text = str(error)
        # OpenAI: "... 200000 ... maximum context length ..."
        # Anthropic: "... 200000 ..."
        # Bedrock: "... 200000 ..."
        matches = re.findall(r"\b(\d{3,6})\b", text)
        if matches:
            # Prefer the largest number that looks like a context limit.
            nums = [int(m) for m in matches]
            for n in sorted(nums, reverse=True):
                if n >= 1024:
                    return n
        return None

    def _parse_bedrock_exception(self, exc: Exception) -> Optional[LLMError]:
        """Convert a Bedrock/boto3 exception into an LLMError when possible."""
        text = str(exc)
        if self._is_context_length_error(exc):
            err = LLMError(f"Bedrock context-length error: {text[:500]}", 413)
            return err
        if "throttling" in text.lower() or "toomanyrequests" in text.lower():
            return LLMError(f"Bedrock rate limit: {text[:200]}", 429)
        if "validation" in text.lower():
            return LLMError(f"Bedrock validation error: {text[:500]}", 400)
        return None

    # ── Synchronous completion ────────────────────────────────────────────────

    def complete(
        self,
        messages: List[Dict[str, Any]],
        system: Optional[str] = None,
        max_tokens: Optional[int] = None,
        temperature: float = 0.7,
        tools: Optional[List[Dict[str, Any]]] = None,
        stop: Optional[List[str]] = None,
    ) -> str:
        """Non-streaming completion. Returns the assistant text.

        Retries transparently if the provider rejects the prompt for exceeding
        its context window, shrinking the payload and learning the real limit.
        """
        last_error: Optional[Exception] = None
        for attempt in range(_MAX_CONTEXT_RETRIES + 1):
            payload, _estimated, _report = self._payload_builder.fit_payload(
                system,
                messages,
                tools,
                max_tokens=max_tokens,
                temperature=temperature,
                stream=False,
                stop=stop,
            )
            try:
                if self._provider == "bedrock":
                    return self._invoke_bedrock(payload)
                body = self._invoke_http(payload, stream=False)
                return self._extract_text(body)
            except ContextTooLargeError:
                # Already shrunk as far as possible locally; propagate.
                raise
            except LLMError as e:
                if not self._is_context_length_error(e):
                    raise
                self._record_context_length_error(e)
                last_error = e
                if attempt < _MAX_CONTEXT_RETRIES:
                    _log.warn(
                        f"Context-length error from provider (attempt {attempt + 1}); "
                        "rebuilding payload with reduced ceiling"
                    )
                    continue
                # Exhausted context-length retries; fall out and raise below.
                break
        raise LLMError(f"Exhausted context-length retries: {last_error}") from last_error

    def _invoke_http(self, payload: Dict[str, Any], stream: bool = False) -> Dict[str, Any]:
        """Send a payload to the HTTP provider and return the parsed body."""
        body = self._post_with_retry(payload, stream=stream)
        self._accumulate_usage(body)
        return body

    def _invoke_bedrock(self, payload: Dict[str, Any]) -> str:
        """Send a payload to AWS Bedrock and return the assistant text."""
        if not self._bedrock_client:
            raise LLMError("Bedrock client not initialised")
        try:
            resp = self._bedrock_client.invoke_model(
                modelId=self._config.model_id,
                body=json.dumps(payload),
                contentType="application/json",
                accept="application/json",
            )
            result = json.loads(resp["body"].read())
            self._accumulate_usage(result)
            return self._extract_bedrock_text(result)
        except Exception as e:
            parsed = self._parse_bedrock_exception(e)
            if parsed:
                raise parsed
            raise LLMError(f"Bedrock completion error: {e}") from e

    # ── Streaming ─────────────────────────────────────────────────────────────

    def stream(
        self,
        messages: List[Dict[str, Any]],
        system: Optional[str] = None,
        max_tokens: Optional[int] = None,
        temperature: float = 0.7,
        tools: Optional[List[Dict[str, Any]]] = None,
    ) -> Iterator[Union[str, List[ToolCall]]]:
        """Yield text str chunks and, at the very end, a List[ToolCall] if the model
        issued structured tool calls via the native API (OpenAI / Anthropic tool_use).
        Falls back to text-only for providers that don't support native tool use.

        Like complete(), this retries on provider context-length errors by
        rebuilding the payload with a lower ceiling.
        """
        last_error: Optional[Exception] = None
        for attempt in range(_MAX_CONTEXT_RETRIES + 1):
            try:
                if self._provider == "bedrock":
                    yield from self._stream_bedrock(messages, system, max_tokens, temperature, tools)
                    return
                yield from self._stream_http(messages, system, max_tokens, temperature, tools)
                return
            except ContextTooLargeError:
                raise
            except LLMError as e:
                if not self._is_context_length_error(e):
                    raise
                self._record_context_length_error(e)
                last_error = e
                if attempt < _MAX_CONTEXT_RETRIES:
                    _log.warn(
                        f"Context-length error from provider during stream "
                        f"(attempt {attempt + 1}); rebuilding payload with reduced ceiling"
                    )
                    continue
                # Exhausted context-length retries; fall out and raise below.
                break
        raise LLMError(f"Exhausted context-length stream retries: {last_error}") from last_error

    def _stream_http(
        self,
        messages: List[Dict[str, Any]],
        system: Optional[str],
        max_tokens: Optional[int],
        temperature: float,
        tools: Optional[List[Dict[str, Any]]],
    ) -> Iterator[Union[str, List[ToolCall]]]:
        payload, _estimated, _report = self._payload_builder.fit_payload(
            system,
            messages,
            tools,
            max_tokens=max_tokens,
            temperature=temperature,
            stream=True,
        )
        attempt = 0
        while attempt <= _MAX_RETRIES:
            try:
                url = self._stream_url()
                with self._httpx.Client(timeout=120.0) as client:
                    with client.stream(
                        "POST",
                        url,
                        headers=self._headers(),
                        content=json.dumps(payload).encode(),
                    ) as resp:
                        if resp.status_code in _RETRYABLE_STATUS and attempt < _MAX_RETRIES:
                            retry_after = float(resp.headers.get("Retry-After", _RETRY_BASE_SECS * (2 ** attempt)))
                            _log.warn(f"Stream HTTP {resp.status_code} — retrying in {retry_after:.1f}s")
                            time.sleep(retry_after)
                            attempt += 1
                            continue
                        if resp.status_code >= 400:
                            err = LLMError(
                                f"LLM API error: {resp.status_code} {resp.text[:500]}",
                                resp.status_code,
                            )
                            if self._is_context_length_error(err):
                                err.status_code = 413
                            raise err
                        yield from self._parse_sse_stream(resp)
                        return
            except LLMError:
                raise
            except Exception as e:
                if attempt >= _MAX_RETRIES:
                    raise LLMError(f"LLM stream error after {attempt} retries: {e}") from e
                attempt += 1
                time.sleep(_RETRY_BASE_SECS * (2 ** (attempt - 1)))

    def _stream_bedrock(
        self,
        messages: List[Dict[str, Any]],
        system: Optional[str],
        max_tokens: Optional[int],
        temperature: float,
        tools: Optional[List[Dict[str, Any]]],
    ) -> Iterator[Union[str, List[ToolCall]]]:
        if not self._bedrock_client:
            raise LLMError("Bedrock client not initialised")
        payload, _estimated, _report = self._payload_builder.fit_payload(
            system,
            messages,
            tools,
            max_tokens=max_tokens,
            temperature=temperature,
            stream=True,
        )
        anthropic_current: Optional[Dict[str, str]] = None
        anthropic_done: List[Dict[str, str]] = []
        try:
            resp = self._bedrock_client.invoke_model_with_response_stream(
                modelId=self._config.model_id,
                body=json.dumps(payload),
                contentType="application/json",
                accept="application/json",
            )
            for event in resp["body"]:
                chunk = event.get("chunk")
                if chunk:
                    data = json.loads(chunk["bytes"].decode())
                    text = self._extract_bedrock_stream_chunk(data)
                    if text:
                        yield text
                    # Bedrock Anthropic format uses same event types as Anthropic HTTP
                    anthropic_current = self._collect_anthropic_tool_delta(
                        data, anthropic_current, anthropic_done
                    )
                    self._accumulate_stream_usage(data)
        except Exception as e:
            parsed = self._parse_bedrock_exception(e)
            if parsed:
                raise parsed
            raise LLMError(f"Bedrock stream error: {e}") from e
        # Emit any tool calls collected
        tool_calls = self._finalize_tool_calls({}, anthropic_done)
        if tool_calls:
            yield tool_calls

    # ── HTTP helpers ──────────────────────────────────────────────────────────

    def _completion_url(self) -> str:
        base = self._base_url()
        if self._provider == "anthropic":
            return f"{base}/messages"
        if self._provider == "ollama":
            return f"{base}/api/chat"
        return f"{base}/chat/completions"

    def _stream_url(self) -> str:
        return self._completion_url()

    def _post_with_retry(self, payload: Dict[str, Any], stream: bool = False) -> Dict[str, Any]:
        url = self._completion_url()
        attempt = 0
        while attempt <= _MAX_RETRIES:
            try:
                with self._httpx.Client(timeout=120.0) as client:
                    resp = client.post(
                        url,
                        headers=self._headers(),
                        content=json.dumps(payload).encode(),
                    )
                if resp.status_code in _RETRYABLE_STATUS and attempt < _MAX_RETRIES:
                    retry_after = float(resp.headers.get("Retry-After", _RETRY_BASE_SECS * (2 ** attempt)))
                    _log.warn(f"HTTP {resp.status_code} — retrying in {retry_after:.1f}s (attempt {attempt+1})")
                    time.sleep(retry_after)
                    attempt += 1
                    continue
                if resp.status_code >= 400:
                    err = LLMError(
                        f"LLM API error: {resp.status_code} {resp.text[:500]}",
                        resp.status_code,
                    )
                    if self._is_context_length_error(err):
                        err.status_code = 413  # normalise for downstream detection
                    raise err
                return resp.json()
            except LLMError:
                raise
            except Exception as e:
                if attempt >= _MAX_RETRIES:
                    raise LLMError(f"LLM HTTP error after {attempt} retries: {e}") from e
                attempt += 1
                time.sleep(_RETRY_BASE_SECS * (2 ** (attempt - 1)))
        raise LLMError("Exhausted retries")

    # ── Tool call accumulation helpers ──────────────────────────────────────────

    def _collect_openai_tool_delta(
        self, data: Dict[str, Any], acc: Dict[int, Dict[str, str]]
    ) -> None:
        """Accumulate OpenAI streaming tool_calls deltas into `acc` (index → {name, arguments_str, id})."""
        choices = data.get("choices", [])
        if not choices:
            return
        delta = choices[0].get("delta", {})
        for tc_delta in delta.get("tool_calls", []):
            idx = tc_delta.get("index", 0)
            if idx not in acc:
                acc[idx] = {"name": "", "arguments_str": "", "id": ""}
            fn = tc_delta.get("function", {})
            if "name" in fn:
                acc[idx]["name"] += fn["name"]
            if "arguments" in fn:
                acc[idx]["arguments_str"] += fn["arguments"]
            if "id" in tc_delta:
                acc[idx]["id"] = tc_delta["id"]

    def _collect_anthropic_tool_delta(
        self,
        data: Dict[str, Any],
        current: Optional[Dict[str, str]],
        completed: List[Dict[str, str]],
    ) -> Optional[Dict[str, str]]:
        """
        Accumulate Anthropic content_block tool_use events.
        Returns the updated `current` block (None when a block is closed).
        Mutates `completed` in place when a block finishes.
        """
        event_type = data.get("type", "")
        if event_type == "content_block_start":
            block = data.get("content_block", {})
            if block.get("type") == "tool_use":
                return {
                    "name": block.get("name", ""),
                    "id": block.get("id", ""),
                    "partial_json": "",
                }
            return current
        if event_type == "content_block_delta" and current is not None:
            delta = data.get("delta", {})
            if delta.get("type") == "input_json_delta":
                current["partial_json"] += delta.get("partial_json", "")
            return current
        if event_type == "content_block_stop" and current is not None:
            completed.append(current)
            return None
        return current

    def _finalize_tool_calls(
        self,
        openai_tcs: Dict[int, Dict[str, str]],
        anthropic_done: List[Dict[str, str]],
    ) -> List[ToolCall]:
        """Convert accumulated raw dicts into ToolCall objects."""
        result: List[ToolCall] = []
        for idx in sorted(openai_tcs):
            tc = openai_tcs[idx]
            name = tc.get("name", "").strip()
            if not name:
                continue
            try:
                args = json.loads(tc.get("arguments_str", "{}") or "{}")
            except json.JSONDecodeError:
                args = {}
            result.append(ToolCall(tool_name=name, tool_input=args, call_id=tc.get("id", "")))
        for tc in anthropic_done:
            name = tc.get("name", "").strip()
            if not name:
                continue
            try:
                args = json.loads(tc.get("partial_json", "{}") or "{}")
            except json.JSONDecodeError:
                args = {}
            result.append(ToolCall(tool_name=name, tool_input=args, call_id=tc.get("id", "")))
        return result

    def _parse_sse_stream(
        self, resp: Any
    ) -> Generator[Union[str, List[ToolCall]], None, None]:
        """
        Parse Server-Sent Events from a streaming response.
        Yields str chunks for text content and, at the very end, a List[ToolCall]
        when the model responded with native structured tool calls (OpenAI / Anthropic).
        """
        openai_tcs: Dict[int, Dict[str, str]] = {}  # index → {name, arguments_str}
        anthropic_current: Optional[Dict[str, str]] = None
        anthropic_done: List[Dict[str, str]] = []
        ollama_tcs: List[ToolCall] = []  # Ollama NDJSON tool calls (message.tool_calls)

        for raw in resp.iter_lines():
            line = raw if isinstance(raw, str) else raw.decode("utf-8", errors="replace")
            if not line:
                continue
            if line.startswith("data: "):
                data_str = line[6:]
                if data_str.strip() == "[DONE]":
                    break
                try:
                    data = json.loads(data_str)
                    chunk = self._extract_stream_chunk(data)
                    if chunk:
                        yield chunk
                    self._collect_openai_tool_delta(data, openai_tcs)
                    # Anthropic HTTP streaming: capture usage from message_start / message_delta
                    self._accumulate_stream_usage(data)
                except json.JSONDecodeError:
                    pass
            elif line.startswith("{"):
                # Anthropic SSE and Ollama NDJSON send raw JSON lines (not "data: " prefixed)
                try:
                    data = json.loads(line)
                    chunk = self._extract_stream_chunk(data)
                    if chunk:
                        yield chunk
                    # Ollama format: {"message": {"tool_calls": [{"function": {"name": ..., "arguments": ...}}]}}
                    msg = data.get("message", {})
                    for tc in msg.get("tool_calls", []):
                        fn = tc.get("function", {})
                        name = fn.get("name", "")
                        args = fn.get("arguments", {})
                        if isinstance(args, str):
                            try:
                                args = json.loads(args)
                            except json.JSONDecodeError:
                                args = {}
                        if name:
                            ollama_tcs.append(ToolCall(tool_name=name, tool_input=args))
                    anthropic_current = self._collect_anthropic_tool_delta(
                        data, anthropic_current, anthropic_done
                    )
                    # Anthropic SSE raw-JSON streaming: capture usage
                    self._accumulate_stream_usage(data)
                except json.JSONDecodeError:
                    pass

        # Emit structured tool calls collected during the stream (once, at the end)
        tool_calls = self._finalize_tool_calls(openai_tcs, anthropic_done) + ollama_tcs
        if tool_calls:
            yield tool_calls

    # ── Response extractors ───────────────────────────────────────────────────

    def _extract_text(self, body: Dict[str, Any]) -> str:
        """Extract assistant text from a completed response body."""
        # Anthropic
        if "content" in body and isinstance(body["content"], list):
            return "".join(
                b.get("text", "") for b in body["content"]
                if isinstance(b, dict) and b.get("type") == "text"
            )
        # OpenAI-compat
        choices = body.get("choices", [])
        if choices:
            msg = choices[0].get("message", {})
            return msg.get("content", "") or ""
        # Ollama
        if "message" in body:
            return body["message"].get("content", "") or ""
        return ""

    def _extract_stream_chunk(self, data: Dict[str, Any]) -> str:
        """Extract text from a single SSE data chunk."""
        # OpenAI-compat delta
        choices = data.get("choices", [])
        if choices:
            delta = choices[0].get("delta", {})
            return delta.get("content", "") or ""
        # Anthropic event: content_block_delta
        if data.get("type") == "content_block_delta":
            return data.get("delta", {}).get("text", "") or ""
        # Ollama
        if "message" in data:
            return data["message"].get("content", "") or ""
        return ""

    def _extract_bedrock_text(self, result: Dict[str, Any]) -> str:
        content = result.get("content", [])
        if isinstance(content, list):
            return "".join(b.get("text", "") for b in content if b.get("type") == "text")
        return str(result.get("content", ""))

    def _extract_bedrock_stream_chunk(self, data: Dict[str, Any]) -> str:
        if data.get("type") == "content_block_delta":
            return data.get("delta", {}).get("text", "") or ""
        return ""

    # ── Token usage helpers ───────────────────────────────────────────────────

    def _accumulate_usage(self, body: Dict[str, Any]) -> None:
        """Extract and accumulate token counts from a completed API response body."""
        usage = body.get("usage", {})
        # Anthropic / Bedrock: input_tokens / output_tokens
        # OpenAI-compat: prompt_tokens / completion_tokens
        self._total_input_tokens += (
            usage.get("input_tokens") or usage.get("prompt_tokens") or 0
        )
        self._total_output_tokens += (
            usage.get("output_tokens") or usage.get("completion_tokens") or 0
        )
        # Ollama non-streaming: tokens are at the top level, not under "usage"
        if not usage:
            self._total_input_tokens += body.get("prompt_eval_count", 0)
            self._total_output_tokens += body.get("eval_count", 0)

    def _accumulate_stream_usage(self, data: Dict[str, Any]) -> None:
        """Extract token counts from streaming events (Anthropic SSE, OpenAI, Ollama NDJSON)."""
        event_type = data.get("type", "")
        if event_type == "message_start":
            # Anthropic SSE: {"type": "message_start", "message": {"usage": {"input_tokens": N}}}
            msg_usage = data.get("message", {}).get("usage", {})
            self._total_input_tokens += msg_usage.get("input_tokens", 0)
        elif event_type == "message_delta":
            # Anthropic SSE: {"type": "message_delta", "usage": {"output_tokens": M}}
            self._total_output_tokens += data.get("usage", {}).get("output_tokens", 0)
        elif data.get("done") is True:
            # Ollama NDJSON final chunk: top-level prompt_eval_count / eval_count
            self._total_input_tokens += data.get("prompt_eval_count", 0)
            self._total_output_tokens += data.get("eval_count", 0)
        else:
            # OpenAI streaming final chunk with stream_options include_usage:
            # {"choices": [], "usage": {"prompt_tokens": N, "completion_tokens": M}}
            usage = data.get("usage") or {}
            if usage and not data.get("choices"):  # empty choices = usage-only chunk
                self._total_input_tokens += usage.get("prompt_tokens", 0)
                self._total_output_tokens += usage.get("completion_tokens", 0)

    def get_usage(self) -> Dict[str, int]:
        """Return accumulated token counts across all LLM calls in this session."""
        return {
            "input_tokens": self._total_input_tokens,
            "output_tokens": self._total_output_tokens,
        }

    def complete_structured(
        self,
        messages: List[Dict[str, Any]],
        system: Optional[str] = None,
        max_tokens: int = 1024,
        temperature: float = 0.1,
    ) -> str:
        """Low-temperature completion for structured JSON responses."""
        return self.complete(
            messages=messages,
            system=system,
            max_tokens=max_tokens,
            temperature=temperature,
        )
