"""
RLM Context Manager - Recursive Language Model based context management framework
for agentic AI systems.

This library implements the TRUE Recursive Language Models approach where the LM
writes Python code to programmatically examine context and spawn recursive sub-calls
in a REPL environment.

Based on the research paper: https://github.com/alexzhang13/rlm

Features:
- Socket-based LM handler with subprocess isolation
- Depth-based model routing for cost optimization
- Structured logging and rich verbose output
- Multi-turn conversation support
"""

# TRUE RLM implementation (REPL-based)
from .rlm import RLM
from .logger import RLMLogger, VerbosePrinter, RLMMetadata
from .socket_handler import SocketLMHandler
from .llm_client import BedrockLLMClient, AnthropicLLMClient, OpenAILLMClient, OllamaLLMClient, create_llm_client
from .budget_gate import (
    estimate_tokens,
    estimate_messages_tokens,
    get_model_context_limit,
    compact_message_history,
    should_inject_budget_warning,
    should_compact_history,
    get_budget_utilisation,
)
from .claim_verifier import extract_citations, verify_response, VerificationReport

__version__ = "0.4.0"
__all__ = [
    "RLM",
    "RLMLogger",
    "VerbosePrinter",
    "RLMMetadata",
    "SocketLMHandler",
    "BedrockLLMClient",
    "AnthropicLLMClient",
    "OpenAILLMClient",
    "OllamaLLMClient",
    "create_llm_client",
    "estimate_tokens",
    "estimate_messages_tokens",
    "get_model_context_limit",
    "compact_message_history",
    "should_inject_budget_warning",
    "should_compact_history",
    "get_budget_utilisation",
    "extract_citations",
    "verify_response",
    "VerificationReport",
]
