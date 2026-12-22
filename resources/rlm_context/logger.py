"""
Structured logging and verbose printing for RLM.
Provides rich console output and persistent JSON logs.
"""

import json
import time
from dataclasses import dataclass, asdict
from datetime import datetime
from pathlib import Path
from typing import Any

from .rlm_types import RLMIteration, UsageSummary


@dataclass
class RLMMetadata:
    """Metadata about an RLM session."""
    root_model: str
    max_depth: int
    max_iterations: int
    backend: str
    backend_kwargs: dict[str, Any]
    environment_type: str
    environment_kwargs: dict[str, Any]
    recursive_model: str | None = None
    timestamp: str = ""
    
    def __post_init__(self):
        if not self.timestamp:
            self.timestamp = datetime.now().isoformat()


class RLMLogger:
    """
    Structured logger for RLM execution.
    Writes JSONL format logs for analysis and replay.
    """
    
    def __init__(self, log_file: str | Path):
        """
        Initialize logger.
        
        Args:
            log_file: Path to JSONL log file
        """
        self.log_file = Path(log_file)
        self.log_file.parent.mkdir(parents=True, exist_ok=True)
    
    def log_metadata(self, metadata: RLMMetadata) -> None:
        """Log session metadata."""
        entry = {
            "type": "metadata",
            "timestamp": datetime.now().isoformat(),
            **asdict(metadata)
        }
        self._write_log(entry)
    
    def log_iteration(self, iteration: RLMIteration, iteration_num: int) -> None:
        """Log a single RLM iteration."""
        entry = {
            "type": "iteration",
            "timestamp": datetime.now().isoformat(),
            "iteration_num": iteration_num,
            "response": iteration.response[:500] + "..." if len(iteration.response) > 500 else iteration.response,
            "code_blocks": len(iteration.code_blocks),
            "outputs": len(iteration.outputs),
            "final_answer": iteration.final_answer,
            "iteration_time": iteration.iteration_time,
            "usage": iteration.usage.to_dict() if iteration.usage else None
        }
        self._write_log(entry)
    
    def log_completion(
        self,
        prompt: str,
        response: str,
        iterations: int,
        execution_time: float,
        usage_summary: UsageSummary
    ) -> None:
        """Log a completed RLM session."""
        entry = {
            "type": "completion",
            "timestamp": datetime.now().isoformat(),
            "prompt_length": len(prompt),
            "response_length": len(response),
            "iterations": iterations,
            "execution_time": execution_time,
            "usage_summary": usage_summary.to_dict()
        }
        self._write_log(entry)
    
    def log_error(self, error: str, context: dict[str, Any] | None = None) -> None:
        """Log an error."""
        entry = {
            "type": "error",
            "timestamp": datetime.now().isoformat(),
            "error": error,
            **(context or {})
        }
        self._write_log(entry)
    
    def _write_log(self, entry: dict) -> None:
        """Write log entry to file."""
        with open(self.log_file, 'a', encoding='utf-8') as f:
            f.write(json.dumps(entry, ensure_ascii=False) + '\n')


class VerbosePrinter:
    """
    Rich console output for RLM execution.
    Provides formatted, colorful progress updates.
    """
    
    # ANSI color codes
    COLORS = {
        "reset": "\033[0m",
        "bold": "\033[1m",
        "dim": "\033[2m",
        "red": "\033[91m",
        "green": "\033[92m",
        "yellow": "\033[93m",
        "blue": "\033[94m",
        "magenta": "\033[95m",
        "cyan": "\033[96m",
        "white": "\033[97m",
    }
    
    def __init__(self, enabled: bool = True):
        """
        Initialize verbose printer.
        
        Args:
            enabled: Whether to print output
        """
        self.enabled = enabled
    
    def _colorize(self, text: str, color: str) -> str:
        """Apply color to text."""
        if not self.enabled:
            return text
        return f"{self.COLORS.get(color, '')}{text}{self.COLORS['reset']}"
    
    def _print(self, *args, **kwargs):
        """Print if enabled."""
        if self.enabled:
            print(*args, **kwargs)
    
    def print_metadata(self, metadata: RLMMetadata) -> None:
        """Print session metadata."""
        self._print("\n" + "=" * 80)
        self._print(self._colorize("RLM SESSION STARTED", "bold"))
        self._print("=" * 80)
        self._print(f"Root Model:        {self._colorize(metadata.root_model, 'cyan')}")
        if metadata.recursive_model:
            self._print(f"Recursive Model:   {self._colorize(metadata.recursive_model, 'cyan')}")
        self._print(f"Max Depth:         {metadata.max_depth}")
        self._print(f"Max Iterations:    {metadata.max_iterations}")
        self._print(f"Environment:       {metadata.environment_type}")
        self._print(f"Timestamp:         {metadata.timestamp}")
        self._print("=" * 80 + "\n")
    
    def print_iteration(self, iteration: RLMIteration, iteration_num: int) -> None:
        """Print a single iteration."""
        self._print(f"\n{self._colorize(f'┌─ ITERATION {iteration_num}', 'bold')}")
        self._print(f"│ Time: {iteration.iteration_time:.2f}s")
        
        # Code blocks
        if iteration.code_blocks:
            self._print(f"│ {self._colorize(f'Code Blocks: {len(iteration.code_blocks)}', 'blue')}")
            for i, code_block in enumerate(iteration.code_blocks[:2], 1):  # Show first 2
                code = code_block.code if hasattr(code_block, 'code') else str(code_block)
                preview = code[:60].replace('\n', ' ')
                if len(code) > 60:
                    preview += "..."
                self._print(f"│   [{i}] {self._colorize(preview, 'dim')}")
        
        # Outputs
        if iteration.outputs:
            self._print(f"│ {self._colorize(f'Outputs: {len(iteration.outputs)}', 'green')}")
            for i, output in enumerate(iteration.outputs[:2], 1):  # Show first 2
                preview = str(output)[:60].replace('\n', ' ')
                if len(str(output)) > 60:
                    preview += "..."
                self._print(f"│   [{i}] {preview}")
        
        # Response preview
        response_preview = iteration.response[:150].replace('\n', ' ')
        if len(iteration.response) > 150:
            response_preview += "..."
        self._print(f"│ {self._colorize('Response:', 'yellow')} {response_preview}")
        
        # Final answer detection
        if iteration.final_answer:
            self._print(f"│ {self._colorize('✓ FINAL ANSWER DETECTED', 'green')}")
        
        self._print(f"└{'─' * 78}")
    
    def print_final_answer(self, answer: str) -> None:
        """Print the final answer."""
        self._print("\n" + "=" * 80)
        self._print(self._colorize("FINAL ANSWER", "bold"))
        self._print("=" * 80)
        
        # Truncate if too long
        if len(answer) > 500:
            self._print(answer[:500])
            self._print(self._colorize(f"... (truncated, {len(answer)} chars total)", "dim"))
        else:
            self._print(answer)
        
        self._print("=" * 80)
    
    def print_summary(
        self,
        iterations: int,
        execution_time: float,
        usage_summary: UsageSummary
    ) -> None:
        """Print execution summary."""
        self._print("\n" + "=" * 80)
        self._print(self._colorize("EXECUTION SUMMARY", "bold"))
        self._print("=" * 80)
        self._print(f"Total Iterations:  {iterations}")
        self._print(f"Execution Time:    {execution_time:.2f}s")
        
        # Usage breakdown
        if usage_summary.model_usage_summaries:
            self._print(f"\n{self._colorize('Token Usage:', 'cyan')}")
            for model, usage in usage_summary.model_usage_summaries.items():
                self._print(f"  {model}:")
                self._print(f"    Calls:        {usage.total_calls}")
                self._print(f"    Input Tokens: {usage.total_input_tokens:,}")
                self._print(f"    Output Tokens: {usage.total_output_tokens:,}")
                total = usage.total_input_tokens + usage.total_output_tokens
                self._print(f"    Total:        {total:,}")
        
        self._print("=" * 80 + "\n")
    
    def print_error(self, error: str) -> None:
        """Print an error message."""
        self._print(f"\n{self._colorize('ERROR:', 'red')} {error}\n")
    
    def print_warning(self, warning: str) -> None:
        """Print a warning message."""
        self._print(f"\n{self._colorize('WARNING:', 'yellow')} {warning}\n")
    
    def print_info(self, info: str) -> None:
        """Print an info message."""
        self._print(f"{self._colorize('INFO:', 'blue')} {info}")


def filter_sensitive_keys(config: dict[str, Any]) -> dict[str, Any]:
    """
    Filter out sensitive keys from configuration.
    
    Args:
        config: Configuration dictionary
        
    Returns:
        Filtered dictionary with sensitive values redacted
    """
    sensitive_keys = {
        'api_key', 'access_key', 'secret_key', 'token', 'password',
        'aws_access_key_id', 'aws_secret_access_key', 'aws_session_token'
    }
    
    filtered = {}
    for key, value in config.items():
        if any(sensitive in key.lower() for sensitive in sensitive_keys):
            filtered[key] = "***REDACTED***"
        else:
            filtered[key] = value
    
    return filtered
