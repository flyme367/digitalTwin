#!/bin/sh
set -eu
kits_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
repo=$(CDPATH='' cd -- "$kits_dir/../../.." && pwd)
compiler=${FLATC:-"$repo/engine-rs/target/flatbuffers-tools/flatc"}
if [ "$("$compiler" --version)" != 'flatc version 25.12.19' ]; then
  printf '%s\n' 'Use flatc 25.12.19 for the kit schema.' >&2
  exit 1
fi
schema="$kits_dir/schema/kit.fbs"
rust_dir="$repo/engine-rs/crates/protocol/src"
ts_dir="$repo/backend‌/editor/src/kits/protocol"
rm -rf "$ts_dir"
mkdir -p "$rust_dir" "$ts_dir"
"$compiler" --rust -o "$rust_dir" "$schema"
"$compiler" --ts --gen-object-api -o "$ts_dir" "$schema"
find "$ts_dir" -type f -name '*.ts' | while IFS= read -r file; do
  { printf '%s\n' '// @ts-nocheck'; cat "$file"; } > "$file.tmp"
  mv "$file.tmp" "$file"
done
