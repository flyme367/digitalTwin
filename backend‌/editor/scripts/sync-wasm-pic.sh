#!/bin/sh
set -eu

editor_dir=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
wasm_pic_dir="${WASM_PIC_DIR:-$(CDPATH='' cd -- "$editor_dir/../../../wasm-pic" 2>/dev/null && pwd || true)}"
out_dir="$editor_dir/src/vendor/wasm-pic"

if [ -z "$wasm_pic_dir" ] || [ ! -d "$wasm_pic_dir" ]; then
  printf '%s\n' "wasm-pic directory not found; set WASM_PIC_DIR=/path/to/wasm-pic" >&2
  exit 1
fi

if command -v wasm-pack >/dev/null 2>&1; then
  (cd "$wasm_pic_dir" && wasm-pack build --target web --release)
fi

mkdir -p "$out_dir"
cp -f \
  "$wasm_pic_dir/pkg/package.json" \
  "$wasm_pic_dir/pkg/wasm_utils.js" \
  "$wasm_pic_dir/pkg/wasm_utils.d.ts" \
  "$wasm_pic_dir/pkg/wasm_utils_bg.wasm" \
  "$wasm_pic_dir/pkg/wasm_utils_bg.wasm.d.ts" \
  "$out_dir/"
