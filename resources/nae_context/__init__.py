"""
Native Agent Engine (NAE) Python package.
Direct LLM API access with full context management, episodic memory,
document injection, MCP tool integration, and multi-agent orchestration.
"""
from .nae import NativeAgentEngine
from .nae_types import (
    NAEConfig,
    NAEResponse,
    NAETurn,
    NAEStatus,
    TokenBudget,
    CompactionReport,
    EpisodeEntry,
    SubTaskSpec,
    ComplexityDecision,
)
from .reflection_memory import ReflectionMemory, LearnedLesson, format_lessons
from .logger import NAELogger, get_logger

__version__ = "1.0.0"
__all__ = [
    "NativeAgentEngine",
    "NAEConfig",
    "NAEResponse",
    "NAETurn",
    "NAEStatus",
    "TokenBudget",
    "CompactionReport",
    "EpisodeEntry",
    "SubTaskSpec",
    "ComplexityDecision",
    "ReflectionMemory",
    "LearnedLesson",
    "format_lessons",
    "NAELogger",
    "get_logger",
]
