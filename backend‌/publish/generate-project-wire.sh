#!/bin/sh
set -eu

publish_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
flatc=${FLATC:-"$publish_dir/../../engine-rs/target/flatbuffers-tools/flatc"}
if [ "$("$flatc" --version)" != 'flatc version 25.12.19' ]; then
  printf '%s\n' 'Use flatc 25.12.19 for the published project schema.' >&2
  exit 1
fi
schema="$publish_dir/schema/published_project.fbs"
"$flatc" --rust -o "$publish_dir/../api/src" "$schema"
ts_dir="$publish_dir/../editor/src/lib/generated/published-project"
rm -rf "$ts_dir"
mkdir -p "$ts_dir"
"$flatc" --ts -o "$ts_dir" "$schema"
find "$ts_dir" -type f -name '*.ts' | while IFS= read -r file; do
  { printf '%s\n' '// @ts-nocheck'; cat "$file"; } > "$file.tmp"
  mv "$file.tmp" "$file"
done
