# MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

"""
word_docx_export.py
===================

Minimal DOCX generator used by the Molecular Designer API (`/export/docx`).

Design goals:
- Use `python-docx` for the base document + table layout (Table Grid borders).
- Embed SVG images for chemical structures using the OOXML `asvg:svgBlip` extension.
- Keep file size low by:
  - inserting a single shared tiny PNG as the required fallback image part
  - de-duplicating identical SVG payloads across cells (single relationship + media part reused)

Notes:
- Modern Microsoft Word (desktop) and Word Online render SVG via `asvg:svgBlip`.
- Viewers without SVG support may show the tiny PNG fallback (blank).
"""

from __future__ import annotations

import base64
import re
from io import BytesIO
from typing import Dict, List, Optional, Tuple
from zipfile import ZIP_DEFLATED, ZipFile


# 1x1 transparent PNG (shared fallback image part).
_PNG_1X1_TRANSPARENT = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAA"
    "AAC0lEQVR42mP8/x8AAwMCAO7+7bQAAAAASUVORK5CYII="
)

# Office SVG image extension URI used by Word/OOXML when SVG is embedded.
_SVG_EXT_URI = "{96DAC541-7B7A-43D3-8B79-37D633B846F1}"

_NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main"
_NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_NS_ASVG = "http://schemas.microsoft.com/office/drawing/2016/SVG/main"
_NS_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
_NS_CT = "http://schemas.openxmlformats.org/package/2006/content-types"

_RE_SVG_OPEN = re.compile(r"<svg\b[^>]*>", re.IGNORECASE)
_RE_VIEWBOX = re.compile(r"\bviewBox\s*=\s*(['\"])([^'\"]+)\1", re.IGNORECASE)


def build_docx(
    *,
    columns: List[str],
    rows: List[List[str]],
    orientation: str = "portrait",
    svg_cells: Optional[Dict[Tuple[int, int], str]] = None,
    image_width_in: float = 1.6,
    image_height_in: float = 1.1,
    min_svg_col_width_in: float = 1.0,
    min_text_col_width_in: float = 0.35,
    cell_margin_lr_in: float = 0.02,
    cell_margin_tb_in: float = 0.01,
    page_margin_left_in: float = 0.5,
    page_margin_right_in: float = 0.5,
    page_margin_top_in: float = 0.5,
    page_margin_bottom_in: float = 0.5,
    font_name: str = "Arial",
    font_size_pt: float = 8.0,
) -> bytes:
    """
    Build a DOCX with a single bordered table.

    `svg_cells` maps (row_index, col_index) -> SVG markup string.
    Indices are 0-based for the *data* rows (header row is not included).
    """
    # Lazy imports: keep server startup fast when DOCX export isn't used.
    from docx import Document  # type: ignore
    from docx.enum.section import WD_ORIENT  # type: ignore
    from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT  # type: ignore
    from docx.enum.text import WD_ALIGN_PARAGRAPH  # type: ignore
    from docx.oxml import OxmlElement  # type: ignore
    from docx.oxml.ns import qn  # type: ignore
    from docx.shared import Inches, Pt  # type: ignore

    doc = Document()

    # Page orientation.
    try:
        section = doc.sections[0]
        if str(orientation or "").lower().startswith("land"):
            section.orientation = WD_ORIENT.LANDSCAPE
            section.page_width, section.page_height = section.page_height, section.page_width
    except Exception:
        pass

    # Page margins (set explicitly so column sizing is predictable).
    try:
        section = doc.sections[0]
        section.left_margin = Inches(float(page_margin_left_in))
        section.right_margin = Inches(float(page_margin_right_in))
        section.top_margin = Inches(float(page_margin_top_in))
        section.bottom_margin = Inches(float(page_margin_bottom_in))
    except Exception:
        pass

    # Default font (Normal) so any text we don't touch still matches.
    try:
        style = doc.styles["Normal"]
        style.font.name = str(font_name or "Arial")
        style.font.size = Pt(float(font_size_pt))
        # Ensure Word applies the font across scripts.
        try:
            r_fonts = style.element.rPr.rFonts  # type: ignore[attr-defined]
            f = str(font_name or "Arial")
            r_fonts.set(qn("w:ascii"), f)
            r_fonts.set(qn("w:hAnsi"), f)
            r_fonts.set(qn("w:eastAsia"), f)
            r_fonts.set(qn("w:cs"), f)
        except Exception:
            pass
    except Exception:
        pass

    def _format_cell(cell) -> None:
        # Center content both horizontally and vertically, and normalize paragraph spacing.
        try:
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
        except Exception:
            pass
        try:
            for p in cell.paragraphs:
                try:
                    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                except Exception:
                    pass
                try:
                    pf = p.paragraph_format
                    pf.space_before = Pt(0)
                    pf.space_after = Pt(0)
                except Exception:
                    pass
                try:
                    for run in p.runs:
                        try:
                            run.font.name = str(font_name or "Arial")
                            run.font.size = Pt(float(font_size_pt))
                        except Exception:
                            pass
                        # Mirror font name into rFonts for better Word consistency.
                        try:
                            rpr = run._element.get_or_add_rPr()  # type: ignore[attr-defined]
                            rfonts = rpr.rFonts
                            f = str(font_name or "Arial")
                            rfonts.set(qn("w:ascii"), f)
                            rfonts.set(qn("w:hAnsi"), f)
                            rfonts.set(qn("w:eastAsia"), f)
                            rfonts.set(qn("w:cs"), f)
                        except Exception:
                            pass
                except Exception:
                    pass
        except Exception:
            pass

    n_cols = max(0, int(len(columns)))
    if n_cols <= 0:
        raise ValueError("columns must be a non-empty list")

    table = doc.add_table(rows=1, cols=n_cols)
    try:
        # Fixed layout so explicit column widths are honored (prevents SVG clipping).
        table.autofit = False
    except Exception:
        pass
    try:
        table.style = "Table Grid"
    except Exception:
        pass

    # Set table cell margins explicitly (Table Grid can use large defaults that clip drawings).
    def _set_tbl_cell_margins(top_in: float, bottom_in: float, left_in: float, right_in: float) -> None:
        try:
            tbl_pr = table._tbl.tblPr  # type: ignore[attr-defined]
            mar = tbl_pr.find(qn("w:tblCellMar"))
            if mar is None:
                mar = OxmlElement("w:tblCellMar")
                tbl_pr.append(mar)

            def _set_one(tag: str, inches_val: float) -> None:
                try:
                    node = mar.find(qn(f"w:{tag}"))
                    if node is None:
                        node = OxmlElement(f"w:{tag}")
                        mar.append(node)
                    tw = Inches(float(inches_val)).twips
                    node.set(qn("w:w"), str(int(tw)))
                    node.set(qn("w:type"), "dxa")
                except Exception:
                    return

            _set_one("top", top_in)
            _set_one("bottom", bottom_in)
            _set_one("left", left_in)
            _set_one("right", right_in)
        except Exception:
            return

    # Compute usable page width in inches (for scaling SVG columns to fit).
    usable_w_in: Optional[float] = None
    try:
        section = doc.sections[0]
        usable_w_in = float(section.page_width.inches - section.left_margin.inches - section.right_margin.inches)
        if not (usable_w_in > 0):
            usable_w_in = None
    except Exception:
        usable_w_in = None

    svg_cells = svg_cells or {}
    svg_cols = sorted({ci for (_ri, ci) in svg_cells.keys() if isinstance(ci, int) and 0 <= ci < n_cols})
    svg_cols_set = set(svg_cols)
    n_svg = len(svg_cols)
    n_text = max(0, n_cols - n_svg)

    # Sanitize layout knobs.
    try:
        min_svg_col_in = max(0.1, float(min_svg_col_width_in))
    except Exception:
        min_svg_col_in = 1.0
    try:
        min_text_col_in = max(0.1, float(min_text_col_width_in))
    except Exception:
        min_text_col_in = 0.35
    try:
        mar_lr_in = max(0.0, float(cell_margin_lr_in))
    except Exception:
        mar_lr_in = 0.02
    try:
        mar_tb_in = max(0.0, float(cell_margin_tb_in))
    except Exception:
        mar_tb_in = 0.01
    try:
        base_img_box_w_in = max(0.1, float(image_width_in))
    except Exception:
        base_img_box_w_in = 1.6
    try:
        base_img_box_h_in = max(0.1, float(image_height_in))
    except Exception:
        base_img_box_h_in = 1.1

    # Target SVG column width (includes cell margins).
    desired_svg_col_in = max(min_svg_col_in, base_img_box_w_in + (2.0 * mar_lr_in))
    svg_col_in = desired_svg_col_in
    if usable_w_in is not None and n_svg > 0:
        try:
            available_for_svg = usable_w_in - (n_text * min_text_col_in)
            if available_for_svg > 0:
                per_svg = available_for_svg / float(n_svg)
                svg_col_in = min(desired_svg_col_in, per_svg)
                if svg_col_in < min_svg_col_in:
                    svg_col_in = min_svg_col_in
            else:
                svg_col_in = min_svg_col_in
        except Exception:
            svg_col_in = desired_svg_col_in

    # Text columns share the remainder (wrapping is allowed).
    text_col_in = 1.0
    if usable_w_in is not None and n_text > 0:
        try:
            remaining = usable_w_in - (n_svg * svg_col_in)
            if remaining > 0:
                text_col_in = max(min_text_col_in, remaining / float(n_text))
            else:
                text_col_in = min_text_col_in
        except Exception:
            text_col_in = 1.0
    else:
        text_col_in = 1.0

    col_widths_in: List[float] = []
    for ci in range(n_cols):
        col_widths_in.append(float(svg_col_in if ci in svg_cols_set else text_col_in))

    # Apply margins and widths early so Word lays out the table deterministically.
    _set_tbl_cell_margins(mar_tb_in, mar_tb_in, mar_lr_in, mar_lr_in)
    try:
        for row in table.rows:
            for ci in range(n_cols):
                try:
                    row.cells[ci].width = Inches(col_widths_in[ci])
                except Exception:
                    pass
        for ci in range(n_cols):
            try:
                table.columns[ci].width = Inches(col_widths_in[ci])
            except Exception:
                pass
    except Exception:
        pass

    # Header
    hdr = table.rows[0].cells
    for i, title in enumerate(columns):
        try:
            hdr[i].text = "" if title is None else str(title)
            _format_cell(hdr[i])
        except Exception:
            pass

    # Data rows
    svgs_in_order: List[str] = []
    # SVG placeholder sizing (fit within the computed SVG column width).
    img_box_w_in = base_img_box_w_in
    img_box_h_in = base_img_box_h_in
    if n_svg > 0:
        try:
            avail_w = max(0.1, float(svg_col_in) - (2.0 * mar_lr_in))
            scale = min(1.0, (avail_w / base_img_box_w_in)) if base_img_box_w_in > 0 else 1.0
            img_box_w_in = max(0.1, base_img_box_w_in * scale)
            img_box_h_in = max(0.1, base_img_box_h_in * scale)
        except Exception:
            img_box_w_in = base_img_box_w_in
            img_box_h_in = base_img_box_h_in

    for ri, row in enumerate(rows or []):
        cells = table.add_row().cells
        for ci in range(n_cols):
            val = ""
            try:
                if row and ci < len(row):
                    val = "" if row[ci] is None else str(row[ci])
            except Exception:
                val = ""

            svg = svg_cells.get((ri, ci))
            if svg:
                svg_norm, ratio = _prepare_svg_for_docx(svg)
                w_in, h_in = _fit_box(float(img_box_w_in), float(img_box_h_in), ratio)
                # Insert a shared fallback PNG and remember the SVG to attach later.
                try:
                    p = cells[ci].paragraphs[0] if cells[ci].paragraphs else cells[ci].add_paragraph()
                    try:
                        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                    except Exception:
                        pass
                    run = p.add_run()
                    ok = False
                    try:
                        run.add_picture(
                            BytesIO(_PNG_1X1_TRANSPARENT),
                            width=Inches(float(w_in)),
                            height=Inches(float(h_in)),
                        )
                        ok = True
                    except Exception:
                        ok = False
                    if ok:
                        svgs_in_order.append(str(svg_norm))
                    else:
                        cells[ci].text = val
                except Exception:
                    cells[ci].text = val
            else:
                try:
                    cells[ci].text = val
                except Exception:
                    pass
            _format_cell(cells[ci])

    buf = BytesIO()
    doc.save(buf)
    raw = buf.getvalue()

    if not svgs_in_order:
        return raw

    return _attach_svgs(raw, svgs_in_order)

def _fit_box(max_w_in: float, max_h_in: float, ratio: float) -> tuple[float, float]:
    """
    Fit a rectangle of aspect ratio `ratio = w/h` into a max box (in inches),
    returning (w_in, h_in). This avoids non-uniform stretching in Word by making
    the picture extents match the SVG viewBox ratio.
    """
    try:
        mw = float(max_w_in)
        mh = float(max_h_in)
        if not (mw > 0 and mh > 0):
            return 1.6, 1.1
        r = float(ratio) if ratio and ratio > 1e-9 else (mw / mh)
        if r >= (mw / mh):
            w = mw
            h = mw / r
        else:
            h = mh
            w = mh * r
        # small safety shrink to avoid edge clipping due to table cell padding
        shrink = 0.98
        return max(0.05, w * shrink), max(0.05, h * shrink)
    except Exception:
        return 1.6, 1.1


def _prepare_svg_for_docx(svg_text: str) -> tuple[str, float]:
    """
    Word's SVG renderer is sensitive to percentage width/height and may stretch/crop.
    Normalize the SVG to:
    - keep viewBox
    - use numeric width/height (matching viewBox width/height) for stable aspect ratio
    - enforce round linecaps/joins (match UI theming closer)
    Returns (normalized_svg, ratio).
    """
    s = (svg_text or "").strip()
    vb = _parse_viewbox(s)
    # Add a small internal padding so structures don't touch table cell borders in Word.
    # Padding is applied by expanding the viewBox (5% per side => +10% overall).
    if vb and vb[2] > 0 and vb[3] > 0:
        try:
            x, y, w0, h0 = vb
            pad_x = w0 * 0.05
            pad_y = h0 * 0.05
            vb = (x - pad_x, y - pad_y, w0 + (2.0 * pad_x), h0 + (2.0 * pad_y))
            vb_txt = f"{vb[0]:.4f} {vb[1]:.4f} {vb[2]:.4f} {vb[3]:.4f}"
            s = _RE_VIEWBOX.sub(lambda m: f'viewBox={m.group(1)}{vb_txt}{m.group(1)}', s, count=1)
        except Exception:
            pass

    ratio = (vb[2] / vb[3]) if (vb and vb[2] > 0 and vb[3] > 0) else 1.0

    # Prefer explicit width/height from viewBox to avoid percentage semantics in Word.
    if vb and vb[2] > 0 and vb[3] > 0:
        w = vb[2]
        h = vb[3]
        s = _patch_svg_root_dims(s, w, h)
    else:
        # Best effort: remove percent dims if present.
        s = _patch_svg_root_dims(s, 480.0, 360.0)

    # Ensure preserveAspectRatio is present (even if Word ignores it, extents match ratio).
    s = _ensure_preserve_aspect_ratio(s)

    # Match the main grid's smooth strokes.
    s = s.replace("stroke-linecap:butt", "stroke-linecap:round")
    s = s.replace("stroke-linecap:square", "stroke-linecap:round")
    s = s.replace("stroke-linejoin:miter", "stroke-linejoin:round")

    return s, (ratio if ratio > 0 else 1.0)


def _parse_viewbox(svg_text: str) -> Optional[tuple[float, float, float, float]]:
    m = _RE_VIEWBOX.search(svg_text or "")
    if not m:
        return None
    try:
        parts = [p for p in re.split(r"[,\s]+", (m.group(2) or "").strip()) if p]
        if len(parts) != 4:
            return None
        x, y, w, h = (float(parts[0]), float(parts[1]), float(parts[2]), float(parts[3]))
        return (x, y, w, h)
    except Exception:
        return None


def _patch_svg_root_dims(svg_text: str, w: float, h: float) -> str:
    def repl(m: re.Match) -> str:
        tag = m.group(0)
        tag = re.sub(r"\bwidth\s*=\s*(['\"]).*?\1", "", tag, flags=re.IGNORECASE)
        tag = re.sub(r"\bheight\s*=\s*(['\"]).*?\1", "", tag, flags=re.IGNORECASE)
        tag = re.sub(r"\s{2,}", " ", tag)
        # Inject px dims for stable rendering in Word.
        ins = f' width="{w:.1f}px" height="{h:.1f}px"'
        return tag[:-1] + ins + ">"

    return _RE_SVG_OPEN.sub(repl, svg_text, count=1)


def _ensure_preserve_aspect_ratio(svg_text: str) -> str:
    def repl(m: re.Match) -> str:
        tag = m.group(0)
        if re.search(r"\bpreserveAspectRatio\s*=", tag, flags=re.IGNORECASE):
            tag = re.sub(
                r"\bpreserveAspectRatio\s*=\s*(['\"]).*?\1",
                "preserveAspectRatio=\"xMidYMid meet\"",
                tag,
                flags=re.IGNORECASE,
                count=1,
            )
            return tag
        return tag[:-1] + " preserveAspectRatio=\"xMidYMid meet\">"

    return _RE_SVG_OPEN.sub(repl, svg_text, count=1)


def _attach_svgs(docx_bytes: bytes, svgs_in_order: List[str]) -> bytes:
    """
    Patch a python-docx generated DOCX to attach SVG payloads to each image run
    via `asvg:svgBlip`, reusing relationships/media parts for identical SVGs.
    """
    try:
        from lxml import etree  # type: ignore
    except Exception as e:
        raise RuntimeError(f"lxml is required for SVG embedding: {type(e).__name__}: {e}")

    etree.register_namespace("asvg", _NS_ASVG)

    zin_buf = BytesIO(docx_bytes)
    with ZipFile(zin_buf, "r") as zin:
        doc_xml = zin.read("word/document.xml")
        rels_xml = zin.read("word/_rels/document.xml.rels")
        types_xml = zin.read("[Content_Types].xml")

        doc_root = etree.fromstring(doc_xml)
        rels_root = etree.fromstring(rels_xml)
        types_root = etree.fromstring(types_xml)

        rel_elems = list(rels_root.findall(f"{{{_NS_REL}}}Relationship"))
        rel_target_by_id: Dict[str, str] = {}
        for rel in rel_elems:
            try:
                rid = rel.get("Id") or ""
                tgt = rel.get("Target") or ""
                if rid:
                    rel_target_by_id[rid] = tgt
            except Exception:
                continue

        # Next relationship id number.
        max_n = 0
        for rel in rel_elems:
            rid = rel.get("Id") or ""
            m = re.match(r"^rId(\d+)$", rid)
            if m:
                max_n = max(max_n, int(m.group(1)))

        ns = {"a": _NS_A, "r": _NS_R}
        all_blips = doc_root.xpath(".//a:blip", namespaces=ns)
        # Patch only blips that currently embed a PNG relationship (our placeholders).
        blips = []
        for b in all_blips:
            try:
                rid = b.get(f"{{{_NS_R}}}embed") or ""
                tgt = (rel_target_by_id.get(rid) or "").lower()
                if tgt.endswith(".png"):
                    blips.append(b)
            except Exception:
                continue
        if not blips:
            return docx_bytes

        # Attach SVGs in order; reuse identical SVG payloads.
        svg_cache: Dict[str, str] = {}  # svg_text -> rId
        svg_media: Dict[str, Tuple[str, bytes]] = {}  # rId -> (filename, bytes)

        def ensure_svg_rel(svg_text: str) -> str:
            nonlocal max_n
            if svg_text in svg_cache:
                return svg_cache[svg_text]
            max_n += 1
            rid = f"rId{max_n}"
            fname = f"image_svg_{len(svg_cache) + 1:05d}.svg"
            svg_cache[svg_text] = rid
            svg_media[rid] = (fname, svg_text.encode("utf-8"))
            rel = etree.SubElement(rels_root, f"{{{_NS_REL}}}Relationship")
            rel.set("Id", rid)
            rel.set("Type", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image")
            rel.set("Target", f"media/{fname}")
            return rid

        # Patch each placeholder blip.
        n = min(len(blips), len(svgs_in_order))
        for i in range(n):
            blip = blips[i]
            svg_text = svgs_in_order[i]
            rid_svg = ensure_svg_rel(svg_text)

            # Ensure <a:extLst> exists.
            extlst = blip.find(f"{{{_NS_A}}}extLst")
            if extlst is None:
                extlst = etree.SubElement(blip, f"{{{_NS_A}}}extLst")

            ext = etree.SubElement(extlst, f"{{{_NS_A}}}ext")
            ext.set("uri", _SVG_EXT_URI)
            svgblip = etree.SubElement(ext, f"{{{_NS_ASVG}}}svgBlip")
            svgblip.set(f"{{{_NS_R}}}embed", rid_svg)

        # Ensure SVG content type is declared.
        have_svg = False
        for d in types_root.findall(f"{{{_NS_CT}}}Default"):
            try:
                if (d.get("Extension") or "").lower() == "svg":
                    have_svg = True
                    break
            except Exception:
                continue
        if not have_svg:
            # Insert near the start for readability (before Overrides if possible).
            default = etree.Element(f"{{{_NS_CT}}}Default")
            default.set("Extension", "svg")
            default.set("ContentType", "image/svg+xml")
            inserted = False
            for idx, child in enumerate(list(types_root)):
                if child.tag == f"{{{_NS_CT}}}Override":
                    types_root.insert(idx, default)
                    inserted = True
                    break
            if not inserted:
                types_root.append(default)

        # Write a new DOCX zip with patched XML and new SVG media parts.
        out_buf = BytesIO()
        with ZipFile(out_buf, "w", compression=ZIP_DEFLATED) as zout:
            replaced = {"word/document.xml", "word/_rels/document.xml.rels", "[Content_Types].xml"}
            for info in zin.infolist():
                name = info.filename
                if name in replaced:
                    continue
                data = zin.read(name)
                zout.writestr(info, data)

            zout.writestr(
                "word/document.xml",
                etree.tostring(doc_root, xml_declaration=True, encoding="UTF-8", standalone="yes"),
            )
            zout.writestr(
                "word/_rels/document.xml.rels",
                etree.tostring(rels_root, xml_declaration=True, encoding="UTF-8", standalone="yes"),
            )
            zout.writestr(
                "[Content_Types].xml",
                etree.tostring(types_root, xml_declaration=True, encoding="UTF-8", standalone="yes"),
            )

            for _rid, (fname, payload) in svg_media.items():
                zout.writestr(f"word/media/{fname}", payload)

        return out_buf.getvalue()