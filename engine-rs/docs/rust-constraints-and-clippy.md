# Rust style constraints → Clippy / rustfmt

This workspace treats three upstream texts as its style contract. They are stored verbatim
(no paraphrase, no translation) in `docs/reference/`:

| Text | Source | Local copy |
|---|---|---|
| Rust Style Guide (Google) | https://google.github.io/styleguide/rustguide.html | [google-rust-style.md](reference/google-rust-style.md) |
| Rust API Guidelines | https://rust-lang.github.io/api-guidelines/ | [rust-api-guidelines.md](reference/rust-api-guidelines.md) |
| The Rust Style Guide (nightly) | https://doc.rust-lang.org/nightly/style-guide/ | [rust-style-guide.md](reference/rust-style-guide.md) |

## Scope and precedence

Verbatim from the Google guide, section **"Follow public Rust style rules"**:

> Follow the official public Rust style rules to the extent they don't conflict with this style guide.

Verbatim from **"Apply API design rules in context"**:

> For library code, style guide rules that concern API design are binding.
> For application code, the rules on API design are a strong recommendation.

Practical order used here: project conventions → Google guide → official Rust Style Guide /
Rust API Guidelines → rustfmt defaults. Sections tagged `[chrome]`, `[fuchsia]`, `[android]`
in the Google guide are codebase-specific and are **not** applied to this workspace.

## 1. Enforced by Clippy

Configured in `[workspace.lints.clippy]` in `../../Cargo.toml` and inherited by every crate via
`[lints] workspace = true`. All levels are `warn`. `clippy.toml` sets
`allow-unwrap-in-tests = true` and keeps the default `avoid-breaking-exported-api = true`.

| Upstream section title (verbatim) | Clippy lint | Level |
|---|---|---|
| "Accept flexible references for immutable data" / "Functions minimize assumptions about parameters by using generics (C-GENERIC)" | `clippy::borrowed_box`, `clippy::ptr_arg` | warn |
| "Implement known standard library traits instead of custom methods" / "Ad-hoc conversions follow `as_`, `to_`, `into_` conventions (C-CONV)" | `clippy::should_implement_trait` | warn |
| "Naming methods" / "Getter names follow Rust convention (C-GETTER)" | `clippy::wrong_self_convention` | warn |
| "Specific guidance for important traits" / "Types eagerly implement common traits (C-COMMON-TRAITS)" | `clippy::new_without_default` | warn |
| "Implement expected API sets together" / "Methods on collections that produce iterators follow `iter`, `iter_mut`, `into_iter` (C-ITER)" | `clippy::len_without_is_empty` | warn |
| "When and how to write documentation" / "Function docs include error, panic, and safety considerations (C-FAILURE)" | `clippy::missing_panics_doc`, `clippy::missing_errors_doc`, `clippy::missing_safety_doc` | warn |
| "Don't use glob imports" | `clippy::wildcard_imports` | warn |
| "Avoid abbreviations" / "Casing conforms to RFC 430 (C-CASE)" | `clippy::upper_case_acronyms` | warn |
| "Prefer enum over bool in APIs" / "Arguments convey meaning through types, not `bool` or `Option` (C-CUSTOM-TYPE)" | `clippy::fn_params_excessive_bools` | warn |
| "Prefer expect over unwrap" / "Examples use `?`, not `try!`, not `unwrap` (C-QUESTION-MARK)" | `clippy::unwrap_used` | warn (tests allowed) |
| "Unsafe code" / "Function docs include error, panic, and safety considerations (C-FAILURE)" | `clippy::undocumented_unsafe_blocks` | warn |
| "Use the appropriate formatting tool" (Clippy baseline) | `clippy::all` | warn |

Not enabled, on purpose:

- `clippy::exhaustive_enums` corresponds to "Apply `#[non_exhaustive]` to publicly-exposed enums",
  but enabling it emits 38 warnings on hand-written public enums; adding the attribute would force
  wildcard arms in every `match` inside this workspace. It stays a review item.
- `clippy::pedantic` is not enabled as a group: it produced 1000+ warnings on the existing code
  (mostly `cast_possible_truncation`, `used_underscore_binding`, `doc_markdown`). Only the
  pedantic lints listed above are opted in individually.
- `rust::unsafe_code` (816 warnings) and `rust::missing_docs` (449 warnings) are review-only;
  most of the hits are in FlatBuffers-generated modules. The targeted documentation lints above
  cover the actionable part.

## 2. Enforced by rustfmt

`rustfmt.toml` (stable): `max_width = 100`, `edition = "2024"`, `style_edition = "2024"`.
From "Use the appropriate formatting tool" (Google guide) and "Indentation and line width" /
"The default Rust style" (official nightly style guide).

`rustfmt-nightly.toml` (nightly-only, optional) adds the Google guide's remaining options,
verbatim: `imports_granularity = "Module"` ("A `use` statement should import items from one
module"), `hex_literal_case = "Lower"`, `format_macro_matchers = true`.

```
cargo fmt --all
cargo +nightly fmt --all -- --config-path rustfmt-nightly.toml
```

`cargo fmt --all -- --check` currently reports pre-existing diffs (217 hunks across 15 files,
including generated code). Run `cargo fmt --all` once before enabling the fmt gate in CI.

## 3. Generated code

FlatBuffers modules (`*_generated.rs`) are not hand-written code. Their `mod` declarations in
`crates/protocol/src/lib.rs`, `crates/charts/src/lib.rs` and `crates/controls/src/lib.rs` carry
`#[allow(..., clippy::unwrap_used, clippy::undocumented_unsafe_blocks)]` so the workspace lints
apply to hand-written code only. Their generation scripts (`generate*.sh`) are unchanged.

## 4. Review-only constraints

These have no reliable Clippy lint; cite the section title in review comments. Titles below are
verbatim from the three upstream texts.

**Google Rust Style Guide**

- Code organization: "Prefer small crates [chrome]", "Use flat file layout for `rust_library` sources [chrome]",
  "Name source files and leaf modules after the primary user-defined item",
  "Don't implement APIs in non-leaf modules", "A `use` statement should import items from one module",
  "Prefer locally-scoped trait imports", "Qualify calls to top-level functions with a module name",
  "Type names should be imported and used unqualified", "Use the appropriate import mechanism [chrome]"
- Ownership / API: "Avoid `Rc` and `Arc`", "Prefer borrows over deep copies",
  "Iterators vs. owned collections in return types", "Iterators vs. slices in function parameters",
  "Accepting `Into`", "Reporting errors"
- Types / traits: "Newtypes versus type aliases", "Prefer named fields over tuples and non-newtype tuple structs",
  "Add trait implementations when they become necessary", "Use `#[derive()]` if possible",
  "Generics versus `dyn Trait`", "When to define a trait versus an inherent implementation",
  "Extension traits", "Pair important `From` impls with explicit constructor methods",
  "Options structs should implement `Default`"
- Other features: "Handling poison", "Don't use `async` / `.await` [chrome]",
  "Don't start new threads through the Rust standard library [chrome]", "Use `fuchsia_sync::Mutex` [Fuchsia]",
  "Macros", "Getters and setters", "More on accessors that accept closures",
  "Do not access items marked `#[doc(hidden)]` that you don't own", "Use `const` functions responsibly",
  "Avoid overloading for non-mathematical purposes", "Apply `#[non_exhaustive]` to publicly-exposed enums",
  "Apply `#[non_exhaustive]` to public structs with public fields", "`#[must_use]` on functions",
  "`#[must_use]` on types", "Do not run code before `main()`", "No unstable features"
- Implementation: "Don't overuse type inference", "Prefer pattern matching over check-then-unwrap",
  "Don't omit patterns on `non_exhaustive` enums when matching", "Use context strings to clarify assertions",
  "Don't use iterator combinator chains when direct iteration is clearer", "Don't call `panic::catch_unwind`",
  "Prefer `format!` / `write!` for concatenation and substitution", "Use the right per-codebase test framework"

**Rust API Guidelines** (checklist IDs, verbatim)

`C-CASE`, `C-CONV`, `C-GETTER`, `C-ITER`, `C-ITER-TY`, `C-FEATURE`, `C-WORD-ORDER`,
`C-COMMON-TRAITS`, `C-CONV-TRAITS`, `C-COLLECT`, `C-SERDE`, `C-SEND-SYNC`, `C-GOOD-ERR`,
`C-NUM-FMT`, `C-RW-VALUE`, `C-EVOCATIVE`, `C-MACRO-ATTR`, `C-ANYWHERE`, `C-MACRO-VIS`,
`C-MACRO-TY`, `C-CRATE-DOC`, `C-EXAMPLE`, `C-QUESTION-MARK`, `C-FAILURE`, `C-LINK`,
`C-METADATA`, `C-RELNOTES`, `C-HIDDEN`, `C-SMART-PTR`, `C-CONV-SPECIFIC`, `C-METHOD`,
`C-NO-OUT`, `C-OVERLOAD`, `C-DEREF`, `C-CTOR`, `C-INTERMEDIATE`, `C-CALLER-CONTROL`,
`C-GENERIC`, `C-OBJECT`, `C-NEWTYPE`, `C-CUSTOM-TYPE`, `C-BITFLAG`, `C-BUILDER`,
`C-VALIDATE`, `C-DTOR-FAIL`, `C-DTOR-BLOCK`, `C-DEBUG`, `C-DEBUG-NONEMPTY`, `C-SEALED`,
`C-STRUCT-PRIVATE`, `C-NEWTYPE-HIDE`, `C-STRUCT-BOUNDS`, `C-STABLE`, `C-PERMISSIVE`.

**The Rust Style Guide (nightly)**

Formatting is delegated to rustfmt. The non-mechanical parts stay review items:
"Names", "Avoid `#[path]` annotations where possible", "Cargo.toml conventions",
"Guiding principles and rationale", "Rust style editions".

## 5. Baseline after applying this config

Measured with `cargo clippy --workspace --all-targets --offline` on 2026-11-27:

- 13 warnings in hand-written code: `clippy::too_many_arguments` (4), `clippy::type_complexity` (4),
  `clippy::wildcard_imports` (3), `clippy::collapsible_if` (2). These come from `clippy::all`, not
  from the doc-mapped lints. The three `use super::*` imports in `crates/charts/src/paint/` are
  known deviations from "Don't use glob imports" (the guide allows `use super::*` only for inline
  modules).
- 1 cargo manifest warning: `unused dependency digitaltwin-controls` in `crates/charts/Cargo.toml`.
- Before the generated-module allows, the same config produced 484 warnings (248 `unwrap_used` and
  152 `undocumented_unsafe_blocks` were in generated files).

`scripts/check-style.sh` reports these; `--strict` turns them into a hard failure once the
baseline is cleared.
