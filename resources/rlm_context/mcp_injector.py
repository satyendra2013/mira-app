"""
MCP Tool Injector
=================
Connects to one or more MCP servers, discovers their tools, and injects
callable wrapper functions into the LocalREPL environment.

Threading model
---------------
The MCP Python SDK is fully async (anyio / asyncio).  LocalREPL code runs in a
regular synchronous Python thread, so we bridge the two worlds by:

1. Starting a persistent asyncio event loop in a **daemon thread** (one per
   RLMBridge session, not one per server).
2. Exposing a ``run_coroutine_threadsafe`` helper that schedules a coroutine on
   that loop and blocks the calling thread until it resolves.

Lifecycle
---------
* ``connect_servers(servers)``  — called once per query; idempotent for already-
  connected servers.  Returns a list of McpToolInfo dicts for the MIRA frontend.
* ``inject_tools(repl)``         — injects all discovered tool callables into
  ``repl.locals``; builds a system-prompt suffix string.
* ``shutdown()``                 — gracefully disconnects all sessions and stops
  the event loop.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re
import threading
from typing import Any

from .mcp_tool_wrapper import build_isolated_env, make_tool_fn

log = logging.getLogger(__name__)

# Lazily imported so the bridge still starts even if mcp is not installed.
_mcp_available = False
_import_error: str = ""
_streamablehttp_available = False
try:
    from mcp import ClientSession  # type: ignore
    from mcp.client.stdio import stdio_client, StdioServerParameters  # type: ignore
    from mcp.client.sse import sse_client  # type: ignore

    _mcp_available = True
except ImportError as _e:
    _import_error = str(_e)
    log.warning("mcp package not installed: %s", _import_error)

try:
    from mcp.client.streamable_http import streamablehttp_client  # type: ignore
    _streamablehttp_available = True
except ImportError:
    pass  # Older SDK — Streamable HTTP not available, will use legacy SSE only


def _safe_fn_name(name: str) -> str:
    """Convert an arbitrary string to a valid Python identifier."""
    return re.sub(r"[^A-Za-z0-9_]", "_", name)


class McpToolInjector:
    """
    Manages async MCP connections and exposes synchronous tool callables.

    Parameters
    ----------
    session_id:
        The RLM session this injector belongs to (used only for logging).
    header_secrets:
        Mapping of ``{server_id: {header_name: value}}`` — secrets that must be
        passed as HTTP headers for SSE transports (received via mcp_init message).
    """

    def __init__(self, session_id: str, header_secrets: dict[str, dict[str, str]]) -> None:
        self.session_id = session_id
        self.header_secrets = header_secrets  # {server_id: {header_key: value}}

        # Loop + thread
        self._loop: asyncio.AbstractEventLoop = asyncio.new_event_loop()
        self._thread = threading.Thread(
            target=self._run_loop,
            daemon=True,
            name=f"mcp-loop-{session_id[:8]}",
        )
        self._thread.start()

        # AsyncExitStack keeps stdio/SSE context managers alive for the session
        self._stack: contextlib.AsyncExitStack | None = None
        # Connected clients: server_id → ClientSession
        self._clients: dict[str, Any] = {}
        # server_ids whose connection died mid-session (need reconnect on next query)
        self._dead_clients: set[str] = set()
        # Discovered tools: fn_name → callable
        self._tool_fns: dict[str, Any] = {}
        # Tool metadata for frontend reporting
        self._tool_infos: list[dict[str, Any]] = []
        # System-prompt suffix
        self.system_prompt_suffix: str = ""

    # ── Event loop thread ─────────────────────────────────────────────────────

    def _run_loop(self) -> None:
        asyncio.set_event_loop(self._loop)
        self._loop.run_forever()

    def _run_async(self, coro: Any, timeout: int = 30) -> Any:
        """Submit *coro* to the managed event loop and block until done."""
        future = asyncio.run_coroutine_threadsafe(coro, self._loop)
        return future.result(timeout=timeout)

    # ── Connection helpers ────────────────────────────────────────────────────

    async def _ensure_stack(self) -> contextlib.AsyncExitStack:
        """Return (and lazily create) the shared AsyncExitStack."""
        if self._stack is None:
            self._stack = contextlib.AsyncExitStack()
            await self._stack.__aenter__()
        return self._stack

    async def _connect_stdio(self, server: dict[str, Any]) -> ClientSession | None:
        """Connect to a stdio MCP server subprocess."""
        command: str = server["command"]
        args: list[str] = server.get("args") or []
        server_id: str = server["id"]
        env = build_isolated_env(server_id)

        params = StdioServerParameters(command=command, args=args, env=env)
        stack = await self._ensure_stack()
        try:
            read, write = await stack.enter_async_context(stdio_client(params))
            session = await stack.enter_async_context(ClientSession(read, write))
            await session.initialize()
            log.info("MCP stdio connected: %s", server.get("name", server_id))
            return session
        except Exception as exc:
            log.error("MCP stdio connect failed [%s]: %s", server.get("name"), exc)
            return None

    async def _connect_sse(self, server: dict[str, Any]) -> ClientSession | None:
        """
        Connect to an HTTP-based MCP server.

        Tries Streamable HTTP first (modern standard, used by Tavily and most
        hosted MCP servers), then falls back to legacy SSE for older servers.
        """
        url: str = server["url"]
        server_id: str = server["id"]
        server_name: str = server.get("name", server_id)
        headers = self.header_secrets.get(server_id, {}) or None

        stack = await self._ensure_stack()

        # ── Attempt 1: Streamable HTTP (new MCP standard) ─────────────────────
        # Most modern hosted servers (Tavily, etc.) use POST-based Streamable HTTP.
        # The legacy sse_client sends GET + expects text/event-stream which fails.
        if _streamablehttp_available:
            try:
                read, write, _ = await stack.enter_async_context(
                    streamablehttp_client(url, headers=headers)
                )
                session = await stack.enter_async_context(ClientSession(read, write))
                await session.initialize()
                log.info("MCP Streamable HTTP connected: %s", server_name)
                return session
            except Exception as exc:
                log.warning(
                    "MCP Streamable HTTP failed [%s]: %s — retrying with legacy SSE",
                    server_name, exc,
                )

        # ── Attempt 2: Legacy SSE ─────────────────────────────────────────────
        try:
            read, write = await stack.enter_async_context(sse_client(url, headers=headers))
            session = await stack.enter_async_context(ClientSession(read, write))
            await session.initialize()
            log.info("MCP SSE (legacy) connected: %s", server_name)
            return session
        except Exception as exc:
            log.error("MCP SSE connect failed [%s]: %s", server_name, exc)
            return None

    async def _list_tools(self, session: ClientSession) -> list[dict[str, Any]]:
        """Return list of tool metadata dicts from a connected session."""
        response = await session.list_tools()
        tools = []
        for tool in response.tools:
            tools.append(
                {
                    "name": tool.name,
                    "description": tool.description or "",
                    "inputSchema": tool.inputSchema if hasattr(tool, "inputSchema") else {},
                }
            )
        return tools

    async def _call_tool(
        self, session: ClientSession, tool_name: str, arguments: dict[str, Any]
    ) -> Any:
        """Call a tool on a session and return the raw result."""
        response = await session.call_tool(tool_name, arguments)
        # Extract text content from the response
        if hasattr(response, "content") and response.content:
            parts = []
            for item in response.content:
                if hasattr(item, "text"):
                    parts.append(item.text)
                else:
                    parts.append(str(item))
            return "\n".join(parts) if parts else str(response)
        return str(response)

    # ── Concurrent connection helpers ─────────────────────────────────────────

    async def _connect_and_list_tools(
        self, server: dict[str, Any]
    ) -> tuple[str, Any, list[dict[str, Any]]]:
        """
        Connect to one MCP server and list its tools in a single coroutine.

        Returns
        -------
        tuple (server_id, session | None, tools)
            ``session`` is None if the connection failed; ``tools`` is empty
            if the session was established but tool discovery failed.
        """
        server_id: str = server.get("id", "")
        transport: str = server.get("transport", "stdio")
        if transport == "stdio":
            session = await self._connect_stdio(server)
        else:
            session = await self._connect_sse(server)

        if session is None:
            return server_id, None, []

        try:
            tools = await self._list_tools(session)
        except Exception as exc:
            log.error("Failed to list tools for %s: %s", server.get("name"), exc)
            return server_id, session, []

        return server_id, session, tools

    async def _connect_all_concurrently(
        self, servers: list[dict[str, Any]]
    ) -> list[tuple[str, Any, list[dict[str, Any]]]]:
        """
        Connect to *all* servers concurrently via asyncio.gather.

        Individual failures are caught and returned as (server_id, None, [])
        so one broken server never blocks the others.
        """
        raw = await asyncio.gather(
            *[self._connect_and_list_tools(s) for s in servers],
            return_exceptions=True,
        )
        results: list[tuple[str, Any, list[dict[str, Any]]]] = []
        for server, outcome in zip(servers, raw):
            if isinstance(outcome, Exception):
                log.error(
                    "MCP concurrent connect failed for %s: %s",
                    server.get("name"), outcome,
                )
                results.append((server.get("id", ""), None, []))
            else:
                results.append(outcome)  # type: ignore[arg-type]
        return results

    # ── Public API ────────────────────────────────────────────────────────────

    def connect_servers(self, servers: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """
        Connect to all provided MCP servers and return discovered tool metadata.

        Healthy already-connected servers are skipped (idempotent).
        Dead servers are purged and reconnected automatically.
        New servers are connected **concurrently** so latency is the slowest
        single server, not the sum of all servers.

        Parameters
        ----------
        servers:
            List of McpServerConfig-shaped dicts from the Electron main process.

        Returns
        -------
        list[dict]
            McpToolInfo-shaped dicts for each discovered tool (for MIRA frontend).
        """
        if not _mcp_available:
            log.warning("MCP not available (%s) — skipping tool injection", _import_error)
            return []

        tool_infos: list[dict[str, Any]] = []
        # Servers that need a (re)connection attempt this call
        to_connect: list[dict[str, Any]] = []

        # ── Phase 1: classify each server ────────────────────────────────────
        for server in servers:
            server_id: str = server.get("id", "")
            server_name: str = server.get("name", server_id)

            if server_id in self._clients:
                if server_id in self._dead_clients:
                    # Connection died — purge stale state, queue for reconnect
                    log.warning("Reconnecting dead MCP server: %s", server_name)
                    self._dead_clients.discard(server_id)
                    del self._clients[server_id]
                    safe_prefix = _safe_fn_name(server_name) + "_"
                    self._tool_fns = {
                        k: v for k, v in self._tool_fns.items()
                        if not k.startswith(safe_prefix)
                    }
                    self._tool_infos = [
                        i for i in self._tool_infos if i.get("serverId") != server_id
                    ]
                    to_connect.append(server)
                else:
                    # Already connected and healthy — just report its tools
                    for info in self._tool_infos:
                        if info.get("serverId") == server_id:
                            tool_infos.append(info)
            else:
                to_connect.append(server)

        # ── Phase 2: connect all new/dead servers concurrently ────────────────
        if to_connect:
            log.info(
                "Connecting %d MCP server(s) concurrently: %s",
                len(to_connect),
                [s.get("name") for s in to_connect],
            )
            try:
                results = self._run_async(
                    self._connect_all_concurrently(to_connect),
                    timeout=30,  # wall-clock budget for the entire parallel batch
                )
            except Exception as exc:
                log.error("Concurrent MCP connect batch failed: %s", exc)
                results = [(s.get("id", ""), None, []) for s in to_connect]

            # ── Phase 3: register sessions and build tool callables ───────────
            for server, (server_id, session, raw_tools) in zip(to_connect, results):
                server_name = server.get("name", server_id)

                if session is None:
                    continue

                self._clients[server_id] = session

                for tool in raw_tools:
                    tool_name: str = tool["name"]
                    fn_name = (
                        f"{_safe_fn_name(server_name)}_{_safe_fn_name(tool_name)}"
                    )

                    # ── Collision guard ───────────────────────────────────────
                    # Two servers with the same display name produce identical
                    # fn_name prefixes.  Disambiguate using the first 6 chars of
                    # the server's database ID so each callable is unique and the
                    # LLM can tell them apart.
                    if fn_name in self._tool_fns:
                        fn_name = (
                            f"{_safe_fn_name(server_name)}"
                            f"_{server_id[:6]}"
                            f"_{_safe_fn_name(tool_name)}"
                        )
                        log.warning(
                            "MCP fn_name collision resolved — using '%s'", fn_name
                        )

                    def _make_run_sync(_sess: Any, _tn: str, _sid: str) -> Any:
                        def _run_sync(tn: str, args: dict[str, Any]) -> Any:
                            try:
                                return self._run_async(self._call_tool(_sess, tn, args))
                            except Exception:
                                # Mark server as needing reconnection on next query
                                self._dead_clients.add(_sid)
                                raise
                        return _run_sync

                    fn = make_tool_fn(
                        run_sync=_make_run_sync(session, tool_name, server_id),
                        tool_name=tool_name,
                        server_name=server_name,
                    )
                    fn.__name__ = fn_name
                    self._tool_fns[fn_name] = fn

                    info = {
                        "fnName": fn_name,
                        "toolName": tool_name,
                        "serverId": server_id,
                        "serverName": server_name,
                        "description": tool.get("description", ""),
                    }
                    tool_infos.append(info)
                    self._tool_infos.append(info)

        return tool_infos

    # Maximum number of tool entries listed in the system prompt.  Listing more
    # than this risks overflowing the model's context window when a server
    # exposes a large number of tools.
    _MAX_TOOLS_IN_PROMPT: int = 30

    def get_prompt_suffix(self) -> str:
        """
        Build (and cache) the system-prompt suffix describing all discovered
        MCP tools.  Does NOT require a REPL instance — safe to call before
        ``completion()`` is invoked.

        Returns
        -------
        str
            System-prompt suffix, or empty string if no tools are available.
        """
        if not self._tool_fns:
            return ""

        lines = [
            "\n\n## Available MCP Tools\n",
            "The following Python functions are available directly in the REPL environment.",
            "You MUST call these functions to interact with external services instead of",
            "attempting to use llm_query for tasks the tools can handle.\n",
            "Call them with keyword arguments matching their description. Example:",
            "```repl",
            "result = Memory_search_nodes(query=\"favorite color\")",
            "print(result)",
            "```\n",
        ]
        displayed = self._tool_infos[: self._MAX_TOOLS_IN_PROMPT]
        overflow = len(self._tool_infos) - len(displayed)
        for info in displayed:
            lines.append(
                f"- `{info['fnName']}(...)` — {info.get('description', 'No description')}"
            )
        if overflow > 0:
            lines.append(
                f"\n*(... and {overflow} more tools available — all are callable by their fnName)*"
            )

        suffix = "\n".join(lines)
        self.system_prompt_suffix = suffix
        return suffix

    def inject_tools(self, repl: Any) -> str:
        """
        Inject all discovered tool callables into ``repl.locals`` and return
        the system-prompt suffix.

        Parameters
        ----------
        repl:
            A LocalREPL instance (or any object with an ``inject_mcp_tools``
            method).

        Returns
        -------
        str
            System-prompt suffix describing all available MCP tools, or empty
            string if no tools are available.
        """
        if not self._tool_fns:
            return ""

        repl.inject_mcp_tools(self._tool_fns)
        return self.get_prompt_suffix()

    def shutdown(self) -> None:
        """Disconnect all MCP sessions and stop the event loop."""

        async def _close_all() -> None:
            if self._stack is not None:
                try:
                    await self._stack.aclose()
                    log.debug("Closed all MCP sessions via exit stack")
                except Exception as exc:
                    log.warning("Error closing MCP sessions: %s", exc)
                self._stack = None
            self._clients.clear()

        try:
            if self._loop.is_running():
                future = asyncio.run_coroutine_threadsafe(_close_all(), self._loop)
                future.result(timeout=10)
        except Exception as exc:
            log.warning("Error during MCP shutdown: %s", exc)
        finally:
            self._loop.call_soon_threadsafe(self._loop.stop)
            self._thread.join(timeout=5)
            self._tool_fns.clear()
            self._tool_infos.clear()
            log.info("McpToolInjector shut down for session %s", self.session_id)
