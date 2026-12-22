"""
MCP Tool Wrapper
================
Wraps an MCP tool call as a plain synchronous Python callable suitable for
injection into the LocalREPL environment.

Key design decisions
--------------------
* Each MCP server subprocess receives an ISOLATED environment built from a
  curated set of "safe" system keys plus ONLY the secrets that belong to
  that specific server (identified by its ``server_id``).  This prevents
  cross-server secret leakage.
* Every tool function auto-prints a human-readable summary so the LLM sees
  the result in stdout (which gets captured and fed back via format_iteration).
* The async MCP SDK is bridged to a synchronous call through a persistent
  asyncio event-loop running in a daemon thread, managed by McpToolInjector.
"""

from __future__ import annotations

import json
import os
import re
from typing import Any, Callable

# ─── Safe system environment keys ────────────────────────────────────────────
# Keys always forwarded to every MCP subprocess regardless of which server it is.
SAFE_SYSTEM_KEYS: set[str] = {
    # ── Cross-platform ────────────────────────────────────────────────────────
    "PATH",
    "TMP",
    "TEMP",
    "TMPDIR",
    "PYTHONPATH",
    "VIRTUAL_ENV",
    "NODE_PATH",
    # ── macOS / Linux ─────────────────────────────────────────────────────────
    "HOME",
    "USER",
    "SHELL",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TERM",
    "XDG_RUNTIME_DIR",
    "NVM_DIR",
    # macOS dynamic linker
    "DYLD_LIBRARY_PATH",
    "DYLD_FALLBACK_LIBRARY_PATH",
    # ── Windows ───────────────────────────────────────────────────────────────
    # Without these, npx / node-based MCP stdio servers fail to start because
    # npm resolves its cache and global prefix from APPDATA/USERPROFILE, and
    # Windows cannot locate system executables without SYSTEMROOT/COMSPEC.
    "USERPROFILE",       # Windows equivalent of HOME (~)
    "APPDATA",           # npm cache / global packages root
    "LOCALAPPDATA",      # per-user local app data (used by many node tools)
    "SYSTEMROOT",        # C:\Windows — required by system DLL resolution
    "WINDIR",            # alias for SYSTEMROOT used by legacy tools
    "COMSPEC",           # path to cmd.exe — needed by shell-spawned processes
    "PATHEXT",           # .COM;.EXE;.BAT;.CMD — which extensions are executable
    "PROGRAMFILES",      # C:\Program Files
    "PROGRAMFILES(X86)", # C:\Program Files (x86)
    "USERNAME",          # Windows username (mirrors USER on Unix)
}

_MIRA_MCP_PREFIX = "MIRA_MCP_"


def _safe_id(server_id: str) -> str:
    """Return an upper-cased, alphanumeric+underscore version of server_id."""
    return re.sub(r"[^A-Z0-9_]", "_", server_id.upper())


def build_isolated_env(server_id: str) -> dict[str, str]:
    """
    Build a subprocess environment for a specific MCP server.

    Rules
    -----
    1. Start with an empty dict (never inherit all of os.environ).
    2. Add every key in SAFE_SYSTEM_KEYS that exists in the current env.
    3. Scan for ``MIRA_MCP_{SAFE_SERVER_ID}_{KEY}`` env vars; strip the prefix
       and inject as bare ``KEY`` so the MCP tool receives exactly the named
       variable it expects.

    Parameters
    ----------
    server_id:
        The database ID of the MCP server (e.g. ``"aba1c2d3"``).

    Returns
    -------
    dict[str, str]
        Environment dictionary suitable for subprocess.
    """
    env: dict[str, str] = {}

    # Safe system keys
    for key in SAFE_SYSTEM_KEYS:
        if key in os.environ:
            env[key] = os.environ[key]

    # Server-specific secrets: MIRA_MCP_{SAFE_ID}_{KEY} → KEY
    prefix = f"{_MIRA_MCP_PREFIX}{_safe_id(server_id)}_"
    for raw_key, value in os.environ.items():
        if raw_key.startswith(prefix):
            stripped = raw_key[len(prefix):]
            env[stripped] = value

    return env


def make_tool_fn(
    run_sync: Callable[..., Any],
    tool_name: str,
    server_name: str,
) -> Callable[..., str]:
    """
    Create a synchronous Python callable that invokes ``tool_name`` on an MCP
    server through ``run_sync``.

    The returned function:
    * Accepts keyword arguments that map 1-to-1 to the MCP tool's input schema.
    * Auto-prints a short summary line so the LLM captures the result.
    * Returns the result as a plain string (or JSON-encoded dict/list).

    Parameters
    ----------
    run_sync:
        A callable ``(tool_name, arguments) -> Any`` that runs the MCP tool
        synchronously (bridges to async via asyncio.run_coroutine_threadsafe).
    tool_name:
        The raw tool name as reported by the MCP server.
    server_name:
        Human-readable server name used in log/print lines.

    Returns
    -------
    callable
        Synchronous function suitable for injection into LocalREPL.locals.
    """

    def _tool(**kwargs: Any) -> str:
        try:
            result = run_sync(tool_name, kwargs)
            if isinstance(result, (dict, list)):
                text = json.dumps(result, ensure_ascii=False, indent=2)
            else:
                text = str(result)
            print(f"[MCP:{server_name}] {tool_name}({_fmt_args(kwargs)}) → {len(text)} chars")
            return text
        except Exception as exc:
            msg = f"[MCP:{server_name}] ERROR calling {tool_name}: {exc}"
            print(msg)
            return msg

    _tool.__name__ = f"{server_name}_{tool_name}"
    _tool.__doc__ = (
        f"Call the '{tool_name}' tool on MCP server '{server_name}'.\n"
        "Pass keyword arguments matching the tool's input schema."
    )
    return _tool


def _fmt_args(kwargs: dict[str, Any]) -> str:
    """Short pretty-print of kwargs for the auto-print summary line."""
    parts = []
    for k, v in kwargs.items():
        sv = repr(v)
        if len(sv) > 60:
            sv = sv[:57] + "..."
        parts.append(f"{k}={sv}")
    return ", ".join(parts)
