#!/usr/bin/env bash
# Local style gate. Config lives in rustfmt.toml / rustfmt-nightly.toml,
# clippy.toml and [workspace.lints] in Cargo.toml.
# The constraint-to-lint mapping is in docs/rust-constraints-and-clippy.md.
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

STRICT=0
NIGHTLY=0
FIX=0
RUN_TESTS=0
for arg in "$@"; do
  case "$arg" in
    --strict) STRICT=1 ;;
    --nightly) NIGHTLY=1 ;;
    --fix) FIX=1 ;;
    --test) RUN_TESTS=1 ;;
    -h|--help)
      echo "usage: scripts/check-style.sh [--strict] [--nightly] [--fix] [--test]"
      echo "  --strict   treat fmt diffs and clippy warnings as failures"
      echo "  --nightly  also run the Google rustfmt options from rustfmt-nightly.toml"
      echo "  --fix      run cargo fmt --all instead of --check (and nightly fmt if --nightly)"
      echo "  --test     also run cargo test --workspace"
      exit 0 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

status=0
step() { printf '\n== %s ==\n' "$*"; }

step "cargo fmt (stable)"
if [ "$FIX" -eq 1 ]; then
  cargo fmt --all || status=1
else
  if cargo fmt --all -- --check; then
    echo "fmt: clean"
  else
    echo "fmt: pre-existing diffs (see docs/rust-constraints-and-clippy.md §2)"
    if [ "$STRICT" -eq 1 ]; then status=1; fi
  fi
fi

if [ "$NIGHTLY" -eq 1 ]; then
  step "cargo +nightly fmt (Google options)"
  if ! cargo +nightly fmt --version > /dev/null 2>&1; then
    echo "nightly rustfmt not installed; run: rustup component add rustfmt --toolchain nightly"
    if [ "$STRICT" -eq 1 ]; then status=1; fi
  elif [ "$FIX" -eq 1 ]; then
    cargo +nightly fmt --all -- --config-path rustfmt-nightly.toml || status=1
  else
    if cargo +nightly fmt --all -- --check --config-path rustfmt-nightly.toml; then
      echo "nightly fmt: clean"
    else
      echo "nightly fmt: diffs (imports_granularity, hex_literal_case, format_macro_matchers)"
      if [ "$STRICT" -eq 1 ]; then status=1; fi
    fi
  fi
fi

step "cargo clippy --workspace --all-targets"
if [ "$STRICT" -eq 1 ]; then
  CLIPPY_RESULT=0
  cargo clippy --workspace --all-targets --offline -- -D warnings || CLIPPY_RESULT=$?
else
  CLIPPY_RESULT=0
  cargo clippy --workspace --all-targets --offline || CLIPPY_RESULT=$?
fi
if [ "$CLIPPY_RESULT" -eq 0 ]; then
  echo "clippy: passed (warnings, if any, are printed above; baseline in docs/rust-constraints-and-clippy.md §5)"
else
  echo "clippy: failed (baseline: 13 + 1 manifest warning; see docs/rust-constraints-and-clippy.md §5)"
  status=1
fi

if [ "$RUN_TESTS" -eq 1 ]; then
  step "cargo test --workspace"
  cargo test --workspace --offline || status=1
fi

printf '\n'
if [ "$status" -eq 0 ]; then
  echo "style check passed"
else
  echo "style check reported issues (exit $status)"
fi
exit "$status"
