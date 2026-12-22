"""
Local REPL environment for RLM.
Based on official RLM repository: https://github.com/alexzhang13/rlm
"""

import base64
import copy
import io
import json
import os
import tempfile
import time
from typing import Any

from ..rlm_types import REPLResult, RLMChatCompletion


# ── Plot capture helpers ───────────────────────────────────────────────────────

def _capture_matplotlib_figures(namespace: dict) -> list[str]:
    """Capture all open matplotlib figures as base64-encoded PNG strings."""
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt  # type: ignore[import]
    except ImportError:
        return []

    fignums = plt.get_fignums()
    if not fignums:
        return []

    plots: list[str] = []
    for num in fignums:
        try:
            fig = plt.figure(num)
            buf = io.BytesIO()
            fig.savefig(buf, format="png", bbox_inches="tight", dpi=120)
            buf.seek(0)
            plots.append(base64.b64encode(buf.read()).decode("ascii"))
            plt.close(num)
        except Exception:
            pass
    return plots


def _capture_plotly_figures(namespace: dict) -> list[str]:
    """Scan the execution namespace for plotly Figure objects and return their JSON."""
    try:
        import plotly.basedatatypes as pbt  # type: ignore[import]
    except ImportError:
        return []

    plots: list[str] = []
    for val in namespace.values():
        if isinstance(val, pbt.BaseFigure):
            try:
                plots.append(val.to_json())
            except Exception:
                pass
    return plots


# Exact set of importable names for allowed third-party packages.
# Keep in sync with resources/requirements.txt (RLM-relevant entries only).
_ALLOWED_THIRD_PARTY = frozenset({
    # Data
    "pandas", "polars", "numpy", "pyarrow",
    # Visualization
    "matplotlib", "seaborn", "plotly",
    # Statistics & ML
    "scipy", "statsmodels", "scikit-learn",
    # Utilities
    "python-dateutil", "regex",
})

# Safe stdlib modules the REPL may use.
_ALLOWED_STDLIB = frozenset({
    "re", "json", "csv", "pathlib",
    "math", "statistics", "collections", "itertools",
    "datetime", "io", "string", "copy", "functools",
    "textwrap", "operator", "decimal", "fractions",
    "hashlib", "base64",
    "typing", "types", "abc", "enum", "dataclasses",
    "struct", "pprint", "unicodedata",
})

# Dangerous stdlib modules — blocked unconditionally.
_BLOCKED_STDLIB = frozenset({
    "subprocess", "multiprocessing", "socket", "socketserver",
    "ctypes", "mmap", "signal", "resource",
    "ftplib", "smtplib", "imaplib", "http", "urllib", "ssl",
    "importlib", "pkgutil", "zipimport", "runpy",
    "ast", "code", "codeop", "compileall",
    "pickle", "shelve", "marshal",
    "gc", "inspect", "dis", "sys", "builtins",
    "_thread", "threading", "concurrent", "asyncio",
})


def _restricted_import(name: str, *args, **kwargs):
    """Allow only approved third-party packages and safe stdlib. Block everything else."""
    root = name.split(".")[0]
    if root in _BLOCKED_STDLIB:
        raise ImportError(f"Import of '{root}' is blocked in the REPL environment.")
    if root in _ALLOWED_STDLIB or root in _ALLOWED_THIRD_PARTY:
        return __import__(name, *args, **kwargs)
    raise ImportError(
        f"Import of '{name}' is not allowed in the REPL environment. "
        f"Only installed data/ML libraries and safe stdlib modules may be imported."
    )


# Safe builtins for REPL execution
_SAFE_BUILTINS = {
    "__import__": _restricted_import,
    "print": print,
    "len": len,
    "str": str,
    "int": int,
    "float": float,
    "list": list,
    "dict": dict,
    "set": set,
    "tuple": tuple,
    "bool": bool,
    "type": type,
    "isinstance": isinstance,
    "enumerate": enumerate,
    "zip": zip,
    "map": map,
    "filter": filter,
    "sorted": sorted,
    "reversed": reversed,
    "range": range,
    "min": min,
    "max": max,
    "sum": sum,
    "abs": abs,
    "round": round,
    "all": all,
    "any": any,
    "chr": chr,
    "ord": ord,
    "hex": hex,
    "bin": bin,
    "oct": oct,
    "pow": pow,
    "divmod": divmod,
    "open": open,
}


class LocalREPL:
    """
    Local REPL environment for executing Python code.
    
    The LM writes code that gets executed here. The environment provides:
    - `context` variable containing the user's context
    - `llm_query()` function for making sub-LM calls
    - `llm_query_batched()` function for concurrent sub-LM calls
    """
    
    def __init__(
        self,
        lm_handler_address: tuple[str, int] | None = None,
        context_payload: dict | list | str | None = None,
    ):
        """
        Initialize local REPL environment.
        
        Args:
            lm_handler_address: (host, port) tuple for LM handler
            context_payload: The context to load into the environment
        """
        self.lm_handler_address = lm_handler_address
        self.temp_dir = tempfile.mkdtemp(prefix="rlm_")
        
        # REPL state
        self.globals = {"__builtins__": _SAFE_BUILTINS}
        self.locals: dict[str, Any] = {}
        
        # Track LLM calls made during execution
        self._pending_llm_calls: list[RLMChatCompletion] = []
        
        # Track context and history counts for multi-turn
        self._context_count: int = 0
        self._history_count: int = 0
        
        # Inject llm_query functions into locals
        self.locals["llm_query"] = self._llm_query
        self.locals["llm_query_batched"] = self._llm_query_batched
        
        # Inject FINAL functions (identity functions for assignment)
        self.locals["FINAL"] = lambda x: x
        self.locals["FINAL_VAR"] = lambda x: x
        
        # Load context if provided
        if context_payload is not None:
            self.load_context(context_payload)
    
    def _llm_query(self, prompt: str) -> str:
        """
        Query the LM with a single prompt.
        
        This function is available in the REPL environment for the LM to use.
        
        Args:
            prompt: Prompt to send to the LM
            
        Returns:
            The LM's response as a string
        """
        if not self.lm_handler_address:
            return "Error: No LM handler configured"
        
        try:
            # Import here to avoid circular imports
            from ..rlm_handler import send_lm_request
            
            response = send_lm_request(self.lm_handler_address, prompt)
            
            if not response.success:
                return f"Error: {response.error}"
            
            # Track this LLM call
            self._pending_llm_calls.append(response.chat_completion)
            
            return response.chat_completion.response
        except Exception as e:
            return f"Error: LM query failed - {e}"
    
    def _llm_query_batched(self, prompts: list[str]) -> list[str]:
        """
        Query the LM with multiple prompts concurrently.
        
        This function is available in the REPL environment for the LM to use.
        
        Args:
            prompts: List of prompts to send to the LM
            
        Returns:
            List of responses in the same order as input prompts
        """
        if not self.lm_handler_address:
            return ["Error: No LM handler configured"] * len(prompts)
        
        try:
            # Import here to avoid circular imports
            from ..rlm_handler import send_lm_request_batched
            
            responses = send_lm_request_batched(self.lm_handler_address, prompts)
            
            results = []
            for response in responses:
                if not response.success:
                    results.append(f"Error: {response.error}")
                else:
                    # Track this LLM call
                    self._pending_llm_calls.append(response.chat_completion)
                    results.append(response.chat_completion.response)
            
            return results
        except Exception as e:
            return [f"Error: LM query failed - {e}"] * len(prompts)
    
    def load_context(self, context_payload: dict | list | str):
        """Load context into the environment as 'context' variable (and context_0)."""
        self.add_context(context_payload, 0)
    
    def add_context(self, context_payload: dict | list | str, context_index: int | None = None) -> int:
        """
        Add a context with versioned variable name.
        
        Args:
            context_payload: The context data to add
            context_index: Optional explicit index. If None, auto-increments.
            
        Returns:
            The context index used.
        """
        if context_index is None:
            context_index = self._context_count
        
        var_name = f"context_{context_index}"
        
        # Directly set context in locals
        self.locals[var_name] = context_payload
        
        # Always update 'context' to point to the most recently added context so
        # the LM always sees the current turn's data regardless of turn number.
        # The per-index names (context_0, context_1, …) remain available for
        # explicit cross-turn access.
        self.locals["context"] = context_payload
        
        self._context_count = max(self._context_count, context_index + 1)
        return context_index
    
    def get_context_count(self) -> int:
        """Return the number of contexts loaded."""
        return self._context_count
    
    def add_history(self, message_history: list[dict[str, Any]], history_index: int | None = None) -> int:
        """
        Store a conversation's message history as a versioned variable.
        
        Args:
            message_history: The list of message dicts from a completion call
            history_index: Optional explicit index. If None, auto-increments.
            
        Returns:
            The history index used.
        """
        import copy
        
        if history_index is None:
            history_index = self._history_count
        
        var_name = f"history_{history_index}"
        
        # Store deep copy to avoid reference issues
        self.locals[var_name] = copy.deepcopy(message_history)
        
        # Alias history_0 as 'history' for convenience
        if history_index == 0:
            self.locals["history"] = self.locals[var_name]
        
        self._history_count = max(self._history_count, history_index + 1)
        return history_index
    
    def get_history_count(self) -> int:
        """Return the number of conversation histories stored."""
        return self._history_count
    
    def update_handler_address(self, address: tuple[str, int]) -> None:
        """Update the LM handler address for a new completion call."""
        self.lm_handler_address = address

    def inject_mcp_tools(self, tools: dict[str, Any]) -> None:
        """
        Inject MCP tool callables into the REPL environment.

        Called by McpToolInjector after connecting to MCP servers.  Each entry
        in *tools* is a ``{fn_name: callable}`` pair where *fn_name* is the
        namespaced function name (``{server_name}_{tool_name}``) suitable for
        use as a Python identifier.

        Parameters
        ----------
        tools:
            Mapping of function name → synchronous callable.
        """
        for fn_name, fn in tools.items():
            self.locals[fn_name] = fn
    
    def execute_code(self, code: str) -> REPLResult:
        """
        Execute Python code in the REPL environment.

        Thread-safe: captures output via a per-call local ``print()`` override
        instead of redirecting ``sys.stdout`` / ``sys.stderr`` globally.
        Those are process-wide variables — redirecting them races with every
        other concurrently running session and causes output from one session
        to appear in another session's REPL output buffer.

        Args:
            code: Python code to execute

        Returns:
            REPLResult containing stdout, stderr, locals, and LLM calls
        """
        start_time = time.perf_counter()

        # Clear pending LLM calls for this execution
        self._pending_llm_calls = []

        # Per-call output buffer — never touches sys.stdout.
        stdout_buf = io.StringIO()
        stderr_parts: list[str] = []

        def _local_print(*args, sep=' ', end='\n', file=None, flush=False):
            """Replacement print() that writes to the per-call local buffer."""
            text = sep.join(str(a) for a in args) + end
            if file is not None:
                # Honour explicit file= kwarg (e.g. print(..., file=sys.stderr))
                file.write(text)
            else:
                stdout_buf.write(text)

        # Sandbox relative-path file opens to this session's temp dir.
        # os.chdir() is global process state and not thread-safe; wrapping
        # open() keeps each session isolated without touching cwd.
        _temp = self.temp_dir
        _real_open = open

        def _sandboxed_open(file, *args, **kwargs):
            if not os.path.isabs(str(file)):
                file = os.path.join(_temp, str(file))
            return _real_open(file, *args, **kwargs)

        # Suppress interactive display before user code runs.
        # matplotlib: force Agg backend + patch plt.show() → no-op
        #             patch plt.savefig / Figure.savefig → redirect relative
        #             paths into temp_dir (matplotlib bypasses sandboxed open())
        # plotly:     patch Figure.show() → no-op (prevents browser tab opening)
        # All are restored after execution so the host process is unaffected.
        _original_plt_show = None
        _original_plt_savefig = None
        _original_fig_savefig = None
        _original_fig_show = None
        try:
            import matplotlib
            import matplotlib.figure as _mfig
            matplotlib.use("Agg")
            import matplotlib.pyplot as _plt
            _original_plt_show = _plt.show
            _plt.show = lambda *_a, **_kw: None
            # Patch savefig to redirect relative paths into temp_dir
            _original_plt_savefig = _plt.savefig
            _original_fig_savefig = _mfig.Figure.savefig
            _td = self.temp_dir
            def _patched_plt_savefig(fname, *a, **kw):
                if isinstance(fname, str) and not os.path.isabs(fname):
                    fname = os.path.join(_td, fname)
                return _original_plt_savefig(fname, *a, **kw)
            def _patched_fig_savefig(self_fig, fname, *a, **kw):
                if isinstance(fname, str) and not os.path.isabs(fname):
                    fname = os.path.join(_td, fname)
                return _original_fig_savefig(self_fig, fname, *a, **kw)
            _plt.savefig = _patched_plt_savefig
            _mfig.Figure.savefig = _patched_fig_savefig
        except ImportError:
            pass
        try:
            import plotly.basedatatypes as _pbt  # type: ignore[import]
            _original_fig_show = _pbt.BaseFigure.show
            _pbt.BaseFigure.show = lambda *_a, **_kw: None
        except ImportError:
            pass

        # Build execution namespace with thread-safe overrides.
        combined = {**self.globals, **self.locals}
        combined['print'] = _local_print
        combined['open'] = _sandboxed_open

        try:
            exec(code, combined, combined)

            # Update locals with new variables (excluding builtins)
            for key, value in combined.items():
                if key not in self.globals and not key.startswith("_"):
                    self.locals[key] = value
        except Exception as e:
            stderr_parts.append(f"{type(e).__name__}: {e}")

        # Capture any matplotlib/plotly figures produced during execution.
        plots: list[str] = []
        plots += _capture_matplotlib_figures(combined)
        plots += _capture_plotly_figures(combined)

        # Remove captured plotly figures from locals to prevent re-capture in
        # future iterations (mirrors plt.close() done by _capture_matplotlib_figures).
        try:
            import plotly.basedatatypes as _pbt_cleanup  # type: ignore[import]
            for _k in [k for k, v in self.locals.items() if isinstance(v, _pbt_cleanup.BaseFigure)]:
                del self.locals[_k]
        except ImportError:
            pass

        # Restore patched methods so the host process is unaffected.
        if _original_plt_show is not None:
            try:
                import matplotlib.pyplot as _plt
                import matplotlib.figure as _mfig
                _plt.show = _original_plt_show
                if _original_plt_savefig is not None:
                    _plt.savefig = _original_plt_savefig
                if _original_fig_savefig is not None:
                    _mfig.Figure.savefig = _original_fig_savefig
            except ImportError:
                pass
        if _original_fig_show is not None:
            try:
                import plotly.basedatatypes as _pbt  # type: ignore[import]
                _pbt.BaseFigure.show = _original_fig_show
            except ImportError:
                pass

        return REPLResult(
            stdout=stdout_buf.getvalue(),
            stderr='\n'.join(stderr_parts),
            locals=self.locals.copy(),
            execution_time=time.perf_counter() - start_time,
            rlm_calls=self._pending_llm_calls.copy(),
            plots=plots,
        )
    
    def cleanup(self):
        """Clean up temporary directory."""
        import shutil
        if os.path.exists(self.temp_dir):
            shutil.rmtree(self.temp_dir)
    
    def __enter__(self):
        return self
    
    def __exit__(self, exc_type, exc_val, exc_tb):
        self.cleanup()
        return False
