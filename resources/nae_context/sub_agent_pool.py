"""
NAE Sub-Agent Pool
==================
Manages lightweight NativeAgentEngine sub-agent instances.
Enforces depth limit = 1 (sub-agents cannot spawn further sub-agents).
Runs sub-agents concurrently up to config.sub_agent_parallelism.
"""
from __future__ import annotations

import concurrent.futures
import threading
from typing import Any, Callable, Dict, Iterator, List, Optional, TYPE_CHECKING

from .logger import get_logger
from .nae_types import NAEConfig, SubTaskSpec

if TYPE_CHECKING:
    from .nae import NativeAgentEngine

_log = get_logger("sub_agent_pool")


class SubAgentPool:
    """
    Instantiates and runs sub-agents concurrently.
    Collects results as structured dicts for the Synthesiser.
    """

    def __init__(
        self,
        config: NAEConfig,
        engine_factory: Callable[[], "NativeAgentEngine"],
        shared_context: Optional[str] = None,
        shared_document_paths: Optional[List[str]] = None,
        mcp_servers: Optional[List[Dict[str, Any]]] = None,
    ) -> None:
        self._config = config
        self._engine_factory = engine_factory
        self._shared_context = shared_context
        self._shared_document_paths = shared_document_paths
        self._mcp_servers = mcp_servers

    def execute(
        self,
        task_plan: List[SubTaskSpec],
        base_query: str,
        on_progress: Optional[Callable[[int, int, str, str, str, str], None]] = None,
        on_sub_turn: Optional[Callable[[int, str, Any], None]] = None,
    ) -> List[Dict[str, Any]]:
        """
        Execute all sub-tasks concurrently (up to sub_agent_parallelism at a time).
        `on_progress(agent_index, total, status, task_id, description, output)` is called
        on each status change.
        `on_sub_turn(agent_index, task_id, turn)` is called for every NAETurn emitted
        by a sub-agent (tool_call, tool_result, chunk, etc.) so the orchestrator can
        forward them to the renderer.
        Returns list of {task_id, output} dicts.
        """
        max_tasks = min(len(task_plan), self._config.max_sub_agents)
        tasks = task_plan[:max_tasks]
        total = len(tasks)

        results: List[Dict[str, Any]] = [None] * total  # type: ignore

        def run_task(idx: int, spec: SubTaskSpec) -> None:
            _log.info(f"Sub-agent {idx+1}/{total} starting: {spec.task_id}")
            if on_progress:
                on_progress(idx, total, "running", spec.task_id, spec.description, "")

            def sub_on_turn(turn: Any) -> None:
                if on_sub_turn:
                    on_sub_turn(idx, spec.task_id, turn)

            try:
                engine = self._engine_factory()
                task_query = (
                    f"{spec.description}\n\n"
                    f"Input: {spec.input_contract}\n"
                    f"Expected output: {spec.output_contract}\n\n"
                    f"Context from main task: {base_query[:500]}"
                )
                output = ""
                for event in engine.run(
                    query=task_query,
                    context=self._shared_context,
                    document_paths=self._shared_document_paths,
                    mcp_servers=self._mcp_servers,
                    on_turn=sub_on_turn,
                ):
                    # Collect final answer
                    if hasattr(event, "answer"):
                        output = event.answer
                results[idx] = {"task_id": spec.task_id, "output": output}
                _log.info(f"Sub-agent {idx+1}/{total} completed: {spec.task_id}")
                if on_progress:
                    on_progress(idx, total, "completed", spec.task_id, spec.description, output)
            except Exception as e:
                _log.error(f"Sub-agent {idx+1} failed: {e}", exc=e)
                results[idx] = {"task_id": spec.task_id, "output": f"[Sub-agent failed: {e}]"}
                if on_progress:
                    on_progress(idx, total, "failed", spec.task_id, spec.description, str(e))

        parallelism = min(self._config.sub_agent_parallelism, total)
        with concurrent.futures.ThreadPoolExecutor(max_workers=parallelism) as pool:
            futures = [pool.submit(run_task, i, spec) for i, spec in enumerate(tasks)]
            concurrent.futures.wait(futures)

        return [r for r in results if r is not None]
