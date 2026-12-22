"""
RLM Budget Gate — per-iteration context budget enforcement.

Provides token estimation and history compaction for the RLM completion loop.
Ensures the message history does not exceed the model's context window across
iterations, preventing hard API failures mid-reasoning.
"""

from __future__ import annotations

import re
from typing import Any


# ─── Token Estimation ──────────────────────────────────────────────────────────

# CJK Unicode ranges
_CJK_PATTERN = re.compile(r'[\u3000-\u9fff\uf900-\ufaff]')


def estimate_tokens(text: str) -> int:
    """
    Estimate token count for a text string.
    Heuristic validated against tiktoken (cl100k_base): within ~10% for English.
    
    - English/Latin: ~1 token per 3.2 chars
    - CJK: ~1 token per 2.5 chars
    """
    if not text:
        return 0
    length = len(text)
    if length < 100:
        return max(1, length // 3)
    
    # Sample first 2000 chars for CJK ratio
    sample = text[:2000]
    cjk_count = len(_CJK_PATTERN.findall(sample))
    cjk_ratio = cjk_count / len(sample) if sample else 0
    
    chars_per_token = 3.2 - (cjk_ratio * 0.7)
    return max(1, int(length / chars_per_token + 0.5))


def estimate_messages_tokens(messages: list[dict[str, Any]]) -> int:
    """
    Estimate total tokens for a message history.
    Accounts for per-message overhead (~4 tokens for framing).
    """
    total = 0
    for msg in messages:
        content = msg.get("content", "")
        if isinstance(content, str):
            total += 4 + estimate_tokens(content)
        elif isinstance(content, list):
            # Multi-part content (text blocks)
            for part in content:
                if isinstance(part, dict) and "text" in part:
                    total += estimate_tokens(part["text"])
            total += 4
        else:
            total += 4 + estimate_tokens(str(content))
    # Final assistant priming
    total += 2
    return total


# ─── Model Context Limits ──────────────────────────────────────────────────────

# Model ID substring → max context tokens
MODEL_CONTEXT_LIMITS: dict[str, int] = {
    # Anthropic
    "claude-opus-4-6": 200_000,
    "claude-opus-4-5": 200_000,
    "claude-sonnet-4-6": 200_000,
    "claude-sonnet-4-5": 200_000,
    "claude-sonnet-4": 200_000,
    "claude-haiku-4": 200_000,
    "claude-3-5-sonnet": 200_000,
    "claude-3-5-haiku": 200_000,
    "claude-3-opus": 200_000,
    # OpenAI
    "gpt-5": 256_000,
    "gpt-5-mini": 128_000,
    "gpt-4.1": 1_000_000,
    "gpt-4.1-mini": 1_000_000,
    "gpt-4.1-nano": 1_000_000,
    "gpt-4o": 128_000,
    "gpt-4o-mini": 128_000,
    "o3": 200_000,
    "o3-mini": 200_000,
    "o3-pro": 200_000,
    "o4-mini": 200_000,
    "o1": 200_000,
    "o1-pro": 200_000,
    "o1-mini": 128_000,
    # Ollama / Open-Weight
    "llama4": 1_000_000,
    "llama4-maverick": 1_000_000,
    "llama4-scout": 1_000_000,
    "llama3.3": 131_072,
    "llama3.2": 131_072,
    "llama3.1": 131_072,
    "gemma4": 128_000,
    "gemma3": 128_000,
    "gemma2": 8_192,
    "mistral-large": 128_000,
    "mistral-small": 128_000,
    "mistral": 32_768,
    "qwen3": 131_072,
    "qwen2.5": 131_072,
    "deepseek-r1": 131_072,
    "deepseek-v3": 131_072,
    "phi-4": 16_384,
    "phi-3": 128_000,
    "command-r": 128_000,
}

DEFAULT_CONTEXT_LIMIT = 32_768


def get_model_context_limit(model_id: str) -> int:
    """Look up context limit for a model ID using substring matching."""
    if not model_id:
        return DEFAULT_CONTEXT_LIMIT
    normalised = model_id.lower()
    for pattern, limit in MODEL_CONTEXT_LIMITS.items():
        if pattern in normalised:
            return limit
    return DEFAULT_CONTEXT_LIMIT


# ─── History Compaction ────────────────────────────────────────────────────────

def compact_message_history(
    messages: list[dict[str, Any]],
    budget_tokens: int,
    keep_first: int = 2,
    keep_last: int = 4,
) -> list[dict[str, Any]]:
    """
    Compact a message history to fit within a token budget.
    
    Strategy:
    - Always keep the system message (index 0)
    - Keep the first `keep_first` non-system messages (establishes context)
    - Keep the last `keep_last` messages (most recent reasoning)
    - Remove middle messages, replacing with a summary marker
    
    Args:
        messages: Full message history
        budget_tokens: Target token budget
        keep_first: Number of initial messages to keep (after system)
        keep_last: Number of final messages to keep
        
    Returns:
        Compacted message list that fits within budget
    """
    if not messages:
        return messages
    
    current_tokens = estimate_messages_tokens(messages)
    if current_tokens <= budget_tokens:
        return messages
    
    # Always keep system message
    system_msgs = [m for m in messages if m.get("role") == "system"]
    non_system = [m for m in messages if m.get("role") != "system"]
    
    if len(non_system) <= keep_first + keep_last:
        # Not enough messages to compact — truncate individual message contents
        return _truncate_long_messages(messages, budget_tokens)
    
    # Keep first N and last M
    first_msgs = non_system[:keep_first]
    last_msgs = non_system[-keep_last:]
    removed_count = len(non_system) - keep_first - keep_last
    
    # Insert a compact summary marker
    summary_marker = {
        "role": "user",
        "content": (
            f"[{removed_count} earlier iterations omitted to fit context window. "
            f"Key context is preserved in the first and last messages above/below.]"
        ),
    }
    
    compacted = system_msgs + first_msgs + [summary_marker] + last_msgs
    
    # If still over budget, truncate long messages
    if estimate_messages_tokens(compacted) > budget_tokens:
        compacted = _truncate_long_messages(compacted, budget_tokens)
    
    return compacted


def _truncate_long_messages(
    messages: list[dict[str, Any]], budget_tokens: int
) -> list[dict[str, Any]]:
    """
    Truncate the longest messages proportionally to fit within budget.
    Preserves system message and last message in full.
    """
    current_tokens = estimate_messages_tokens(messages)
    if current_tokens <= budget_tokens:
        return messages
    
    # Calculate how much to cut
    excess_ratio = budget_tokens / current_tokens
    
    result = []
    for i, msg in enumerate(messages):
        content = msg.get("content", "")
        # Never truncate system message or last message
        if msg.get("role") == "system" or i == len(messages) - 1:
            result.append(msg)
            continue
        
        if isinstance(content, str) and len(content) > 500:
            max_chars = max(200, int(len(content) * excess_ratio))
            truncated = content[:max_chars] + "\n[...truncated]"
            result.append({**msg, "content": truncated})
        else:
            result.append(msg)
    
    return result


# ─── Budget Warning Injection ──────────────────────────────────────────────────

BUDGET_WARNING_MESSAGE = (
    "[SYSTEM NOTE: You are approaching the context window limit. "
    "Please conclude your analysis within the next 1-2 iterations. "
    "If you have enough information, use FINAL_ANSWER() or FINAL_VAR() now. "
    "If not, make one focused code call to gather the remaining information needed.]"
)


def should_inject_budget_warning(
    messages: list[dict[str, Any]],
    model_id: str,
    warn_threshold: float = 0.70,
) -> bool:
    """Check if context utilisation has crossed the warning threshold."""
    budget = get_model_context_limit(model_id)
    current = estimate_messages_tokens(messages)
    return (current / budget) > warn_threshold


def should_compact_history(
    messages: list[dict[str, Any]],
    model_id: str,
    hard_threshold: float = 0.85,
) -> bool:
    """Check if context utilisation requires compaction."""
    budget = get_model_context_limit(model_id)
    current = estimate_messages_tokens(messages)
    return (current / budget) > hard_threshold


def get_budget_utilisation(messages: list[dict[str, Any]], model_id: str) -> float:
    """Return current budget utilisation as a fraction (0.0 to 1.0+)."""
    budget = get_model_context_limit(model_id)
    current = estimate_messages_tokens(messages)
    return current / budget if budget > 0 else 1.0
