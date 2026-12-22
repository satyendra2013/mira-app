"""
NAE Core Data Types
===================
All dataclasses and enums used throughout the Native Agent Engine.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Dict, List, Optional


class NAEStatus(str, Enum):
    IDLE            = "idle"
    THINKING        = "thinking"
    EXECUTING       = "executing"
    REFLECTING      = "reflecting"
    TOOL_CALL       = "tool-call"
    COMPACTING      = "compacting"
    SUMMARISING     = "summarising"
    SPAWNING_AGENTS = "spawning-agents"
    ERROR           = "error"


@dataclass
class NAEConfig:
    """All tuneable parameters for the Native Agent Engine."""
    # ── LLM provider ──────────────────────────────────────────────────────────
    provider: str = "openai"          # openai | anthropic | ollama | bedrock
    model_id: str = "gpt-4o"
    base_url: Optional[str] = None    # Override endpoint (e.g. local proxy)

    # ── Token budget ─────────────────────────────────────────────────────────
    context_budget_ceiling: int   = 120_000
    output_reserve: int           = 8_000
    max_output_tokens: int        = 8_000
    sub_agent_budget_ceiling: int = 40_000
    sub_agent_max_output: int     = 4_000

    # ── Compaction ───────────────────────────────────────────────────────────
    compaction_warn_threshold: float  = 0.75
    compaction_recovery_target: float = 0.55

    # ── Summarisation ────────────────────────────────────────────────────────
    summarisation_turn_threshold: int = 30
    summarisation_window: int         = 20
    summarisation_keep_recent: int    = 10

    # ── Memory ───────────────────────────────────────────────────────────────
    episodic_memory_max_episodes: int  = 50
    episodic_memory_inject_top_k: int  = 10

    # ── Multi-agent ──────────────────────────────────────────────────────────
    max_sub_agents: int        = 4
    sub_agent_parallelism: int = 2

    # ── MCP ──────────────────────────────────────────────────────────────────
    mcp_tool_timeout: int = 10  # seconds

    # ── Documents ────────────────────────────────────────────────────────────
    document_chunk_size: int = 2_000  # approx tokens

    # ── Paths ─────────────────────────────────────────────────────────────────
    user_data_dir: str = ""           # Electron userData path; falls back to /tmp if empty


@dataclass
class TokenBudget:
    used: int
    ceiling: int
    utilisation: float       # 0.0 – 1.0
    warn_threshold: float    # e.g. 0.75

    def as_dict(self) -> Dict[str, Any]:
        return {
            "used": self.used,
            "ceiling": self.ceiling,
            "utilisation": round(self.utilisation, 4),
            "warn_threshold": self.warn_threshold,
        }


@dataclass
class NAETurn:
    """Streaming update — one per LLM chunk, tool call, or status transition."""
    type: str                              # chunk | tool_call | tool_result | sub_agent | status
    content: str                           = ""
    status: Optional[NAEStatus]            = None
    token_budget: Optional[TokenBudget]    = None
    metadata: Dict[str, Any]              = field(default_factory=dict)


@dataclass
class NAEResponse:
    """Final response after all processing is complete."""
    answer: str
    token_budget: TokenBudget
    iteration_count: int
    execution_time_ms: int
    sub_agents_used: int = 0
    metadata: Dict[str, Any] = field(default_factory=dict)


@dataclass
class Turn:
    """One conversation turn stored in ContextManager history."""
    role: str           # user | assistant | tool_call | tool_result | system
    content: str
    token_count: int    = 0
    metadata: Dict[str, Any] = field(default_factory=dict)


@dataclass
class EpisodeEntry:
    entity: str
    predicate: str
    value: str
    confidence: float
    turn_index: int


@dataclass
class SubTaskSpec:
    task_id: str
    description: str
    input_contract: str
    output_contract: str


@dataclass
class ComplexityDecision:
    mode: str                                  # "single-agent" | "multi-agent"
    task_plan: List[SubTaskSpec] = field(default_factory=list)
    reasoning: str = ""


@dataclass
class CompactionReport:
    strategy: str          # "sliding-window" | "selective-pruning" | "summarisation"
    turns_evicted: int
    tokens_freed: int
    new_utilisation: float


@dataclass
class ToolInfo:
    """Descriptor for a discovered MCP tool."""
    name: str
    description: str
    server_id: str
    input_schema: Dict[str, Any] = field(default_factory=dict)

    def as_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "description": self.description,
            "server_id": self.server_id,
            "input_schema": self.input_schema,
        }


@dataclass
class ToolCall:
    tool_name: str
    tool_input: Dict[str, Any]
    call_id: str = ""


@dataclass
class ToolResult:
    tool_name: str
    content: str
    is_error: bool = False


@dataclass
class Step:
    """One step in a task plan."""
    id: str
    goal: str
    description: str = ""
    depends_on: List[str] = field(default_factory=list)
    status: str = "pending"  # pending | running | completed | error | skipped
    result: str = ""


@dataclass
class StepResult:
    """Result of executing one plan step."""
    step_id: str
    success: bool
    output: str
    is_error: bool = False


@dataclass
class TaskState:
    """Structured, persistable state for a multi-step task."""
    task_id: str
    original_goal: str
    current_intent: str = "idle"
    status: str = "idle"  # idle | planning | executing | waiting | completed | error
    plan: List[Step] = field(default_factory=list)
    current_step_index: int = 0
    completed_steps: List[StepResult] = field(default_factory=list)
    findings: Dict[str, Any] = field(default_factory=dict)
    active_files: List[str] = field(default_factory=list)
    generated_artifacts: List[Dict[str, Any]] = field(default_factory=list)
    pending_questions: List[str] = field(default_factory=list)
    error: str = ""
    created_at: str = ""
    updated_at: str = ""

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "TaskState":
        """Reconstruct a TaskState from its serialised dictionary form."""
        plan = [Step(
            id=s.get("id", ""),
            goal=s.get("goal", ""),
            description=s.get("description", ""),
            depends_on=list(s.get("depends_on", []) or []),
            status=s.get("status", "pending"),
            result=s.get("result", ""),
        ) for s in data.get("plan", [])]
        completed = [StepResult(
            step_id=r.get("step_id", ""),
            success=bool(r.get("success", True)),
            output=r.get("output", ""),
            is_error=bool(r.get("is_error", False)),
        ) for r in data.get("completed_steps", [])]
        return cls(
            task_id=data.get("task_id", ""),
            original_goal=data.get("original_goal", ""),
            current_intent=data.get("current_intent", "idle"),
            status=data.get("status", "idle"),
            plan=plan,
            current_step_index=int(data.get("current_step_index", 0)),
            completed_steps=completed,
            findings=dict(data.get("findings", {}) or {}),
            active_files=list(data.get("active_files", []) or []),
            generated_artifacts=list(data.get("generated_artifacts", []) or []),
            pending_questions=list(data.get("pending_questions", []) or []),
            error=data.get("error", ""),
            created_at=data.get("created_at", ""),
            updated_at=data.get("updated_at", ""),
        )

    def as_dict(self) -> Dict[str, Any]:
        return {
            "task_id": self.task_id,
            "original_goal": self.original_goal,
            "current_intent": self.current_intent,
            "status": self.status,
            "plan": [{
                "id": s.id,
                "goal": s.goal,
                "description": s.description,
                "depends_on": s.depends_on,
                "status": s.status,
                "result": s.result,
            } for s in self.plan],
            "current_step_index": self.current_step_index,
            "completed_steps": [{
                "step_id": r.step_id,
                "success": r.success,
                "output": r.output,
                "is_error": r.is_error,
            } for r in self.completed_steps],
            "findings": self.findings,
            "active_files": self.active_files,
            "generated_artifacts": self.generated_artifacts,
            "pending_questions": self.pending_questions,
            "error": self.error,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        }


@dataclass
class REPLResult:
    """Result of a sandboxed Python execution in NAECodeExecutor."""
    stdout: str
    stderr: str
    is_error: bool
    execution_time_ms: float
    # base64-encoded PNG strings (matplotlib/seaborn) or Plotly JSON strings
    plots: List[str] = field(default_factory=list)
    # New files written to output_dir during this execution
    files: List[Dict[str, Any]] = field(default_factory=list)
