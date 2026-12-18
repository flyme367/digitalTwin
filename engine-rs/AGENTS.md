# Agent instructions: engine-rs

This workspace follows three upstream style texts, stored verbatim (do not paraphrase or
translate them):

- `docs/reference/google-rust-style.md` — Google Rust Style Guide
- `docs/reference/rust-api-guidelines.md` — Rust API Guidelines
- `docs/reference/rust-style-guide.md` — The Rust Style Guide (nightly)

Read `docs/rust-constraints-and-clippy.md` first: it maps each constraint to its Clippy lint,
rustfmt option, or review-only status, and records the current warning baseline.

## When writing or reviewing Rust here

- Cite the upstream section title (verbatim) in review comments instead of inventing a rule.
- Precedence: project conventions → Google guide → official Rust Style Guide / API Guidelines →
  rustfmt defaults. `[chrome]`, `[fuchsia]`, `[android]` sections are codebase-specific and do not
  apply here.
- Library code: API design rules are binding. Application code: strong recommendation, prefer
  simplicity ("Apply API design rules in context").
- Never edit `*_generated.rs` (FlatBuffers output). Their `mod` declarations carry targeted
  `#[allow]` attributes for `clippy::unwrap_used` and `clippy::undocumented_unsafe_blocks`.
- Do not enable `clippy::pedantic` as a group, `rust::unsafe_code`, or `rust::missing_docs`
  globally; see the baseline section in the mapping doc.

## Commands

```
scripts/check-style.sh              # fmt --check + clippy --workspace --all-targets
scripts/check-style.sh --strict     # fail on warnings (use after clearing the baseline)
scripts/check-style.sh --nightly    # Google nightly rustfmt options
scripts/check-style.sh --fix        # cargo fmt --all
scripts/check-style.sh --test       # also cargo test --workspace
```

`rustfmt.toml` is stable-only. `rustfmt-nightly.toml` holds the Google guide's
`imports_granularity = "Module"`, `hex_literal_case = "Lower"` and
`format_macro_matchers = true` (nightly-only).
