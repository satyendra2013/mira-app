"""
Configuration and utility functions for RLM Context Manager.
"""

import os
import json
import logging
from typing import Dict, Any, Optional
from pathlib import Path

from .models import RLMConfig, RetrievalStrategy


# Setup logging
def setup_logging(level: str = "INFO", log_file: Optional[str] = None):
    """
    Setup logging configuration.
    
    Args:
        level: Logging level
        log_file: Optional log file path
    """
    log_format = "%(asctime)s - %(name)s - %(levelname)s - %(message)s"
    
    handlers = [logging.StreamHandler()]
    if log_file:
        handlers.append(logging.FileHandler(log_file))
    
    logging.basicConfig(
        level=getattr(logging, level.upper()),
        format=log_format,
        handlers=handlers
    )


def load_config_from_file(config_path: str) -> RLMConfig:
    """
    Load configuration from JSON file.
    
    Args:
        config_path: Path to config file
        
    Returns:
        RLM configuration
    """
    with open(config_path, 'r') as f:
        config_dict = json.load(f)
    
    # Convert string enum values
    if 'retrieval_strategy' in config_dict:
        config_dict['retrieval_strategy'] = RetrievalStrategy(
            config_dict['retrieval_strategy']
        )
    
    return RLMConfig(**config_dict)


def save_config_to_file(config: RLMConfig, config_path: str):
    """
    Save configuration to JSON file.
    
    Args:
        config: RLM configuration
        config_path: Path to save config
    """
    config_dict = {
        "aws_region": config.aws_region,
        "model_id": config.model_id,
        "max_context_tokens": config.max_context_tokens,
        "target_context_tokens": config.target_context_tokens,
        "chunk_size": config.chunk_size,
        "chunk_overlap": config.chunk_overlap,
        "retrieval_strategy": config.retrieval_strategy.value,
        "top_k_segments": config.top_k_segments,
        "relevance_threshold": config.relevance_threshold,
        "max_recursion_depth": config.max_recursion_depth,
        "enable_recursive_decomposition": config.enable_recursive_decomposition,
        "enable_self_reflection": config.enable_self_reflection,
        "enable_caching": config.enable_caching,
        "cache_ttl": config.cache_ttl,
        "enable_compression": config.enable_compression,
        "compression_threshold": config.compression_threshold,
        "temperature": config.temperature,
        "max_tokens": config.max_tokens,
        "stop_sequences": config.stop_sequences,
        "verbose": config.verbose,
        "log_level": config.log_level
    }
    
    with open(config_path, 'w') as f:
        json.dump(config_dict, f, indent=2)


def load_config_from_env() -> RLMConfig:
    """
    Load configuration from environment variables.
    
    Returns:
        RLM configuration
    """
    return RLMConfig(
        aws_region=os.getenv("AWS_REGION", "us-east-1"),
        model_id=os.getenv("BEDROCK_MODEL_ID", "anthropic.claude-3-5-sonnet-20241022-v2:0"),
        max_context_tokens=int(os.getenv("MAX_CONTEXT_TOKENS", "200000")),
        target_context_tokens=int(os.getenv("TARGET_CONTEXT_TOKENS", "150000")),
        chunk_size=int(os.getenv("CHUNK_SIZE", "4000")),
        chunk_overlap=int(os.getenv("CHUNK_OVERLAP", "200")),
        retrieval_strategy=RetrievalStrategy(
            os.getenv("RETRIEVAL_STRATEGY", "hybrid")
        ),
        top_k_segments=int(os.getenv("TOP_K_SEGMENTS", "5")),
        relevance_threshold=float(os.getenv("RELEVANCE_THRESHOLD", "0.5")),
        max_recursion_depth=int(os.getenv("MAX_RECURSION_DEPTH", "3")),
        enable_recursive_decomposition=os.getenv("ENABLE_RECURSION", "true").lower() == "true",
        temperature=float(os.getenv("TEMPERATURE", "0.7")),
        max_tokens=int(os.getenv("MAX_TOKENS", "4096")),
        verbose=os.getenv("VERBOSE", "false").lower() == "true",
        log_level=os.getenv("LOG_LEVEL", "INFO")
    )


def get_default_config_path() -> Path:
    """Get default configuration file path"""
    return Path.home() / ".rlm" / "config.json"


def ensure_config_dir():
    """Ensure configuration directory exists"""
    config_dir = Path.home() / ".rlm"
    config_dir.mkdir(exist_ok=True)
    return config_dir


# Token counting utilities
def estimate_tokens(text: str) -> int:
    """
    Estimate token count for text.
    
    Args:
        text: Input text
        
    Returns:
        Estimated token count
    """
    # Rough estimation: 1 token ≈ 4 characters
    return len(text) // 4


def format_tokens(token_count: int) -> str:
    """
    Format token count for display.
    
    Args:
        token_count: Number of tokens
        
    Returns:
        Formatted string
    """
    if token_count < 1000:
        return f"{token_count} tokens"
    elif token_count < 1_000_000:
        return f"{token_count / 1000:.1f}K tokens"
    else:
        return f"{token_count / 1_000_000:.1f}M tokens"


# Cost estimation
def estimate_cost(input_tokens: int, output_tokens: int, model_id: str = "claude-3.5-sonnet") -> float:
    """
    Estimate cost for API call.
    
    Args:
        input_tokens: Input token count
        output_tokens: Output token count
        model_id: Model identifier
        
    Returns:
        Estimated cost in USD
    """
    # Pricing (as of Jan 2026)
    pricing = {
        "claude-3.5-sonnet": {
            "input": 3.0 / 1_000_000,   # $3 per million
            "output": 15.0 / 1_000_000  # $15 per million
        },
        "claude-3-opus": {
            "input": 15.0 / 1_000_000,
            "output": 75.0 / 1_000_000
        },
        "claude-3-haiku": {
            "input": 0.25 / 1_000_000,
            "output": 1.25 / 1_000_000
        }
    }
    
    # Extract base model name
    for key in pricing:
        if key in model_id.lower():
            rates = pricing[key]
            return (input_tokens * rates["input"]) + (output_tokens * rates["output"])
    
    # Default to Sonnet pricing
    return (input_tokens * 3.0 / 1_000_000) + (output_tokens * 15.0 / 1_000_000)


def format_cost(cost: float) -> str:
    """
    Format cost for display.
    
    Args:
        cost: Cost in USD
        
    Returns:
        Formatted string
    """
    if cost < 0.01:
        return f"${cost * 100:.2f}¢"
    else:
        return f"${cost:.4f}"


# Validation utilities
def validate_aws_credentials() -> bool:
    """
    Validate AWS credentials are configured.
    
    Returns:
        True if credentials are valid
    """
    try:
        import boto3
        sts = boto3.client('sts')
        sts.get_caller_identity()
        return True
    except Exception:
        return False


def validate_config(config: RLMConfig) -> Dict[str, Any]:
    """
    Validate configuration.
    
    Args:
        config: Configuration to validate
        
    Returns:
        Validation results
    """
    issues = []
    warnings = []
    
    # Check token limits
    if config.target_context_tokens > config.max_context_tokens:
        issues.append("target_context_tokens cannot exceed max_context_tokens")
    
    if config.chunk_size > config.target_context_tokens:
        warnings.append("chunk_size is larger than target_context_tokens")
    
    # Check recursion settings
    if config.max_recursion_depth < 1:
        issues.append("max_recursion_depth must be at least 1")
    
    if config.max_recursion_depth > 5:
        warnings.append("max_recursion_depth > 5 may be slow and expensive")
    
    # Check retrieval settings
    if config.top_k_segments < 1:
        issues.append("top_k_segments must be at least 1")
    
    if config.relevance_threshold < 0 or config.relevance_threshold > 1:
        issues.append("relevance_threshold must be between 0 and 1")
    
    # Check LLM settings
    if config.temperature < 0 or config.temperature > 1:
        issues.append("temperature must be between 0 and 1")
    
    if config.max_tokens < 1:
        issues.append("max_tokens must be at least 1")
    
    return {
        "valid": len(issues) == 0,
        "issues": issues,
        "warnings": warnings
    }


# File utilities
def read_file_content(file_path: str) -> str:
    """
    Read content from file.
    
    Args:
        file_path: Path to file
        
    Returns:
        File content
    """
    path = Path(file_path)
    
    if not path.exists():
        raise FileNotFoundError(f"File not found: {file_path}")
    
    with open(path, 'r', encoding='utf-8') as f:
        return f.read()


def write_file_content(file_path: str, content: str):
    """
    Write content to file.
    
    Args:
        file_path: Path to file
        content: Content to write
    """
    path = Path(file_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    
    with open(path, 'w', encoding='utf-8') as f:
        f.write(content)
