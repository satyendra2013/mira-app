"""
Convention Reader — Phase 10
============================
Discovers project-level conventions from common rule files (CLAUDE.md,
.cursorrules, CONTRIBUTING.md, README, etc.) and distils them into a concise
block suitable for injection into the NAE system prompt.

This is intentionally lightweight: it reads text files and extracts the first
relevant section, avoiding any dependency on an LLM at load time. The distillation
can be enhanced later with an LLM call if needed.
"""
from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Dict, List, Optional

from .logger import get_logger

_log = get_logger("convention_reader")

# Files that may contain project conventions relevant to MIRA's behaviour.
_CONVENTION_FILES = [
    "CLAUDE.md",
    ".cursorrules",
    "CONTRIBUTING.md",
    "README.md",
    "README",
    "CLAUDE.md",  # kept first in priority list below
]

# Only the first N characters of each file to keep prompt bloat low.
_MAX_FILE_CHARS = 4_000

# Section headers that signal instructions relevant to an AI coding assistant.
_RELEVANT_HEADERS = re.compile(
    r"\b(style|format|convention|rule|guideline|instruction|prompt|ai assistant|"
    r"mira|output|chart|report|citation|tone|voice|structure)\b",
    re.IGNORECASE,
)


def _find_convention_files(root_dir: str) -> List[Path]:
    """Return existing convention files under root_dir in priority order."""
    root = Path(root_dir)
    if not root.exists() or not root.is_dir():
        return []

    found: Dict[str, Path] = {}
    for name in _CONVENTION_FILES:
        path = root / name
        if path.exists() and path.is_file():
            found[name.lower()] = path

    # Preserve priority order, deduplicated by lower-case name.
    ordered: List[Path] = []
    seen = set()
    for name in _CONVENTION_FILES:
        key = name.lower()
        if key in found and key not in seen:
            ordered.append(found[key])
            seen.add(key)
    return ordered


def _read_first_section(path: Path, max_chars: int = _MAX_FILE_CHARS) -> str:
    """Read the start of a file up to max_chars, stopping at a natural boundary."""
    try:
        text = path.read_text(encoding="utf-8", errors="ignore")
    except Exception as e:
        _log.warn(f"Could not read convention file {path}: {e}")
        return ""

    snippet = text[:max_chars]
    # If we truncated mid-section, try to end at a blank line or header.
    if len(text) > max_chars:
        for marker in ("\n\n", "\n#", "\n##"):
            idx = snippet.rfind(marker)
            if idx != -1:
                snippet = snippet[:idx]
                break
    return snippet.strip()


def _extract_relevant_lines(text: str, max_lines: int = 40) -> str:
    """Keep lines that mention style/rules/output and the surrounding context."""
    lines = text.splitlines()
    selected: List[str] = []
    for i, line in enumerate(lines):
        if _RELEVANT_HEADERS.search(line):
            start = max(0, i - 1)
            end = min(len(lines), i + 4)
            selected.extend(lines[start:end])
            selected.append("")  # visual separator
        if len(selected) >= max_lines * 2:
            break
    if selected:
        return "\n".join(selected[: max_lines * 2]).strip()
    # Fallback: return the first few lines if no headers matched.
    return "\n".join(lines[:max_lines]).strip()


def read_conventions(root_dir: str) -> str:
    """
    Read convention files under root_dir and return a formatted prompt block.
    Returns an empty string if no conventions are found.
    """
    paths = _find_convention_files(root_dir)
    if not paths:
        return ""

    blocks: List[str] = []
    for path in paths:
        snippet = _read_first_section(path)
        if not snippet:
            continue
        relevant = _extract_relevant_lines(snippet)
        if not relevant:
            continue
        blocks.append(f"--- {path.name} ---\n{relevant}")

    if not blocks:
        return ""

    return "[PROJECT CONVENTIONS]\n" + "\n\n".join(blocks) + "\n[/PROJECT CONVENTIONS]"


def read_conventions_from_paths(paths: List[str]) -> str:
    """Convenience variant that reads from an explicit list of file paths."""
    blocks: List[str] = []
    for raw in paths:
        path = Path(raw)
        if not path.exists() or not path.is_file():
            continue
        snippet = _read_first_section(path)
        if not snippet:
            continue
        relevant = _extract_relevant_lines(snippet)
        if not relevant:
            continue
        blocks.append(f"--- {path.name} ---\n{relevant}")

    if not blocks:
        return ""

    return "[PROJECT CONVENTIONS]\n" + "\n\n".join(blocks) + "\n[/PROJECT CONVENTIONS]"
