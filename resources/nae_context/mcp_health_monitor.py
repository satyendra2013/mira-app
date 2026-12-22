"""
NAE MCP Health Monitor
======================
Wraps MCP tool dispatch with a timeout guard.
On timeout or connection error, marks the server unavailable in ToolRegistry
and continues the session with a reduced tool set (NF-004).
"""
from __future__ import annotations

import concurrent.futures
import threading
from typing import Any, Callable, Optional

from .logger import get_logger
from .nae_types import NAEConfig
from .tool_registry import ToolRegistry

_log = get_logger("mcp_health")


class MCPHealthMonitor:
    """
    Wraps tool dispatch calls with timeout enforcement.
    If a call times out or fails, the responsible server is quarantined.
    """

    def __init__(self, config: NAEConfig, registry: ToolRegistry) -> None:
        self._config = config
        self._registry = registry
        self._timeout = config.mcp_tool_timeout

    def call_with_guard(
        self,
        server_id: str,
        fn: Callable[[], Any],
        tool_name: str = "unknown",
    ) -> Optional[Any]:
        """
        Execute `fn` with a timeout guard.
        Returns the result or None on failure/timeout.
        """
        try:
            with concurrent.futures.ThreadPoolExecutor(max_workers=1) as ex:
                future = ex.submit(fn)
                result = future.result(timeout=self._timeout)
                return result
        except concurrent.futures.TimeoutError:
            _log.warn(
                f"MCP tool '{tool_name}' on server '{server_id}' timed out "
                f"({self._timeout}s) — marking unavailable"
            )
            self._registry.mark_server_unavailable(server_id)
            return None
        except Exception as e:
            _log.warn(f"MCP tool '{tool_name}' on server '{server_id}' failed: {e} — marking unavailable")
            self._registry.mark_server_unavailable(server_id)
            return None
