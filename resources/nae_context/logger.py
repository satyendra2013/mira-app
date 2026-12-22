"""
NAE Structured Logger
=====================
Writes structured log entries to stderr (never stdout).
stdout is reserved for the JSON-Lines bridge protocol.
"""
from __future__ import annotations

import json
import os
import sys
import time
import traceback
from typing import Any, Optional


class NAELogger:
    """
    Lightweight structured logger that emits to stderr.
    Never writes to stdout — that channel belongs to the bridge protocol.
    """

    LEVEL_DEBUG = 10
    LEVEL_INFO  = 20
    LEVEL_WARN  = 30
    LEVEL_ERROR = 40

    _LEVEL_NAMES = {10: "DEBUG", 20: "INFO", 30: "WARN", 40: "ERROR"}

    def __init__(self, component: str = "nae", level: int = 20) -> None:
        self._component = component
        self._level = level
        self._pid = os.getpid()

    # ── Public helpers ────────────────────────────────────────────────────────

    def debug(self, msg: str, **kw: Any) -> None:
        self._emit(self.LEVEL_DEBUG, msg, **kw)

    def info(self, msg: str, **kw: Any) -> None:
        self._emit(self.LEVEL_INFO, msg, **kw)

    def warn(self, msg: str, **kw: Any) -> None:
        self._emit(self.LEVEL_WARN, msg, **kw)

    def error(self, msg: str, exc: Optional[BaseException] = None, **kw: Any) -> None:
        extra = {}
        if exc:
            extra["exc"] = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
        self._emit(self.LEVEL_ERROR, msg, **{**kw, **extra})

    # ── Internal ──────────────────────────────────────────────────────────────

    def _emit(self, level: int, msg: str, **kw: Any) -> None:
        if level < self._level:
            return
        entry = {
            "ts": round(time.time(), 3),
            "level": self._LEVEL_NAMES.get(level, str(level)),
            "component": self._component,
            "pid": self._pid,
            "msg": msg,
            **kw,
        }
        try:
            line = json.dumps(entry, ensure_ascii=False, default=str)
        except Exception:
            line = f'{{"level":"ERROR","component":"{self._component}","msg":"Logger serialisation error"}}'
        try:
            sys.stderr.write(f"[nae] {line}\n")
            sys.stderr.flush()
        except Exception:
            pass


# Module-level default logger
_default_logger = NAELogger("nae", level=int(os.environ.get("NAE_LOG_LEVEL", "20")))


def get_logger(component: str = "nae") -> NAELogger:
    return NAELogger(component, level=int(os.environ.get("NAE_LOG_LEVEL", "20")))
