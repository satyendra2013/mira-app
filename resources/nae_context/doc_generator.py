"""
NAE Document Generator
======================
Generates PDF, XLSX, DOCX, and PPTX files from structured specs.
Also provides PPTX → SVG slide rendering for in-app preview.

All functions:
  - Accept a DocSpec dict and a session output directory path.
  - Write the generated file to <output_dir>/<filename>.
  - Return { "abs_path": str, "size_bytes": int } on success.
  - Return { "error": str } on failure — never raise.

PPTX SVG renderer:
  - pptx_to_svgs(abs_path) → List[str] of base64-encoded SVG strings, one per slide.
  - Uses python-pptx shape traversal — zero extra dependencies.

Security: output directory is always resolved under the session-scoped path
passed by the caller (main process). This function never constructs its own path.
"""
from __future__ import annotations

import base64
import io
import os
import re
import traceback
from typing import Any, Dict, List, Optional


# ─── Output directory helper ──────────────────────────────────────────────────

def _ensure_dir(path: str) -> None:
    os.makedirs(path, exist_ok=True)


def _abs_path(output_dir: str, filename: str) -> str:
    """Resolve filename inside output_dir. Raises ValueError on path traversal."""
    safe = os.path.normpath(os.path.join(output_dir, os.path.basename(filename)))
    if not safe.startswith(os.path.normpath(output_dir)):
        raise ValueError(f"Path traversal detected: {filename!r}")
    return safe


# ─── Markdown helpers ─────────────────────────────────────────────────────────

_MD_BOLD_RE   = re.compile(r'\*\*([^*]+)\*\*')
_MD_ITALIC_RE = re.compile(r'\*([^*]+)\*')
_BULLET_RE    = re.compile(r'^[•\-\*]\s+')


def _md_to_rl(text: str) -> str:
    """Convert **bold** / *italic* markdown to ReportLab Paragraph XML tags.
    Raw text segments are XML-escaped so angle brackets never break rendering."""
    import xml.sax.saxutils as sx
    parts = re.split(r'(\*\*[^*]+\*\*|\*[^*]+\*)', text)
    out: List[str] = []
    for part in parts:
        if part.startswith('**') and part.endswith('**'):
            out.append(f'<b>{sx.escape(part[2:-2])}</b>')
        elif part.startswith('*') and part.endswith('*'):
            out.append(f'<i>{sx.escape(part[1:-1])}</i>')
        else:
            out.append(sx.escape(part))
    return ''.join(out)


def _strip_md(text: str) -> str:
    """Strip **bold** and *italic* markdown markers, returning plain text."""
    text = _MD_BOLD_RE.sub(r'\1', text)
    text = _MD_ITALIC_RE.sub(r'\1', text)
    return text


def _add_md_runs_docx(para: Any, text: str, font_size_pt: float = 11) -> None:
    """Add python-docx runs to *para* translating **bold** / *italic* markdown."""
    from docx.shared import Pt
    parts = re.split(r'(\*\*[^*]+\*\*|\*[^*]+\*)', text)
    for part in parts:
        if not part:
            continue
        if part.startswith('**') and part.endswith('**'):
            run = para.add_run(part[2:-2])
            run.bold = True
        elif part.startswith('*') and part.endswith('*'):
            run = para.add_run(part[1:-1])
            run.italic = True
        else:
            run = para.add_run(part)
        run.font.size = Pt(font_size_pt)
        run.font.name = 'Calibri'


def _render_md_body_pdf(body: str, story: List[Any],
                        body_style: Any, bullet_style: Any) -> None:
    """Split a markdown body string into ReportLab Paragraph flowables.
    Handles **bold**, *italic*, bullet lines (•/-/*) and paragraph breaks."""
    from reportlab.platypus import Paragraph as RLPara, Spacer
    from reportlab.lib.units import cm
    for block in body.split('\n\n'):
        block = block.strip()
        if not block:
            continue
        lines = [l.strip() for l in block.split('\n') if l.strip()]
        if any(_BULLET_RE.match(l) for l in lines):
            for line in lines:
                clean = _BULLET_RE.sub('', line)
                story.append(RLPara('\u2022\u00a0' + _md_to_rl(clean), bullet_style))
        else:
            joined = ' '.join(lines)
            story.append(RLPara(_md_to_rl(joined), body_style))
    story.append(Spacer(1, 0.2 * cm))


def _render_md_body_docx(body: str, doc: Any, font_size_pt: float = 11) -> None:
    """Split a markdown body string into python-docx paragraphs.
    Handles **bold**, *italic*, bullet lines (•/-/*) and paragraph breaks."""
    for block in body.split('\n\n'):
        block = block.strip()
        if not block:
            continue
        lines = [l.strip() for l in block.split('\n') if l.strip()]
        if any(_BULLET_RE.match(l) for l in lines):
            for line in lines:
                clean = _BULLET_RE.sub('', line)
                p = doc.add_paragraph()
                _add_md_runs_docx(p, '\u2022\u00a0' + clean, font_size_pt)
        else:
            joined = ' '.join(lines)
            p = doc.add_paragraph()
            _add_md_runs_docx(p, joined, font_size_pt)


# ─── PDF Generation (reportlab) ───────────────────────────────────────────────

def generate_pdf(spec: Dict[str, Any], output_dir: str) -> Dict[str, Any]:
    """
    Generate a PDF file.

    spec keys:
      filename (str)         — output filename, e.g. "report.pdf"
      title    (str)         — document title
      sections (list[dict])  — each: { heading: str, body: str }
      table    (dict|None)   — optional: { headers: list[str], rows: list[list] }
      author   (str|None)
      subtitle (str|None)
    """
    try:
        from reportlab.lib import colors
        from reportlab.lib.pagesizes import A4
        from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
        from reportlab.lib.units import cm
        from reportlab.platypus import (
            SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, HRFlowable
        )

        _ensure_dir(output_dir)
        filename = spec.get("filename", "document.pdf")
        abs_path = _abs_path(output_dir, filename)

        styles = getSampleStyleSheet()

        # Custom styles
        title_style = ParagraphStyle(
            "CustomTitle",
            parent=styles["Title"],
            fontSize=24,
            spaceAfter=6,
            textColor=colors.HexColor("#1a1a2e"),
            fontName="Helvetica-Bold",
        )
        subtitle_style = ParagraphStyle(
            "CustomSubtitle",
            parent=styles["Normal"],
            fontSize=13,
            spaceAfter=4,
            textColor=colors.HexColor("#555555"),
            fontName="Helvetica",
        )
        author_style = ParagraphStyle(
            "CustomAuthor",
            parent=styles["Normal"],
            fontSize=10,
            spaceAfter=20,
            textColor=colors.HexColor("#888888"),
            fontName="Helvetica-Oblique",
        )
        heading_style = ParagraphStyle(
            "CustomHeading",
            parent=styles["Heading2"],
            fontSize=14,
            spaceBefore=16,
            spaceAfter=6,
            textColor=colors.HexColor("#1a1a2e"),
            fontName="Helvetica-Bold",
        )
        body_style = ParagraphStyle(
            "CustomBody",
            parent=styles["Normal"],
            fontSize=11,
            leading=16,
            spaceAfter=8,
            textColor=colors.HexColor("#333333"),
            fontName="Helvetica",
        )
        bullet_style = ParagraphStyle(
            "CustomBullet",
            parent=body_style,
            leftIndent=16,
            spaceAfter=4,
        )
        # Table cell styles — Paragraph objects enable word-wrap inside cells
        tbl_hdr_style = ParagraphStyle(
            "TblHeader",
            parent=styles["Normal"],
            fontSize=10,
            leading=13,
            fontName="Helvetica-Bold",
            textColor=colors.white,
            wordWrap="LTR",
        )
        tbl_cell_style = ParagraphStyle(
            "TblCell",
            parent=styles["Normal"],
            fontSize=9,
            leading=12,
            fontName="Helvetica",
            textColor=colors.HexColor("#333333"),
            wordWrap="LTR",
        )

        doc = SimpleDocTemplate(
            abs_path,
            pagesize=A4,
            rightMargin=2.5 * cm,
            leftMargin=2.5 * cm,
            topMargin=2.5 * cm,
            bottomMargin=2.5 * cm,
            title=spec.get("title", filename),
            author=spec.get("author", "MIRA"),
        )

        story: List[Any] = []

        # Title block
        story.append(Paragraph(spec.get("title", filename), title_style))
        if spec.get("subtitle"):
            story.append(Paragraph(spec["subtitle"], subtitle_style))
        if spec.get("author"):
            story.append(Paragraph(f"Author: {spec['author']}", author_style))
        story.append(HRFlowable(width="100%", thickness=1, color=colors.HexColor("#dddddd")))
        story.append(Spacer(1, 0.4 * cm))

        # Sections
        for section in spec.get("sections", []):
            # Accept heading / title  and  body / content / text
            sec_heading = section.get("heading") or section.get("title", "")
            sec_body    = (section.get("body") or section.get("content")
                           or section.get("text", ""))
            if sec_heading:
                story.append(Paragraph(sec_heading, heading_style))
            if sec_body:
                _render_md_body_pdf(sec_body, story, body_style, bullet_style)
            # Per-section table (AI often nests tables inside sections)
            sec_table = section.get("table")
            if sec_table:
                sec_headers = sec_table.get("headers", [])
                sec_rows = sec_table.get("rows", [])
                if sec_headers and sec_rows:
                    story.append(Spacer(1, 0.3 * cm))
                    data = [
                        [Paragraph(str(h), tbl_hdr_style) for h in sec_headers]
                    ] + [
                        [Paragraph(str(c), tbl_cell_style) for c in row]
                        for row in sec_rows
                    ]
                    col_count = len(sec_headers)
                    col_width = (A4[0] - 5 * cm) / col_count
                    tbl = Table(data, colWidths=[col_width] * col_count,
                                repeatRows=1, splitByRow=1)
                    tbl.setStyle(TableStyle([
                        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1a1a2e")),
                        ("ALIGN",      (0, 0), (-1, -1), "LEFT"),
                        ("VALIGN",     (0, 0), (-1, -1), "TOP"),
                        ("ROWBACKGROUNDS", (0, 1), (-1, -1),
                         [colors.HexColor("#f9f9f9"), colors.white]),
                        ("GRID",       (0, 0), (-1, -1), 0.5, colors.HexColor("#cccccc")),
                        ("TOPPADDING",    (0, 0), (-1, -1), 5),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                        ("LEFTPADDING",   (0, 0), (-1, -1), 6),
                        ("RIGHTPADDING",  (0, 0), (-1, -1), 6),
                    ]))
                    story.append(tbl)
            story.append(Spacer(1, 0.2 * cm))

        # Optional table
        table_spec = spec.get("table")
        if table_spec:
            headers = table_spec.get("headers", [])
            rows = table_spec.get("rows", [])
            if headers and rows:
                story.append(Spacer(1, 0.4 * cm))
                data = [
                    [Paragraph(str(h), tbl_hdr_style) for h in headers]
                ] + [
                    [Paragraph(str(c), tbl_cell_style) for c in row]
                    for row in rows
                ]
                col_count = len(headers)
                col_width = (A4[0] - 5 * cm) / col_count
                tbl = Table(data, colWidths=[col_width] * col_count,
                            repeatRows=1, splitByRow=1)
                tbl.setStyle(TableStyle([
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1a1a2e")),
                    ("ALIGN",      (0, 0), (-1, -1), "LEFT"),
                    ("VALIGN",     (0, 0), (-1, -1), "TOP"),
                    ("ROWBACKGROUNDS", (0, 1), (-1, -1),
                     [colors.HexColor("#f9f9f9"), colors.white]),
                    ("GRID",       (0, 0), (-1, -1), 0.5, colors.HexColor("#cccccc")),
                    ("TOPPADDING",    (0, 0), (-1, -1), 5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                    ("LEFTPADDING",   (0, 0), (-1, -1), 6),
                    ("RIGHTPADDING",  (0, 0), (-1, -1), 6),
                ]))
                story.append(tbl)

        # ── MIRA footer on every page ─────────────────────────────────────
        import datetime
        def _draw_footer(canvas, doc):
            canvas.saveState()
            canvas.setFont("Helvetica-Oblique", 7)
            canvas.setFillColor(colors.HexColor("#aaaaaa"))
            footer_text = f"Generated by MIRA  ·  {datetime.datetime.now().strftime('%d %b %Y  %H:%M')}"
            canvas.drawCentredString(A4[0] / 2, 1.2 * cm, footer_text)
            canvas.restoreState()

        doc.build(story, onFirstPage=_draw_footer, onLaterPages=_draw_footer)
        size_bytes = os.path.getsize(abs_path)
        return {"abs_path": abs_path, "size_bytes": size_bytes}

    except Exception as exc:
        return {"error": f"PDF generation failed: {exc}\n{traceback.format_exc()}"}


# ─── XLSX Generation (openpyxl) ───────────────────────────────────────────────

def generate_xlsx(spec: Dict[str, Any], output_dir: str) -> Dict[str, Any]:
    """
    Generate an XLSX file.

    spec keys:
      filename (str)          — output filename, e.g. "data.xlsx"
      sheets   (list[dict])   — each: { name: str, headers: list[str], rows: list[list],
                                         title: str|None, summary: str|None }
    """
    try:
        from openpyxl import Workbook
        from openpyxl.styles import (
            Font, PatternFill, Alignment, Border, Side
        )
        from openpyxl.utils import get_column_letter

        _ensure_dir(output_dir)
        filename = spec.get("filename", "document.xlsx")
        abs_path = _abs_path(output_dir, filename)

        wb = Workbook()
        wb.remove(wb.active)  # remove default empty sheet

        header_fill   = PatternFill("solid", fgColor="1A1A2E")
        alt_fill      = PatternFill("solid", fgColor="F2F2F2")
        header_font   = Font(bold=True, color="FFFFFF", size=11, name="Calibri")
        body_font     = Font(size=10, name="Calibri")
        title_font    = Font(bold=True, size=14, name="Calibri", color="1A1A2E")
        center_align  = Alignment(horizontal="center", vertical="center", wrap_text=True)
        left_align    = Alignment(horizontal="left", vertical="center", wrap_text=True)
        thin_border   = Border(
            left=Side(style="thin", color="CCCCCC"),
            right=Side(style="thin", color="CCCCCC"),
            top=Side(style="thin", color="CCCCCC"),
            bottom=Side(style="thin", color="CCCCCC"),
        )

        for sheet_spec in spec.get("sheets", []):
            sheet_name = sheet_spec.get("name", "Sheet")[:31]  # Excel limit
            ws = wb.create_sheet(title=sheet_name)
            ws.sheet_view.showGridLines = False

            row_offset = 1

            # Optional title row
            if sheet_spec.get("title"):
                ws.merge_cells(start_row=1, start_column=1,
                               end_row=1, end_column=max(len(sheet_spec.get("headers", [])), 1))
                cell = ws.cell(row=1, column=1, value=sheet_spec["title"])
                cell.font = title_font
                cell.alignment = center_align
                ws.row_dimensions[1].height = 28
                row_offset = 2

            # Optional summary row
            if sheet_spec.get("summary"):
                ws.cell(row=row_offset, column=1, value=sheet_spec["summary"]).font = body_font
                row_offset += 1

            headers = sheet_spec.get("headers", [])
            rows    = sheet_spec.get("rows", [])

            # Header row
            for col_idx, header in enumerate(headers, start=1):
                cell = ws.cell(row=row_offset, column=col_idx, value=header)
                cell.font = header_font
                cell.fill = header_fill
                cell.alignment = center_align
                cell.border = thin_border
            ws.row_dimensions[row_offset].height = 20
            row_offset += 1

            # Data rows
            for r_idx, row in enumerate(rows):
                fill = alt_fill if r_idx % 2 == 0 else PatternFill()
                for c_idx, value in enumerate(row, start=1):
                    # ── Numeric coercion ──────────────────────────────────────
                    # The LLM often encodes numbers as formatted strings, e.g.
                    # "72.5%" or "1,234". Native Excel chart engines cannot plot
                    # string cells; we must store actual numeric values so that
                    # both the chart data references and Excel formulas work.
                    # Order: exact type → percentage string → plain numeric string
                    # → leave as-is (text/date/etc. stays unchanged).
                    coerced = value
                    if not isinstance(value, (int, float)) and value is not None:
                        s = str(value).strip()
                        if s.endswith('%'):
                            try:
                                coerced = float(s[:-1]) / 100.0
                            except ValueError:
                                pass
                        else:
                            # Remove thousands separators before parsing
                            cleaned = s.replace(',', '')
                            try:
                                coerced = int(cleaned) if '.' not in cleaned else float(cleaned)
                            except ValueError:
                                pass  # keep original string (text, dates, labels)
                    cell = ws.cell(row=row_offset, column=c_idx, value=coerced)
                    # Apply percentage format so "72.5%" stays readable in Excel
                    if isinstance(coerced, float) and isinstance(value, str) and str(value).strip().endswith('%'):
                        cell.number_format = '0.0%'
                    cell.font = body_font
                    cell.fill = fill
                    cell.alignment = left_align
                    cell.border = thin_border
                ws.row_dimensions[row_offset].height = 18
                row_offset += 1

            # Auto-size columns (approximate)
            for col_idx, header in enumerate(headers, start=1):
                col_letter = get_column_letter(col_idx)
                max_len = len(str(header))
                for row in rows:
                    if col_idx - 1 < len(row):
                        max_len = max(max_len, len(str(row[col_idx - 1])))
                ws.column_dimensions[col_letter].width = min(max_len + 4, 40)

            # Freeze header row
            ws.freeze_panes = ws.cell(row=row_offset - len(rows), column=1)

            # ── Embed native openpyxl charts (visible in Excel) ──────────────
            # Mirrors the chart spec used by _write_xlsx_preview_html so the
            # same spec drives both the in-app preview PNG and the real chart.
            charts_spec = sheet_spec.get("charts", [])
            if charts_spec and headers and rows:
                try:
                    from openpyxl.chart import (
                        BarChart, LineChart, PieChart, ScatterChart,
                        AreaChart, DoughnutChart, RadarChart,
                        Reference,
                    )
                    from openpyxl.chart.legend import Legend as _Legend

                    col_map = {h: i + 1 for i, h in enumerate(headers)}  # 1-based
                    # Data starts at header_row+1; header_row = row_offset - len(rows) - 1
                    header_data_row = row_offset - len(rows) - 1
                    first_data_row  = header_data_row + 1
                    last_data_row   = row_offset - 1

                    chart_top_row = last_data_row + 3  # place charts below table

                    # ── Helpers (openpyxl quirk fixes) ────────────────────────
                    # set_categories() always emits numRef, which Excel treats as
                    # sequential integers when the cells contain text.  We must
                    # explicitly emit strRef for text-valued category columns.
                    from openpyxl.chart.data_source import AxDataSource, StrRef, NumRef

                    def _x_col_is_text(col_idx: int) -> bool:
                        """Return True if the x column contains any non-numeric cell."""
                        for ri in range(first_data_row, last_data_row + 1):
                            v = ws.cell(row=ri, column=col_idx).value
                            if v is not None and not isinstance(v, (int, float)):
                                return True
                        return False

                    def _set_str_categories(chart_obj, col_idx: int) -> None:
                        """Override series.cat with strRef so text labels show correctly in Excel."""
                        formula = (
                            f"'{ws.title}'!${get_column_letter(col_idx)}"
                            f"${first_data_row}:${get_column_letter(col_idx)}${last_data_row}"
                        )
                        cat_src = AxDataSource(strRef=StrRef(f=formula))
                        for _s in chart_obj.series:
                            _s.cat = cat_src

                    def _add_scatter_series(chart_obj, x_col_idx: int, y_col_idx: int,
                                           include_header: bool = True) -> None:
                        """
                        Add one XY series to a ScatterChart using the POSITIONAL form of
                        Series(y_ref, x_ref) — the only API that correctly populates xVal
                        and yVal in openpyxl 3.x.  Do NOT use add_data + set_categories
                        for scatter (xVal stays None, dots never appear in Excel).
                        """
                        from openpyxl.chart import Series as _S
                        y_min_row = header_data_row if include_header else first_data_row
                        y_ref = Reference(ws, min_col=y_col_idx, max_col=y_col_idx,
                                          min_row=y_min_row, max_row=last_data_row)
                        x_ref = Reference(ws, min_col=x_col_idx, max_col=x_col_idx,
                                          min_row=first_data_row, max_row=last_data_row)
                        # Positional: Series(yValues, xValues, title_from_data)
                        # keyword 'xvalues=' is NOT supported in this openpyxl version.
                        s = _S(y_ref, x_ref, title_from_data=include_header)
                        chart_obj.series.append(s)

                    for ci, cs in enumerate(charts_spec):
                        ctype      = cs.get("type", "bar")
                        ctitle     = cs.get("title", "")
                        x_label    = cs.get("x_label", headers[0] if headers else "")
                        y_labels   = cs.get("y_labels", headers[1:2] if len(headers) > 1 else [])
                        xaxis_lbl  = cs.get("x_axis_label", x_label)
                        yaxis_lbl  = cs.get("y_axis_label", "")
                        # Optional style overrides
                        stacked    = cs.get("stacked", False)
                        horizontal = cs.get("horizontal", False)  # bar = horizontal bar

                        x_col = col_map.get(x_label, 1)

                        # ── Build chart object by type ────────────────────────
                        if ctype in ("bar", "column"):
                            chart = BarChart()
                            chart.type = "bar" if horizontal else "col"
                            chart.grouping = "stacked" if stacked else "clustered"
                        elif ctype == "bar_stacked":
                            chart = BarChart()
                            chart.type = "col"
                            chart.grouping = "stacked"
                        elif ctype == "bar_100":
                            chart = BarChart()
                            chart.type = "col"
                            chart.grouping = "percentStacked"
                        elif ctype == "line":
                            chart = LineChart()
                            chart.grouping = "stacked" if stacked else "standard"
                        elif ctype == "line_stacked":
                            chart = LineChart()
                            chart.grouping = "stacked"
                        elif ctype == "area":
                            chart = AreaChart()
                            chart.grouping = "stacked" if stacked else "standard"
                        elif ctype == "area_stacked":
                            chart = AreaChart()
                            chart.grouping = "stacked"
                        elif ctype == "pie":
                            chart = PieChart()
                        elif ctype == "doughnut":
                            chart = DoughnutChart()
                        elif ctype == "scatter":
                            chart = ScatterChart()
                            chart.style = 10
                        elif ctype in ("radar", "radar_filled"):
                            chart = RadarChart()
                            chart.type = "filled" if ctype == "radar_filled" else "standard"
                        else:
                            chart = BarChart()
                            chart.type = "col"
                            chart.grouping = "clustered"

                        chart.title  = ctitle
                        chart.style  = 10
                        chart.width  = 18
                        chart.height = 12

                        # ── Axes: ensure visible + set titles only when non-empty ──
                        if hasattr(chart, 'x_axis'):
                            chart.x_axis.delete = False
                            chart.x_axis.tickLblPos = "nextTo"
                            if xaxis_lbl:
                                chart.x_axis.title = xaxis_lbl
                        if hasattr(chart, 'y_axis'):
                            chart.y_axis.delete = False
                            chart.y_axis.tickLblPos = "nextTo"
                            if yaxis_lbl:
                                chart.y_axis.title = yaxis_lbl

                        # ── Legend: always show at bottom so series names are readable ──
                        _lgnd = _Legend()
                        _lgnd.position = "b"
                        _lgnd.overlay = False
                        chart.legend = _lgnd

                        is_scatter    = isinstance(chart, ScatterChart)
                        is_pie_family = isinstance(chart, (PieChart, DoughnutChart))

                        if is_scatter:
                            # ── Scatter: must use Series(y, x) positional form ──
                            # add_data + set_categories leaves xVal=None → blank chart.
                            for y_lbl in y_labels:
                                y_col = col_map.get(y_lbl)
                                if not y_col:
                                    continue
                                _add_scatter_series(chart, x_col, y_col)

                        elif is_pie_family:
                            cats = Reference(ws, min_col=x_col, max_col=x_col,
                                             min_row=first_data_row, max_row=last_data_row)
                            for y_lbl in y_labels:
                                y_col = col_map.get(y_lbl)
                                if not y_col:
                                    continue
                                data_ref = Reference(ws, min_col=y_col, max_col=y_col,
                                                     min_row=header_data_row,
                                                     max_row=last_data_row)
                                chart.add_data(data_ref, titles_from_data=True)
                                if _x_col_is_text(x_col):
                                    _set_str_categories(chart, x_col)
                                else:
                                    chart.set_categories(cats)
                                break  # pie: first y series only

                        else:
                            # ── Bar / Line / Area / Radar ─────────────────────
                            # Use add_data for each y series, then set categories.
                            # IMPORTANT: if the x column is text, override the numRef
                            # that set_categories emits with strRef — otherwise Excel
                            # silently replaces labels with row-index numbers (1, 2, 3).
                            cats = Reference(ws, min_col=x_col, max_col=x_col,
                                             min_row=first_data_row, max_row=last_data_row)
                            for y_lbl in y_labels:
                                y_col = col_map.get(y_lbl)
                                if not y_col:
                                    continue
                                data_ref = Reference(ws, min_col=y_col, max_col=y_col,
                                                     min_row=header_data_row,
                                                     max_row=last_data_row)
                                chart.add_data(data_ref, titles_from_data=True)

                            if _x_col_is_text(x_col):
                                _set_str_categories(chart, x_col)
                            else:
                                chart.set_categories(cats)

                        # Anchor chart below data
                        anchor_col = get_column_letter(1)
                        anchor_row = chart_top_row + ci * 22
                        ws.add_chart(chart, f"{anchor_col}{anchor_row}")

                except Exception:
                    pass  # chart failure must never break file generation

        # ── MIRA footer row (on the last sheet only, guarded against empty sheets) ──
        import datetime
        if wb.sheetnames:
            ws_last = wb[wb.sheetnames[-1]]
            footer_row = ws_last.max_row + 2
            footer_cell = ws_last.cell(
                row=footer_row, column=1,
                value=f"Generated by MIRA  ·  {datetime.datetime.now().strftime('%d %b %Y  %H:%M')}"
            )
            footer_cell.font = Font(italic=True, size=8, color="AAAAAA")

        wb.save(abs_path)
        size_bytes = os.path.getsize(abs_path)

        # ── Write companion preview HTML ───────────────────────────────────
        # Generated at write-time so we know the schema exactly — produces
        # a styled, fully-fidelity HTML table (dark theme matching the app)
        # plus matplotlib chart PNGs embedded as base64 when charts are
        # declared in the spec.
        try:
            _write_xlsx_preview_html(spec, abs_path, output_dir)
        except Exception:
            pass  # preview failure must never fail the file generation

        return {"abs_path": abs_path, "size_bytes": size_bytes}

    except Exception as exc:
        return {"error": f"XLSX generation failed: {exc}\n{traceback.format_exc()}"}


def _write_xlsx_preview_html(spec: Dict[str, Any], xlsx_abs_path: str, output_dir: str) -> None:
    """
    Write <filename>.preview.html alongside the XLSX file.

    Each sheet becomes an HTML section with:
      - A styled table that adapts to light and dark mode:
          * Default (light): light background, dark text.
          * html.dark class applied by XlsxViewer → dark theme.
          * @media (prefers-color-scheme: dark) as OS-level fallback.
      - Matplotlib charts embedded as two base64 PNG <img> elements each
        (one light-background, one dark-background).  CSS shows/hides the
        correct version for the current theme.  Falls back gracefully if
        matplotlib is absent.

    The chart spec format (optional per sheet):
      charts: [
        {
          type: "bar" | "line" | "pie" | "scatter",
          title: str,
          x_label: str,       # column header to use as X / category axis
          y_labels: [str],    # column headers to use as Y series
          x_axis_label: str | None,
          y_axis_label: str | None,
        }
      ]
    """
    html_path = xlsx_abs_path.replace(".xlsx", ".preview.html")
    sheets_html: List[str] = []

    CSS = """
    <style>
      /* ── Light mode defaults ──────────────────────────────────────── */
      body { margin: 0; background: #f8f8fc; color: #1a1a2e;
             font-family: Calibri, Arial, sans-serif; font-size: 13px; }
      .sheet-title { font-size: 18px; font-weight: bold; color: #1a1a2e;
                     padding: 16px 16px 8px; border-bottom: 1px solid #dde0e8; }
      .sheet-summary { font-size: 12px; color: #555; padding: 6px 16px 10px; }
      table { border-collapse: collapse; width: 100%; margin: 0; }
      th { background: #1a1a2e; color: #ffffff; font-weight: bold;
           padding: 6px 10px; border: 1px solid #c8ccd6; white-space: nowrap; }
      td { padding: 5px 10px; border: 1px solid #dde0e8; white-space: nowrap;
           color: #2a2a3a; }
      tr:nth-child(even) td { background: #f0f0f8; }
      tr:nth-child(odd)  td { background: #ffffff; }
      .table-wrap { overflow-x: auto; padding: 0 16px 16px; }
      .chart-wrap { padding: 8px 16px; }
      .chart-wrap img { max-width: 100%; border-radius: 8px;
                        border: 1px solid #dde0e8; }
      .chart-title { font-size: 13px; color: #555; margin-bottom: 6px; }
      /* theme-aware chart image visibility */
      .chart-img-dark  { display: none; }
      .chart-img-light { display: block; }

      /* ── Dark mode — class-driven (injected by XlsxViewer) ─────────── */
      html.dark body { background: #0d1117; color: #e6edf3; }
      html.dark .sheet-title { color: #58a6ff; border-bottom-color: #30363d; }
      html.dark .sheet-summary { color: #8b949e; }
      html.dark th {
        background: #161b22; color: #58a6ff;
        border-color: #30363d; border-bottom: 2px solid #1f6feb;
      }
      html.dark td { border-color: #30363d; color: #e6edf3; }
      html.dark tr:nth-child(even) td { background: #161b22; }
      html.dark tr:nth-child(odd)  td { background: #0d1117; }
      html.dark tr:hover td { background: #21262d; }
      html.dark .chart-wrap img { border-color: #30363d; }
      html.dark .chart-img-dark  { display: block; }
      html.dark .chart-img-light { display: none; }

      /* ── OS-level dark fallback (when XlsxViewer injects no class) ── */
      @media (prefers-color-scheme: dark) {
        html:not(.light) body { background: #0d1117; color: #e6edf3; }
        html:not(.light) .sheet-title { color: #58a6ff; border-bottom-color: #30363d; }
        html:not(.light) .sheet-summary { color: #8b949e; }
        html:not(.light) th {
          background: #161b22; color: #58a6ff;
          border-color: #30363d; border-bottom: 2px solid #1f6feb;
        }
        html:not(.light) td { border-color: #30363d; color: #e6edf3; }
        html:not(.light) tr:nth-child(even) td { background: #161b22; }
        html:not(.light) tr:nth-child(odd)  td { background: #0d1117; }
        html:not(.light) tr:hover td { background: #21262d; }
        html:not(.light) .chart-wrap img { border-color: #30363d; }
        html:not(.light) .chart-img-dark  { display: block; }
        html:not(.light) .chart-img-light { display: none; }
      }
    </style>
    """

    for sheet_spec in spec.get("sheets", []):
        name    = sheet_spec.get("name", "Sheet")
        title   = sheet_spec.get("title", "")
        summary = sheet_spec.get("summary", "")
        headers = sheet_spec.get("headers", [])
        rows    = sheet_spec.get("rows", [])
        charts  = sheet_spec.get("charts", [])

        # ── Table HTML ────────────────────────────────────────────────────
        thead = "<tr>" + "".join(f"<th>{h}</th>" for h in headers) + "</tr>"
        tbody_rows = []
        for row in rows:
            cells = "".join(
                f"<td>{'' if (i >= len(row) or row[i] is None) else row[i]}</td>"
                for i in range(len(headers))
            )
            tbody_rows.append(f"<tr>{cells}</tr>")

        table_html = (
            f'<table><thead>{thead}</thead>'
            f'<tbody>{"".join(tbody_rows)}</tbody></table>'
        )

        # ── Chart images ──────────────────────────────────────────────────
        chart_html_parts: List[str] = []
        if charts:
            try:
                import matplotlib
                matplotlib.use("Agg")  # headless — no GUI
                import matplotlib.pyplot as plt
                import io, base64

                # Build a column→index map for quick lookup
                col_map = {h: i for i, h in enumerate(headers)}

                # Shared render palette (readable on both dark + light)
                PALETTE = ["#3a7abf", "#2e9e4e", "#d97a1a", "#c23b3b",
                           "#7b4fba", "#1a9090", "#a08a1a", "#707070"]

                def _draw_chart(chart_spec, dark: bool) -> Optional[str]:
                    """Return base64 PNG for one chart in dark or light mode."""
                    chart_type   = chart_spec.get("type", "bar")
                    chart_title  = chart_spec.get("title", "")
                    x_label      = chart_spec.get("x_label", headers[0] if headers else "")
                    y_labels     = chart_spec.get("y_labels", headers[1:] if len(headers) > 1 else [])
                    x_axis_label = chart_spec.get("x_axis_label", x_label)
                    y_axis_label = chart_spec.get("y_axis_label", "")

                    x_col = col_map.get(x_label, 0)
                    x_vals = [row[x_col] if x_col < len(row) else "" for row in rows]

                    if dark:
                        bg, ax_bg = "#0d1117", "#161b22"
                        tick_c, label_c, title_c = "#8b949e", "#8b949e", "#58a6ff"
                        spine_c = "#30363d"
                        leg_kw = {"facecolor": "#161b22", "labelcolor": "#e6edf3"}
                        pie_text = {"color": "#e6edf3"}
                    else:
                        bg, ax_bg = "#ffffff", "#f8f8fc"
                        tick_c, label_c, title_c = "#444", "#444", "#1a1a2e"
                        spine_c = "#ccccdd"
                        leg_kw = {"facecolor": "#f0f0ff", "labelcolor": "#1a1a2e"}
                        pie_text = {"color": "#1a1a2e"}

                    try:
                        fig, ax = plt.subplots(figsize=(9, 4))
                        fig.patch.set_facecolor(bg)
                        ax.set_facecolor(ax_bg)
                        ax.tick_params(colors=tick_c)
                        ax.xaxis.label.set_color(label_c)
                        ax.yaxis.label.set_color(label_c)
                        ax.title.set_color(title_c)
                        for spine in ax.spines.values():
                            spine.set_edgecolor(spine_c)

                        for i, y_lbl in enumerate(y_labels):
                            y_col = col_map.get(y_lbl, -1)
                            if y_col < 0:
                                continue
                            y_vals: List[float] = []
                            for row in rows:
                                raw = row[y_col] if y_col < len(row) else 0
                                try:
                                    if isinstance(raw, str) and raw.strip().endswith('%'):
                                        y_vals.append(float(raw.strip()[:-1]) / 100.0)
                                    else:
                                        y_vals.append(float(str(raw).replace(',', '')))
                                except (ValueError, TypeError):
                                    y_vals.append(0)

                            color = PALETTE[i % len(PALETTE)]
                            if chart_type == "bar":
                                x_pos = range(len(x_vals))
                                bw = 0.8 / max(len(y_labels), 1)
                                off = (i - len(y_labels) / 2 + 0.5) * bw
                                ax.bar([p + off for p in x_pos], y_vals,
                                       width=bw * 0.9, label=y_lbl, color=color, alpha=0.85)
                                ax.set_xticks(list(x_pos))
                                ax.set_xticklabels([str(v) for v in x_vals],
                                                   rotation=30, ha="right", fontsize=9)
                            elif chart_type == "line":
                                ax.plot(x_vals, y_vals, marker="o", label=y_lbl,
                                        color=color, linewidth=1.8)
                                plt.xticks(rotation=30, ha="right", fontsize=9)
                            elif chart_type == "scatter":
                                ax.scatter(x_vals, y_vals, label=y_lbl, color=color, s=40)
                            elif chart_type == "pie" and i == 0:
                                ax.pie(y_vals, labels=[str(v) for v in x_vals],
                                       colors=PALETTE[:len(y_vals)],
                                       autopct="%1.1f%%", textprops=pie_text)

                        if chart_type != "pie":
                            ax.set_xlabel(x_axis_label, fontsize=10)
                            ax.set_ylabel(y_axis_label, fontsize=10)
                            if len(y_labels) > 1:
                                ax.legend(fontsize=9, **leg_kw)

                        ax.set_title(chart_title, fontsize=12, pad=10)
                        fig.tight_layout()

                        buf = io.BytesIO()
                        fig.savefig(buf, format="png", dpi=120, facecolor=fig.get_facecolor())
                        plt.close(fig)
                        return base64.b64encode(buf.getvalue()).decode()
                    except Exception:
                        plt.close('all')
                        return None

                for cs in charts:
                    ct = cs.get("title", "")
                    dark_b64  = _draw_chart(cs, dark=True)
                    light_b64 = _draw_chart(cs, dark=False)

                    imgs = ""
                    if light_b64:
                        imgs += (f'<img class="chart-img-light" '
                                 f'src="data:image/png;base64,{light_b64}" alt="{ct}">')
                    if dark_b64:
                        imgs += (f'<img class="chart-img-dark" '
                                 f'src="data:image/png;base64,{dark_b64}" alt="{ct}">')
                    if imgs:
                        chart_html_parts.append(
                            f'<div class="chart-wrap">'
                            f'<div class="chart-title">{ct}</div>'
                            f'{imgs}'
                            f'</div>'
                        )
            except ImportError:
                # matplotlib not available — skip charts silently
                pass

        title_html   = f'<div class="sheet-title">{title}</div>' if title else ""
        summary_html = f'<div class="sheet-summary">{summary}</div>' if summary else ""

        sheets_html.append(
            f'<section id="sheet-{name}">'
            f'{title_html}{summary_html}'
            f'{"".join(chart_html_parts)}'
            f'<div class="table-wrap">{table_html}</div>'
            f'</section>'
        )

    full_html = (
        "<!DOCTYPE html><html><head><meta charset='utf-8'>"
        f"{CSS}</head><body>"
        + "".join(sheets_html)
        + "</body></html>"
    )

    with open(html_path, "w", encoding="utf-8") as f:
        f.write(full_html)


# ─── DOCX helpers ────────────────────────────────────────────────────────────

def _set_docx_col_widths(table: Any, col_widths_twips: List[int]) -> None:
    """
    Enforce fixed column widths on a python-docx Table by writing:
      - w:tblGrid / w:gridCol elements (defines the grid)
      - w:tcW on every cell (per-cell override so Word honours the width)
    Without this, Word auto-fits columns and long text overflows the page.
    1 cm ≈ 567 twips (EMU: 1 cm = 360000 EMU; 1 twip = 635 EMU).
    """
    from docx.oxml.ns import qn
    from docx.oxml import OxmlElement

    tbl_el = table._tbl

    # Remove any existing tblGrid to avoid duplicates
    for existing in tbl_el.findall(qn("w:tblGrid")):
        tbl_el.remove(existing)

    # Build fresh tblGrid
    tblGrid = OxmlElement("w:tblGrid")
    for w in col_widths_twips:
        gc = OxmlElement("w:gridCol")
        gc.set(qn("w:w"), str(int(w)))
        tblGrid.append(gc)

    # Insert tblGrid right after tblPr (required position in OOXML)
    tblPr = tbl_el.find(qn("w:tblPr"))
    if tblPr is not None:
        tblPr.addnext(tblGrid)
    else:
        tbl_el.insert(0, tblGrid)

    # Set w:tcW on every cell so Word uses the exact width
    for row in table.rows:
        for i, cell in enumerate(row.cells):
            w = col_widths_twips[i] if i < len(col_widths_twips) else col_widths_twips[-1]
            tc = cell._tc
            tcPr = tc.get_or_add_tcPr()
            for existing in tcPr.findall(qn("w:tcW")):
                tcPr.remove(existing)
            tcW = OxmlElement("w:tcW")
            tcW.set(qn("w:w"), str(int(w)))
            tcW.set(qn("w:type"), "dxa")
            tcPr.append(tcW)


# ─── DOCX Generation (python-docx) ────────────────────────────────────────────

def generate_docx(spec: Dict[str, Any], output_dir: str) -> Dict[str, Any]:
    """
    Generate a DOCX file.

    spec keys:
      filename  (str)
      title     (str)
      author    (str|None)
      subtitle  (str|None)
      sections  (list[dict])  each: { heading: str|None, body: str,
                                       table: dict|None }
        table:  { headers: list[str], rows: list[list] }
    """
    try:
        from docx import Document
        from docx.shared import Pt, RGBColor, Cm, Inches
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        from docx.oxml.ns import qn
        from docx.oxml import OxmlElement

        _ensure_dir(output_dir)
        filename = spec.get("filename", "document.docx")
        abs_path = _abs_path(output_dir, filename)

        doc = Document()

        # ── Page margins ──────────────────────────────────────────────────────
        for section in doc.sections:
            section.top_margin    = Cm(2.5)
            section.bottom_margin = Cm(2.5)
            section.left_margin   = Cm(2.5)
            section.right_margin  = Cm(2.5)

        # ── Title ─────────────────────────────────────────────────────────────
        title_para = doc.add_paragraph()
        title_para.alignment = WD_ALIGN_PARAGRAPH.LEFT
        run = title_para.add_run(spec.get("title", filename))
        run.bold = True
        run.font.size = Pt(24)
        run.font.color.rgb = RGBColor(0x1A, 0x1A, 0x2E)
        run.font.name = "Calibri"

        if spec.get("subtitle"):
            sub = doc.add_paragraph()
            sub_run = sub.add_run(spec["subtitle"])
            sub_run.font.size = Pt(13)
            sub_run.font.color.rgb = RGBColor(0x55, 0x55, 0x55)
            sub_run.font.name = "Calibri"

        if spec.get("author"):
            auth = doc.add_paragraph()
            auth_run = auth.add_run(f"Author: {spec['author']}")
            auth_run.font.size = Pt(10)
            auth_run.italic = True
            auth_run.font.color.rgb = RGBColor(0x88, 0x88, 0x88)
            auth_run.font.name = "Calibri"

        doc.add_paragraph()  # spacer

        # ── Sections ──────────────────────────────────────────────────────────
        for section_spec in spec.get("sections", []):
            # Accept heading / title  and  body / content / text
            sec_heading = section_spec.get("heading") or section_spec.get("title", "")
            sec_body    = (section_spec.get("body") or section_spec.get("content")
                           or section_spec.get("text", ""))
            if sec_heading:
                h = doc.add_heading(sec_heading, level=2)
                for run in h.runs:
                    run.font.color.rgb = RGBColor(0x1A, 0x1A, 0x2E)
                    run.font.name = "Calibri"
            if sec_body:
                _render_md_body_docx(sec_body, doc, font_size_pt=11)
            # Inline table
            tbl_spec = section_spec.get("table")
            if tbl_spec:
                headers = tbl_spec.get("headers", [])
                rows    = tbl_spec.get("rows", [])
                if headers:
                    table = doc.add_table(rows=1, cols=len(headers))
                    table.style = "Table Grid"
                    hdr_cells = table.rows[0].cells
                    for i, h in enumerate(headers):
                        hdr_cells[i].text = str(h)
                        run = hdr_cells[i].paragraphs[0].runs[0]
                        run.bold = True
                        run.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
                        run.font.name = "Calibri"
                        run.font.size = Pt(10)
                        tc = hdr_cells[i]._tc
                        tcPr = tc.get_or_add_tcPr()
                        shd = OxmlElement("w:shd")
                        shd.set(qn("w:fill"), "1A1A2E")
                        shd.set(qn("w:color"), "FFFFFF")
                        shd.set(qn("w:val"), "clear")
                        tcPr.append(shd)
                    for row in rows:
                        row_cells = table.add_row().cells
                        for i, val in enumerate(row):
                            if i < len(row_cells):
                                row_cells[i].text = str(val)
                                for run in row_cells[i].paragraphs[0].runs:
                                    run.font.name = "Calibri"
                                    run.font.size = Pt(10)
                    # Fix column widths so text does not overflow the page.
                    # A4 usable width = 21 cm − 2×2.5 cm margins = 16 cm.
                    # 1 cm ≈ 567 twips.
                    _usable_twips = int(16 * 567)
                    _col_tw = _usable_twips // max(len(headers), 1)
                    _set_docx_col_widths(table, [_col_tw] * len(headers))
                    doc.add_paragraph()  # spacer after table

        # ── MIRA footer ────────────────────────────────────────────────────
        import datetime
        doc.add_paragraph()  # spacer
        footer_para = doc.add_paragraph()
        footer_para.alignment = WD_ALIGN_PARAGRAPH.CENTER
        footer_run = footer_para.add_run(
            f"Generated by MIRA  ·  {datetime.datetime.now().strftime('%d %b %Y  %H:%M')}"
        )
        footer_run.font.size = Pt(8)
        footer_run.italic = True
        footer_run.font.color.rgb = RGBColor(0xAA, 0xAA, 0xAA)
        footer_run.font.name = "Calibri"

        doc.save(abs_path)
        size_bytes = os.path.getsize(abs_path)
        return {"abs_path": abs_path, "size_bytes": size_bytes}

    except Exception as exc:
        return {"error": f"DOCX generation failed: {exc}\n{traceback.format_exc()}"}


# ─── PPTX Generation (python-pptx) ────────────────────────────────────────────

def generate_pptx(spec: Dict[str, Any], output_dir: str) -> Dict[str, Any]:
    """
    Generate a PPTX file.

    spec keys:
      filename  (str)
      title     (str)         — deck title (title slide)
      subtitle  (str|None)
      author    (str|None)
      theme_color (str|None)  — hex like "1A1A2E" (default dark navy)
      slides    (list[dict])  each:
        { layout: "title_content"|"two_col"|"blank"|"section",
          title: str,
          content: str|list[str],   — bullet text or list of bullets
          notes: str|None,
          left_col: str|None,       — for two_col layout
          right_col: str|None }
    """
    try:
        from pptx import Presentation
        from pptx.util import Inches, Pt, Emu
        from pptx.dml.color import RGBColor
        from pptx.enum.text import PP_ALIGN

        _ensure_dir(output_dir)
        filename = spec.get("filename", "presentation.pptx")
        abs_path = _abs_path(output_dir, filename)

        theme_hex = spec.get("theme_color", "0D1117").lstrip("#")
        try:
            theme_r = int(theme_hex[0:2], 16)
            theme_g = int(theme_hex[2:4], 16)
            theme_b = int(theme_hex[4:6], 16)
        except (ValueError, IndexError):
            theme_r, theme_g, theme_b = 0x0D, 0x11, 0x17
        theme_rgb = RGBColor(theme_r, theme_g, theme_b)

        # ── Accent color (used for titles on white slides) ─────────────────────
        # When the theme is dark (low luminance), the theme color itself would be
        # invisible on a white slide background.  Derive a readable accent:
        #   dark theme  → app accent blue #1F6FEB
        #   light theme → theme color directly
        _lum = (0.299 * theme_r + 0.587 * theme_g + 0.114 * theme_b) / 255
        if _lum < 0.4:
            accent_rgb = RGBColor(0x1F, 0x6F, 0xEB)   # --accent-blue
        else:
            accent_rgb = theme_rgb

        # Accent underline bar color (1px rule below title on content slides)
        bar_rgb = accent_rgb

        prs = Presentation()
        prs.slide_width  = Inches(13.33)
        prs.slide_height = Inches(7.5)

        slide_layouts = prs.slide_layouts
        # 0=title, 1=title+content, 2=title+two-content, 5=blank, 6=titled-blank

        def _add_textbox(slide, left, top, width, height,
                         text, font_size=18, bold=False,
                         color: Optional[RGBColor] = None,
                         align=PP_ALIGN.LEFT) -> None:
            txBox = slide.shapes.add_textbox(
                Inches(left), Inches(top), Inches(width), Inches(height)
            )
            tf = txBox.text_frame
            tf.word_wrap = True
            # Split on newlines → separate PPTX paragraphs.  Literal \n inside
            # a run's text is NOT a line-break in PPTX XML — it is silently
            # normalised to whitespace by PowerPoint.  Separate paragraphs are
            # the correct approach.
            text_lines = str(text).split('\n')
            for _line_idx, _line_text in enumerate(text_lines):
                p = tf.paragraphs[0] if _line_idx == 0 else tf.add_paragraph()
                p.alignment = align
                # Parse **bold** / *italic* markdown into separate runs
                parts = re.split(r'(\*\*[^*]+\*\*|\*[^*]+\*)', _line_text)
                for part in parts:
                    if not part:
                        continue
                    run = p.add_run()
                    if part.startswith('**') and part.endswith('**'):
                        run.text = part[2:-2]
                        run.font.bold = True
                    elif part.startswith('*') and part.endswith('*'):
                        run.text = part[1:-1]
                        run.font.italic = True
                    else:
                        run.text = part
                        run.font.bold = bold
                    run.font.size = Pt(font_size)
                    run.font.name = 'Calibri'
                    if color:
                        run.font.color.rgb = color

        def _set_slide_background(slide, r: int, g: int, b: int) -> None:
            from pptx.oxml.ns import qn
            from lxml import etree
            bg = slide.background
            fill = bg.fill
            fill.solid()
            fill.fore_color.rgb = RGBColor(r, g, b)

        def _add_bullets(tf, bullets, font_size=18,
                         color: Optional[RGBColor] = None) -> None:
            tf.word_wrap = True
            for i, bullet in enumerate(bullets):
                if i == 0:
                    p = tf.paragraphs[0]
                else:
                    p = tf.add_paragraph()
                p.level = 0
                run = p.add_run()
                # Strip markdown markers — PPTX uses native runs, not XML
                run.text = _strip_md(str(bullet))
                run.font.size = Pt(font_size)
                run.font.name = "Calibri"
                if color:
                    run.font.color.rgb = color

        # ── Title slide ───────────────────────────────────────────────────────
        title_slide = prs.slides.add_slide(slide_layouts[6])  # blank
        _set_slide_background(title_slide, theme_r, theme_g, theme_b)

        # Accent bar at bottom-left of title slide
        from pptx.util import Emu as _Emu
        _bar = title_slide.shapes.add_shape(
            1,  # RECTANGLE
            Inches(0.7), Inches(4.5), Inches(2.5), _Emu(54000),
        )
        _bar.fill.solid()
        _bar.fill.fore_color.rgb = accent_rgb
        _bar.line.fill.background()

        _add_textbox(
            title_slide, 0.7, 2.2, 11.9, 1.4,
            spec.get("title", filename),
            font_size=40, bold=True,
            color=RGBColor(0xFF, 0xFF, 0xFF),
            align=PP_ALIGN.LEFT,
        )
        if spec.get("subtitle"):
            _add_textbox(
                title_slide, 0.7, 3.8, 11.9, 0.8,
                spec["subtitle"],
                font_size=20,
                color=RGBColor(0xCC, 0xCC, 0xCC),
            )
        if spec.get("author"):
            _add_textbox(
                title_slide, 0.7, 6.4, 11.9, 0.6,
                spec["author"],
                font_size=13,
                color=RGBColor(0xAA, 0xAA, 0xAA),
            )

        # ── Content slides ────────────────────────────────────────────────────
        # Layout alias map — normalise every variant the AI might produce
        _DARK_LAYOUTS  = {"title", "cover", "closing", "end", "thank_you",
                          "thankyou", "outro", "intro", "divider", "section"}
        _TWOCOL_LAYOUTS = {"two_col", "two_column", "twocol", "split",
                           "comparison", "compare", "side_by_side"}
        # Content key priority (first non-empty wins)
        _CONTENT_KEYS  = ("content", "bullets", "body", "text", "items",
                          "points", "description", "details")
        # Two-col left/right key pairs (tried in order)
        _LEFT_KEYS     = ("left_col", "left_body", "left_content",
                          "left_text", "left", "column_left")
        _RIGHT_KEYS    = ("right_col", "right_body", "right_content",
                          "right_text", "right", "column_right")

        def _pick(spec_dict, keys, default=""):
            for k in keys:
                v = spec_dict.get(k)
                if v is not None and v != "":
                    return v
            return default

        for slide_spec in spec.get("slides", []):
            raw_layout  = str(slide_spec.get("layout", "content")).lower().strip()
            slide_title = slide_spec.get("title", "")
            # Resolve content from any of the accepted keys
            content     = _pick(slide_spec, _CONTENT_KEYS)
            notes_text  = slide_spec.get("notes")

            # Normalise layout name
            if raw_layout in _DARK_LAYOUTS:
                layout_name = "title" if raw_layout != "section" and raw_layout != "divider" else "section"
            elif raw_layout in _TWOCOL_LAYOUTS:
                layout_name = "two_col"
            else:
                layout_name = "content"  # default for: content, bullets, text, blank, etc.

            if layout_name in ("section", "title"):
                # section: dark divider slide  |  title: dark cover/closing slide
                sl = prs.slides.add_slide(slide_layouts[6])
                _set_slide_background(sl, theme_r, theme_g, theme_b)
                # Accent bar
                from pptx.util import Emu as _Emu2
                _ab = sl.shapes.add_shape(
                    1, Inches(1.0), Inches(3.95), Inches(1.8), _Emu2(36000)
                )
                _ab.fill.solid()
                _ab.fill.fore_color.rgb = accent_rgb
                _ab.line.fill.background()
                _add_textbox(
                    sl, 1.0, 2.0, 11.3, 1.8,
                    slide_title,
                    font_size=34 if layout_name == "section" else 40,
                    bold=True,
                    color=RGBColor(0xFF, 0xFF, 0xFF),
                    align=PP_ALIGN.CENTER,
                )
                # "title" layout also renders body text (subtitle / footer text)
                if layout_name == "title" and content:
                    body_text = content if isinstance(content, str) else "\n".join(str(c) for c in content)
                    _add_textbox(
                        sl, 1.0, 4.0, 11.3, 2.5,
                        body_text,
                        font_size=18,
                        color=RGBColor(0xCC, 0xCC, 0xCC),
                        align=PP_ALIGN.CENTER,
                    )

            elif layout_name == "two_col":
                sl = prs.slides.add_slide(slide_layouts[6])
                _set_slide_background(sl, 0xFF, 0xFF, 0xFF)
                # Title bar
                _add_textbox(
                    sl, 0.4, 0.2, 12.5, 0.7,
                    slide_title,
                    font_size=22, bold=True,
                    color=accent_rgb,
                )
                # Divider line — use accent color
                from pptx.util import Emu as _EmuD
                _div = sl.shapes.add_shape(
                    1,
                    Inches(0.4), Inches(1.05), Inches(12.5), _EmuD(18000),
                )
                _div.fill.solid()
                _div.fill.fore_color.rgb = accent_rgb
                _div.line.fill.background()
                # Accept all left/right column key variants
                left_col  = _pick(slide_spec, _LEFT_KEYS)
                right_col = _pick(slide_spec, _RIGHT_KEYS)

                def _add_col_text(sl_ref, x, col_text):
                    """Render a column: newline-split lines become bullets, markdown parsed."""
                    txBox = sl_ref.shapes.add_textbox(
                        Inches(x), Inches(1.2), Inches(5.9), Inches(5.8)
                    )
                    tf = txBox.text_frame
                    tf.word_wrap = True
                    lines = [l.strip() for l in str(col_text).split('\n') if l.strip()]
                    for i, line in enumerate(lines):
                        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
                        bullet_match = _BULLET_RE.match(line)
                        clean = _BULLET_RE.sub('', line) if bullet_match else line
                        prefix = '\u2022\u00a0' if bullet_match else ''
                        parts = re.split(r'(\*\*[^*]+\*\*|\*[^*]+\*)', prefix + clean)
                        for part in parts:
                            if not part:
                                continue
                            run = p.add_run()
                            if part.startswith('**') and part.endswith('**'):
                                run.text = part[2:-2]
                                run.font.bold = True
                            elif part.startswith('*') and part.endswith('*'):
                                run.text = part[1:-1]
                                run.font.italic = True
                            else:
                                run.text = part
                            run.font.size = Pt(16)
                            run.font.name = 'Calibri'
                            run.font.color.rgb = RGBColor(0x33, 0x33, 0x33)

                _add_col_text(sl, 0.4, left_col)
                _add_col_text(sl, 6.8, right_col)

            else:
                # Default: title + content (bullets or plain text)
                sl = prs.slides.add_slide(slide_layouts[6])
                _set_slide_background(sl, 0xFF, 0xFF, 0xFF)

                # Title
                _add_textbox(
                    sl, 0.4, 0.2, 12.5, 0.75,
                    slide_title,
                    font_size=24, bold=True,
                    color=accent_rgb,
                )
                # Thin accent underline below title
                from pptx.util import Emu as _EmuC
                _ul = sl.shapes.add_shape(
                    1, Inches(0.4), Inches(1.0), Inches(12.5), _EmuC(27000)
                )
                _ul.fill.solid()
                _ul.fill.fore_color.rgb = accent_rgb
                _ul.line.fill.background()

                # Content area
                txBox = sl.shapes.add_textbox(
                    Inches(0.4), Inches(1.25), Inches(12.5), Inches(5.55)
                )
                tf = txBox.text_frame
                if isinstance(content, list):
                    _add_bullets(tf, content,
                                 font_size=18, color=RGBColor(0x33, 0x33, 0x33))
                elif isinstance(content, str) and '\n' in content:
                    # String with newlines — treat each non-empty line as a bullet
                    lines = [l.strip() for l in content.split('\n') if l.strip()]
                    _add_bullets(tf, lines,
                                 font_size=18, color=RGBColor(0x33, 0x33, 0x33))
                else:
                    tf.word_wrap = True
                    p = tf.paragraphs[0]
                    run = p.add_run()
                    run.text = _strip_md(str(content))
                    run.font.size = Pt(18)
                    run.font.name = "Calibri"
                    run.font.color.rgb = RGBColor(0x33, 0x33, 0x33)

                # ── Optional inline table (content slides only) ────────────────
                _tbl_spec = slide_spec.get("table")
                if _tbl_spec:
                    _tbl_headers = _tbl_spec.get("headers", [])
                    _tbl_rows    = _tbl_spec.get("rows", [])
                    if _tbl_headers and _tbl_rows:
                        _nc = len(_tbl_headers)
                        _nr = len(_tbl_rows)
                        _tbl_top = 4.0 if content else 1.3
                        _tbl_h   = min(2.8, (_nr + 1) * 0.38)
                        _tbl_obj = sl.shapes.add_table(
                            _nr + 1, _nc,
                            Inches(0.4), Inches(_tbl_top),
                            Inches(12.5), Inches(_tbl_h),
                        ).table
                        for _ci, _hdr in enumerate(_tbl_headers):
                            _hc = _tbl_obj.cell(0, _ci)
                            _hc.text = str(_hdr)
                            _hp = _hc.text_frame.paragraphs[0]
                            _hr = _hp.runs[0] if _hp.runs else _hp.add_run()
                            _hr.font.bold = True
                            _hr.font.size = Pt(11)
                            _hr.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
                            _hr.font.name = "Calibri"
                            _hc.fill.solid()
                            _hc.fill.fore_color.rgb = accent_rgb
                        for _ri, _row_d in enumerate(_tbl_rows):
                            for _ci, _val in enumerate(_row_d):
                                if _ci >= _nc:
                                    break
                                _dc = _tbl_obj.cell(_ri + 1, _ci)
                                _dc.text = str(_val)
                                _dp = _dc.text_frame.paragraphs[0]
                                _dr = _dp.runs[0] if _dp.runs else _dp.add_run()
                                _dr.font.size = Pt(10)
                                _dr.font.name = "Calibri"
                                _dr.font.color.rgb = RGBColor(0x33, 0x33, 0x33)

            # Speaker notes
            if notes_text:
                notes_slide = sl.notes_slide
                notes_slide.notes_text_frame.text = notes_text

        # ── MIRA footer on every slide (bottom-right, small) ─────────────
        import datetime
        _footer_text = f"Generated by MIRA  ·  {datetime.datetime.now().strftime('%d %b %Y  %H:%M')}"
        slide_width  = prs.slide_width
        slide_height = prs.slide_height
        for sl in prs.slides:
            txBox = sl.shapes.add_textbox(
                slide_width - Emu(3_200_000), slide_height - Emu(400_000),
                Emu(3_000_000), Emu(300_000)
            )
            tf = txBox.text_frame
            tf.text = _footer_text
            p = tf.paragraphs[0]
            p.alignment = PP_ALIGN.CENTER
            run = p.runs[0]
            run.font.size = Pt(7)
            run.font.color.rgb = RGBColor(0xAA, 0xAA, 0xAA)
            run.font.name = "Calibri"

        prs.save(abs_path)
        size_bytes = os.path.getsize(abs_path)
        return {"abs_path": abs_path, "size_bytes": size_bytes}

    except Exception as exc:
        return {"error": f"PPTX generation failed: {exc}\n{traceback.format_exc()}"}


# ─── PPTX → SVG slide renderer ────────────────────────────────────────────────

def pptx_to_svgs(abs_path: str) -> Dict[str, Any]:
    """
    Convert each slide of a PPTX file to an SVG string.

    Returns:
      { "slides": [ { "index": 0, "svg": "<base64-encoded SVG string>" }, ... ] }
      or { "error": "..." }

    Rendering approach:
      - Each slide is rendered as an SVG viewport matching the slide dimensions.
      - Shapes with fills → SVG <rect> or <ellipse> elements.
      - Text frames → SVG <text> elements, preserving font size, bold, color,
        and approximate x/y positioning from shape geometry.
      - Images embedded in the PPTX → extracted as base64 PNGs, embedded as
        SVG <image> elements (data URIs) so no external file references exist.
      - Lines and connectors → SVG <line> elements.
      - Shapes with no recognized geometry → bounding box <rect> fallback.

    Limitations (documented, not silent errors):
      - Gradients are approximated as the first gradient stop color.
      - Nested group shapes are flattened.
      - SmartArt complex layouts render as bounding box + text.
      - Animations are static (only the base state is rendered).
    """
    try:
        from pptx import Presentation
        from pptx.util import Emu
        from pptx.dml.color import RGBColor
        from pptx.enum.shapes import MSO_SHAPE_TYPE
        import xml.etree.ElementTree as ET

        prs = Presentation(abs_path)

        slide_w_emu = prs.slide_width
        slide_h_emu = prs.slide_height
        # Render at 960×540 logical pixels (standard 16:9)
        VP_W = 960
        VP_H = int(VP_W * slide_h_emu / slide_w_emu)

        def emu_to_px_x(e: int) -> float:
            return e * VP_W / slide_w_emu

        def emu_to_px_y(e: int) -> float:
            return e * VP_H / slide_h_emu

        def _color_to_hex(color_obj) -> str:
            """Safely extract a CSS hex color from a pptx color object."""
            try:
                if color_obj and color_obj.type is not None:
                    rgb = color_obj.rgb
                    return f"#{rgb}"
            except Exception:
                pass
            return "#000000"

        def _fill_color(shape) -> Optional[str]:
            """Return fill color hex or None if no fill."""
            try:
                fill = shape.fill
                if fill.type is None:
                    return None
                ft = str(fill.type)
                if "SOLID" in ft:
                    return _color_to_hex(fill.fore_color)
                if "GRADIENT" in ft:
                    # Use first gradient stop color as approximation
                    try:
                        stops = fill.gradient_stops
                        if stops:
                            return _color_to_hex(stops[0].color)
                    except Exception:
                        pass
                    return "#CCCCCC"
                if "BACKGROUND" in ft or "NO_FILL" in ft:
                    return None
            except Exception:
                pass
            return None

        def _line_color(shape) -> Optional[str]:
            try:
                line = shape.line
                if line.color and line.color.type is not None:
                    return _color_to_hex(line.color)
            except Exception:
                pass
            return None

        def _line_width(shape) -> float:
            try:
                w = shape.line.width
                if w:
                    return max(0.5, emu_to_px_x(w))
            except Exception:
                pass
            return 0.0

        def _bg_color(slide) -> str:
            """Extract slide background color."""
            try:
                bg = slide.background
                fill = bg.fill
                if str(fill.type) and "SOLID" in str(fill.type):
                    return _color_to_hex(fill.fore_color)
            except Exception:
                pass
            return "#FFFFFF"

        def _render_shape(shape, svg_children: List[str], slide_bg: str = "#FFFFFF") -> None:
            """Render one shape into the SVG children list."""
            try:
                left   = emu_to_px_x(shape.left   or 0)
                top    = emu_to_px_y(shape.top    or 0)
                width  = emu_to_px_x(shape.width  or 0)
                height = emu_to_px_y(shape.height or 0)

                fill  = _fill_color(shape)
                stroke = _line_color(shape)
                sw     = _line_width(shape)

                fill_attr   = f'fill="{fill}"'   if fill   else 'fill="none"'
                stroke_attr = f'stroke="{stroke}" stroke-width="{sw:.1f}"' if stroke else 'stroke="none"'

                shape_type = shape.shape_type

                # ── Picture / image ───────────────────────────────────────────
                if shape_type == MSO_SHAPE_TYPE.PICTURE:
                    try:
                        img_bytes = shape.image.blob
                        img_b64   = base64.b64encode(img_bytes).decode()
                        ct        = shape.image.content_type or "image/png"
                        svg_children.append(
                            f'<image x="{left:.1f}" y="{top:.1f}" '
                            f'width="{width:.1f}" height="{height:.1f}" '
                            f'href="data:{ct};base64,{img_b64}" '
                            f'preserveAspectRatio="xMidYMid meet"/>'
                        )
                    except Exception:
                        # Fallback: grey placeholder
                        svg_children.append(
                            f'<rect x="{left:.1f}" y="{top:.1f}" '
                            f'width="{width:.1f}" height="{height:.1f}" '
                            f'fill="#EEEEEE" stroke="#CCCCCC" stroke-width="1"/>'
                        )
                    return

                # ── Table shape ───────────────────────────────────────────────
                if shape_type == MSO_SHAPE_TYPE.TABLE:
                    try:
                        _stbl = shape.table
                        _srows = list(_stbl.rows)
                        if _srows:
                            _snc = len(_srows[0].cells)
                            _snr = len(_srows)
                            _scw = width  / _snc if _snc > 0 else width
                            _sch = height / _snr if _snr > 0 else height
                            for _sri, _srow in enumerate(_srows):
                                for _sci, _scell in enumerate(_srow.cells):
                                    _sx = left + _sci * _scw
                                    _sy = top  + _sri * _sch
                                    _sh = (_sri == 0)
                                    _sf = "#1A1A2E" if _sh else ("#F2F2F2" if _sri % 2 == 0 else "#FFFFFF")
                                    svg_children.append(
                                        f'<rect x="{_sx:.1f}" y="{_sy:.1f}" '
                                        f'width="{_scw:.1f}" height="{_sch:.1f}" '
                                        f'fill="{_sf}" stroke="#CCCCCC" stroke-width="0.5"/>'
                                    )
                                    _cv = ""
                                    try:
                                        # _Cell always exposes .text_frame
                                        # (has_text_frame is a Shape attr, not _Cell)
                                        _cv = _scell.text_frame.text.strip()
                                    except Exception:
                                        pass
                                    if _cv:
                                        _csc = (_cv.replace("&", "&amp;").replace("<", "&lt;")
                                                   .replace(">", "&gt;").replace('"', "&quot;"))
                                        svg_children.append(
                                            f'<text x="{_sx + 4:.1f}" y="{_sy + _sch * 0.65:.1f}" '
                                            f'font-family="Calibri, Arial, sans-serif" '
                                            f'font-size="{min(_sch * 0.45, 14.0):.1f}" '
                                            f'font-weight="{"bold" if _sh else "normal"}" '
                                            f'fill="{"#FFFFFF" if _sh else "#333333"}">{_csc}</text>'
                                        )
                    except Exception:
                        pass
                    return

                # ── Line / connector ──────────────────────────────────────────
                if shape_type in (MSO_SHAPE_TYPE.LINE, MSO_SHAPE_TYPE.FREEFORM):
                    lc = stroke or "#000000"
                    svg_children.append(
                        f'<line x1="{left:.1f}" y1="{top:.1f}" '
                        f'x2="{left + width:.1f}" y2="{top + height:.1f}" '
                        f'stroke="{lc}" stroke-width="{max(sw, 1):.1f}"/>'
                    )
                    return

                # ── Ellipse ───────────────────────────────────────────────────
                try:
                    from pptx.enum.shapes import MSO_SHAPE_TYPE as _MSO
                    auto_shape_type = shape.auto_shape_type
                    if auto_shape_type is not None and "OVAL" in str(auto_shape_type):
                        cx = left + width / 2
                        cy = top + height / 2
                        rx = width / 2
                        ry = height / 2
                        svg_children.append(
                            f'<ellipse cx="{cx:.1f}" cy="{cy:.1f}" '
                            f'rx="{rx:.1f}" ry="{ry:.1f}" '
                            f'{fill_attr} {stroke_attr}/>'
                        )
                        # Fall through to text rendering below
                except Exception:
                    pass

                # ── Rectangle / default shape ─────────────────────────────────
                if fill or stroke:
                    svg_children.append(
                        f'<rect x="{left:.1f}" y="{top:.1f}" '
                        f'width="{width:.1f}" height="{height:.1f}" '
                        f'{fill_attr} {stroke_attr}/>'
                    )

                # ── Text frame ────────────────────────────────────────────────
                if not shape.has_text_frame:
                    return

                tf = shape.text_frame
                line_y = top + 4  # start slightly inside the shape

                for para in tf.paragraphs:
                    para_text = ""
                    para_font_size = 18.0
                    para_bold      = False
                    para_color     = "#333333"

                    # Choose text colour by perceived luminance of the effective
                    # background: shape fill if set, otherwise the slide background.
                    try:
                        _ebg = (fill if fill else slide_bg) or "#FFFFFF"
                        _hx  = _ebg.lstrip("#")
                        if len(_hx) == 6:
                            _lr = int(_hx[0:2], 16)
                            _lg = int(_hx[2:4], 16)
                            _lb = int(_hx[4:6], 16)
                            _lum = (0.299 * _lr + 0.587 * _lg + 0.114 * _lb) / 255
                            para_color = "#FFFFFF" if _lum < 0.5 else "#333333"
                    except Exception:
                        pass

                    for run in para.runs:
                        para_text += run.text or ""
                        try:
                            if run.font.size:
                                para_font_size = emu_to_px_y(run.font.size) * (VP_H / 540)
                        except Exception:
                            pass
                        try:
                            if run.font.bold:
                                para_bold = True
                        except Exception:
                            pass
                        try:
                            if run.font.color and run.font.color.type is not None:
                                para_color = _color_to_hex(run.font.color)
                        except Exception:
                            pass

                    # Fallback: field elements and some placeholder text are
                    # accessible via para.text even when para.runs is empty.
                    if not para_text and hasattr(para, 'text') and para.text:
                        para_text = para.text

                    if not para_text.strip():
                        line_y += para_font_size * 0.6
                        continue

                    # Clamp font size
                    fs = max(8.0, min(para_font_size, 72.0))
                    fw = "bold" if para_bold else "normal"

                    text_x = left + 6
                    # Word-wrap: estimate ~55% of font-size per character
                    # (Calibri average).  Outputs one <text> per wrapped line
                    # so SVG renderers that ignore tspan dy see correct text.
                    import textwrap as _tw
                    _avail_w   = max(width - 12, 60.0)
                    _max_chars = max(10, int(_avail_w / max(fs * 0.55, 1.0)))
                    _wlines    = _tw.wrap(para_text, width=_max_chars) or [para_text]

                    def _xe(t: str) -> str:
                        return (t.replace("&", "&amp;").replace("<", "&lt;")
                                 .replace(">", "&gt;").replace('"', "&quot;"))

                    for _wl in _wlines:
                        line_y += fs * 1.2
                        svg_children.append(
                            f'<text x="{text_x:.1f}" y="{line_y:.1f}" '
                            f'font-family="Calibri, Arial, sans-serif" '
                            f'font-size="{fs:.1f}" font-weight="{fw}" '
                            f'fill="{para_color}">{_xe(_wl)}</text>'
                        )

                    line_y += fs * 0.2  # inter-paragraph gap

            except Exception:
                pass  # Skip shapes that fail — degrade gracefully

        # ── Render all slides ─────────────────────────────────────────────────
        result_slides: List[Dict[str, Any]] = []

        for slide_idx, slide in enumerate(prs.slides):
            bg = _bg_color(slide)
            svg_children: List[str] = []

            # Background rect
            svg_children.append(
                f'<rect width="{VP_W}" height="{VP_H}" fill="{bg}"/>'
            )

            # Process shapes in z-order
            for shape in slide.shapes:
                try:
                    # Recurse into groups
                    if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
                        for member in shape.shapes:
                            _render_shape(member, svg_children, slide_bg=bg)
                    else:
                        _render_shape(shape, svg_children, slide_bg=bg)
                except Exception:
                    pass

            svg_body = "\n  ".join(svg_children)
            svg_str = (
                f'<svg xmlns="http://www.w3.org/2000/svg" '
                f'xmlns:xlink="http://www.w3.org/1999/xlink" '
                f'width="{VP_W}" height="{VP_H}" '
                f'viewBox="0 0 {VP_W} {VP_H}">\n  '
                f'{svg_body}\n</svg>'
            )

            svg_b64 = base64.b64encode(svg_str.encode("utf-8")).decode("ascii")
            result_slides.append({"index": slide_idx, "svg": svg_b64})

        return {"slides": result_slides}

    except Exception as exc:
        return {"error": f"PPTX SVG render failed: {exc}\n{traceback.format_exc()}"}


# ─── XLSX → HTML sheets converter ─────────────────────────────────────────────

def xlsx_to_html_sheets(abs_path: str) -> Dict[str, Any]:
    """
    Convert each sheet of an XLSX file to an HTML table string.

    Strategy (in order of preference):
      1. If a companion <filename>.preview.html exists (written at generation
         time by _write_xlsx_preview_html), read the whole file as a single
         "sheet" entry — it already has styled tables + chart images.
      2. Fall back to openpyxl iter_rows for the basic cell-value table.

    Returns:
      { "sheets": [ { "name": str, "html": str }, ... ] }
      or { "error": "..." }
    """
    try:
        # ── Try companion preview first ────────────────────────────────────
        preview_path = abs_path.replace(".xlsx", ".preview.html")
        if os.path.exists(preview_path):
            with open(preview_path, "r", encoding="utf-8") as f:
                content = f.read()
            # Return the full HTML as a single virtual "sheet" — the XlsxViewer
            # renders it in a sandboxed iframe when there is exactly one sheet
            # whose html starts with "<!DOCTYPE".
            return {"sheets": [{"name": "Preview", "html": content}]}

        # ── Fallback: plain openpyxl cell-value tables ─────────────────────
        import openpyxl

        wb = openpyxl.load_workbook(abs_path, read_only=True, data_only=True)
        sheets = []

        for ws in wb.worksheets:
            rows_html: List[str] = []
            for row in ws.iter_rows(values_only=True):
                cells = "".join(
                    f"<td>{'' if cell is None else str(cell)}</td>"
                    for cell in row
                )
                rows_html.append(f"<tr>{cells}</tr>")

            html = (
                "<table border='1' cellspacing='0' cellpadding='4' "
                "style='border-collapse:collapse;font-size:12px;'>"
                + "".join(rows_html)
                + "</table>"
            )
            sheets.append({"name": ws.title, "html": html})

        wb.close()
        return {"sheets": sheets}

    except Exception as exc:
        return {"error": f"XLSX render failed: {exc}\n{traceback.format_exc()}"}



# ─── Public dispatcher ────────────────────────────────────────────────────────

def generate_document(spec: Dict[str, Any], output_dir: str) -> Dict[str, Any]:
    """
    Top-level dispatcher called by the NAE bridge.

    spec must contain 'file_type': 'pdf' | 'xlsx' | 'docx' | 'pptx'
    All other keys are passed directly to the type-specific generator.
    """
    file_type = spec.get("file_type", "").lower()
    generators = {
        "pdf":  generate_pdf,
        "xlsx": generate_xlsx,
        "docx": generate_docx,
        "pptx": generate_pptx,
    }
    fn = generators.get(file_type)
    if fn is None:
        return {"error": f"Unsupported file_type: {file_type!r}. "
                         f"Must be one of: {list(generators.keys())}"}
    return fn(spec, output_dir)
