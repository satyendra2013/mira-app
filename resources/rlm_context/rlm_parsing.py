"""
Parsing utilities for RLM trajectories.
Based on official RLM repository: https://github.com/alexzhang13/rlm
"""

import re
from typing import TYPE_CHECKING

from .rlm_types import RLMIteration

if TYPE_CHECKING:
    from .environments.local_repl import LocalREPL


def find_code_blocks(text: str) -> list[str]:
    """
    Find REPL code blocks in text wrapped in triple backticks.
    
    Returns list of code content strings.
    """
    pattern = r"```repl\s*\n(.*?)\n```"
    results = []
    for match in re.finditer(pattern, text, re.DOTALL):
        code_content = match.group(1).strip()
        results.append(code_content)
    return results


def _extract_balanced_paren_content(text: str, open_paren_pos: int) -> str | None:
    """
    Starting at open_paren_pos (the position of `(`), find the matching closing
    `)` using depth-counting and return the content between them.

    This is more reliable than a greedy regex like ``(.*)\)`` which, under
    re.DOTALL, extends to the LAST `)` in the entire response and can swallow
    all the REPL reasoning text that appears after the FINAL_ANSWER(...) call.
    """
    if open_paren_pos >= len(text) or text[open_paren_pos] != '(':
        return None
    depth = 0
    start = open_paren_pos + 1
    for i in range(open_paren_pos, len(text)):
        c = text[i]
        if c == '(':
            depth += 1
        elif c == ')':
            depth -= 1
            if depth == 0:
                return text[start:i].strip()
    return None  # unmatched parens


_REPL_BLOCK_RE = re.compile(r'```repl\s*\n.*?\n```', re.DOTALL)


def _clean_final_answer(text: str) -> str:
    """
    Remove REPL execution artifacts from a resolved final-answer string.

    The model sometimes stores reasoning notes or sub-LLM responses that
    contain ```repl...``` fences inside a variable and then returns that
    variable via FINAL_VAR().  Stripping those fences prevents REPL code
    from appearing in the user-visible answer bubble.
    """
    cleaned = _REPL_BLOCK_RE.sub('', text).strip()
    # Collapse multiple blank lines left by the removal
    cleaned = re.sub(r'\n{3,}', '\n\n', cleaned).strip()
    return cleaned


def find_final_answer(text: str, environment: "LocalREPL | None" = None) -> str | None:
    """
    Find FINAL(...) or FINAL_VAR(...) statement in response.

    If FINAL_VAR is found and environment is provided, retrieves the variable
    value from the REPL locals.
    Returns None if neither pattern is found.

    Args:
        text: The response text to parse
        environment: Optional environment to execute code for FINAL_VAR retrieval

    Returns:
        The final answer string, or None if no final answer pattern found
    """
    # Strip ```repl...``` blocks from the search text so that FINAL tags used
    # as Python code inside a repl fence don't accidentally trigger early.
    # The actual variable lookup still uses `environment.locals` (populated by
    # execute_code), and the answer cleaning still runs on the raw variable value.
    search_text = _REPL_BLOCK_RE.sub('', text)

    # ── FINAL_VAR ────────────────────────────────────────────────────────────
    # Must be at the start of a line; variable name is a plain Python identifier.
    final_var_pattern = r"^\s*FINAL_VAR\((.*?)\)"
    match = re.search(final_var_pattern, search_text, re.MULTILINE | re.DOTALL)

    if match:
        variable_name = match.group(1).strip().strip('"').strip("'")
        if environment is not None:
            try:
                if variable_name in environment.locals:
                    raw = str(environment.locals[variable_name])
                    # Reject placeholder answers where the value IS the name
                    if raw.strip() == variable_name:
                        return None
                    cleaned = _clean_final_answer(raw)
                    return cleaned if cleaned else None
                else:
                    # Fall back to executing a print statement
                    result = environment.execute_code(f"print({variable_name})")
                    if result.stderr:
                        return None
                    raw = result.stdout.strip()
                    if not raw:
                        return None
                    cleaned = _clean_final_answer(raw)
                    return cleaned if cleaned else None
            except Exception:
                return None
        return None

    # ── FINAL_ANSWER ──────────────────────────────────────────────────────────
    # Use balanced-paren extraction so a greedy .* cannot swallow content that
    # appears AFTER the closing `)` (e.g. the model appended a note with parens).
    fa_match = re.search(r"^\s*FINAL_ANSWER\(", search_text, re.MULTILINE)
    if fa_match:
        open_pos = fa_match.end() - 1  # position of '(' in search_text
        content = _extract_balanced_paren_content(search_text, open_pos)
        if content:
            cleaned = _clean_final_answer(content)
            return cleaned if cleaned else None

    # ── FINAL (legacy) ───────────────────────────────────────────────────────
    # If the content is a plain identifier and the environment has that variable,
    # resolve it (handles the common LM mistake of FINAL(var) vs FINAL_VAR(var)).
    f_match = re.search(r"^\s*FINAL\(", search_text, re.MULTILINE)
    if f_match:
        open_pos = f_match.end() - 1
        content = _extract_balanced_paren_content(search_text, open_pos)
        if content:
            if environment is not None and re.match(r'^[a-zA-Z_][a-zA-Z0-9_]*$', content):
                if content in environment.locals:
                    resolved = str(environment.locals[content])
                    if resolved.strip() != content and resolved.strip():
                        cleaned = _clean_final_answer(resolved)
                        return cleaned if cleaned else None
            cleaned = _clean_final_answer(content)
            return cleaned if cleaned else None

    return None


def format_iteration(
    iteration: RLMIteration,
    max_character_length: int = 20000
) -> list[dict[str, str]]:
    """
    Format an RLM iteration (including all code blocks) to append to message history.
    
    Truncates code execution results that exceed max_character_length.
    
    Args:
        iteration: The iteration to format
        max_character_length: Maximum character length of the result
        
    Returns:
        List of messages to add to the next prompt
    """
    messages = [{"role": "assistant", "content": iteration.response}]
    
    for code_block in iteration.code_blocks:
        code = code_block.code
        result = code_block.result
        
        # Format execution result
        result_str = format_execution_result(result)
        
        if len(result_str) > max_character_length:
            result_str = (
                result_str[:max_character_length]
                + f"... + [{len(result_str) - max_character_length} chars...]"
            )
        
        execution_message = {
            "role": "user",
            "content": f"Code executed:\n```python\n{code}\n```\n\nREPL output:\n{result_str}",
        }
        messages.append(execution_message)
    
    return messages


def format_execution_result(result) -> str:
    """
    Format the execution result as a string for display.
    
    Args:
        result: The REPLResult object to format
    """
    result_parts = []
    
    if result.stdout:
        result_parts.append(f"\n{result.stdout}")
    
    if result.stderr:
        result_parts.append(f"\n{result.stderr}")
    
    # Show some key variables (excluding internal ones)
    important_vars = {}
    for key, value in result.locals.items():
        if not key.startswith("_") and key not in [
            "__builtins__",
            "__name__",
            "__doc__",
        ]:
            # Only show simple types or short representations
            if isinstance(value, (str, int, float, bool, list, dict, tuple)):
                important_vars[key] = ""
    
    if important_vars:
        result_parts.append(f"\n(Defined variables: {', '.join(important_vars.keys())})")
    
    return "".join(result_parts) if result_parts else "(No output)"
