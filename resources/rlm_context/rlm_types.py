"""
Core types for RLM implementation.
Based on official RLM repository: https://github.com/alexzhang13/rlm
"""

from dataclasses import dataclass, field
from typing import Any


def _serialize_value(value: Any) -> Any:
    """Convert a value to a JSON-serializable representation."""
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, (list, tuple)):
        return [_serialize_value(v) for v in value]
    if isinstance(value, dict):
        return {k: _serialize_value(v) for k, v in value.items()}
    try:
        return repr(value)
    except Exception:
        return f"<{type(value).__name__}>"


@dataclass
class ModelUsageSummary:
    """Usage summary for a single model."""
    total_calls: int = 0
    total_input_tokens: int = 0
    total_output_tokens: int = 0

    def to_dict(self):
        return {
            "total_calls": self.total_calls,
            "total_input_tokens": self.total_input_tokens,
            "total_output_tokens": self.total_output_tokens,
        }

    @classmethod
    def from_dict(cls, data: dict) -> "ModelUsageSummary":
        return cls(
            total_calls=data.get("total_calls", 0),
            total_input_tokens=data.get("total_input_tokens", 0),
            total_output_tokens=data.get("total_output_tokens", 0),
        )


@dataclass
class UsageSummary:
    """Aggregated usage summary across all models."""
    model_usage_summaries: dict[str, ModelUsageSummary] = field(default_factory=dict)

    def to_dict(self):
        return {
            "model_usage_summaries": {
                model: usage.to_dict() for model, usage in self.model_usage_summaries.items()
            }
        }

    @classmethod
    def from_dict(cls, data: dict) -> "UsageSummary":
        return cls(
            model_usage_summaries={
                model: ModelUsageSummary.from_dict(usage)
                for model, usage in data.get("model_usage_summaries", {}).items()
            }
        )


@dataclass
class RLMChatCompletion:
    """Record of a single LLM call."""
    root_model: str
    prompt: str | dict[str, Any]
    response: str
    usage_summary: UsageSummary
    execution_time: float

    def to_dict(self):
        return {
            "root_model": self.root_model,
            "prompt": self.prompt,
            "response": self.response,
            "usage_summary": self.usage_summary.to_dict(),
            "execution_time": self.execution_time,
        }


@dataclass
class REPLResult:
    """Result from executing code in REPL environment."""
    stdout: str
    stderr: str
    locals: dict[str, Any]
    execution_time: float
    rlm_calls: list[RLMChatCompletion] = field(default_factory=list)
    plots: list[str] = field(default_factory=list)

    def to_dict(self):
        return {
            "stdout": self.stdout,
            "stderr": self.stderr,
            "locals": {k: _serialize_value(v) for k, v in self.locals.items()},
            "execution_time": self.execution_time,
            "rlm_calls": [call.to_dict() for call in self.rlm_calls],
        }


@dataclass
class CodeBlock:
    """Code block and its execution result."""
    code: str
    result: REPLResult

    def to_dict(self):
        return {
            "code": self.code,
            "result": self.result.to_dict()
        }


@dataclass
class RLMIteration:
    """Single iteration of RLM processing."""
    prompt: str | dict[str, Any]
    response: str
    code_blocks: list[CodeBlock]
    outputs: list[Any] = field(default_factory=list)
    final_answer: str | None = None
    iteration_time: float | None = None
    usage: UsageSummary | None = None

    def to_dict(self):
        return {
            "prompt": self.prompt,
            "response": self.response,
            "code_blocks": [cb.to_dict() for cb in self.code_blocks],
            "outputs": [_serialize_value(o) for o in self.outputs],
            "final_answer": self.final_answer,
            "iteration_time": self.iteration_time,
            "usage": self.usage.to_dict() if self.usage else None,
        }


@dataclass
class QueryMetadata:
    """Metadata about the context/query."""
    context_lengths: list[int]
    context_total_length: int
    context_type: str

    def __init__(self, prompt: str | list[str] | dict[Any, Any] | list[dict[Any, Any]]):
        if isinstance(prompt, str):
            self.context_lengths = [len(prompt)]
            self.context_type = "str"
        elif isinstance(prompt, dict):
            self.context_type = "dict"
            self.context_lengths = []
            for chunk in prompt.values():
                if isinstance(chunk, str):
                    self.context_lengths.append(len(chunk))
                else:
                    import json
                    try:
                        self.context_lengths.append(len(json.dumps(chunk, default=str)))
                    except Exception:
                        self.context_lengths.append(len(repr(chunk)))
        elif isinstance(prompt, list):
            self.context_type = "list"
            if len(prompt) == 0:
                self.context_lengths = [0]
            elif isinstance(prompt[0], dict):
                if "content" in prompt[0]:
                    self.context_lengths = [len(str(chunk.get("content", ""))) for chunk in prompt]
                else:
                    self.context_lengths = []
                    for chunk in prompt:
                        import json
                        try:
                            self.context_lengths.append(len(json.dumps(chunk, default=str)))
                        except Exception:
                            self.context_lengths.append(len(repr(chunk)))
            else:
                self.context_lengths = [len(str(chunk)) for chunk in prompt]
        else:
            raise ValueError(f"Invalid prompt type: {type(prompt)}")

        self.context_total_length = sum(self.context_lengths)
