"""
NAE Document Injector
=====================
Reads local files on demand, extracts text content, chunks it, and
selects the most relevant chunk(s) via BM25 keyword scoring.
Documents are NEVER cached or transmitted outside of LLM API calls.
"""
from __future__ import annotations

import csv
import json
import math
import os
import re
from io import StringIO
from typing import List, Optional

from .logger import get_logger
from .nae_types import NAEConfig
from .token_counter import count_tokens

_log = get_logger("document_injector")

SUPPORTED_EXTENSIONS = {".txt", ".md", ".pdf", ".docx", ".csv", ".json", ".py", ".js", ".ts", ".html", ".xlsx", ".xls", ".pptx"}


class DocumentInjector:
    """
    Reads and injects document content into the LLM context.
    Uses BM25 to select the most relevant chunks for large documents.
    """

    def __init__(self, config: NAEConfig) -> None:
        self._config = config

    # ── Public API ────────────────────────────────────────────────────────────

    def inject(
        self,
        file_paths: List[str],
        query: str,
        budget_remaining: int = 40_000,
    ) -> Optional[str]:
        """
        Read all provided files, extract text, select relevant chunks,
        and return a combined document context string — or None if all files fail.
        """
        if not file_paths:
            return None

        blocks: List[str] = []
        total_tokens = 0
        max_doc_tokens = min(budget_remaining // 2, 30_000)

        for path in file_paths:
            if total_tokens >= max_doc_tokens:
                break
            try:
                text = self._read_file(path)
                if not text:
                    continue
                chunks = self._chunk(text)
                relevant = self._select_relevant(chunks, query)
                block = f"[FILE: {os.path.basename(path)}]\n{relevant}\n[/FILE]"
                bt = count_tokens(block)
                if total_tokens + bt <= max_doc_tokens:
                    blocks.append(block)
                    total_tokens += bt
                    _log.debug(f"Injected {bt}tok from {os.path.basename(path)}")
            except Exception as e:
                _log.warn(f"Failed to read {path}: {e}")

        return "\n\n".join(blocks) if blocks else None

    # ── File reading ──────────────────────────────────────────────────────────

    def _read_file(self, path: str) -> str:
        if not os.path.isfile(path):
            raise FileNotFoundError(f"File not found: {path}")

        ext = os.path.splitext(path)[1].lower()
        if ext not in SUPPORTED_EXTENSIONS:
            raise ValueError(f"Unsupported extension: {ext}")

        size = os.path.getsize(path)
        max_bytes = 50 * 1024 * 1024  # 50 MB guard
        if size > max_bytes:
            raise ValueError(f"File too large: {size} bytes")

        if ext == ".pdf":
            return self._read_pdf(path)
        if ext == ".docx":
            return self._read_docx(path)
        if ext == ".csv":
            return self._read_csv(path)
        if ext == ".json":
            return self._read_json(path)
        if ext == ".xlsx":
            return self._read_xlsx(path)
        if ext == ".xls":
            return self._read_xls(path)
        if ext == ".pptx":
            return self._read_pptx(path)
        # Plain text: txt, md, py, js, ts, html
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            return f.read()

    def _read_pdf(self, path: str) -> str:
        # Try pdfplumber first — extracts tables as structured text
        try:
            import pdfplumber  # type: ignore
            pages = []
            with pdfplumber.open(path) as pdf:
                for i, page in enumerate(pdf.pages):
                    text = page.extract_text() or ""
                    for table in page.extract_tables():
                        rows = [" | ".join(str(c) if c is not None else "" for c in row) for row in table]
                        text += "\n" + "\n".join(rows)
                    if text.strip():
                        pages.append(f"[Page {i+1}]\n{text}")
            return "\n\n".join(pages)
        except ImportError:
            pass
        # Fall back to pypdf for plain text extraction
        try:
            from pypdf import PdfReader  # type: ignore
            reader = PdfReader(path)
            pages = []
            for i, page in enumerate(reader.pages):
                text = page.extract_text() or ""
                if text.strip():
                    pages.append(f"[Page {i+1}]\n{text}")
            return "\n\n".join(pages)
        except ImportError:
            return f"[PDF parsing requires pdfplumber or pypdf: {os.path.basename(path)}]"

    def _read_docx(self, path: str) -> str:
        try:
            from docx import Document  # type: ignore
            doc = Document(path)
            return "\n".join(p.text for p in doc.paragraphs if p.text.strip())
        except ImportError:
            return f"[DOCX parsing requires python-docx: {os.path.basename(path)}]"

    def _read_xlsx(self, path: str) -> str:
        try:
            import openpyxl  # type: ignore
            wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
            sheets = []
            for sheet_name in wb.sheetnames:
                ws = wb[sheet_name]
                rows = []
                for row in ws.iter_rows(values_only=True):
                    if any(cell is not None for cell in row):
                        rows.append(",".join("" if c is None else str(c) for c in row))
                if rows:
                    sheets.append(f"[Sheet: {sheet_name}]\n" + "\n".join(rows[:1000]))
            wb.close()
            return "\n\n".join(sheets)
        except ImportError:
            return f"[XLSX parsing requires openpyxl: {os.path.basename(path)}]"

    def _read_xls(self, path: str) -> str:
        try:
            import xlrd  # type: ignore
            wb = xlrd.open_workbook(path)
            sheets = []
            for sheet in wb.sheets():
                rows = []
                for rx in range(min(sheet.nrows, 1000)):
                    row = sheet.row(rx)
                    rows.append(",".join(str(cell.value) for cell in row))
                if rows:
                    sheets.append(f"[Sheet: {sheet.name}]\n" + "\n".join(rows))
            return "\n\n".join(sheets)
        except ImportError:
            return f"[XLS parsing requires xlrd: {os.path.basename(path)}]"

    def _read_pptx(self, path: str) -> str:
        try:
            from pptx import Presentation  # type: ignore
            prs = Presentation(path)
            slides = []
            for i, slide in enumerate(prs.slides):
                texts = []
                for shape in slide.shapes:
                    if shape.has_text_frame:
                        for para in shape.text_frame.paragraphs:
                            line = "".join(run.text for run in para.runs)
                            if line.strip():
                                texts.append(line)
                if texts:
                    slides.append(f"[Slide {i+1}]\n" + "\n".join(texts))
            return "\n\n".join(slides)
        except ImportError:
            return f"[PPTX parsing requires python-pptx: {os.path.basename(path)}]"

    def _read_csv(self, path: str) -> str:
        with open(path, "r", encoding="utf-8", errors="replace", newline="") as f:
            content = f.read(1_000_000)  # cap at 1MB
        reader = csv.reader(StringIO(content))
        rows = list(reader)
        if not rows:
            return ""
        lines = [",".join(row) for row in rows[:500]]  # cap rows
        return "\n".join(lines)

    def _read_json(self, path: str) -> str:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            try:
                data = json.load(f)
                return json.dumps(data, indent=2, ensure_ascii=False)[:100_000]
            except json.JSONDecodeError:
                f.seek(0)
                return f.read(100_000)

    # ── Chunking ──────────────────────────────────────────────────────────────

    def _chunk(self, text: str) -> List[str]:
        """Split text into chunks of approximately config.document_chunk_size tokens."""
        chunk_size = self._config.document_chunk_size
        # Approximate: ~4 chars per token
        char_size = chunk_size * 4

        # Split on double newlines preferentially
        paragraphs = re.split(r"\n\n+", text)
        chunks: List[str] = []
        current = ""

        for para in paragraphs:
            if len(current) + len(para) + 2 > char_size and current:
                chunks.append(current.strip())
                current = para
            else:
                current = f"{current}\n\n{para}" if current else para

        if current.strip():
            chunks.append(current.strip())

        return chunks

    # ── BM25 selection ────────────────────────────────────────────────────────

    def _tokenize(self, text: str) -> List[str]:
        return re.findall(r"[a-zA-Z0-9]+", text.lower())

    def _bm25(
        self, query_tokens: List[str], doc_tokens: List[str], corpus_n: int, avg_dl: float
    ) -> float:
        k1, b = 1.5, 0.75
        freq_map: dict = {}
        for t in doc_tokens:
            freq_map[t] = freq_map.get(t, 0) + 1
        dl = len(doc_tokens)
        score = 0.0
        for qt in set(query_tokens):
            tf = freq_map.get(qt, 0)
            if tf == 0:
                continue
            idf = math.log((corpus_n + 1) / (1 + 1))
            tf_norm = (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * dl / max(avg_dl, 1)))
            score += idf * tf_norm
        return score

    def _select_relevant(self, chunks: List[str], query: str) -> str:
        """Return the top-1 most relevant chunk (or all if few chunks)."""
        if not chunks:
            return ""
        if len(chunks) == 1:
            return chunks[0]

        query_tokens = self._tokenize(query)
        if not query_tokens:
            return chunks[0]  # no query to score against — return first chunk

        tokenized = [self._tokenize(c) for c in chunks]
        avg_dl = sum(len(t) for t in tokenized) / max(len(tokenized), 1)

        scored = [
            (self._bm25(query_tokens, tok, len(chunks), avg_dl), i)
            for i, tok in enumerate(tokenized)
        ]
        scored.sort(key=lambda x: -x[0])

        # Take top chunk(s) until we reach document_chunk_size
        result_parts: List[str] = []
        budget = self._config.document_chunk_size * 4  # in chars
        for _, idx in scored:
            chunk = chunks[idx]
            if sum(len(p) for p in result_parts) + len(chunk) <= budget:
                result_parts.append(chunk)
            else:
                break

        return "\n\n".join(result_parts)


def smart_truncate_tool_result(
    content: str,
    query: str,
    max_chars: int = 32_000,
) -> str:
    """
    Intelligently truncate an oversized tool result by selecting the most
    relevant chunks via BM25, rather than blindly taking the first N chars.

    Strategy:
    - Split into ~2k-char paragraphs
    - Always include first paragraph (often header/context)
    - Always include last paragraph (often conclusion/summary)
    - Fill remaining budget with BM25-highest-scoring chunks from the middle
    - Append a visible truncation notice

    If content fits within max_chars, returned unchanged.
    """
    if len(content) <= max_chars:
        return content

    # Split into paragraph-sized chunks (~2k chars each)
    chunk_size = 2_000
    paragraphs = [p.strip() for p in re.split(r"\n{2,}", content) if p.strip()]
    if not paragraphs:
        return content[:max_chars] + "\n\u2026[truncated]"

    # Build chunks by grouping paragraphs
    chunks: List[str] = []
    current = ""
    for para in paragraphs:
        if len(current) + len(para) + 2 > chunk_size and current:
            chunks.append(current)
            current = para
        else:
            current = f"{current}\n\n{para}" if current else para
    if current:
        chunks.append(current)

    if not chunks:
        return content[:max_chars] + "\n\u2026[truncated]"

    def _tok(text: str) -> List[str]:
        return re.findall(r"[a-zA-Z0-9]+", text.lower())

    # Always keep first and last chunks when possible
    anchors = {0, len(chunks) - 1}
    anchor_text = chunks[0] if len(chunks) == 1 else chunks[0] + "\n\n" + chunks[-1]
    notice_room = 60  # 60 for the notice
    remaining_budget = max_chars - len(anchor_text) - notice_room

    if len(chunks) <= 2 and remaining_budget >= 0:
        selected = anchor_text
    elif remaining_budget <= 0 or len(chunks) <= 2:
        # Anchors (or the single chunk) blow the budget. Pick the single
        # best-scoring paragraph so relevance isn't completely lost.
        q_tokens = _tok(query)
        scored = [
            (sum(1 for qt in q_tokens if qt in _tok(para)), i, para)
            for i, para in enumerate(paragraphs)
        ]
        scored.sort(key=lambda x: (-x[0], x[1]))
        best_para = scored[0][2] if scored and scored[0][0] > 0 else paragraphs[0]
        if len(best_para) + notice_room > max_chars:
            selected = best_para[: max_chars - notice_room]
        else:
            selected = best_para
    else:
        # BM25-score the middle chunks against the query
        middle_chunks = [(i, c) for i, c in enumerate(chunks) if i not in anchors]

        q_tokens = _tok(query)
        if q_tokens:
            tokenized = [_tok(c) for _, c in middle_chunks]
            avg_dl = sum(len(t) for t in tokenized) / max(len(tokenized), 1)
            k1, b_val = 1.5, 0.75

            def _bm25(doc_tok: List[str]) -> float:
                freq: dict = {}
                for t in doc_tok:
                    freq[t] = freq.get(t, 0) + 1
                dl = len(doc_tok)
                score = 0.0
                for qt in set(q_tokens):
                    tf = freq.get(qt, 0)
                    if tf == 0:
                        continue
                    idf = math.log((len(middle_chunks) + 1) / 2.0)
                    tf_norm = (tf * (k1 + 1)) / (tf + k1 * (1 - b_val + b_val * dl / max(avg_dl, 1)))
                    score += idf * tf_norm
                return score

            scored_middle = sorted(
                [((_bm25(tokenized[j]), i), c) for j, (i, c) in enumerate(middle_chunks)],
                key=lambda x: -x[0][0],
            )
        else:
            # No query tokens — take middle chunks in order
            scored_middle = [((0.0, i), c) for i, c in middle_chunks]

        # Fill budget with top-scoring middle chunks
        filler_parts: List[str] = []
        filled = 0
        for _, chunk_text in scored_middle:
            if filled + len(chunk_text) > remaining_budget:
                break
            filler_parts.append(chunk_text)
            filled += len(chunk_text)

        parts = [chunks[0]]
        if filler_parts:
            parts.append("\n\n".join(filler_parts))
        if len(chunks) > 1:
            parts.append(chunks[-1])
        selected = "\n\n".join(parts)

    total_original_chunks = len(chunks)
    selected_chunks = len([p for p in selected.split("\n\n") if p.strip()])
    notice = (
        f"\n\n\u2026[Result truncated: showing {selected_chunks} most relevant "
        f"sections out of ~{total_original_chunks} total. "
        f"Original size: {len(content):,} chars]"
    )
    return selected + notice
