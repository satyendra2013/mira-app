"""
NAE Local REPL Environment
===========================
A restricted Python execution sandbox for the Native Agent Engine.

Security model (identical to rlm_context/environments/local_repl.py):
- __import__ is replaced with _restricted_import — only approved stdlib and
  approved third-party packages may be imported.
- __builtins__ is replaced with a hand-curated safe dict — no access to the
  real builtins module from within exec'd code.
- File opens are sandboxed to a per-session temp directory.
- stdout is captured via a per-call StringIO buffer (never touches sys.stdout).
- Execution is time-limited and output is byte-capped.

Differences from the RLM REPL:
- No llm_query / llm_query_batched (NAE handles LLM calls in its own loop).
- No `context` variable injection (NAE passes context through the conversation).
- Namespace persists across multiple execute() calls within the same session
  (Jupyter-notebook style: variables defined in call N are visible in call N+1).
"""
from __future__ import annotations

import base64
import io
import os
import tempfile
import threading
import time
from typing import Any

from ..nae_types import REPLResult


# ── Allowlists / blocklists ────────────────────────────────────────────────────

# Exact set of importable top-level names for allowed third-party packages.
# Keep in sync with resources/requirements.txt (NAE-relevant entries).
_ALLOWED_THIRD_PARTY: frozenset[str] = frozenset({
    # Data
    "pandas", "polars", "numpy", "pyarrow",
    # Visualization
    "matplotlib", "seaborn", "plotly",
    # Statistics & ML
    "scipy", "statsmodels", "sklearn",
    # Utilities
    "dateutil", "regex",
    # Required by some of the above at import time
    "PIL", "Pillow", "kiwisolver", "pyparsing", "cycler",
    "packaging", "threadpoolctl", "joblib",
})

# Safe stdlib modules the REPL may use.
_ALLOWED_STDLIB: frozenset[str] = frozenset({
    "re", "json", "csv", "pathlib",
    "math", "statistics", "collections", "itertools",
    "datetime", "io", "string", "copy", "functools",
    "textwrap", "operator", "decimal", "fractions",
    "hashlib", "base64",
    "typing", "types", "abc", "enum", "dataclasses",
    "struct", "pprint", "unicodedata",
    "warnings", "contextlib", "time",
})

# Dangerous stdlib modules — blocked unconditionally.
_BLOCKED_STDLIB: frozenset[str] = frozenset({
    "subprocess", "multiprocessing", "socket", "socketserver",
    "ctypes", "mmap", "signal", "resource",
    "ftplib", "smtplib", "imaplib", "http", "urllib", "ssl",
    "importlib", "pkgutil", "zipimport", "runpy",
    "ast", "code", "codeop", "compileall",
    "pickle", "shelve", "marshal",
    "gc", "inspect", "dis", "sys", "builtins",
    "_thread", "threading", "concurrent", "asyncio",
    "os", "nt", "posix", "winreg",
})

# Execution limits
_MAX_EXECUTION_SECONDS: float = 30.0
_MAX_OUTPUT_BYTES: int = 65_536   # 64 KB


# ── Import gate ────────────────────────────────────────────────────────────────

def _restricted_import(name: str, *args: Any, **kwargs: Any) -> Any:
    """
    Allow only approved third-party packages and safe stdlib.
    Block everything else.  Replaces __import__ inside exec'd code.
    """
    root = name.split(".")[0]
    if root in _BLOCKED_STDLIB:
        raise ImportError(
            f"Import of '{root}' is blocked in the NAE execution environment."
        )
    if root in _ALLOWED_STDLIB or root in _ALLOWED_THIRD_PARTY:
        return __import__(name, *args, **kwargs)
    raise ImportError(
        f"Import of '{name}' is not allowed in the NAE execution environment. "
        f"Only installed data/ML libraries and safe stdlib modules may be imported."
    )


# ── Safe builtins ──────────────────────────────────────────────────────────────

_SAFE_BUILTINS: dict[str, Any] = {
    "__import__": _restricted_import,
    "print": print,           # overridden per-call — see execute()
    "len": len,
    "str": str,
    "int": int,
    "float": float,
    "list": list,
    "dict": dict,
    "set": set,
    "tuple": tuple,
    "bool": bool,
    "bytes": bytes,
    "bytearray": bytearray,
    "memoryview": memoryview,
    "type": type,
    "isinstance": isinstance,
    "issubclass": issubclass,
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
    "hash": hash,
    "id": id,
    "repr": repr,
    "format": format,
    "vars": vars,
    "dir": dir,
    "getattr": getattr,
    "hasattr": hasattr,
    "callable": callable,
    "iter": iter,
    "next": next,
    "open": open,             # overridden per-call — see execute()
    "input": lambda *_: (_ for _ in ()).throw(RuntimeError("input() is disabled")),
    "Exception": Exception,    "ValueError": ValueError,
    "TypeError": TypeError,
    "KeyError": KeyError,
    "IndexError": IndexError,
    "AttributeError": AttributeError,
    "RuntimeError": RuntimeError,
    "StopIteration": StopIteration,
    "NotImplementedError": NotImplementedError,
    "OSError": OSError,
    "IOError": IOError,
    "FileNotFoundError": FileNotFoundError,
    "PermissionError": PermissionError,
    "ImportError": ImportError,
    "ModuleNotFoundError": ModuleNotFoundError,
    "OverflowError": OverflowError,
    "ZeroDivisionError": ZeroDivisionError,
    "ArithmeticError": ArithmeticError,
    "NameError": NameError,
    "AssertionError": AssertionError,
    "True": True,
    "False": False,
    "None": None,
    "Ellipsis": Ellipsis,
    "NotImplemented": NotImplemented,
}


# ── Plot capture helpers ───────────────────────────────────────────────────────

def _capture_matplotlib_figures(namespace: dict[str, Any]) -> list[str]:
    """
    Capture all open matplotlib figures from the execution namespace as
    base64-encoded PNG strings.  Forces the Agg (non-interactive) backend so
    no GUI window is spawned.  Closes each figure after capture to free memory.
    Returns an empty list if matplotlib was not imported or no figures exist.
    """
    try:
        import matplotlib
        matplotlib.use("Agg")           # non-interactive, safe for headless execution
        import matplotlib.pyplot as plt # type: ignore[import]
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


def _capture_plotly_figures(namespace: dict[str, Any]) -> list[str]:
    """
    Scan the execution namespace for plotly Figure objects and return their
    JSON representations.  Returns an empty list if plotly was not used or
    no figures are found.
    """
    try:
        import plotly.graph_objects as go  # type: ignore[import]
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


# ── REPL class ─────────────────────────────────────────────────────────────────

class LocalREPL:
    """
    Restricted Python execution environment for NAE.

    The namespace persists across calls within the same session so the LLM can
    build up state incrementally (e.g. load data in step 1, analyse in step 2).
    Call reset() to wipe the namespace between sessions.
    """

    def __init__(self) -> None:
        self.temp_dir: str = tempfile.mkdtemp(prefix="nae_repl_")
        # Subdirectory for intentional output artifacts (models, CSVs, etc.)
        # Only files written here are captured and surfaced to the user.
        self.output_dir: str = os.path.join(self.temp_dir, "outputs")
        os.makedirs(self.output_dir, exist_ok=True)
        # Snapshot of already-captured output filenames — prevents re-capture
        # across multiple execute() calls (mirrors plt.close() for plots).
        self._known_output_files: set[str] = set()
        # Persistent namespace across execute() calls
        self._globals: dict[str, Any] = {"__builtins__": _SAFE_BUILTINS}
        self._locals: dict[str, Any] = {
            "output_dir": self.output_dir,
        }

    # ── Public API ─────────────────────────────────────────────────────────────

    def execute(self, code: str) -> REPLResult:
        """
        Execute *code* in the sandboxed namespace.

        Thread-safe: captures output via a per-call local print() override
        rather than redirecting the global sys.stdout.

        Returns a REPLResult with stdout, stderr, is_error, and timing.
        """
        start = time.perf_counter()

        stdout_buf = io.StringIO()
        stderr_parts: list[str] = []
        timed_out = False

        # ── Suppress interactive display before user code runs ──────────────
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

        # ── Per-call print replacement ─────────────────────────────────────────
        def _local_print(*args: Any, sep: str = " ", end: str = "\n",
                         file: Any = None, flush: bool = False) -> None:
            text = sep.join(str(a) for a in args) + end
            if file is not None:
                file.write(text)
            else:
                # Enforce output cap to prevent runaway output filling context
                current = stdout_buf.tell()
                remaining = _MAX_OUTPUT_BYTES - current
                if remaining > 0:
                    stdout_buf.write(text[:remaining])
                    if len(text) > remaining:
                        stdout_buf.write("\n[output truncated — limit reached]\n")

        # ── Per-call open replacement (sandbox paths to temp dir) ──────────────
        _temp = self.temp_dir
        _real_open = open
        # Allow read-only access to injected document paths
        _allowed_paths: frozenset[str] = frozenset(
            os.path.realpath(p) for p in self._locals.get("file_paths", [])
        )

        def _sandboxed_open(file: Any, *args: Any, **kwargs: Any) -> Any:
            path = str(file)
            if not os.path.isabs(path):
                path = os.path.join(_temp, path)
            resolved = os.path.realpath(path)
            # Allow temp dir (read/write) or injected document paths (read-only)
            mode = args[0] if args else kwargs.get("mode", "r")
            if resolved in _allowed_paths and "w" not in str(mode):
                return _real_open(resolved, *args, **kwargs)
            if not resolved.startswith(os.path.realpath(_temp)):
                raise PermissionError(
                    f"File access outside the sandbox is not allowed: {file}"
                )
            return _real_open(resolved, *args, **kwargs)

        # ── Build execution namespace ──────────────────────────────────────────
        combined: dict[str, Any] = {**self._globals, **self._locals}
        combined["print"] = _local_print
        combined["open"] = _sandboxed_open

        # ── Timeout enforcement ────────────────────────────────────────────────
        _exc_holder: list[BaseException] = []

        def _exec_target() -> None:
            try:
                exec(compile(code, "<nae_repl>", "exec"), combined, combined)
            except Exception as exc:
                _exc_holder.append(exc)

        exec_thread = threading.Thread(target=_exec_target, daemon=True)
        exec_thread.start()
        exec_thread.join(timeout=_MAX_EXECUTION_SECONDS)

        if exec_thread.is_alive():
            # Thread is still running after timeout — we cannot forcibly kill it
            # in pure Python, but we stop waiting and report timeout.
            timed_out = True
            stderr_parts.append(
                f"TimeoutError: execution exceeded {_MAX_EXECUTION_SECONDS:.0f}s limit"
            )
        elif _exc_holder:
            exc = _exc_holder[0]
            stderr_parts.append(f"{type(exc).__name__}: {exc}")
        else:
            # Persist new / updated variables back into the session namespace
            for key, value in combined.items():
                if key not in self._globals and not key.startswith("__"):
                    self._locals[key] = value

        # ── Plot capture ───────────────────────────────────────────────────
        plots: list[str] = []
        plots += _capture_matplotlib_figures(combined)
        plots += _capture_plotly_figures(combined)

        # ── Output file capture ────────────────────────────────────────────
        # Scan outputs/ for files written during this execution.
        # Only new files (not in _known_output_files) are returned.
        new_files: list[dict] = []
        try:
            for fname in os.listdir(self.output_dir):
                if fname in self._known_output_files:
                    continue
                abs_path = os.path.join(self.output_dir, fname)
                if os.path.isfile(abs_path):
                    self._known_output_files.add(fname)
                    ext = os.path.splitext(fname)[1].lstrip(".").lower()
                    new_files.append({
                        "abs_path": abs_path,
                        "filename": fname,
                        "file_type": ext,
                        "size_bytes": os.path.getsize(abs_path),
                    })
        except OSError:
            pass

        # Remove captured plotly figures from _locals to prevent re-capture in
        # subsequent execute() calls (mirrors plt.close() for matplotlib figures).
        try:
            import plotly.basedatatypes as _pbt_cleanup  # type: ignore[import]
            for _k in [k for k, v in self._locals.items() if isinstance(v, _pbt_cleanup.BaseFigure)]:
                del self._locals[_k]
        except ImportError:
            pass

        # ── Restore patched methods so the host process is unaffected ────────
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

        execution_time_ms = (time.perf_counter() - start) * 1000
        is_error = bool(stderr_parts) or timed_out

        return REPLResult(
            stdout=stdout_buf.getvalue(),
            stderr="\n".join(stderr_parts),
            is_error=is_error,
            execution_time_ms=execution_time_ms,
            plots=plots,
            files=new_files,
        )

    def reset(self) -> None:
        """Wipe the session namespace. Call between user sessions."""
        self._locals.clear()
        self._locals["output_dir"] = self.output_dir
        self._globals = {"__builtins__": _SAFE_BUILTINS}
        self._known_output_files.clear()

    def inject_file_paths(self, paths: list) -> None:
        """
        Inject document file paths into the REPL namespace so LLM-generated
        code can load the files directly (e.g. pd.read_csv(file_paths[0])).

        Sets:
            file_paths  — list of absolute path strings
            file_path   — first path string (convenience shorthand)
        """
        self._locals["file_paths"] = list(paths)
        if paths:
            self._locals["file_path"] = paths[0]

    def cleanup(self) -> None:
        """Remove the temp directory created for this REPL instance."""
        import shutil
        if os.path.exists(self.temp_dir):
            shutil.rmtree(self.temp_dir, ignore_errors=True)

    def __enter__(self) -> "LocalREPL":
        return self

    def __exit__(self, *_: Any) -> bool:
        self.cleanup()
        return False
