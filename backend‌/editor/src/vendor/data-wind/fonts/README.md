# Board CJK font

`NotoSansSC-Regular.otf` is the Simplified Chinese subset distributed by the Noto CJK project:

- Source: https://github.com/notofonts/noto-cjk/blob/main/Sans/SubsetOTF/SC/NotoSansSC-Regular.otf
- License: SIL Open Font License 1.1, included in [OFL.txt](OFL.txt).
- Copyright: font copyright and author information are retained in the original OpenType name table.

Vite publishes the unmodified font and its license under `fonts/`. The browser loads the font
when opening a board and registers it with the selected WASM renderer. Offline viewer ZIPs
include both files. The CPU renderer also exposes the license through `BoardCanvas.font_license()`.
The built-in egui fonts supply Latin glyphs and this font supplies CJK glyphs.
