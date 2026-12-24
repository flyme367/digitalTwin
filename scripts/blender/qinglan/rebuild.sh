#!/usr/bin/env bash
# Build the editable sample in a background Blender instance and compile it with the workbench.
set -euo pipefail
src="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$src/../../.."
if [[ -z "${BLENDER:-}" ]]; then
  BLENDER="$(command -v blender || echo /Applications/Blender.app/Contents/MacOS/Blender)"
fi
if [[ ! -x "$BLENDER" ]]; then
  echo "Set BLENDER to a Blender 5 executable." >&2
  exit 1
fi
kit="$(node -p "require('node:path').resolve('backend\\u200c','kits','gas-station-demo')")"
export OUTPUT="${OUTPUT:-$kit/v2}"
export DOCS="${DOCS:-$PWD/test-results/qinglan-v2}"
export PASSES="${PASSES-home,front,wide,meter,reg,patrol,overview}"
mkdir -p "$DOCS" "$OUTPUT"
node "$src/check-layout.mjs"
node "$src/overlay.cjs"
export TMPCHK="$(mktemp -d "${TMPDIR:-/tmp}/qinglan-camera.XXXXXX")"
trap 'rm -rf -- "$TMPCHK"' EXIT
export BLOCK=0
"$BLENDER" -b --factory-startup --python-exit-code 1 -P "$src/station.py"
export SHOT=movie
if [[ "${REUSE_CLIP:-0}" == "1" ]]; then
  if [[ ! -s "$OUTPUT/inspection.webm" ]]; then
    echo "REUSE_CLIP requires a previous inspection.webm in OUTPUT." >&2
    exit 1
  fi
  export SHOT=rig
fi
"$BLENDER" -b --factory-startup "$DOCS/Qinglan-V2.blend" --python-exit-code 1 -P "$src/inspection.py"
node "$src/project.mjs"
printf '%s\n' "$OUTPUT/editable.dtpj" "$DOCS/Qinglan-V2.blend" "$DOCS/Qinglan-V2-Editable.zip"
