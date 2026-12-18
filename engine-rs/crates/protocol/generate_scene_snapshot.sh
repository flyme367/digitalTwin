#!/bin/sh
set -eu
protocol_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
repo=$(CDPATH='' cd -- "$protocol_dir/../../.." && pwd)
compiler=${FLATC:-"$repo/engine-rs/target/flatbuffers-tools/flatc"}
if [ "$("$compiler" --version)" != 'flatc version 25.12.19' ]; then
  printf '%s\n' 'Use flatc 25.12.19 for the scene snapshot schema.' >&2
  exit 1
fi
schema="$protocol_dir/schema/scene_snapshot.fbs"
"$compiler" --rust -o "$protocol_dir/src" "$schema"
