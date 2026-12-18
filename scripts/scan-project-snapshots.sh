#!/bin/sh
set -eu

# 一次性/按需扫描并补标 MySQL + ObjectStore 中存量项目的 DTPJ/DTCD 快照（Option C）。
# 示例:
#   sh scripts/scan-project-snapshots.sh --domains test.example.com
#   sh scripts/scan-project-snapshots.sh --domains test.example.com --fix --clear-media-urls --include-deleted

BACKEND_DIR=$(printf 'backend\342\200\214')
exec cargo run --locked --manifest-path "${BACKEND_DIR}/api/Cargo.toml" -- scan-snapshots "$@"
