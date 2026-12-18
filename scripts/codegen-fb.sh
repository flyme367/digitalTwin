#!/bin/sh
set -eu

repo=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
flatc=${FLATC:-"$repo/engine-rs/target/flatbuffers-tools/flatc"}
if [ ! -x "$flatc" ]; then
  printf 'Missing flatc compiler at %s\n' "$flatc" >&2
  exit 1
fi
if [ "$("$flatc" --version)" != 'flatc version 25.12.19' ]; then
  printf 'Expected flatc version 25.12.19, got: %s\n' "$("$flatc" --version)" >&2
  exit 1
fi
export FLATC="$flatc"

sh "$repo/engine-rs/crates/protocol/generate_canvas_document.sh"
sh "$repo/engine-rs/crates/protocol/generate_canvas_event.sh"
sh "$repo/engine-rs/crates/protocol/generate_data_feed.sh"
sh "$repo/engine-rs/crates/protocol/generate_scene_snapshot.sh"
sh "$repo/engine-rs/crates/kits/generate.sh"
sh "$repo/engine-rs/crates/charts/generate.sh"
sh "$repo/engine-rs/crates/controls/generate.sh"
sh "$repo/engine-rs/crates/media/generate.sh"
sh "$repo/backend‌/publish/generate-project-wire.sh"
sh "$repo/backend‌/publish/generate-project-catalog.sh"
sh "$repo/backend‌/publish/generate-workspace-scene.sh"

printf '%s\n' 'FlatBuffers codegen complete for all 11 schemas (flatc version 25.12.19).'
