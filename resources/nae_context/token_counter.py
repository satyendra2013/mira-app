"""
NAE Token Counter
=================
Estimates token counts for strings and message lists.
Falls back to a character-approximation when tiktoken is not installed
(1 token ≈ 4 chars for most LLM vocabularies).
"""
from __future__ import annotations

import os
from typing import Any, Dict, List, Optional

_TIKTOKEN_AVAILABLE = False
_tiktoken_enc: Any = None

try:
    import tiktoken  # type: ignore
    _tiktoken_enc = tiktoken.get_encoding("cl100k_base")
    _TIKTOKEN_AVAILABLE = True
except Exception:
    pass

# Chars-per-token fallback ratio (conservative: 3.5 chars/token)
_CHARS_PER_TOKEN = 3.5


def count_tokens(text: str) -> int:
    """Return the approximate token count for a string."""
    if not text:
        return 0
    if _TIKTOKEN_AVAILABLE and _tiktoken_enc is not None:
        try:
            return len(_tiktoken_enc.encode(text))
        except Exception:
            pass
    return max(1, int(len(text) / _CHARS_PER_TOKEN))


def count_messages_tokens(messages: List[Dict[str, Any]]) -> int:
    """
    Estimate total token count for a list of message dicts.
    Accounts for per-message framing overhead (~4 tokens each).
    """
    total = 0
    for msg in messages:
        content = msg.get("content", "")
        if isinstance(content, list):
            # Anthropic-style content blocks
            for block in content:
                if isinstance(block, dict):
                    total += count_tokens(block.get("text", "") or str(block))
        elif isinstance(content, str):
            total += count_tokens(content)
        total += 4  # per-message framing tokens (role, etc.)
    return total + 2  # conversation framing


def count_tools_tokens(tools: List[Dict[str, Any]]) -> int:
    """Estimate token count for a tool schema list."""
    import json
    total = 0
    for tool in tools:
        total += count_tokens(json.dumps(tool))
    return total
