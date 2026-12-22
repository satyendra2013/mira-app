"""
NAE Code Executor
=================
Owns the LocalREPL instance for a session and exposes the public interface
consumed by NativeAgentEngine.

The executor:
- Holds one persistent LocalREPL per NAE session (Jupyter-notebook style).
- Exposes execute(code) → CodeExecResult, which carries the ToolResult for the
  LLM message history plus any captured plots (base64 PNG or Plotly JSON).
- Exposes the built-in ToolInfo schema so NativeAgentEngine can advertise the
  tool to the LLM alongside MCP-sourced tools.
- Exposes reset() so the bridge can wipe state on session_reset.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List

from .environments.local_repl import LocalREPL
from .nae_types import REPLResult, ToolInfo, ToolResult


# ── Result wrapper ─────────────────────────────────────────────────────────────

@dataclass
class CodeExecResult:
    """
    Result of a single code_interpreter tool call.

    tool_result  — ToolResult to inject into the NAE message history.
    plots        — base64-encoded PNG strings (matplotlib/seaborn) or
                   Plotly JSON strings captured from the execution namespace.
    files        — new files written to output_dir during this execution,
                   each with abs_path, filename, file_type, size_bytes.
    """
    tool_result: ToolResult
    plots: List[str] = field(default_factory=list)
    files: List[Dict[str, Any]] = field(default_factory=list)


# ── Tool schema advertised to the LLM ─────────────────────────────────────────

CODE_INTERPRETER_TOOL: ToolInfo = ToolInfo(
    name="code_interpreter",
    description=(
        "Execute Python code in a secure, sandboxed REPL environment. "
        "Runs inside the MIRA application process — no network access, no shell, "
        "no filesystem access outside a session-scoped temp directory.\n\n"
        "Available packages:\n"
        "  Data:          pandas, polars, pyarrow, numpy\n"
        "  Visualization: matplotlib, seaborn, plotly\n"
        "  Statistics/ML: scipy, statsmodels, scikit-learn\n"
        "  Utilities:     python-dateutil (import dateutil), regex\n"
        "  Stdlib:        re, json, csv, datetime, collections, pathlib, math, "
        "statistics, itertools, copy, functools, textwrap, io, base64, hashlib, "
        "warnings, contextlib, time, typing, enum, dataclasses, …\n\n"
        "Rules:\n"
        "  - Use print() to emit output — each call's stdout is returned to you.\n"
        "  - Variables persist across calls within the same session.\n"
        "  - For plots: use matplotlib/seaborn with plt.savefig('chart.png') "
        "or plotly with fig.to_json(); the result path/JSON is returned.\n"
        "  - Blocked: subprocess, os, sys, socket, urllib, http, pickle, "
        "threading, asyncio, ctypes, inspect, importlib, and all network/shell modules."
    ),
    server_id="__builtin__",
    input_schema={
        "type": "object",
        "properties": {
            "code": {
                "type": "string",
                "description": "Python source code to execute.",
            }
        },
        "required": ["code"],
    },
)


class NAECodeExecutor:
    """
    Manages the sandboxed Python REPL for one NAE session.

    Instantiated once per NativeAgentEngine session; shared across all turns.
    Call reset() when the session is cleared (bridge `session_reset` event).
    """

    def __init__(self) -> None:
        self._repl = LocalREPL()

    # ── Public API ─────────────────────────────────────────────────────────────

    def inject_file_paths(self, paths: list) -> None:
        """
        Inject document file paths into the REPL namespace.
        Sets `file_paths` (list) and `file_path` (first entry) so LLM code
        can load documents directly, e.g. pd.read_csv(file_paths[0]).
        Called by NativeAgentEngine._run_single_agent() when document_paths are present.
        """
        self._repl.inject_file_paths(paths)

    def execute(self, code: str) -> CodeExecResult:
        """
        Execute *code* and return a CodeExecResult containing a ToolResult
        (suitable for injection into the NAE message history) and any captured
        plot data (base64 PNG or Plotly JSON strings).
        """
        result: REPLResult = self._repl.execute(code)

        content_parts: list[str] = []

        # ── Prepend available file paths so the LLM always sees the real values ──
        # This ensures subsequent turns use `file_path` correctly instead of
        # hallucinating a path like /tmp/...
        file_paths: list[str] = self._repl._locals.get("file_paths") or []
        if file_paths:
            paths_lines = "\n".join(f"  file_paths[{i}] = {p}" for i, p in enumerate(file_paths))
            content_parts.append(
                f"[Session file paths — use these variables to load data]\n{paths_lines}\n"
                f"  file_path = {file_paths[0]}"
            )

        if result.stdout.strip():
            content_parts.append(result.stdout.rstrip())

        if result.stderr.strip():
            content_parts.append(f"[stderr]\n{result.stderr.rstrip()}")

        if not content_parts or (len(content_parts) == 1 and "file_paths" in content_parts[0]):
            if result.is_error:
                content_parts.append("[execution produced no output and raised an error]")
            else:
                content_parts.append("[execution completed with no output]")

        if result.plots:
            n = len(result.plots)
            content_parts.append(
                f"[{n} plot{'s' if n != 1 else ''} captured and returned to the UI]"
            )

        if result.files:
            n = len(result.files)
            names = ", ".join(f['filename'] for f in result.files)
            content_parts.append(
                f"[{n} file{'s' if n != 1 else ''} saved to output_dir and returned to the user: {names}]"
            )

        content_parts.append(
            f"[execution time: {result.execution_time_ms:.1f} ms]"
        )

        tool_result = ToolResult(
            tool_name="code_interpreter",
            content="\n".join(content_parts),
            is_error=result.is_error,
        )
        return CodeExecResult(tool_result=tool_result, plots=result.plots, files=result.files)

    def reset(self) -> None:
        """
        Clear the REPL namespace.
        Should be called when the NAE session is reset so stale variables from
        a previous conversation do not leak into the new one.
        """
        self._repl.reset()

    def close(self) -> None:
        """Release temp directory resources."""
        self._repl.cleanup()

    # ── Tool schema helpers ────────────────────────────────────────────────────

    @staticmethod
    def tool_info() -> ToolInfo:
        """Return the ToolInfo descriptor for the `code_interpreter` tool."""
        return CODE_INTERPRETER_TOOL

    @staticmethod
    def as_anthropic_schema() -> Dict[str, Any]:
        """Anthropic tool_use format."""
        t = CODE_INTERPRETER_TOOL
        return {
            "name": t.name,
            "description": t.description,
            "input_schema": t.input_schema,
        }

    @staticmethod
    def as_openai_schema() -> Dict[str, Any]:
        """OpenAI function-calling format."""
        t = CODE_INTERPRETER_TOOL
        return {
            "type": "function",
            "function": {
                "name": t.name,
                "description": t.description,
                "parameters": t.input_schema,
            },
        }
