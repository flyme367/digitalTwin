//! Protocol-level FlatBuffers structural verification and URL/allowlist validation for
//! embedded per-layer component snapshots (`DTCH`, `DTCT`, `DTMD`, `DTKT`).

use flatbuffers::VerifierOptions;

use super::{
    ProtocolError,
    twin_v2_codec::{
        has_unsafe_uri_scheme, is_safe_chart_texture_or_url, is_safe_dir_or_url,
        is_safe_kit_image_key, is_safe_media_stream_url, is_safe_url, is_url_prop_key,
    },
};
use crate::{
    chart_generated as chart_wire, control_generated as ctrl_wire, kit_generated as kit_wire,
    media_generated as media_wire,
};

const MAX_CHART_BYTES: usize = 8 * 1024 * 1024;
const MAX_CHART_ROWS: usize = 10_000;
const MAX_CHART_SERIES: usize = 32;
const MAX_CHART_ROW_DEPTH: usize = 16;

const MAX_CONTROL_BYTES: usize = 1024 * 1024;
const MAX_CONTROL_ITEMS: usize = 128;

const MAX_MEDIA_BYTES: usize = 1024 * 1024;
const MAX_MEDIA_URLS: usize = 128;

const MAX_KIT_BYTES: usize = 8 * 1024 * 1024;
const MAX_KIT_SCENE3D_DEPTH: usize = 48;

fn validate_chart_row_urls(
    row: chart_wire::ChartRow<'_>,
    depth: usize,
) -> Result<(), ProtocolError> {
    if depth > MAX_CHART_ROW_DEPTH {
        return Err(ProtocolError::Validation(
            "DTCH chart row nesting exceeds maximum depth".to_owned(),
        ));
    }
    if let Some(key) = row.image_key()
        && !is_safe_chart_texture_or_url(key)
    {
        return Err(ProtocolError::Validation(
            "DTCH chart row image_key contains unsafe URL".to_owned(),
        ));
    }
    if let Some(children) = row.children() {
        for child in children.iter() {
            validate_chart_row_urls(child, depth + 1)?;
        }
    }
    Ok(())
}

/// Verifies and validates a `DTCH` FlatBuffers chart snapshot without pulling in `egui`.
///
/// # Errors
///
/// Returns [`ProtocolError`] when the buffer lacks the `DTCH` identifier, exceeds limits,
/// fails FlatBuffers verification, lacks a valid layout/style, or contains an unsafe texture/image key.
pub fn validate_dtch_blob(bytes: &[u8]) -> Result<(), ProtocolError> {
    if bytes.len() > MAX_CHART_BYTES {
        return Err(ProtocolError::BufferTooLarge {
            len: bytes.len(),
            limit: MAX_CHART_BYTES,
        });
    }
    if bytes.len() < 8 || !chart_wire::chart_snapshot_buffer_has_identifier(bytes) {
        return Err(ProtocolError::WrongIdentifier { expected: "DTCH" });
    }
    let opts = VerifierOptions {
        max_depth: 24,
        max_tables: MAX_CHART_ROWS * 4 + MAX_CHART_SERIES * 8 + 64,
        max_apparent_size: MAX_CHART_BYTES,
        ..VerifierOptions::default()
    };
    let snapshot = chart_wire::root_as_chart_snapshot_with_opts(&opts, bytes)?;
    if snapshot.layout().variant_name().is_none() {
        return Err(ProtocolError::Validation(
            "DTCH chart snapshot has unrecognized layout".to_owned(),
        ));
    }
    let Some(style) = snapshot.style() else {
        return Err(ProtocolError::Validation(
            "DTCH chart snapshot missing style".to_owned(),
        ));
    };

    if let Some(rows) = snapshot.rows() {
        for row in rows.iter() {
            validate_chart_row_urls(row, 0)?;
        }
    }

    for (label, key) in [
        ("bar_texture_key", style.bar_texture_key()),
        ("progress_end_image_key", style.progress_end_image_key()),
        ("bar_top_shape_image_key", style.bar_top_shape_image_key()),
        (
            "bar_top_shape_highlight_image_key",
            style.bar_top_shape_highlight_image_key(),
        ),
        (
            "dynamic_bar_top_image_key",
            style.dynamic_bar_top_image_key(),
        ),
        ("pie_decoration_image_key", style.pie_decoration_image_key()),
        ("gauge_pointer_image_key", style.gauge_pointer_image_key()),
    ] {
        if let Some(raw) = key
            && !is_safe_chart_texture_or_url(raw)
        {
            return Err(ProtocolError::Validation(format!(
                "DTCH style.{label} contains unsafe URL"
            )));
        }
    }

    Ok(())
}

/// Verifies and validates a `DTCT` FlatBuffers control snapshot without pulling in `egui`.
///
/// # Errors
///
/// Returns [`ProtocolError`] when the buffer lacks the `DTCT` identifier, exceeds limits,
/// fails FlatBuffers verification, or has an unrecognized control kind.
pub fn validate_dtct_blob(bytes: &[u8]) -> Result<(), ProtocolError> {
    if bytes.len() > MAX_CONTROL_BYTES {
        return Err(ProtocolError::BufferTooLarge {
            len: bytes.len(),
            limit: MAX_CONTROL_BYTES,
        });
    }
    if bytes.len() < 8 || !ctrl_wire::control_snapshot_buffer_has_identifier(bytes) {
        return Err(ProtocolError::WrongIdentifier { expected: "DTCT" });
    }
    let opts = VerifierOptions {
        max_depth: 8,
        max_tables: MAX_CONTROL_ITEMS + 8,
        max_apparent_size: MAX_CONTROL_BYTES,
        ..VerifierOptions::default()
    };
    let snapshot = ctrl_wire::root_as_control_snapshot_with_opts(&opts, bytes)?;
    if snapshot.kind().variant_name().is_none() {
        return Err(ProtocolError::Validation(
            "DTCT control snapshot has unrecognized kind".to_owned(),
        ));
    }
    Ok(())
}

/// Verifies and validates a `DTMD` FlatBuffers media snapshot without pulling in `egui`.
///
/// # Errors
///
/// Returns [`ProtocolError`] when the buffer lacks the `DTMD` identifier, exceeds limits,
/// fails FlatBuffers verification, has an unrecognized media kind, or contains an unsafe URL.
pub fn validate_dtmd_blob(bytes: &[u8]) -> Result<(), ProtocolError> {
    if bytes.len() > MAX_MEDIA_BYTES {
        return Err(ProtocolError::BufferTooLarge {
            len: bytes.len(),
            limit: MAX_MEDIA_BYTES,
        });
    }
    if bytes.len() < 8 || !media_wire::media_snapshot_buffer_has_identifier(bytes) {
        return Err(ProtocolError::WrongIdentifier { expected: "DTMD" });
    }
    let opts = VerifierOptions {
        max_depth: 8,
        max_tables: MAX_MEDIA_URLS + 8,
        max_apparent_size: MAX_MEDIA_BYTES,
        ..VerifierOptions::default()
    };
    let snapshot = media_wire::root_as_media_snapshot_with_opts(&opts, bytes)?;
    if snapshot.kind().variant_name().is_none() {
        return Err(ProtocolError::Validation(
            "DTMD media snapshot has unrecognized kind".to_owned(),
        ));
    }
    if let Some(urls) = snapshot.src_urls() {
        for url in urls.iter().take(MAX_MEDIA_URLS) {
            if !is_safe_media_stream_url(url) {
                return Err(ProtocolError::Validation(
                    "DTMD src_urls contains unsafe URL".to_owned(),
                ));
            }
        }
    }
    for (label, url) in [
        ("selected_url", snapshot.selected_url()),
        ("prev_arrow_url", snapshot.prev_arrow_url()),
        ("next_arrow_url", snapshot.next_arrow_url()),
        ("background_url", snapshot.background_url()),
    ] {
        if let Some(raw) = url
            && !is_safe_media_stream_url(raw)
        {
            return Err(ProtocolError::Validation(format!(
                "DTMD {label} contains unsafe URL"
            )));
        }
    }
    Ok(())
}

fn is_kit_url_option_key(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    is_url_prop_key(key)
        || matches!(
            k.as_str(),
            "model"
                | "hdri"
                | "skybox"
                | "sky-texture"
                | "albedo-texture"
                | "bump-texture"
                | "metallic-texture"
                | "preset-avatar"
                | "presetavatar"
                | "mark-gltf-template"
                | "tileurl"
                | "basemapurl"
                | "relativepath"
                | "relativedir"
                | "elementpath"
                | "address"
        )
        || k.ends_with("-path")
        || k.ends_with("path")
        || k.ends_with("address")
}

fn validate_kit_opt_str(key: &str, val: &str) -> Result<(), ProtocolError> {
    let k = key.to_ascii_lowercase();
    if k == "relativedir" || k == "relative_dir" {
        if !is_safe_dir_or_url(val) {
            return Err(ProtocolError::Validation(format!(
                "DTKT scene3d option '{key}' contains unsafe directory path"
            )));
        }
    } else if is_kit_url_option_key(key) {
        if !is_safe_media_stream_url(val) {
            return Err(ProtocolError::Validation(format!(
                "DTKT scene3d option '{key}' contains unsafe URL"
            )));
        }
    } else if has_unsafe_uri_scheme(val) {
        return Err(ProtocolError::Validation(format!(
            "DTKT scene3d option '{key}' contains unsafe URI scheme"
        )));
    }
    Ok(())
}

fn validate_kit_opt_value(
    key: &str,
    kind: kit_wire::KitOptValue,
    table: Option<flatbuffers::Table<'_>>,
    depth: usize,
) -> Result<(), ProtocolError> {
    if depth > MAX_KIT_SCENE3D_DEPTH {
        return Err(ProtocolError::Validation(
            "DTKT scene3d option nesting exceeds maximum depth".to_owned(),
        ));
    }
    let Some(table) = table else {
        return Ok(());
    };
    match kind {
        kit_wire::KitOptValue::NONE
        | kit_wire::KitOptValue::KitOptBool
        | kit_wire::KitOptValue::KitOptInt
        | kit_wire::KitOptValue::KitOptFloat => Ok(()),
        kit_wire::KitOptValue::KitOptStr => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            let v = unsafe { kit_wire::KitOptStr::init_from_table(table) };
            if let Some(raw) = v.val() {
                validate_kit_opt_str(key, raw)?;
            }
            Ok(())
        }
        kit_wire::KitOptValue::KitOptFile => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            let f = unsafe { kit_wire::KitOptFile::init_from_table(table) };
            if let Some(rp) = f.relative_path()
                && !is_safe_media_stream_url(rp)
            {
                return Err(ProtocolError::Validation(format!(
                    "DTKT scene3d file option '{key}.relative_path' contains unsafe URL"
                )));
            }
            if let Some(ep) = f.element_path()
                && !is_safe_url(ep)
            {
                return Err(ProtocolError::Validation(format!(
                    "DTKT scene3d file option '{key}.element_path' contains unsafe URL"
                )));
            }
            if let Some(rd) = f.relative_dir()
                && !is_safe_dir_or_url(rd)
            {
                return Err(ProtocolError::Validation(format!(
                    "DTKT scene3d file option '{key}.relative_dir' contains unsafe path"
                )));
            }
            Ok(())
        }
        kit_wire::KitOptValue::KitOptVec => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            let v = unsafe { kit_wire::KitOptVec::init_from_table(table) };
            if let Some(items) = v.items() {
                for item in items.iter() {
                    validate_kit_opt_value(key, item.val_type(), item.val(), depth + 1)?;
                }
            }
            Ok(())
        }
        kit_wire::KitOptValue::KitOptMap => {
            // SAFETY: union kind discriminator verified by FlatBuffers verifier.
            let m = unsafe { kit_wire::KitOptMap::init_from_table(table) };
            validate_kit_options(m.entries(), depth + 1)
        }
        _ => Err(ProtocolError::Validation(
            "DTKT scene3d contains unrecognized KitOptValue union variant".to_owned(),
        )),
    }
}

fn validate_kit_options(
    entries: Option<
        flatbuffers::Vector<'_, flatbuffers::ForwardsUOffset<kit_wire::KitOptionEntry<'_>>>,
    >,
    depth: usize,
) -> Result<(), ProtocolError> {
    if depth > MAX_KIT_SCENE3D_DEPTH {
        return Err(ProtocolError::Validation(
            "DTKT scene3d option map exceeds maximum depth".to_owned(),
        ));
    }
    if let Some(entries) = entries {
        for entry in entries.iter() {
            validate_kit_opt_value(entry.key(), entry.val_type(), entry.val(), depth + 1)?;
        }
    }
    Ok(())
}

fn validate_kit_piece3d(
    piece: kit_wire::KitPiece3d<'_>,
    depth: usize,
) -> Result<(), ProtocolError> {
    if depth > MAX_KIT_SCENE3D_DEPTH {
        return Err(ProtocolError::Validation(
            "DTKT scene3d piece hierarchy exceeds maximum depth".to_owned(),
        ));
    }
    validate_kit_options(piece.options(), depth + 1)?;
    if let Some(states) = piece.states_options() {
        for st in states.iter() {
            validate_kit_options(st.options(), depth + 1)?;
        }
    }
    if let Some(children) = piece.pieces() {
        for child in children.iter() {
            validate_kit_piece3d(child, depth + 1)?;
        }
    }
    Ok(())
}

fn validate_kit_image_key(label: &str, raw: Option<&str>) -> Result<(), ProtocolError> {
    if let Some(key) = raw
        && !is_safe_kit_image_key(key)
    {
        return Err(ProtocolError::Validation(format!(
            "DTKT {label} contains unsafe URL"
        )));
    }
    Ok(())
}

/// Verifies and validates a `DTKT` FlatBuffers kit snapshot without pulling in `egui`.
///
/// # Errors
///
/// Returns [`ProtocolError`] when the buffer lacks the `DTKT` identifier, exceeds limits,
/// fails FlatBuffers verification, has an unrecognized kit kind, or contains an unsafe URL.
pub fn validate_dtkt_blob(bytes: &[u8]) -> Result<(), ProtocolError> {
    if bytes.len() > MAX_KIT_BYTES {
        return Err(ProtocolError::BufferTooLarge {
            len: bytes.len(),
            limit: MAX_KIT_BYTES,
        });
    }
    if bytes.len() < 8 || !kit_wire::kit_snapshot_buffer_has_identifier(bytes) {
        return Err(ProtocolError::WrongIdentifier { expected: "DTKT" });
    }
    let opts = VerifierOptions {
        max_depth: 64,
        max_tables: 16_384,
        max_apparent_size: MAX_KIT_BYTES,
        ..VerifierOptions::default()
    };
    let snapshot = kit_wire::root_as_kit_snapshot_with_opts(&opts, bytes)?;
    if snapshot.kind().variant_name().is_none() {
        return Err(ProtocolError::Validation(
            "DTKT kit snapshot has unrecognized kind".to_owned(),
        ));
    }

    validate_kit_image_key(
        "fill.bg_image_key",
        snapshot.fill().and_then(|f| f.bg_image_key()),
    )?;
    validate_kit_image_key(
        "hover_style.fill.bg_image_key",
        snapshot
            .hover_style()
            .and_then(|s| s.fill())
            .and_then(|f| f.bg_image_key()),
    )?;
    validate_kit_image_key(
        "active_style.fill.bg_image_key",
        snapshot
            .active_style()
            .and_then(|s| s.fill())
            .and_then(|f| f.bg_image_key()),
    )?;
    validate_kit_image_key(
        "table_header_fill.bg_image_key",
        snapshot.table_header_fill().and_then(|f| f.bg_image_key()),
    )?;
    validate_kit_image_key(
        "item_default_fill.bg_image_key",
        snapshot.item_default_fill().and_then(|f| f.bg_image_key()),
    )?;
    if let Some(items) = snapshot.items() {
        for item in items.iter() {
            validate_kit_image_key("items.icon_key", item.icon_key())?;
        }
    }
    if let Some(kpi_items) = snapshot.kpi_items() {
        for item in kpi_items.iter() {
            validate_kit_image_key("kpi_items.icon_key", item.icon_key())?;
        }
    }
    validate_kit_image_key("weather_icon_key", snapshot.weather_icon_key())?;
    validate_kit_image_key("main_element_image_key", snapshot.main_element_image_key())?;
    validate_kit_image_key("menu_bg_image_key", snapshot.menu_bg_image_key())?;
    validate_kit_image_key("menu_icon_key", snapshot.menu_icon_key())?;

    if let Some(scene3d) = snapshot.scene3d() {
        if let Some(base) = scene3d.base_assets_url()
            && !is_safe_dir_or_url(base)
        {
            return Err(ProtocolError::Validation(
                "DTKT scene3d.base_assets_url contains unsafe URL".to_owned(),
            ));
        }
        validate_kit_options(scene3d.options(), 0)?;
        if let Some(pieces) = scene3d.pieces() {
            for piece in pieces.iter() {
                validate_kit_piece3d(piece, 0)?;
            }
        }
    }

    Ok(())
}

fn validate_blob_group<'a, I>(
    blobs: I,
    validate: fn(&[u8]) -> Result<(), ProtocolError>,
) -> Result<(), ProtocolError>
where
    I: IntoIterator<Item = (&'a str, &'a [u8])>,
{
    for (layer_id, bytes) in blobs {
        validate(bytes)
            .map_err(|err| ProtocolError::Validation(format!("layer '{layer_id}' {err}")))?;
    }
    Ok(())
}

/// Verifies and validates borrowed per-layer blob slices from a `DTCD` document.
///
/// # Errors
///
/// Returns [`ProtocolError`] if any `DTCH`, `DTCT`, `DTMD`, or `DTKT` blob fails verification
/// or URL/allowlist validation.
pub fn validate_dtcd_blob_refs(
    chart_blobs: &[(&str, &[u8])],
    control_blobs: &[(&str, &[u8])],
    media_blobs: &[(&str, &[u8])],
    kit_blobs: &[(&str, &[u8])],
) -> Result<(), ProtocolError> {
    validate_blob_group(chart_blobs.iter().copied(), validate_dtch_blob)?;
    validate_blob_group(control_blobs.iter().copied(), validate_dtct_blob)?;
    validate_blob_group(media_blobs.iter().copied(), validate_dtmd_blob)?;
    validate_blob_group(kit_blobs.iter().copied(), validate_dtkt_blob)?;
    Ok(())
}

/// Verifies and validates all four embedded per-layer blob slices from a decoded `DTCD` document.
///
/// # Errors
///
/// Returns [`ProtocolError`] if any `DTCH`, `DTCT`, `DTMD`, or `DTKT` blob fails verification
/// or URL/allowlist validation.
pub fn validate_dtcd_blobs(
    chart_blobs: &[(String, Vec<u8>)],
    control_blobs: &[(String, Vec<u8>)],
    media_blobs: &[(String, Vec<u8>)],
    kit_blobs: &[(String, Vec<u8>)],
) -> Result<(), ProtocolError> {
    validate_blob_group(
        chart_blobs
            .iter()
            .map(|(id, b)| (id.as_str(), b.as_slice())),
        validate_dtch_blob,
    )?;
    validate_blob_group(
        control_blobs
            .iter()
            .map(|(id, b)| (id.as_str(), b.as_slice())),
        validate_dtct_blob,
    )?;
    validate_blob_group(
        media_blobs
            .iter()
            .map(|(id, b)| (id.as_str(), b.as_slice())),
        validate_dtmd_blob,
    )?;
    validate_blob_group(
        kit_blobs.iter().map(|(id, b)| (id.as_str(), b.as_slice())),
        validate_dtkt_blob,
    )?;
    Ok(())
}
