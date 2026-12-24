//! One-off snapshot scanner & Option C backfill CLI (`digitaltwin-api scan-snapshots`).
//!
//! Scans stored MySQL + ObjectStore `DTPJ`/`DTCD` FlatBuffers snapshots for legacy external
//! domains (supplied via `--domains` or `TEST_IMAGERY_BLOCKED_DOMAINS`) and optionally
//! backfills `is_test_imagery = true` on matching GIS imagery nodes (`--fix`) and/or replaces
//! matched media stream URLs (`--clear-media-urls`).

use std::{collections::BTreeMap, env, path::PathBuf, time::Duration};

use anyhow::{Context, bail};
use axum::body::Bytes;
use digitaltwin_protocol::{
    decode_canvas_document, encode_canvas_document, kit_generated as kit_wire,
};
use digitaltwin_scene::{BoardLayerStack, TwinNodeKind, TwinNodePayload, TwinPropValue};
use flatbuffers::{FlatBufferBuilder, VerifierOptions, WIPOffset};
use sqlx::{FromRow, mysql::MySqlPoolOptions};

use crate::{
    error::ApiError,
    object_store::ObjectStore,
    published_project_generated::{RuntimeKind, RuntimeValue},
    scene::{
        self, FLATBUFFERS_CONTENT_TYPE, TEST_IMAGERY_URL_KEYS, is_blocked_test_imagery_url,
        is_gis_imagery_piece_type, parse_blocked_test_imagery_domains,
        rewrite_dtpj_board_snapshots, validate_dtpj,
    },
};

const LOCAL_MONITOR_SAMPLE_PATH: &str = "resources/园区主干道监控_01.m3u8";
const MAX_RUNTIME_SCAN_DEPTH: usize = 64;

#[derive(Clone, Debug)]
pub(crate) struct SnapshotAuditOptions {
    pub(crate) domains: Vec<String>,
    pub(crate) backfill_test_imagery: bool,
    pub(crate) clear_matched_media_urls: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SnapshotFinding {
    pub(crate) board_id: String,
    pub(crate) board_name: String,
    pub(crate) role: &'static str,
    pub(crate) node_id: String,
    pub(crate) node_name: String,
    pub(crate) category: &'static str,
    pub(crate) field: String,
    pub(crate) matched_value: String,
    pub(crate) already_flagged: bool,
    pub(crate) updated: bool,
}

fn is_truthy_flag(value: &TwinPropValue) -> bool {
    match value {
        TwinPropValue::Bool(true) | TwinPropValue::Int(1) => true,
        TwinPropValue::Str(s) => {
            let trimmed = s.trim();
            trimmed.eq_ignore_ascii_case("true") || trimmed == "1"
        }
        _ => false,
    }
}

fn has_flag_prop(extra_props: &BTreeMap<String, TwinPropValue>) -> bool {
    ["isTestImagery", "is-test-imagery"]
        .iter()
        .any(|key| extra_props.get(*key).is_some_and(is_truthy_flag))
}

fn string_matches_domain(raw: &str, domains: &[String]) -> bool {
    if domains.is_empty() || raw.trim().is_empty() {
        return false;
    }
    if is_blocked_test_imagery_url(raw, domains) {
        return true;
    }
    let lower = raw.to_ascii_lowercase();
    domains.iter().any(|domain| lower.contains(domain))
}

fn looks_like_hls_stream(field: &str, url: &str) -> bool {
    let lower_field = field.to_ascii_lowercase();
    let lower_url = url.to_ascii_lowercase();
    lower_field.contains("hls")
        || lower_url.contains(".m3u8")
        || lower_url.contains("m3u8.php")
        || lower_url.contains("/hls/")
}

#[allow(clippy::too_many_arguments)]
fn audit_node(
    board_id: &str,
    board_name: &str,
    role: &'static str,
    node_id: &str,
    node_name: &str,
    kind: Option<TwinNodeKind>,
    payload: &mut Option<TwinNodePayload>,
    extra_props: &mut BTreeMap<String, TwinPropValue>,
    opts: &SnapshotAuditOptions,
    findings: &mut Vec<SnapshotFinding>,
) -> bool {
    let mut modified = false;
    let is_gis_imagery = kind == Some(TwinNodeKind::GisImagery)
        || matches!(payload, Some(TwinNodePayload::GisImagery { .. }));

    if is_gis_imagery {
        let mut matched_field: Option<(String, String)> = None;
        let mut payload_flagged = false;
        if let Some(TwinNodePayload::GisImagery {
            is_test_imagery,
            url_template,
            ..
        }) = payload.as_ref()
        {
            payload_flagged = *is_test_imagery;
            if let Some(url) = url_template.as_deref()
                && string_matches_domain(url, &opts.domains)
            {
                matched_field = Some(("payload.url_template".to_owned(), url.to_owned()));
            }
        }
        if matched_field.is_none() {
            for key in TEST_IMAGERY_URL_KEYS {
                if let Some(TwinPropValue::Str(val)) = extra_props.get(*key)
                    && string_matches_domain(val, &opts.domains)
                {
                    matched_field = Some((format!("extra_props.{key}"), val.clone()));
                    break;
                }
            }
        }
        if let Some((field, matched_value)) = matched_field {
            let already_flagged = payload_flagged || has_flag_prop(extra_props);
            let mut updated = false;
            if opts.backfill_test_imagery && !already_flagged {
                if let Some(TwinNodePayload::GisImagery {
                    is_test_imagery, ..
                }) = payload.as_mut()
                {
                    *is_test_imagery = true;
                } else {
                    extra_props.insert("isTestImagery".to_owned(), TwinPropValue::Bool(true));
                }
                modified = true;
                updated = true;
            }
            findings.push(SnapshotFinding {
                board_id: board_id.to_owned(),
                board_name: board_name.to_owned(),
                role,
                node_id: node_id.to_owned(),
                node_name: node_name.to_owned(),
                category: "gis_imagery",
                field,
                matched_value,
                already_flagged,
                updated,
            });
        }
        return modified;
    }

    // Non-GIS payloads carrying media URLs (VideoFusion / Panorama).
    match payload.as_mut() {
        Some(TwinNodePayload::VideoFusion { video_url, .. })
            if string_matches_domain(video_url, &opts.domains) =>
        {
            let prev = video_url.clone();
            let mut updated = false;
            if opts.clear_matched_media_urls {
                *video_url = if looks_like_hls_stream("video_url", &prev) {
                    LOCAL_MONITOR_SAMPLE_PATH.to_owned()
                } else {
                    String::new()
                };
                modified = true;
                updated = true;
            }
            findings.push(SnapshotFinding {
                board_id: board_id.to_owned(),
                board_name: board_name.to_owned(),
                role,
                node_id: node_id.to_owned(),
                node_name: node_name.to_owned(),
                category: "media_url",
                field: "payload.video_url".to_owned(),
                matched_value: prev,
                already_flagged: false,
                updated,
            });
        }
        Some(TwinNodePayload::Panorama {
            video_url,
            texture_url,
            ..
        }) => {
            if let Some(url) = video_url.as_mut()
                && string_matches_domain(url, &opts.domains)
            {
                let prev = url.clone();
                let mut updated = false;
                if opts.clear_matched_media_urls {
                    *url = String::new();
                    modified = true;
                    updated = true;
                }
                findings.push(SnapshotFinding {
                    board_id: board_id.to_owned(),
                    board_name: board_name.to_owned(),
                    role,
                    node_id: node_id.to_owned(),
                    node_name: node_name.to_owned(),
                    category: "media_url",
                    field: "payload.video_url".to_owned(),
                    matched_value: prev,
                    already_flagged: false,
                    updated,
                });
            }
            if let Some(url) = texture_url.as_mut()
                && string_matches_domain(url, &opts.domains)
            {
                let prev = url.clone();
                let mut updated = false;
                if opts.clear_matched_media_urls {
                    *url = String::new();
                    modified = true;
                    updated = true;
                }
                findings.push(SnapshotFinding {
                    board_id: board_id.to_owned(),
                    board_name: board_name.to_owned(),
                    role,
                    node_id: node_id.to_owned(),
                    node_name: node_name.to_owned(),
                    category: "media_url",
                    field: "payload.texture_url".to_owned(),
                    matched_value: prev,
                    already_flagged: false,
                    updated,
                });
            }
        }
        _ => {}
    }

    // Scan string properties inside extra_props.
    let keys_to_check: Vec<String> = extra_props.keys().cloned().collect();
    for key in keys_to_check {
        let Some(TwinPropValue::Str(val)) = extra_props.get_mut(&key) else {
            continue;
        };
        if !string_matches_domain(val, &opts.domains) {
            continue;
        }
        let prev = val.clone();
        let mut updated = false;
        if opts.clear_matched_media_urls {
            *val = if looks_like_hls_stream(&key, &prev) {
                LOCAL_MONITOR_SAMPLE_PATH.to_owned()
            } else {
                String::new()
            };
            modified = true;
            updated = true;
        }
        findings.push(SnapshotFinding {
            board_id: board_id.to_owned(),
            board_name: board_name.to_owned(),
            role,
            node_id: node_id.to_owned(),
            node_name: node_name.to_owned(),
            category: "media_url",
            field: format!("extra_props.{key}"),
            matched_value: prev,
            already_flagged: false,
            updated,
        });
    }

    modified
}

const MAX_KIT_BLOB_BYTES: usize = 8 * 1024 * 1024;
const MAX_KIT_SCAN_DEPTH: usize = 48;

fn kit_opt_is_truthy(kind: kit_wire::KitOptValue, table: Option<flatbuffers::Table<'_>>) -> bool {
    let Some(table) = table else {
        return false;
    };
    match kind {
        kit_wire::KitOptValue::KitOptBool => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            unsafe { kit_wire::KitOptBool::init_from_table(table) }.val()
        }
        kit_wire::KitOptValue::KitOptInt => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            unsafe { kit_wire::KitOptInt::init_from_table(table) }.val() == 1
        }
        kit_wire::KitOptValue::KitOptStr => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            let s = unsafe { kit_wire::KitOptStr::init_from_table(table) }
                .val()
                .unwrap_or("")
                .trim();
            s.eq_ignore_ascii_case("true") || s == "1"
        }
        _ => false,
    }
}

fn kit_entries_have_test_flag(
    entries: Option<
        flatbuffers::Vector<'_, flatbuffers::ForwardsUOffset<kit_wire::KitOptionEntry<'_>>>,
    >,
) -> bool {
    entries.is_some_and(|list| {
        list.iter().any(|entry| {
            matches!(entry.key(), "isTestImagery" | "is-test-imagery")
                && kit_opt_is_truthy(entry.val_type(), entry.val())
        })
    })
}

fn copy_kit_opt_value<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    kind: kit_wire::KitOptValue,
    table: Option<flatbuffers::Table<'_>>,
    clear_media: Option<&str>,
    depth: usize,
) -> (
    kit_wire::KitOptValue,
    Option<WIPOffset<flatbuffers::UnionWIPOffset>>,
) {
    if depth > MAX_KIT_SCAN_DEPTH {
        return (kit_wire::KitOptValue::NONE, None);
    }
    let Some(table) = table else {
        return (kit_wire::KitOptValue::NONE, None);
    };
    match kind {
        kit_wire::KitOptValue::KitOptBool => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            let val = unsafe { kit_wire::KitOptBool::init_from_table(table) }.val();
            let off = kit_wire::KitOptBool::create(fbb, &kit_wire::KitOptBoolArgs { val });
            (
                kit_wire::KitOptValue::KitOptBool,
                Some(off.as_union_value()),
            )
        }
        kit_wire::KitOptValue::KitOptInt => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            let val = unsafe { kit_wire::KitOptInt::init_from_table(table) }.val();
            let off = kit_wire::KitOptInt::create(fbb, &kit_wire::KitOptIntArgs { val });
            (kit_wire::KitOptValue::KitOptInt, Some(off.as_union_value()))
        }
        kit_wire::KitOptValue::KitOptFloat => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            let val = unsafe { kit_wire::KitOptFloat::init_from_table(table) }.val();
            let off = kit_wire::KitOptFloat::create(fbb, &kit_wire::KitOptFloatArgs { val });
            (
                kit_wire::KitOptValue::KitOptFloat,
                Some(off.as_union_value()),
            )
        }
        kit_wire::KitOptValue::KitOptStr => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            let orig = unsafe { kit_wire::KitOptStr::init_from_table(table) }
                .val()
                .unwrap_or_default();
            let val = fbb.create_string(clear_media.unwrap_or(orig));
            let off = kit_wire::KitOptStr::create(fbb, &kit_wire::KitOptStrArgs { val: Some(val) });
            (kit_wire::KitOptValue::KitOptStr, Some(off.as_union_value()))
        }
        kit_wire::KitOptValue::KitOptFile => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            let orig = unsafe { kit_wire::KitOptFile::init_from_table(table) };
            let opt_type = orig.opt_type().map(|s| fbb.create_string(s));
            let relative_path = clear_media
                .map(|s| fbb.create_string(s))
                .or_else(|| orig.relative_path().map(|s| fbb.create_string(s)));
            let element_path = orig.element_path().map(|s| fbb.create_string(s));
            let relative_dir = orig.relative_dir().map(|s| fbb.create_string(s));
            let off = kit_wire::KitOptFile::create(
                fbb,
                &kit_wire::KitOptFileArgs {
                    opt_type,
                    relative_path,
                    element_path,
                    relative_dir,
                },
            );
            (
                kit_wire::KitOptValue::KitOptFile,
                Some(off.as_union_value()),
            )
        }
        kit_wire::KitOptValue::KitOptVec => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            let orig = unsafe { kit_wire::KitOptVec::init_from_table(table) };
            let boxes: Vec<_> = orig
                .items()
                .into_iter()
                .flatten()
                .filter_map(|item| {
                    let (vt, vv) =
                        copy_kit_opt_value(fbb, item.val_type(), item.val(), None, depth + 1);
                    vv.map(|v| {
                        kit_wire::KitOptValueBox::create(
                            fbb,
                            &kit_wire::KitOptValueBoxArgs {
                                val_type: vt,
                                val: Some(v),
                            },
                        )
                    })
                })
                .collect();
            let items = fbb.create_vector(&boxes);
            let off =
                kit_wire::KitOptVec::create(fbb, &kit_wire::KitOptVecArgs { items: Some(items) });
            (kit_wire::KitOptValue::KitOptVec, Some(off.as_union_value()))
        }
        kit_wire::KitOptValue::KitOptMap => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            let orig = unsafe { kit_wire::KitOptMap::init_from_table(table) };
            let copied: Vec<_> = orig
                .entries()
                .into_iter()
                .flatten()
                .filter_map(|entry| {
                    let (vt, vv) =
                        copy_kit_opt_value(fbb, entry.val_type(), entry.val(), None, depth + 1);
                    vv.map(|v| {
                        let k = fbb.create_string(entry.key());
                        kit_wire::KitOptionEntry::create(
                            fbb,
                            &kit_wire::KitOptionEntryArgs {
                                key: Some(k),
                                val_type: vt,
                                val: Some(v),
                            },
                        )
                    })
                })
                .collect();
            let entries = fbb.create_vector(&copied);
            let off = kit_wire::KitOptMap::create(
                fbb,
                &kit_wire::KitOptMapArgs {
                    entries: Some(entries),
                },
            );
            (kit_wire::KitOptValue::KitOptMap, Some(off.as_union_value()))
        }
        _ => (kit_wire::KitOptValue::NONE, None),
    }
}

fn copy_kit_fill<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    fill: kit_wire::KitFillStyle<'_>,
) -> WIPOffset<kit_wire::KitFillStyle<'a>> {
    let stops = fill.gradient_stops().map(|vec| {
        let items: Vec<_> = vec
            .iter()
            .map(|s| kit_wire::KitGradientStop::new(s.color(), s.position()))
            .collect();
        fbb.create_vector(&items)
    });
    let bg_image_key = fill.bg_image_key().map(|s| fbb.create_string(s));
    let nine_patch = fill
        .nine_patch()
        .map(|np| kit_wire::KitNinePatch::new(np.top(), np.right(), np.bottom(), np.left()));
    kit_wire::KitFillStyle::create(
        fbb,
        &kit_wire::KitFillStyleArgs {
            bg_color: fill.bg_color(),
            gradient_angle_deg: fill.gradient_angle_deg(),
            gradient_stops: stops,
            bg_image_key,
            bg_fit: fill.bg_fit(),
            nine_patch: nine_patch.as_ref(),
            border_color: fill.border_color(),
            border_width: fill.border_width(),
            border_style: fill.border_style(),
            border_radius: fill.border_radius(),
        },
    )
}

fn copy_kit_text_style<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    ts: kit_wire::KitTextStyle<'_>,
) -> WIPOffset<kit_wire::KitTextStyle<'a>> {
    kit_wire::KitTextStyle::create(
        fbb,
        &kit_wire::KitTextStyleArgs {
            size: ts.size(),
            color: ts.color(),
            bold: ts.bold(),
            italic: ts.italic(),
            underline: ts.underline(),
            strike: ts.strike(),
            letter_spacing: ts.letter_spacing(),
            line_height: ts.line_height(),
            align: ts.align(),
            v_align: ts.v_align(),
            glow_color: ts.glow_color(),
            glow_blur: ts.glow_blur(),
            offset_x: ts.offset_x(),
            offset_y: ts.offset_y(),
        },
    )
}

fn copy_kit_button_state<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    bs: kit_wire::KitButtonStateStyle<'_>,
) -> WIPOffset<kit_wire::KitButtonStateStyle<'a>> {
    let fill = bs.fill().map(|f| copy_kit_fill(fbb, f));
    let text = bs.text().map(|t| copy_kit_text_style(fbb, t));
    kit_wire::KitButtonStateStyle::create(fbb, &kit_wire::KitButtonStateStyleArgs { fill, text })
}

fn copy_kit_items<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    items: flatbuffers::Vector<'_, flatbuffers::ForwardsUOffset<kit_wire::KitItem<'_>>>,
) -> WIPOffset<flatbuffers::Vector<'a, flatbuffers::ForwardsUOffset<kit_wire::KitItem<'a>>>> {
    let copied: Vec<_> = items
        .iter()
        .map(|it| {
            let label = it.label().map(|s| fbb.create_string(s));
            let value = it.value().map(|s| fbb.create_string(s));
            let icon_key = it.icon_key().map(|s| fbb.create_string(s));
            kit_wire::KitItem::create(
                fbb,
                &kit_wire::KitItemArgs {
                    label,
                    value,
                    icon_key,
                    selected: it.selected(),
                    ratio: it.ratio(),
                    color: it.color(),
                },
            )
        })
        .collect();
    fbb.create_vector(&copied)
}

fn extract_kit_entry_url(entry: kit_wire::KitOptionEntry<'_>) -> Option<&str> {
    let table = entry.val()?;
    match entry.val_type() {
        kit_wire::KitOptValue::KitOptStr => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            unsafe { kit_wire::KitOptStr::init_from_table(table) }.val()
        }
        kit_wire::KitOptValue::KitOptFile => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            unsafe { kit_wire::KitOptFile::init_from_table(table) }.relative_path()
        }
        _ => None,
    }
}

#[allow(clippy::too_many_arguments)]
fn audit_and_copy_kit_piece<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    piece: kit_wire::KitPiece3d<'_>,
    board_id: &str,
    board_name: &str,
    layer_id: &str,
    opts: &SnapshotAuditOptions,
    findings: &mut Vec<SnapshotFinding>,
    modified: &mut bool,
    depth: usize,
) -> WIPOffset<kit_wire::KitPiece3d<'a>> {
    let piece_id = piece.uid().unwrap_or(layer_id);
    let piece_name = piece.name().unwrap_or("");
    let is_gis = is_gis_imagery_piece_type(piece.piece_type());

    let mut need_test_flag_backfill = false;
    if is_gis {
        let mut matched: Option<(String, String)> = None;
        for entry in piece.options().into_iter().flatten() {
            let key = entry.key();
            if (TEST_IMAGERY_URL_KEYS.contains(&key)
                || entry.val_type() == kit_wire::KitOptValue::KitOptFile)
                && let Some(url) = extract_kit_entry_url(entry)
                && string_matches_domain(url, &opts.domains)
            {
                matched = Some((
                    format!("kit_blobs[{layer_id}].options.{key}"),
                    url.to_owned(),
                ));
                break;
            }
        }
        if matched.is_none() {
            for st in piece.states_options().into_iter().flatten() {
                for entry in st.options().into_iter().flatten() {
                    let key = entry.key();
                    if (TEST_IMAGERY_URL_KEYS.contains(&key)
                        || entry.val_type() == kit_wire::KitOptValue::KitOptFile)
                        && let Some(url) = extract_kit_entry_url(entry)
                        && string_matches_domain(url, &opts.domains)
                    {
                        matched = Some((
                            format!(
                                "kit_blobs[{layer_id}].states_options.{}.{key}",
                                st.state_key()
                            ),
                            url.to_owned(),
                        ));
                        break;
                    }
                }
                if matched.is_some() {
                    break;
                }
            }
        }
        if let Some((field, matched_value)) = matched {
            let already_flagged = kit_entries_have_test_flag(piece.options())
                || piece
                    .states_options()
                    .into_iter()
                    .flatten()
                    .any(|st| kit_entries_have_test_flag(st.options()));
            let mut updated = false;
            if opts.backfill_test_imagery && !already_flagged {
                need_test_flag_backfill = true;
                *modified = true;
                updated = true;
            }
            findings.push(SnapshotFinding {
                board_id: board_id.to_owned(),
                board_name: board_name.to_owned(),
                role: "kit_blob",
                node_id: piece_id.to_owned(),
                node_name: piece_name.to_owned(),
                category: "gis_imagery",
                field,
                matched_value,
                already_flagged,
                updated,
            });
        }
    }

    let mut copied_opts = Vec::new();
    let mut saw_test_flag_key = false;
    for entry in piece.options().into_iter().flatten() {
        let key = entry.key();
        let mut clear_val: Option<String> = None;
        if !is_gis
            && let Some(url) = extract_kit_entry_url(entry)
            && string_matches_domain(url, &opts.domains)
        {
            let mut updated = false;
            if opts.clear_matched_media_urls {
                clear_val = Some(if looks_like_hls_stream(key, url) {
                    LOCAL_MONITOR_SAMPLE_PATH.to_owned()
                } else {
                    String::new()
                });
                *modified = true;
                updated = true;
            }
            findings.push(SnapshotFinding {
                board_id: board_id.to_owned(),
                board_name: board_name.to_owned(),
                role: "kit_blob",
                node_id: piece_id.to_owned(),
                node_name: piece_name.to_owned(),
                category: "media_url",
                field: format!("kit_blobs[{layer_id}].options.{key}"),
                matched_value: url.to_owned(),
                already_flagged: false,
                updated,
            });
        }
        if need_test_flag_backfill && matches!(key, "isTestImagery" | "is-test-imagery") {
            saw_test_flag_key = true;
            let k = fbb.create_string(key);
            let b = kit_wire::KitOptBool::create(fbb, &kit_wire::KitOptBoolArgs { val: true });
            copied_opts.push(kit_wire::KitOptionEntry::create(
                fbb,
                &kit_wire::KitOptionEntryArgs {
                    key: Some(k),
                    val_type: kit_wire::KitOptValue::KitOptBool,
                    val: Some(b.as_union_value()),
                },
            ));
            continue;
        }
        let (vt, vv) =
            copy_kit_opt_value(fbb, entry.val_type(), entry.val(), clear_val.as_deref(), 0);
        if let Some(v) = vv {
            let k = fbb.create_string(key);
            copied_opts.push(kit_wire::KitOptionEntry::create(
                fbb,
                &kit_wire::KitOptionEntryArgs {
                    key: Some(k),
                    val_type: vt,
                    val: Some(v),
                },
            ));
        }
    }
    if need_test_flag_backfill && !saw_test_flag_key {
        let k = fbb.create_string("isTestImagery");
        let b = kit_wire::KitOptBool::create(fbb, &kit_wire::KitOptBoolArgs { val: true });
        copied_opts.push(kit_wire::KitOptionEntry::create(
            fbb,
            &kit_wire::KitOptionEntryArgs {
                key: Some(k),
                val_type: kit_wire::KitOptValue::KitOptBool,
                val: Some(b.as_union_value()),
            },
        ));
    }

    let options_off = if copied_opts.is_empty() && piece.options().is_none() {
        None
    } else {
        Some(fbb.create_vector(&copied_opts))
    };

    let states_off = piece.states_options().map(|states| {
        let copied_states: Vec<_> = states
            .iter()
            .map(|st| {
                let sk = fbb.create_string(st.state_key());
                let entries: Vec<_> = st
                    .options()
                    .into_iter()
                    .flatten()
                    .filter_map(|entry| {
                        let key = entry.key();
                        let mut clear_val: Option<String> = None;
                        if !is_gis
                            && let Some(url) = extract_kit_entry_url(entry)
                            && string_matches_domain(url, &opts.domains)
                        {
                            let mut updated = false;
                            if opts.clear_matched_media_urls {
                                clear_val = Some(if looks_like_hls_stream(key, url) {
                                    LOCAL_MONITOR_SAMPLE_PATH.to_owned()
                                } else {
                                    String::new()
                                });
                                *modified = true;
                                updated = true;
                            }
                            findings.push(SnapshotFinding {
                                board_id: board_id.to_owned(),
                                board_name: board_name.to_owned(),
                                role: "kit_blob",
                                node_id: piece_id.to_owned(),
                                node_name: piece_name.to_owned(),
                                category: "media_url",
                                field: format!(
                                    "kit_blobs[{layer_id}].states_options.{}.{key}",
                                    st.state_key()
                                ),
                                matched_value: url.to_owned(),
                                already_flagged: false,
                                updated,
                            });
                        }
                        let (vt, vv) = copy_kit_opt_value(
                            fbb,
                            entry.val_type(),
                            entry.val(),
                            clear_val.as_deref(),
                            0,
                        );
                        vv.map(|v| {
                            let k = fbb.create_string(key);
                            kit_wire::KitOptionEntry::create(
                                fbb,
                                &kit_wire::KitOptionEntryArgs {
                                    key: Some(k),
                                    val_type: vt,
                                    val: Some(v),
                                },
                            )
                        })
                    })
                    .collect();
                let opts_vec = fbb.create_vector(&entries);
                kit_wire::KitStateOptionsEntry::create(
                    fbb,
                    &kit_wire::KitStateOptionsEntryArgs {
                        state_key: Some(sk),
                        options: Some(opts_vec),
                    },
                )
            })
            .collect();
        fbb.create_vector(&copied_states)
    });

    let children_off = if depth < MAX_KIT_SCAN_DEPTH {
        piece.pieces().map(|children| {
            let copied_children: Vec<_> = children
                .iter()
                .map(|child| {
                    audit_and_copy_kit_piece(
                        fbb,
                        child,
                        board_id,
                        board_name,
                        layer_id,
                        opts,
                        findings,
                        modified,
                        depth + 1,
                    )
                })
                .collect();
            fbb.create_vector(&copied_children)
        })
    } else {
        None
    };

    let uid = piece.uid().map(|s| fbb.create_string(s));
    let name = piece.name().map(|s| fbb.create_string(s));
    let piece_type = fbb.create_string(piece.piece_type());
    kit_wire::KitPiece3d::create(
        fbb,
        &kit_wire::KitPiece3dArgs {
            uid,
            name,
            piece_type: Some(piece_type),
            options: options_off,
            states_options: states_off,
            pieces: children_off,
        },
    )
}

fn audit_kit_blob(
    board_id: &str,
    board_name: &str,
    layer_id: &str,
    bytes: &mut Vec<u8>,
    opts: &SnapshotAuditOptions,
    findings: &mut Vec<SnapshotFinding>,
) -> bool {
    if bytes.len() < 8 || !kit_wire::kit_snapshot_buffer_has_identifier(bytes) {
        return false;
    }
    let verifier = VerifierOptions {
        max_depth: 64,
        max_tables: 16_384,
        max_apparent_size: MAX_KIT_BLOB_BYTES,
        ..VerifierOptions::default()
    };
    let Ok(snapshot) = kit_wire::root_as_kit_snapshot_with_opts(&verifier, bytes) else {
        return false;
    };
    if snapshot.kind() != kit_wire::KitKind::Scene3D {
        return false;
    }
    let Some(scene3d) = snapshot.scene3d() else {
        return false;
    };

    let mut fbb = FlatBufferBuilder::new();
    let mut modified = false;

    let copied_pieces = scene3d.pieces().map(|pieces| {
        let items: Vec<_> = pieces
            .iter()
            .map(|p| {
                audit_and_copy_kit_piece(
                    &mut fbb,
                    p,
                    board_id,
                    board_name,
                    layer_id,
                    opts,
                    findings,
                    &mut modified,
                    0,
                )
            })
            .collect();
        fbb.create_vector(&items)
    });

    if !modified {
        return false;
    }

    let scene3d_opts = scene3d.options().map(|entries| {
        let items: Vec<_> = entries
            .iter()
            .filter_map(|entry| {
                let (vt, vv) = copy_kit_opt_value(&mut fbb, entry.val_type(), entry.val(), None, 0);
                vv.map(|v| {
                    let k = fbb.create_string(entry.key());
                    kit_wire::KitOptionEntry::create(
                        &mut fbb,
                        &kit_wire::KitOptionEntryArgs {
                            key: Some(k),
                            val_type: vt,
                            val: Some(v),
                        },
                    )
                })
            })
            .collect();
        fbb.create_vector(&items)
    });
    let wtype = fbb.create_string(scene3d.widget_type());
    let base_url = scene3d.base_assets_url().map(|s| fbb.create_string(s));
    let new_scene3d = kit_wire::KitScene3d::create(
        &mut fbb,
        &kit_wire::KitScene3dArgs {
            widget_type: Some(wtype),
            base_assets_url: base_url,
            options: scene3d_opts,
            pieces: copied_pieces,
        },
    );

    let fill = snapshot.fill().map(|f| copy_kit_fill(&mut fbb, f));
    let text_style = snapshot
        .text_style()
        .map(|t| copy_kit_text_style(&mut fbb, t));
    let text = snapshot.text().map(|s| fbb.create_string(s));
    let subtext = snapshot.subtext().map(|s| fbb.create_string(s));
    let value = snapshot.value().map(|s| fbb.create_string(s));
    let unit = snapshot.unit().map(|s| fbb.create_string(s));
    let unit_style = snapshot
        .unit_style()
        .map(|t| copy_kit_text_style(&mut fbb, t));
    let hover_style = snapshot
        .hover_style()
        .map(|s| copy_kit_button_state(&mut fbb, s));
    let active_style = snapshot
        .active_style()
        .map(|s| copy_kit_button_state(&mut fbb, s));
    let items = snapshot.items().map(|v| copy_kit_items(&mut fbb, v));
    let weather_city = snapshot.weather_city().map(|s| fbb.create_string(s));
    let weather_condition = snapshot.weather_condition().map(|s| fbb.create_string(s));
    let weather_temp = snapshot.weather_temp().map(|s| fbb.create_string(s));
    let weather_wind = snapshot.weather_wind().map(|s| fbb.create_string(s));
    let weather_icon_key = snapshot.weather_icon_key().map(|s| fbb.create_string(s));
    let table_columns = snapshot.table_columns().map(|cols| {
        let items: Vec<_> = cols.iter().map(|c| fbb.create_string(c)).collect();
        fbb.create_vector(&items)
    });
    let table_rows = snapshot.table_rows().map(|rows| {
        let items: Vec<_> = rows
            .iter()
            .map(|r| {
                let cells = r.cells().map(|cs| {
                    let items: Vec<_> = cs.iter().map(|c| fbb.create_string(c)).collect();
                    fbb.create_vector(&items)
                });
                kit_wire::KitTableRow::create(&mut fbb, &kit_wire::KitTableRowArgs { cells })
            })
            .collect();
        fbb.create_vector(&items)
    });
    let table_index_title = snapshot.table_index_title().map(|s| fbb.create_string(s));
    let table_header_fill = snapshot
        .table_header_fill()
        .map(|f| copy_kit_fill(&mut fbb, f));
    let table_header_text = snapshot
        .table_header_text()
        .map(|t| copy_kit_text_style(&mut fbb, t));
    let item_default_fill = snapshot
        .item_default_fill()
        .map(|f| copy_kit_fill(&mut fbb, f));
    let main_element_image_key = snapshot
        .main_element_image_key()
        .map(|s| fbb.create_string(s));
    let kpi_items = snapshot.kpi_items().map(|v| copy_kit_items(&mut fbb, v));
    let kpi_title_style = snapshot
        .kpi_title_style()
        .map(|t| copy_kit_text_style(&mut fbb, t));
    let kpi_value_style = snapshot
        .kpi_value_style()
        .map(|t| copy_kit_text_style(&mut fbb, t));
    let menu_bg_image_key = snapshot.menu_bg_image_key().map(|s| fbb.create_string(s));
    let menu_icon_key = snapshot.menu_icon_key().map(|s| fbb.create_string(s));
    let shape_svg_path = snapshot.shape_svg_path().map(|s| fbb.create_string(s));

    let root = kit_wire::KitSnapshot::create(
        &mut fbb,
        &kit_wire::KitSnapshotArgs {
            kind: snapshot.kind(),
            design_width: snapshot.design_width(),
            design_height: snapshot.design_height(),
            visible: snapshot.visible(),
            pass_through: snapshot.pass_through(),
            fill,
            text_style,
            text,
            subtext,
            value,
            unit,
            unit_style,
            hover_style,
            active_style,
            checked: snapshot.checked(),
            show_hover: snapshot.show_hover(),
            show_selected: snapshot.show_selected(),
            items,
            active_index: snapshot.active_index(),
            rows_count: snapshot.rows_count(),
            cols_count: snapshot.cols_count(),
            item_gap_x: snapshot.item_gap_x(),
            item_gap_y: snapshot.item_gap_y(),
            tab_position: snapshot.tab_position(),
            tab_width: snapshot.tab_width(),
            tab_height: snapshot.tab_height(),
            mask_color: snapshot.mask_color(),
            weather_city,
            weather_condition,
            weather_temp,
            weather_wind,
            weather_icon_key,
            weather_column: snapshot.weather_column(),
            weather_reverse: snapshot.weather_reverse(),
            weather_icon_size: snapshot.weather_icon_size(),
            table_columns,
            table_rows,
            table_show_index: snapshot.table_show_index(),
            table_index_title,
            table_header_height: snapshot.table_header_height(),
            table_row_height: snapshot.table_row_height(),
            table_row_gap: snapshot.table_row_gap(),
            table_header_fill,
            table_header_text,
            table_odd_bg: snapshot.table_odd_bg(),
            table_even_bg: snapshot.table_even_bg(),
            table_grid_color: snapshot.table_grid_color(),
            flip_digits: snapshot.flip_digits(),
            trend_direction: snapshot.trend_direction(),
            shape_kind: snapshot.shape_kind(),
            page_index: snapshot.page_index(),
            page_count: snapshot.page_count(),
            show_pager: snapshot.show_pager(),
            single_line: snapshot.single_line(),
            item_default_fill,
            main_element_image_key,
            main_element_width: snapshot.main_element_width(),
            main_element_height: snapshot.main_element_height(),
            main_element_offset_x: snapshot.main_element_offset_x(),
            main_element_offset_y: snapshot.main_element_offset_y(),
            kpi_items,
            kpi_title_style,
            kpi_value_style,
            menu_bg_image_key,
            menu_icon_key,
            animation_speed: snapshot.animation_speed(),
            animate_enabled: snapshot.animate_enabled(),
            control_min: snapshot.control_min(),
            control_max: snapshot.control_max(),
            control_value: snapshot.control_value(),
            control_ratio: snapshot.control_ratio(),
            control_flags: snapshot.control_flags(),
            control_radius: snapshot.control_radius(),
            control_size: snapshot.control_size(),
            control_border_width: snapshot.control_border_width(),
            control_offset_x: snapshot.control_offset_x(),
            control_offset_y: snapshot.control_offset_y(),
            control_pad_top: snapshot.control_pad_top(),
            control_pad_right: snapshot.control_pad_right(),
            control_pad_bottom: snapshot.control_pad_bottom(),
            control_pad_left: snapshot.control_pad_left(),
            cal_year: snapshot.cal_year(),
            cal_month: snapshot.cal_month(),
            cal_first_weekday: snapshot.cal_first_weekday(),
            cal_days_in_month: snapshot.cal_days_in_month(),
            cal_today: snapshot.cal_today(),
            scene3d: Some(new_scene3d),
            shape_svg_path,
            shape_line_arrow_start: snapshot.shape_line_arrow_start(),
            shape_line_arrow_end: snapshot.shape_line_arrow_end(),
            shape_anim_kind: snapshot.shape_anim_kind(),
        },
    );
    kit_wire::finish_kit_snapshot_buffer(&mut fbb, root);
    *bytes = fbb.finished_data().to_vec();
    true
}

fn audit_board_stack(
    board_id: &str,
    board_name: &str,
    role: &'static str,
    stack: &mut BoardLayerStack,
    opts: &SnapshotAuditOptions,
    findings: &mut Vec<SnapshotFinding>,
) -> bool {
    let mut modified = false;
    if let Some(ref mut twin) = stack.twin_scene_doc {
        for node in &mut twin.nodes {
            if audit_node(
                board_id,
                board_name,
                role,
                &node.id,
                &node.name,
                Some(node.kind),
                &mut node.payload,
                &mut node.extra_props,
                opts,
                findings,
            ) {
                modified = true;
            }
        }
    }
    for layer in &mut stack.layers {
        if let Some(ref mut ext) = layer.node_ext
            && audit_node(
                board_id,
                board_name,
                role,
                &layer.id,
                &layer.name,
                ext.node_kind,
                &mut ext.payload,
                &mut ext.extra_props,
                opts,
                findings,
            )
        {
            modified = true;
        }
        if let Some(ref mut child_stack) = layer.twin_scene
            && audit_board_stack(board_id, board_name, "nested", child_stack, opts, findings)
        {
            modified = true;
        }
    }
    modified
}

fn scan_runtime_value(
    rv: RuntimeValue<'_>,
    path: &str,
    depth: usize,
    domains: &[String],
    findings: &mut Vec<SnapshotFinding>,
) {
    if depth > MAX_RUNTIME_SCAN_DEPTH {
        return;
    }
    if rv.kind() == RuntimeKind::Text
        && let Some(s) = rv.text()
        && string_matches_domain(s, domains)
    {
        findings.push(SnapshotFinding {
            board_id: String::new(),
            board_name: String::new(),
            role: "runtime",
            node_id: String::new(),
            node_name: String::new(),
            category: "runtime_string",
            field: path.to_owned(),
            matched_value: s.to_owned(),
            already_flagged: false,
            updated: false,
        });
    }
    if let Some(items) = rv.items() {
        for (i, item) in items.iter().enumerate() {
            scan_runtime_value(item, &format!("{path}[{i}]"), depth + 1, domains, findings);
        }
    }
    if let Some(fields) = rv.fields() {
        for entry in fields {
            scan_runtime_value(
                entry.value(),
                &format!("{path}.{}", entry.name()),
                depth + 1,
                domains,
                findings,
            );
        }
    }
}

pub(crate) fn audit_and_optionally_rewrite_dtpj(
    bytes: &[u8],
    opts: &SnapshotAuditOptions,
) -> Result<(Vec<SnapshotFinding>, Option<Vec<u8>>), ApiError> {
    let project = validate_dtpj(bytes)?;
    let mut findings = Vec::new();
    let mut replacements: Vec<Option<Vec<u8>>> = Vec::with_capacity(project.boards().len());
    let mut any_modified = false;

    for board in project.boards() {
        let board_id = board.id().to_owned();
        let board_name = board.name().to_owned();
        let mut decoded = decode_canvas_document(board.canvas_snapshot().bytes())
            .map_err(|err| ApiError::InvalidDetail(format!("DTCD 场景快照无效: {err}")))?;

        let mut board_modified = false;
        if audit_board_stack(
            &board_id,
            &board_name,
            "active",
            &mut decoded.document.active_board,
            opts,
            &mut findings,
        ) {
            board_modified = true;
        }
        if let Some(ref mut fore) = decoded.document.foreboard
            && audit_board_stack(
                &board_id,
                &board_name,
                "foreboard",
                fore,
                opts,
                &mut findings,
            )
        {
            board_modified = true;
        }
        if let Some(ref mut back) = decoded.document.backboard
            && audit_board_stack(
                &board_id,
                &board_name,
                "backboard",
                back,
                opts,
                &mut findings,
            )
        {
            board_modified = true;
        }
        for (layer_id, kit_bytes) in &mut decoded.kit_blobs {
            if audit_kit_blob(
                &board_id,
                &board_name,
                layer_id,
                kit_bytes,
                opts,
                &mut findings,
            ) {
                board_modified = true;
            }
        }

        if let Some(textures) = board.textures() {
            for tex in textures {
                if string_matches_domain(tex.url(), &opts.domains) {
                    findings.push(SnapshotFinding {
                        board_id: board_id.clone(),
                        board_name: board_name.clone(),
                        role: "textures",
                        node_id: tex.key().to_owned(),
                        node_name: String::new(),
                        category: "texture",
                        field: "board.textures".to_owned(),
                        matched_value: tex.url().to_owned(),
                        already_flagged: false,
                        updated: false,
                    });
                }
            }
        }

        if board_modified {
            let charts: Vec<(&str, &[u8])> = decoded
                .chart_blobs
                .iter()
                .map(|(k, v)| (k.as_str(), v.as_slice()))
                .collect();
            let controls: Vec<(&str, &[u8])> = decoded
                .control_blobs
                .iter()
                .map(|(k, v)| (k.as_str(), v.as_slice()))
                .collect();
            let media: Vec<(&str, &[u8])> = decoded
                .media_blobs
                .iter()
                .map(|(k, v)| (k.as_str(), v.as_slice()))
                .collect();
            let kits: Vec<(&str, &[u8])> = decoded
                .kit_blobs
                .iter()
                .map(|(k, v)| (k.as_str(), v.as_slice()))
                .collect();
            let next_dtcd =
                encode_canvas_document(&decoded.document, &charts, &controls, &media, &kits);
            replacements.push(Some(next_dtcd));
            any_modified = true;
        } else {
            replacements.push(None);
        }
    }

    if let Some(assets) = project.assets() {
        for asset in assets {
            if string_matches_domain(asset.url(), &opts.domains) {
                findings.push(SnapshotFinding {
                    board_id: String::new(),
                    board_name: String::new(),
                    role: "assets",
                    node_id: asset.key().to_owned(),
                    node_name: String::new(),
                    category: "asset",
                    field: "project.assets".to_owned(),
                    matched_value: asset.url().to_owned(),
                    already_flagged: false,
                    updated: false,
                });
            }
        }
    }

    if let Some(runtime) = project.runtime() {
        for (idx, rv) in runtime.iter().enumerate() {
            scan_runtime_value(
                rv,
                &format!("runtime[{idx}]"),
                0,
                &opts.domains,
                &mut findings,
            );
        }
    }

    let rewritten = if any_modified {
        Some(rewrite_dtpj_board_snapshots(bytes, &replacements)?)
    } else {
        None
    };

    Ok((findings, rewritten))
}

#[derive(FromRow)]
struct SnapshotRow {
    id: String,
    name: String,
    draft_snapshot: Option<String>,
    published_snapshot: Option<String>,
    published_vault_snapshot: Option<String>,
    deleted_at: Option<chrono::NaiveDateTime>,
}

fn print_usage() {
    eprintln!(
        "Usage: digitaltwin-api scan-snapshots [OPTIONS]\n\
         \n\
         Options:\n\
           --domains <csv>      Comma-separated domains to scan (defaults to TEST_IMAGERY_BLOCKED_DOMAINS)\n\
           --fix                Option C backfill: mark matched GIS imagery nodes is_test_imagery=true in draft snapshots\n\
           --fix-published      When combined with --fix, also rewrite published snapshots\n\
           --clear-media-urls   When combined with --fix, replace matched HLS/video stream URLs with local sample/empty\n\
           --include-deleted    Also scan soft-deleted projects\n\
           -h, --help           Show this help message"
    );
}

pub(crate) async fn run_cli(args: &[String]) -> anyhow::Result<()> {
    let mut raw_domains = Vec::new();
    let mut fix = false;
    let mut fix_published = false;
    let mut clear_media_urls = false;
    let mut include_deleted = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" => {
                print_usage();
                return Ok(());
            }
            "--domains" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    bail!("--domains requires a value");
                };
                raw_domains.push(val.clone());
            }
            arg if arg.starts_with("--domains=") => {
                raw_domains.push(arg.trim_start_matches("--domains=").to_owned());
            }
            "--fix" => fix = true,
            "--fix-published" => fix_published = true,
            "--clear-media-urls" => clear_media_urls = true,
            "--include-deleted" => include_deleted = true,
            other => bail!("unknown argument: {other} (pass --help for usage)"),
        }
        i += 1;
    }

    let domains = if raw_domains.is_empty() {
        scene::configured_test_imagery_blocked_domains()
    } else {
        parse_blocked_test_imagery_domains(&raw_domains.join(","))
    };
    if domains.is_empty() {
        bail!(
            "no target domains specified; pass --domains <host1,host2> or set TEST_IMAGERY_BLOCKED_DOMAINS"
        );
    }

    let database_url = env::var("DATABASE_URL").unwrap_or_else(|_| {
        "mysql://digitaltwin:digitaltwin-local@127.0.0.1:3307/digitaltwin?ssl-mode=DISABLED"
            .to_owned()
    });
    let mysql = MySqlPoolOptions::new()
        .max_connections(4)
        .acquire_timeout(Duration::from_secs(5))
        .connect(&database_url)
        .await
        .context("connect to MySQL")?;

    let workspace = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
    let project_data =
        env::var_os("PROJECT_DATA_DIR").map_or_else(|| workspace.join("api/data"), PathBuf::from);
    let storage = ObjectStore::from_env(project_data).context("configure ObjectStore")?;

    let sql = if include_deleted {
        "SELECT id, name, draft_snapshot, published_snapshot, published_vault_snapshot, deleted_at FROM projects WHERE kind = 'project'"
    } else {
        "SELECT id, name, draft_snapshot, published_snapshot, published_vault_snapshot, deleted_at FROM projects WHERE kind = 'project' AND deleted_at IS NULL"
    };
    let rows: Vec<SnapshotRow> = sqlx::query_as(sql)
        .fetch_all(&mysql)
        .await
        .context("query projects table")?;

    let mut scanned_snapshots = 0usize;
    let mut missing_snapshots = 0usize;
    let mut total_findings = 0usize;
    let mut updated_snapshots = 0usize;

    println!(
        "Scanning {} project rows (include_deleted={}, fix={}, domains={:?})...",
        rows.len(),
        include_deleted,
        fix,
        domains
    );

    for row in &rows {
        let targets: [(&str, &str, Option<&str>, bool); 3] = [
            ("draft", "drafts", row.draft_snapshot.as_deref(), fix),
            (
                "published",
                "publications",
                row.published_snapshot.as_deref(),
                fix && fix_published,
            ),
            (
                "published_vault",
                "publications_vault",
                row.published_vault_snapshot.as_deref(),
                fix && fix_published,
            ),
        ];

        for (label, namespace, maybe_hash, allow_write) in targets {
            let Some(hash) = maybe_hash else {
                continue;
            };
            scanned_snapshots += 1;
            let Some(bytes) = storage.get_immutable(namespace, "dtpj", hash).await? else {
                missing_snapshots += 1;
                eprintln!(
                    "  [MISSING] project={} ({}) {label}_snapshot={hash}",
                    row.id, row.name
                );
                continue;
            };

            let opts = SnapshotAuditOptions {
                domains: domains.clone(),
                backfill_test_imagery: allow_write,
                clear_matched_media_urls: allow_write && clear_media_urls,
            };
            let (findings, rewritten) = match audit_and_optionally_rewrite_dtpj(&bytes, &opts) {
                Ok(res) => res,
                Err(err) => {
                    eprintln!(
                        "  [INVALID] project={} ({}) {label}_snapshot={hash}: {err}",
                        row.id, row.name
                    );
                    continue;
                }
            };

            if !findings.is_empty() {
                total_findings += findings.len();
                let state = if row.deleted_at.is_some() {
                    "deleted"
                } else {
                    "active"
                };
                println!(
                    "  [MATCH] project={} ({state}) {label}_snapshot={hash} findings={}",
                    row.id,
                    findings.len()
                );
                for f in &findings {
                    println!(
                        "    - [{}/{}] board={} node={} field={} value={} flagged={} updated={}",
                        f.category,
                        f.role,
                        f.board_id,
                        f.node_id,
                        f.field,
                        f.matched_value,
                        f.already_flagged,
                        f.updated
                    );
                }
            }

            if allow_write && let Some(next_bytes) = rewritten {
                let next_hash = storage
                    .put_immutable(
                        namespace,
                        "dtpj",
                        Bytes::from(next_bytes),
                        FLATBUFFERS_CONTENT_TYPE,
                    )
                    .await?;
                if label == "draft" {
                    sqlx::query("UPDATE projects SET draft_snapshot = ? WHERE id = ?")
                        .bind(&next_hash)
                        .bind(&row.id)
                        .execute(&mysql)
                        .await?;
                } else if label == "published_vault" {
                    sqlx::query("UPDATE projects SET published_vault_snapshot = ? WHERE id = ?")
                        .bind(&next_hash)
                        .bind(&row.id)
                        .execute(&mysql)
                        .await?;
                } else {
                    sqlx::query("UPDATE projects SET published_snapshot = ? WHERE id = ?")
                        .bind(&next_hash)
                        .bind(&row.id)
                        .execute(&mysql)
                        .await?;
                }
                updated_snapshots += 1;
                println!("    -> updated {label}_snapshot: {hash} => {next_hash}");
            }
        }
    }

    println!(
        "Done. projects={}, snapshots_scanned={}, missing={}, findings={}, snapshots_updated={}",
        rows.len(),
        scanned_snapshots,
        missing_snapshots,
        total_findings,
        updated_snapshots
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use digitaltwin_scene::{
        SceneView, TwinGisImageryProvider, TwinGisProjection, TwinNodeKind, TwinNodePayload,
        TwinPropValue, TwinSceneDocument, TwinSceneNode, TwinVideoFusionKind,
    };

    use super::*;
    use crate::scene::{
        build_dtpj_from_board_docs, empty_canvas_document,
        validate_dtpj_for_production_with_domains,
    };

    #[test]
    fn option_c_backfills_is_test_imagery_and_blocks_production_even_without_domain_list() {
        let mut doc = empty_canvas_document("b-optc", "存量看板", SceneView::Scene);
        let mut twin = TwinSceneDocument::default();
        twin.nodes.push(TwinSceneNode {
            id: "gis-legacy".to_owned(),
            name: "存量测试底图".to_owned(),
            kind: TwinNodeKind::GisImagery,
            payload: Some(TwinNodePayload::GisImagery {
                provider: TwinGisImageryProvider::UrlTemplate,
                preset_id: None,
                url_template: Some(
                    "https://legacy-tiles.example.test/z/{z}/{x}/{y}.png".to_owned(),
                ),
                wmts_layer: None,
                wmts_style: None,
                wmts_tile_matrix_set: None,
                asset_id: None,
                projection: TwinGisProjection::WebMercator,
                max_lod: 18,
                level0_tiles_x: 1,
                level0_tiles_y: 1,
                west_deg: -180.0,
                south_deg: -85.0,
                east_deg: 180.0,
                north_deg: 85.0,
                opacity: 1.0,
                brightness: 1.0,
                contrast: 1.0,
                hue: 0.0,
                saturation: 1.0,
                is_test_imagery: false,
            }),
            ..TwinSceneNode::default()
        });
        let mut mat_props = BTreeMap::new();
        mat_props.insert(
            "hls-address".to_owned(),
            TwinPropValue::Str("http://legacy-tiles.example.test/hls/road/m3u8.php".to_owned()),
        );
        twin.nodes.push(TwinSceneNode {
            id: "vf-legacy".to_owned(),
            name: "存量视频融合".to_owned(),
            kind: TwinNodeKind::VideoFusion,
            payload: Some(TwinNodePayload::VideoFusion {
                kind: TwinVideoFusionKind::Projection,
                target_node_ids: Vec::new(),
                fov: 45.0,
                size: [4.0, 3.0],
                near: 0.5,
                far: 100.0,
                depth_bias: 0.001,
                video_url: "http://legacy-tiles.example.test/hls/road/m3u8.php".to_owned(),
                alpha: 1.0,
                alpha_map_url: None,
                camera_pose: None,
                protocol_type: None,
                hls_url: None,
                rtsp_url: None,
                rtsp_transport: None,
                allow_h265: false,
                plane_distance: 10.0,
                back_face_culling: true,
            }),
            extra_props: mat_props,
            ..TwinSceneNode::default()
        });
        doc.active_board.twin_scene_doc = Some(twin);
        let dtpj = build_dtpj_from_board_docs(
            "存量迁移测试项目",
            &[("b-optc", "存量看板", &doc)],
            Some("proj-optc"),
            Some("rev-1"),
        );

        // Without blocked domains or backfill flag, production validation allows it.
        assert!(validate_dtpj_for_production_with_domains(&dtpj, &[]).is_ok());

        // Dry-run finds GIS imagery + VideoFusion payload & extra_props without rewriting.
        let dry_opts = SnapshotAuditOptions {
            domains: vec!["legacy-tiles.example.test".to_owned()],
            backfill_test_imagery: false,
            clear_matched_media_urls: false,
        };
        let (dry_findings, dry_rewritten) =
            audit_and_optionally_rewrite_dtpj(&dtpj, &dry_opts).expect("dry-run audit");
        assert!(dry_rewritten.is_none());
        assert_eq!(dry_findings.len(), 3);
        assert!(
            dry_findings
                .iter()
                .any(|f| f.category == "gis_imagery" && !f.already_flagged)
        );

        // Option C fix backfills is_test_imagery=true and replaces legacy HLS URLs.
        let fix_opts = SnapshotAuditOptions {
            domains: vec!["legacy-tiles.example.test".to_owned()],
            backfill_test_imagery: true,
            clear_matched_media_urls: true,
        };
        let (fix_findings, maybe_next) =
            audit_and_optionally_rewrite_dtpj(&dtpj, &fix_opts).expect("fix audit");
        assert!(fix_findings.iter().all(|f| f.updated));
        let next_dtpj = maybe_next.expect("expected rewritten DTPJ");

        // Even with empty domain blocklist, B7 now rejects the backfilled snapshot via is_test_imagery=true!
        assert!(validate_dtpj_for_production_with_domains(&next_dtpj, &[]).is_err());

        // Re-running dry-run confirms GIS node is now already_flagged and media URLs were replaced.
        let (post_findings, _) =
            audit_and_optionally_rewrite_dtpj(&next_dtpj, &dry_opts).expect("post-fix audit");
        assert_eq!(post_findings.len(), 1);
        assert_eq!(post_findings[0].category, "gis_imagery");
        assert!(post_findings[0].already_flagged);
    }

    #[test]
    fn option_c_audits_and_backfills_kit_blobs_gis_imagery() {
        use digitaltwin_scene::{LayerNode, WidgetCategory, WidgetConfig, WidgetStyle};

        let mut fbb = FlatBufferBuilder::new();
        let uk = fbb.create_string("urlTemplate");
        let uv = fbb.create_string("https://legacy-kit.example.test/tiles/{z}/{x}/{y}.png");
        let us = kit_wire::KitOptStr::create(&mut fbb, &kit_wire::KitOptStrArgs { val: Some(uv) });
        let entry = kit_wire::KitOptionEntry::create(
            &mut fbb,
            &kit_wire::KitOptionEntryArgs {
                key: Some(uk),
                val_type: kit_wire::KitOptValue::KitOptStr,
                val: Some(us.as_union_value()),
            },
        );
        let opts_vec = fbb.create_vector(&[entry]);
        let puid = fbb.create_string("piece-gis");
        let pname = fbb.create_string("套件影像");
        let ptype = fbb.create_string("gis-imagery");
        let piece = kit_wire::KitPiece3d::create(
            &mut fbb,
            &kit_wire::KitPiece3dArgs {
                uid: Some(puid),
                name: Some(pname),
                piece_type: Some(ptype),
                options: Some(opts_vec),
                ..Default::default()
            },
        );
        let pieces = fbb.create_vector(&[piece]);
        let wtype = fbb.create_string("widget.3d.city-builder");
        let s3d = kit_wire::KitScene3d::create(
            &mut fbb,
            &kit_wire::KitScene3dArgs {
                widget_type: Some(wtype),
                base_assets_url: None,
                options: None,
                pieces: Some(pieces),
            },
        );
        let snap = kit_wire::KitSnapshot::create(
            &mut fbb,
            &kit_wire::KitSnapshotArgs {
                kind: kit_wire::KitKind::Scene3D,
                scene3d: Some(s3d),
                ..Default::default()
            },
        );
        kit_wire::finish_kit_snapshot_buffer(&mut fbb, snap);
        let dtkt = fbb.finished_data().to_vec();

        let mut doc = empty_canvas_document("b-kit-audit", "套件审计", SceneView::Board);
        doc.active_board.layers.push(LayerNode {
            id: "city-kit".to_owned(),
            name: "城市套件".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Suite,
            preset_id: Some("widget.3d.city-builder".to_owned()),
            center: [0.0, 0.0, 0.0],
            size: [8.0, 1.0, 5.0],
            color: [1.0, 1.0, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        });
        let dtcd = encode_canvas_document(&doc, &[], &[], &[], &[("city-kit", &dtkt)]);

        let mut p_fbb = FlatBufferBuilder::new();
        let bid = p_fbb.create_string("b-kit-audit");
        let bname = p_fbb.create_string("套件审计");
        let bsnap = p_fbb.create_vector(&dtcd);
        let board = crate::published_project_generated::PublishedBoard::create(
            &mut p_fbb,
            &crate::published_project_generated::PublishedBoardArgs {
                id: Some(bid),
                name: Some(bname),
                canvas_snapshot: Some(bsnap),
                textures: None,
            },
        );
        let boards = p_fbb.create_vector(&[board]);
        let pname = p_fbb.create_string("套件审计项目");
        let root = crate::published_project_generated::PublishedProject::create(
            &mut p_fbb,
            &crate::published_project_generated::PublishedProjectArgs {
                name: Some(pname),
                boards: Some(boards),
                ..Default::default()
            },
        );
        crate::published_project_generated::finish_published_project_buffer(&mut p_fbb, root);
        let dtpj = p_fbb.finished_data().to_vec();

        let fix_opts = SnapshotAuditOptions {
            domains: vec!["legacy-kit.example.test".to_owned()],
            backfill_test_imagery: true,
            clear_matched_media_urls: false,
        };
        let (findings, rewritten) =
            audit_and_optionally_rewrite_dtpj(&dtpj, &fix_opts).expect("audit kit_blobs");
        assert_eq!(findings.len(), 1);
        assert_eq!(findings[0].role, "kit_blob");
        assert_eq!(findings[0].category, "gis_imagery");
        assert!(findings[0].updated);

        let next_dtpj = rewritten.expect("rewritten DTPJ with backfilled kit_blob");
        assert!(validate_dtpj_for_production_with_domains(&next_dtpj, &[]).is_err());
    }
}
