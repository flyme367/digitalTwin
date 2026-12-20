# Board CJK font

`NotoSansSC-Regular.otf` is the Simplified Chinese subset distributed by the Noto CJK project:

- Source: https://github.com/notofonts/noto-cjk/blob/main/Sans/SubsetOTF/SC/NotoSansSC-Regular.otf
- License: SIL Open Font License 1.1, included in [OFL.txt](OFL.txt).
- Copyright: font copyright and author information are retained in the original OpenType name table.

Vite publishes the subsetted web font `NotoSansSC-Subset.otf` (~1.56 MB raw / ~1.06 MB Brotli,
covering ASCII, Latin-1, symbols, full GB2312-80 Level-1+Level-2, and all workspace/GIS strings,
generated reproducibly via `python3 scripts/subset-cjk-font.py`) for fast browser WASM loading,
while retaining the full `NotoSansSC-Regular.otf` for the native desktop player and regeneration.
Both retain the original OpenType copyright and SIL OFL 1.1 license. The browser loads the font
when opening a board and registers it with the selected WASM renderer. Offline viewer ZIPs
include the font and license. The CPU renderer also exposes the license through `BoardCanvas.font_license()`.
The built-in egui fonts supply Latin glyphs and this font supplies CJK glyphs.
