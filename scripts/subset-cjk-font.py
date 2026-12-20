#!/usr/bin/env python3
"""
Reproducibly subsets `NotoSansSC-Regular.otf` (7.9 MB, ~65k glyphs) into
`NotoSansSC-Subset.otf` (~1.4 MB raw / ~0.9 MB Brotli) for browser WASM (`egui`).

Coverage:
- Full ASCII, Latin-1 Supplement, General Punctuation, Currency, Letterlike (℃/℉),
  Arrows, Math Operators, Geometric Shapes, CJK Symbols & Punctuation, Fullwidth Forms
- Complete GB2312-80 Level-1 + Level-2 Simplified Chinese (6,763 ideographs)
- Every unique Unicode character used anywhere across the workspace source & GIS datasets
  (`backend‌/editor/src`, `backend‌/kits/map2d/geo`, `backend‌/api/src`, `engine-rs/crates`)

Produces a native OpenType (`OTTO`) font directly parseable by `egui` / `ab_glyph`
(`TwinCanvas::register_font` and `ChartCanvas::register_font`) with zero runtime decoder overhead.
"""

from __future__ import annotations

import pathlib
import subprocess
import sys
import tempfile

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
BACKEND_DIR = REPO_ROOT / "backend\u200c"
FONT_DIR = BACKEND_DIR / "editor/src/vendor/data-wind/fonts"
SRC_FONT = FONT_DIR / "NotoSansSC-Regular.otf"
OUT_FONT = FONT_DIR / "NotoSansSC-Subset.otf"

UNICODE_RANGES = [
    (0x0020, 0x007E),  # Basic Latin (ASCII)
    (0x00A0, 0x00FF),  # Latin-1 Supplement (° ± × ÷ · etc.)
    (0x0370, 0x03FF),  # Greek and Coptic (α β Δ μ π Σ Ω etc.)
    (0x2000, 0x206F),  # General Punctuation (— … ‰ etc.)
    (0x2070, 0x209F),  # Superscripts & Subscripts (² ³ etc.)
    (0x20A0, 0x20CF),  # Currency Symbols (€ ¥ etc.)
    (0x2100, 0x214F),  # Letterlike Symbols (℃ ℉ № etc.)
    (0x2150, 0x218F),  # Number Forms
    (0x2190, 0x21FF),  # Arrows
    (0x2200, 0x22FF),  # Mathematical Operators
    (0x2460, 0x24FF),  # Enclosed Alphanumerics
    (0x2500, 0x25FF),  # Box Drawing, Block Elements & Geometric Shapes
    (0x2600, 0x26FF),  # Miscellaneous Symbols (★ ☆ ☀ ☁ ⚡ etc.)
    (0x3000, 0x303F),  # CJK Symbols & Punctuation
    (0x3300, 0x33FF),  # CJK Compatibility Units (㎡ ㎢ ㎥ ㎞ ㎾ ㎿ ㎐ etc.)
    (0xFF00, 0xFFEF),  # Halfwidth & Fullwidth Forms
]

SCAN_DIRS = [
    BACKEND_DIR / "editor/src",
    BACKEND_DIR / "kits/map2d/geo",
    BACKEND_DIR / "api/src",
    REPO_ROOT / "engine-rs/crates",
]
SCAN_EXTS = {".ts", ".tsx", ".js", ".mjs", ".rs", ".json", ".geojson", ".css", ".html"}


def collect_gb2312_chars() -> set[int]:
    """Collects all valid characters from the GB2312-80 table (incl. 6,763 L1+L2 ideographs)."""
    codepoints: set[int] = set()
    for lead in range(0xA1, 0xF8):
        for trail in range(0xA1, 0xFF):
            try:
                ch = bytes([lead, trail]).decode("gb2312")
                if len(ch) == 1:
                    codepoints.add(ord(ch))
            except UnicodeDecodeError:
                pass
    return codepoints


def collect_workspace_chars() -> set[int]:
    """Scans workspace source files and GIS data so zero repo characters are ever missing."""
    codepoints: set[int] = set()
    for root in SCAN_DIRS:
        if not root.exists():
            continue
        for path in root.rglob("*"):
            if not path.is_file() or path.suffix.lower() not in SCAN_EXTS:
                continue
            if "vendor" in path.parts or "node_modules" in path.parts or "target" in path.parts:
                continue
            try:
                text = path.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            for ch in text:
                cp = ord(ch)
                if cp >= 0x20:
                    codepoints.add(cp)
    return codepoints


def main() -> int:
    if not SRC_FONT.is_file():
        print(f"Source font missing: {SRC_FONT}", file=sys.stderr)
        return 1

    codepoints: set[int] = set()
    for lo, hi in UNICODE_RANGES:
        codepoints.update(range(lo, hi + 1))

    gb2312 = collect_gb2312_chars()
    workspace = collect_workspace_chars()
    codepoints.update(gb2312)
    codepoints.update(workspace)

    print(
        f"Collected codepoints: gb2312={len(gb2312)}, workspace={len(workspace)}, "
        f"union={len(codepoints)}"
    )

    with tempfile.NamedTemporaryFile("w", suffix=".txt", encoding="utf-8", delete=True) as tmp:
        tmp.write("\n".join(f"U+{cp:04X}" for cp in sorted(codepoints)))
        tmp.flush()

        cmd = [
            "uvx",
            "--from",
            "fonttools",
            "pyftsubset",
            str(SRC_FONT),
            f"--unicodes-file={tmp.name}",
            f"--output-file={OUT_FONT}",
            "--name-IDs=*",
            "--layout-features=",
            "--no-hinting",
            "--desubroutinize",
            "--drop-tables+=vhea,vmtx,VORG,DSIG,BASE,GDEF,GPOS,GSUB",
        ]
        print("Running:", " ".join(cmd))
        res = subprocess.run(cmd, check=False)
        if res.returncode != 0:
            return res.returncode

    src_size = SRC_FONT.stat().st_size
    out_size = OUT_FONT.stat().st_size
    pct = (1.0 - out_size / src_size) * 100.0
    print(
        f"Subsetted {SRC_FONT.name}: {src_size:,} B -> {OUT_FONT.name}: {out_size:,} B "
        f"(-{pct:.1f}%)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
