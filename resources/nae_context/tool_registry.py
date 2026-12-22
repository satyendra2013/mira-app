"""
NAE Tool Registry
=================
Unified manifest of all available tools across all MCP servers.
"""
from __future__ import annotations

from typing import Dict, List, Optional

from .nae_types import ToolInfo


class ToolRegistry:
    """
    Maintains the full set of tools discovered from all MCP servers.
    Supports marking individual servers (and their tools) as unavailable.
    """

    def __init__(self) -> None:
        self._tools: Dict[str, ToolInfo] = {}          # name → ToolInfo
        self._unavailable_servers: set = set()         # server_id → unavailable

    def register(self, tool: ToolInfo) -> None:
        self._tools[tool.name] = tool

    def register_many(self, tools: List[ToolInfo]) -> None:
        for t in tools:
            self.register(t)

    def mark_server_unavailable(self, server_id: str) -> None:
        self._unavailable_servers.add(server_id)

    def available_tools(self) -> List[ToolInfo]:
        """Return tools whose servers are currently available."""
        return [
            t for t in self._tools.values()
            if t.server_id not in self._unavailable_servers
        ]

    def get_tool(self, name: str) -> Optional[ToolInfo]:
        tool = self._tools.get(name)
        if tool and tool.server_id not in self._unavailable_servers:
            return tool
        return None

    def as_openai_functions(self) -> List[dict]:
        """Format tools for OpenAI-compatible function calling."""
        result = []
        for t in self.available_tools():
            result.append({
                "name": t.name,
                "description": t.description,
                "parameters": t.input_schema or {"type": "object", "properties": {}},
            })
        return result

    def as_anthropic_tools(self) -> List[dict]:
        """Format tools for Anthropic's tool_use API."""
        result = []
        for t in self.available_tools():
            result.append({
                "name": t.name,
                "description": t.description,
                "input_schema": t.input_schema or {"type": "object", "properties": {}},
            })
        return result

    def as_system_prompt_block(self) -> str:
        """Format tools as a system-prompt tool manifest (for models without native tool use)."""
        if not self.available_tools():
            return ""
        lines = ["Available tools:"]
        for t in self.available_tools():
            lines.append(f"- {t.name}: {t.description}")
        return "\n".join(lines)

    def clear(self) -> None:
        self._tools.clear()
        self._unavailable_servers.clear()
