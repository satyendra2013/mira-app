"""
NAE Context Manager
===================
Maintains a hierarchical, token-bounded conversation context.

Layers (outer → inner, i.e. lowest → highest fidelity):
- Base system prompt
- Retrieved memory block
- Active task state block
- Rolling summary of older conversation
- Recent full-fidelity turns
- Attached document context (freshest system-prompt content)

The snapshot() method assembles these layers into a (system, messages) pair
ready for LLMClient. The PayloadBuilder in LLMClient is the final guardrail
that ensures the assembled payload never exceeds the model context window.
"""
from __future__ import annotations

from typing import Any, Deque, Dict, List, Optional, Tuple

from .logger import get_logger
from .nae_types import CompactionReport, NAEConfig, TaskState, TokenBudget, Turn
from .selective_pruner import SelectivePruner
from .sliding_window_compactor import SlidingWindowCompactor
from .token_counter import count_tokens

_log = get_logger("context_manager")


class ContextManager:
    """
    Owns the full token lifecycle for one NAE session using hierarchical memory.

    Tracks:
    - System prompt
    - Rolling summary of older conversation
    - Recent full-fidelity turns (Deque[Turn])
    - Injected document / memory / task-state blocks
    - Output reserve

    Provides:
    - snapshot() → (system_prompt, messages) for LLMClient
    - append(turn) → add a completed turn and update ledger
    - check_and_compact() → summarise old turns and compact if near budget
    - Summarisation support via injected summariser
    """

    def __init__(self, config: NAEConfig, is_sub_agent: bool = False) -> None:
        self._config = config
        self._is_sub_agent = is_sub_agent

        self._ceiling = (
            config.sub_agent_budget_ceiling if is_sub_agent else config.context_budget_ceiling
        )

        self._system_prompt: str = ""
        self._system_tokens: int = 0

        # Hierarchical short-term memory.
        self._rolling_summary: str = ""
        self._recent_turns: Deque[Turn] = Deque()
        self._archive: List[Turn] = []   # evicted/summarised turns (in-session only)

        # Injected context blocks (token counts updated at snapshot time).
        self._doc_tokens: int = 0
        self._memory_tokens: int = 0
        self._task_state_tokens: int = 0

        self._sliding = SlidingWindowCompactor(config)
        self._selective = SelectivePruner(config)

        # Injected summariser (set externally to avoid circular deps)
        self._summariser: Any = None

    # ── Public setters ────────────────────────────────────────────────────────

    def set_system_prompt(self, prompt: str) -> None:
        self._system_prompt = prompt
        self._system_tokens = count_tokens(prompt)

    def set_summariser(self, summariser: Any) -> None:
        self._summariser = summariser

    # ── Ledger helpers ────────────────────────────────────────────────────────

    def _recent_tokens(self) -> int:
        return sum(t.token_count for t in self._recent_turns)

    def _total_tokens(self) -> int:
        return (
            self._system_tokens
            + count_tokens(self._rolling_summary)
            + self._recent_tokens()
            + self._doc_tokens
            + self._memory_tokens
            + self._task_state_tokens
            + self._config.output_reserve
        )

    def _tool_result_ratio(self) -> float:
        total = self._recent_tokens()
        if total == 0:
            return 0.0
        tool_tokens = sum(
            t.token_count for t in self._recent_turns if t.role in ("tool_result", "tool_call")
        )
        return tool_tokens / total

    def get_budget(self) -> TokenBudget:
        used = self._total_tokens()
        return TokenBudget(
            used=used,
            ceiling=self._ceiling,
            utilisation=min(used / max(self._ceiling, 1), 1.0),
            warn_threshold=self._config.compaction_warn_threshold,
        )

    # ── Snapshot ──────────────────────────────────────────────────────────────

    def snapshot(
        self,
        doc_context: Optional[str] = None,
        memory_context: Optional[str] = None,
        task_state: Optional[TaskState] = None,
    ) -> Tuple[str, List[Dict[str, Any]]]:
        """
        Return (system_prompt, messages) ready for LLMClient.

        System prompt is built from the outside in:
          1. Base system prompt
          2. Memory block
          3. Active task state block
          4. Rolling summary of older conversation
          5. Legacy system-turn summaries (folded in for provider compatibility)
          6. Attached document context (freshest)

        Messages contain the recent full-fidelity turns in chronological order,
        with the current user message last.
        """
        system = self._system_prompt

        if memory_context:
            system = system + f"\n\n[MEMORY]\n{memory_context}\n[/MEMORY]"
            self._memory_tokens = count_tokens(memory_context)
        else:
            self._memory_tokens = 0

        if task_state is not None:
            task_block = self._format_task_state(task_state)
            system = system + f"\n\n{task_block}"
            self._task_state_tokens = count_tokens(task_block)
        else:
            self._task_state_tokens = 0

        if self._rolling_summary:
            system = (
                system
                + f"\n\n[CONVERSATION SUMMARY]\n{self._rolling_summary}\n[/CONVERSATION SUMMARY]"
            )

        # Legacy compatibility: any recent turns with role="system" (e.g. old
        # summary turns loaded from DB) are folded into the system prompt rather
        # than placed in the messages array. Anthropic/Bedrock reject role=system
        # inside messages.
        system_turns = [t for t in self._recent_turns if t.role == "system"]
        message_turns = [t for t in self._recent_turns if t.role != "system"]
        for st in system_turns:
            system = system + f"\n\n{st.content}"

        if doc_context:
            has_citations = '\u00abCHUNK' in doc_context or '[CITATION PROTOCOL]' in doc_context
            citation_reminder = ""
            if has_citations:
                citation_reminder = (
                    "\n\n[CITATION REMINDER]\n"
                    "When citing, use ONLY chunk numbers that appear as «CHUNK N» headers above. "
                    "Do NOT use page numbers, section numbers, or table numbers from the document text. "
                    "If you cannot find the exact chunk header, do not add a citation.\n"
                    "[/CITATION REMINDER]"
                )
            system = (
                system
                + f"\n\n[ATTACHED DOCUMENTS]\n"
                f"The following document(s) are currently attached to this session by the user "
                f"and should be treated as the primary source for any analysis or questions:\n\n"
                f"{doc_context}"
                f"{citation_reminder}\n"
                f"[/ATTACHED DOCUMENTS]"
            )
            self._doc_tokens = count_tokens(doc_context)
        else:
            self._doc_tokens = 0

        messages = [{"role": t.role, "content": t.content} for t in message_turns]
        return system, messages

    @staticmethod
    def _format_task_state(task_state: TaskState) -> str:
        data = task_state.as_dict()
        lines: List[str] = ["[ACTIVE TASK]"]
        lines.append(f"Goal: {data['original_goal']}")
        lines.append(f"Status: {data['status']}")
        if data.get("current_step_index", 0) > 0 or data.get("plan"):
            lines.append(
                f"Progress: step {data.get('current_step_index', 0) + 1} of {len(data.get('plan', []))}"
            )
        if data.get("findings"):
            lines.append("Findings:")
            for k, v in data["findings"].items():
                lines.append(f"  - {k}: {v}")
        if data.get("generated_artifacts"):
            lines.append("Artifacts:")
            for a in data["generated_artifacts"]:
                lines.append(f"  - {a.get('filename', 'unnamed')} ({a.get('file_type', 'file')})")
        if data.get("pending_questions"):
            lines.append("Pending questions:")
            for q in data["pending_questions"]:
                lines.append(f"  - {q}")
        lines.append("[/ACTIVE TASK]")
        return "\n".join(lines)

    # ── History management ────────────────────────────────────────────────────

    def append(self, role: str, content: str) -> Turn:
        """Add a turn to recent history and update the token ledger."""
        tc = count_tokens(content)
        turn = Turn(role=role, content=content, token_count=tc)
        self._recent_turns.append(turn)
        _log.debug(
            f"Appended turn role={role} tokens={tc} recent_len={len(self._recent_turns)}"
        )
        return turn

    def clear(self) -> None:
        """Reset to a clean session (for session_reset messages)."""
        self._recent_turns.clear()
        self._archive.clear()
        self._rolling_summary = ""
        self._doc_tokens = 0
        self._memory_tokens = 0
        self._task_state_tokens = 0

    def get_conversation_summary(self) -> Dict[str, Any]:
        """Return the current rolling summary and recent turns as serialisable data."""
        return {
            "rolling_summary": self._rolling_summary,
            "recent_turns": [
                {"role": t.role, "content": t.content, "token_count": t.token_count}
                for t in self._recent_turns
            ],
        }

    def restore_conversation_summary(self, data: Dict[str, Any]) -> None:
        """Restore rolling summary and recent turns from a persisted snapshot."""
        self._rolling_summary = data.get("rolling_summary", "") or ""
        turns = data.get("recent_turns", []) or []
        self._recent_turns.clear()
        for t in turns:
            self._recent_turns.append(
                Turn(
                    role=t.get("role", "user"),
                    content=t.get("content", ""),
                    token_count=t.get("token_count", 0),
                )
            )
        _log.info(
            f"Restored conversation summary: rolling={len(self._rolling_summary)} chars, "
            f"recent_turns={len(self._recent_turns)}"
        )

    # ── Compaction & summarisation ────────────────────────────────────────────

    def needs_compaction(self) -> bool:
        budget = self.get_budget()
        return budget.utilisation >= self._config.compaction_warn_threshold

    def needs_summarisation(self) -> bool:
        return len(self._recent_turns) >= self._config.summarisation_turn_threshold

    def check_and_compact(
        self, current_query: Optional[str] = None
    ) -> Optional[CompactionReport]:
        """
        Maintain hierarchical memory. Returns CompactionReport or None.

        Steps:
          1. Summarise recent turns if the turn threshold is exceeded.
          2. Compact recent turns if still near the token budget ceiling.
          3. Compress the rolling summary if it grows too large.
        """
        report: Optional[CompactionReport] = None

        # 1. Turn-threshold summarisation (hierarchical memory lifecycle).
        if self.needs_summarisation() and self._summariser is not None:
            try:
                summary_report = self._summarise_recent_turns()
                if summary_report:
                    _log.info(f"Summarisation applied: {summary_report}")
                    report = summary_report
            except Exception as e:
                _log.warn(f"Summarisation failed: {e}")

        # 2. Budget compaction on recent turns.
        if self.needs_compaction():
            current_tokens = self._total_tokens()
            recent_list = list(self._recent_turns)

            if self._tool_result_ratio() > 0.40:
                new_recent, compaction_report = self._selective.compact(
                    recent_list, current_tokens, current_query
                )
            else:
                new_recent, compaction_report = self._sliding.compact(recent_list, current_tokens)

            evicted = recent_list[: len(recent_list) - len(new_recent)]
            self._archive.extend(evicted)
            self._recent_turns.clear()
            self._recent_turns.extend(new_recent)
            report = compaction_report

        # 3. Compress rolling summary if it grew large.
        self._compress_rolling_summary_if_needed()
        return report

    def _summarise_recent_turns_if_needed(self) -> Optional[CompactionReport]:
        """Trigger summarisation when recent turns exceed the threshold."""
        if len(self._recent_turns) < self._config.summarisation_turn_threshold:
            return None
        if self._summariser is None:
            # No summariser available; fall back to sliding-window eviction.
            return None
        return self._summarise_recent_turns()

    def _summarise_recent_turns(self) -> Optional[CompactionReport]:
        """Collapse the oldest window of recent turns into the rolling summary."""
        keep = self._config.summarisation_keep_recent
        window = self._config.summarisation_window
        recent_list = list(self._recent_turns)

        if len(recent_list) <= keep:
            return None

        to_summarise = recent_list[:window]
        remainder = recent_list[window:]

        if not to_summarise:
            return None

        original_tokens = sum(t.token_count for t in to_summarise)
        turns_text = "\n".join(
            f"[{t.role.upper()}]: {t.content}" for t in to_summarise
        )
        summary_text = self._summariser.summarise(turns_text)
        summary_tokens = count_tokens(summary_text)

        # Quality gate: if summary is > 40% of original, fall back to sliding window.
        if summary_tokens > original_tokens * 0.40:
            _log.warn(
                f"Summary too large ({summary_tokens} > 40% of {original_tokens}), "
                "falling back to sliding window"
            )
            return self._sliding_evict_recent_turns(keep)

        # Prepend new summary to existing rolling summary.
        if self._rolling_summary:
            self._rolling_summary = (
                f"{summary_text}\n\n--- older context ---\n\n{self._rolling_summary}"
            )
        else:
            self._rolling_summary = summary_text

        self._archive.extend(to_summarise)
        self._recent_turns.clear()
        self._recent_turns.extend(remainder[-keep:])
        freed = original_tokens - summary_tokens
        new_util = self._total_tokens() / max(self._ceiling, 1)

        return CompactionReport(
            strategy="summarisation",
            turns_evicted=len(to_summarise),
            tokens_freed=max(freed, 0),
            new_utilisation=new_util,
        )

    def _sliding_evict_recent_turns(
        self, keep_recent: int
    ) -> CompactionReport:
        """Fallback FIFO eviction when summarisation is unavailable or too large."""
        recent_list = list(self._recent_turns)
        if len(recent_list) <= keep_recent:
            return CompactionReport(
                strategy="sliding-window",
                turns_evicted=0,
                tokens_freed=0,
                new_utilisation=self.get_budget().utilisation,
            )

        evicted = recent_list[:-keep_recent]
        kept = recent_list[-keep_recent:]
        freed = sum(t.token_count for t in evicted)
        self._archive.extend(evicted)
        self._recent_turns.clear()
        self._recent_turns.extend(kept)
        new_util = self._total_tokens() / max(self._ceiling, 1)

        return CompactionReport(
            strategy="sliding-window",
            turns_evicted=len(evicted),
            tokens_freed=freed,
            new_utilisation=new_util,
        )

    def _compress_rolling_summary_if_needed(self) -> None:
        """Recursively compress the rolling summary if it exceeds budget."""
        if not self._summariser or not self._rolling_summary:
            return

        summary_tokens = count_tokens(self._rolling_summary)
        # Allow rolling summary to consume up to ~20% of the budget.
        max_summary_tokens = int(self._ceiling * 0.20)
        if max_summary_tokens <= 0 or summary_tokens <= max_summary_tokens:
            return

        try:
            compressed = self._summariser.summarise(self._rolling_summary)
            compressed_tokens = count_tokens(compressed)
            if compressed_tokens < summary_tokens:
                self._rolling_summary = compressed
                _log.info(
                    f"Compressed rolling summary: {summary_tokens} -> {compressed_tokens} tokens"
                )
        except Exception as e:
            _log.warn(f"Rolling-summary compression failed: {e}")
