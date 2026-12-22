"""
NAE MCP Dispatcher
==================
Manages connections to all configured MCP servers (stdio local + SSE/HTTP external).
Routes tool calls to the correct server. Returns normalised ToolResult objects.
Architecture mirrors rlm_context/mcp_injector.py — asyncio event loop in daemon thread.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import os
import threading
from typing import Any, Callable, Dict, List, Optional

from .logger import get_logger
from .mcp_health_monitor import MCPHealthMonitor
from .nae_types import NAEConfig, ToolCall, ToolInfo, ToolResult
from .tool_registry import ToolRegistry

_log = get_logger("mcp_dispatcher")

# ── MCP SDK availability ───────────────────────────────────────────────────────
_mcp_available = False
_mcp_import_error = ""
_streamablehttp_available = False
try:
    from mcp import ClientSession  # type: ignore
    from mcp.client.stdio import stdio_client, StdioServerParameters  # type: ignore
    from mcp.client.sse import sse_client  # type: ignore
    _mcp_available = True
except ImportError as _e:
    _mcp_import_error = str(_e)
    _log.warn(f"mcp package not installed: {_mcp_import_error}")

try:
    from mcp.client.streamable_http import streamablehttp_client  # type: ignore
    _streamablehttp_available = True
except ImportError:
    pass  # Older SDK — Streamable HTTP not available, will use legacy SSE only


class MCPDispatcher:
    """
    Maintains asyncio MCP connections in a daemon thread.
    Exposes synchronous discover() and dispatch() methods for use from
    the main agent thread (via run_coroutine_threadsafe).
    """

    def __init__(
        self,
        config: NAEConfig,
        session_id: str,
        header_secrets: Optional[Dict[str, Dict[str, str]]] = None,
    ) -> None:
        self._config = config
        self._session_id = session_id
        self._header_secrets: Dict[str, Dict[str, str]] = header_secrets or {}

        self._registry = ToolRegistry()
        self._health = MCPHealthMonitor(config, self._registry)

        # Asyncio event loop running in a daemon thread
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._loop_thread: Optional[threading.Thread] = None
        self._mcp_sessions: Dict[str, Any] = {}   # server_id → mcp ClientSession
        self._tool_fns: Dict[str, Callable] = {}  # tool_name → callable
        # AsyncExitStack keeps stdio/SSE/Streamable HTTP context managers alive
        self._stack: Optional[contextlib.AsyncExitStack] = None

        self._start_loop()

    # ── Lifecycle ─────────────────────────────────────────────────────────────

    def _start_loop(self) -> None:
        self._loop = asyncio.new_event_loop()
        self._loop_thread = threading.Thread(
            target=self._loop.run_forever, daemon=True, name="nae-mcp-loop"
        )
        self._loop_thread.start()

    def shutdown(self) -> None:
        """Gracefully close all MCP connections."""
        if self._loop and self._loop.is_running():
            future = asyncio.run_coroutine_threadsafe(self._async_shutdown(), self._loop)
            try:
                future.result(timeout=5.0)
            except Exception as e:
                _log.warn(f"MCP shutdown error: {e}")
            self._loop.call_soon_threadsafe(self._loop.stop)

    async def _ensure_stack(self) -> contextlib.AsyncExitStack:
        """Return (and lazily create) the shared AsyncExitStack."""
        if self._stack is None:
            self._stack = contextlib.AsyncExitStack()
            await self._stack.__aenter__()
        return self._stack

    async def _async_shutdown(self) -> None:
        if self._stack:
            try:
                await self._stack.__aexit__(None, None, None)
            except Exception:
                pass
            self._stack = None
        self._mcp_sessions.clear()
        self._tool_fns.clear()

    # ── Tool discovery ────────────────────────────────────────────────────────

    def discover(self, mcp_servers: List[Dict[str, Any]]) -> List[ToolInfo]:
        """
        Connect to all provided MCP servers and build the tool registry.
        Returns list of discovered tools.
        """
        if not self._loop:
            return []
        future = asyncio.run_coroutine_threadsafe(
            self._async_discover(mcp_servers), self._loop
        )
        try:
            return future.result(timeout=30.0)
        except Exception as e:
            _log.warn(f"MCP discovery failed: {e}")
            return []

    async def _async_discover(self, mcp_servers: List[Dict[str, Any]]) -> List[ToolInfo]:
        # Clear unavailable marks so previously-failed servers get another chance
        self._registry._unavailable_servers.clear()

        all_tools: List[ToolInfo] = []
        for srv in mcp_servers:
            server_id = srv.get("id", "unknown")
            # Skip servers already connected (idempotent across queries)
            if server_id in self._mcp_sessions:
                _log.info(f"MCP server '{server_id}' already connected — reusing")
                continue
            try:
                tools = await self._connect_server(srv)
                all_tools.extend(tools)
                _log.info(f"MCP server '{server_id}' connected: {len(tools)} tools")
            except Exception as e:
                _log.warn(f"MCP server '{server_id}' connection failed: {e}")
                self._registry.mark_server_unavailable(server_id)
        return all_tools

    async def _connect_server(self, srv: Dict[str, Any]) -> List[ToolInfo]:
        """Connect to one MCP server and return its tool list."""
        if not _mcp_available:
            _log.warn(f"mcp package not available — tool discovery skipped: {_mcp_import_error}")
            return []

        server_id = srv.get("id", "unknown")
        transport = srv.get("transport", "stdio")
        stack = await self._ensure_stack()
        session: Any = None

        if transport == "stdio":
            command = srv.get("command", "")
            args = srv.get("args", [])
            env_extra = self._build_env_for_server(server_id)
            cmd_env = {**os.environ, **env_extra}
            params = StdioServerParameters(command=command, args=args, env=cmd_env)
            try:
                read, write = await stack.enter_async_context(stdio_client(params))
                session = await stack.enter_async_context(ClientSession(read, write))
                await session.initialize()
                _log.info(f"MCP stdio connected: {server_id}")
            except Exception as e:
                _log.warn(f"MCP stdio connect failed [{server_id}]: {e}")
                return []
        else:
            # SSE / Streamable HTTP
            url = srv.get("url", "")
            headers = self._header_secrets.get(server_id, {}) or None

            # ── Attempt 1: Streamable HTTP (modern standard used by Tavily etc.) ──
            if _streamablehttp_available:
                try:
                    read, write, _ = await stack.enter_async_context(
                        streamablehttp_client(url, headers=headers)  # type: ignore
                    )
                    session = await stack.enter_async_context(ClientSession(read, write))
                    await session.initialize()
                    _log.info(f"MCP Streamable HTTP connected: {server_id}")
                except Exception as e:
                    _log.warn(
                        f"MCP Streamable HTTP failed [{server_id}]: {e} "
                        "— retrying with legacy SSE"
                    )
                    session = None

            # ── Attempt 2: Legacy SSE (fallback for older servers) ────────────
            if session is None:
                try:
                    read, write = await stack.enter_async_context(
                        sse_client(url, headers=headers)
                    )
                    session = await stack.enter_async_context(ClientSession(read, write))
                    await session.initialize()
                    _log.info(f"MCP SSE (legacy) connected: {server_id}")
                except Exception as e:
                    _log.warn(f"MCP SSE connect failed [{server_id}]: {e}")
                    return []

        self._mcp_sessions[server_id] = session

        # List tools and populate registry
        resp = await session.list_tools()
        tools: List[ToolInfo] = []
        for t in (resp.tools or []):
            info = ToolInfo(
                name=t.name,
                description=t.description or "",
                server_id=server_id,
                input_schema=t.inputSchema or {},
            )
            tools.append(info)
            self._registry.register(info)

            # Bind tool callable
            def make_caller(s_id: str, t_name: str):
                async def _call(**kwargs: Any) -> str:
                    sess = self._mcp_sessions.get(s_id)
                    if not sess:
                        return f"[MCP server {s_id} not connected]"
                    result = await sess.call_tool(t_name, kwargs)
                    if hasattr(result, "content"):
                        parts = result.content if isinstance(result.content, list) else [result.content]
                        texts = [
                            p.text if hasattr(p, "text") else str(p)
                            for p in parts
                        ]
                        return "\n".join(texts)
                    return str(result)
                return _call

            self._tool_fns[t.name] = make_caller(server_id, t.name)

        return tools

    def _build_env_for_server(self, server_id: str) -> Dict[str, str]:
        """Extract MIRA_MCP_{SERVER_ID}_{KEY} env vars for a specific server."""
        safe_id = server_id.upper().replace("-", "_").replace(".", "_")
        prefix = f"MIRA_MCP_{safe_id}_"
        return {k: v for k, v in os.environ.items() if k.startswith(prefix)}

    # ── Tool dispatch ─────────────────────────────────────────────────────────

    def dispatch(self, call: ToolCall) -> ToolResult:
        """
        Synchronously dispatch a tool call to the correct MCP server.
        Returns ToolResult. On failure, marks server unavailable (via health monitor).
        """
        tool_info = self._registry.get_tool(call.tool_name)
        if tool_info is None:
            return ToolResult(
                tool_name=call.tool_name,
                content=f"[Tool '{call.tool_name}' not available]",
                is_error=True,
            )

        server_id = tool_info.server_id
        caller = self._tool_fns.get(call.tool_name)
        if not caller or not self._loop:
            return ToolResult(
                tool_name=call.tool_name,
                content=f"[No callable for tool '{call.tool_name}']",
                is_error=True,
            )

        def run_async() -> str:
            future = asyncio.run_coroutine_threadsafe(
                caller(**call.tool_input), self._loop  # type: ignore
            )
            return future.result(timeout=self._config.mcp_tool_timeout)

        result_text = self._health.call_with_guard(
            server_id=server_id,
            fn=run_async,
            tool_name=call.tool_name,
        )

        if result_text is None:
            return ToolResult(
                tool_name=call.tool_name,
                content=f"[Tool '{call.tool_name}' failed or timed out]",
                is_error=True,
            )

        return ToolResult(tool_name=call.tool_name, content=str(result_text))

    @property
    def registry(self) -> ToolRegistry:
        return self._registry
