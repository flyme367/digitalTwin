#!/bin/sh
set -eu
controls_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
repo=$(CDPATH='' cd -- "$controls_dir/../../.." && pwd)
compiler=${FLATC:-"$repo/engine-rs/target/flatbuffers-tools/flatc"}
if [ "$("$compiler" --version)" != 'flatc version 25.12.19' ]; then
  printf '%s\n' 'Use flatc 25.12.19 for the control schema.' >&2
  exit 1
fi
schema="$controls_dir/schema/control.fbs"
rust_dir="$repo/engine-rs/crates/protocol/src"
ts_dir="$repo/backend‌/editor/src/controls/protocol"
"$compiler" --rust -o "$rust_dir" "$schema"
"$compiler" --ts --gen-object-api -o "$ts_dir" "$schema"
find "$ts_dir" -type f -name '*.ts' | while IFS= read -r file; do
  if ! head -n 1 "$file" | grep -q '@ts-nocheck'; then
    { printf '%s\n' '// @ts-nocheck - FlatBuffers generated enum or constructor'; cat "$file"; } > "$file.tmp"
    mv "$file.tmp" "$file"
  fi
done
