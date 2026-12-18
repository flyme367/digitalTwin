#!/bin/sh
set -eu
protocol_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
repo=$(CDPATH='' cd -- "$protocol_dir/../../.." && pwd)
compiler=${FLATC:-"$repo/engine-rs/target/flatbuffers-tools/flatc"}
if [ "$("$compiler" --version)" != 'flatc version 25.12.19' ]; then
  printf '%s\n' 'Use flatc 25.12.19 for the canvas document schema.' >&2
  exit 1
fi
schema="$protocol_dir/schema/canvas_document.fbs"
ts_dir="$repo/backend‌/editor/src/lib/generated/canvas-document"
rm -rf "$ts_dir"
mkdir -p "$ts_dir"
"$compiler" --rust -o "$protocol_dir/src" "$schema"
"$compiler" --ts --gen-object-api -o "$ts_dir" "$schema"
find "$ts_dir" -type f -name '*.ts' | while IFS= read -r file; do
  { printf '%s\n' '// @ts-nocheck'; cat "$file"; } > "$file.tmp"
  mv "$file.tmp" "$file"
done
