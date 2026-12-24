//! Unified `DTCD` + `DTEV` FlatBuffers wire codec (zero JSON payloads).

use std::error::Error;
use std::fmt;

use rustc_hash::{FxBuildHasher, FxHashMap, FxHashSet};

use digitaltwin_scene::{
    ActiveRole, BackgroundFillMode, BoardLayerStack, BoardSettings, CameraPose, CanvasDocument,
    CarouselAnimation, DisplayMode, LayerNode, LayoutMode, RenderMode, SceneView, TextAlign,
    TextReportCellStyle, TextReportMerge, TextWord, WidgetBorderStyle, WidgetCategory,
    WidgetConfig, WidgetStyle, ZoomMode,
};
use flatbuffers::{FlatBufferBuilder, VerifierOptions, WIPOffset};

use crate::canvas_document_generated as doc_wire;

pub mod blob_validation;
pub mod events_codec;
mod twin_scene_migration;
pub mod twin_v2_codec;

pub use blob_validation::{
    validate_dtcd_blob_refs, validate_dtcd_blobs, validate_dtch_blob, validate_dtct_blob,
    validate_dtkt_blob, validate_dtmd_blob,
};
pub use events_codec::{
    CanvasEvent, FxDiagnosticCode, LayerMove, PlottingDiagnosticKind, TelemetryWarningCode,
    decode_canvas_event, encode_canvas_event,
};
pub use twin_v2_codec::{
    has_encoded_or_literal_traversal, is_safe_builtin_uri, is_safe_chart_texture_or_url,
    is_safe_dir_or_url, is_safe_http_authority, is_safe_kit_image_key, is_safe_media_stream_url,
    is_safe_raster_data_image_uri, is_safe_url, validate_twin_scene_doc,
};

const MAX_BUFFER_BYTES: usize = 32 * 1024 * 1024;
const MAX_LAYERS_PER_BOARD: usize = 512;
const MAX_EMBEDDED_DEPTH: usize = 4;

/// Failure decoding or validating a `DTCD` or `DTEV` FlatBuffers snapshot.
#[derive(Debug)]
#[non_exhaustive]
pub enum ProtocolError {
    /// Snapshot is shorter than the header or carries an unexpected 4-byte identifier.
    WrongIdentifier {
        /// Expected 4-character identifier (`DTCD` or `DTEV`).
        expected: &'static str,
    },
    /// FlatBuffers structural verifier rejected the buffer.
    InvalidBuffer(flatbuffers::InvalidFlatbuffer),
    /// Buffer exceeded the maximum supported byte length.
    BufferTooLarge {
        /// Actual byte length.
        len: usize,
        /// Configured limit.
        limit: usize,
    },
    /// Semantic bounds or URL validation failed.
    Validation(String),
}

impl fmt::Display for ProtocolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::WrongIdentifier { expected } => {
                write!(f, "expected FlatBuffers file identifier {expected}")
            }
            Self::InvalidBuffer(err) => write!(f, "invalid FlatBuffers payload: {err}"),
            Self::BufferTooLarge { len, limit } => {
                write!(
                    f,
                    "FlatBuffers payload ({len} bytes) exceeds limit ({limit} bytes)"
                )
            }
            Self::Validation(msg) => f.write_str(msg),
        }
    }
}

impl Error for ProtocolError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::InvalidBuffer(err) => Some(err),
            _ => None,
        }
    }
}

impl From<flatbuffers::InvalidFlatbuffer> for ProtocolError {
    fn from(err: flatbuffers::InvalidFlatbuffer) -> Self {
        Self::InvalidBuffer(err)
    }
}

/// Decoded `DTCD` document along with embedded per-layer component snapshots.
#[derive(Debug, Clone, PartialEq)]
pub struct DecodedCanvasDocument {
    /// Decoded domain canvas document.
    pub document: CanvasDocument,
    /// Whether any board's Twin scene was upgraded from legacy data during decoding.
    pub migrated_twin_scene: bool,
    /// Per-layer `DTCH` chart snapshots keyed by layer ID.
    pub chart_blobs: Vec<(String, Vec<u8>)>,
    /// Per-layer `DTCT` control snapshots keyed by layer ID.
    pub control_blobs: Vec<(String, Vec<u8>)>,
    /// Per-layer `DTMD`/`DTMR` media snapshots keyed by layer ID.
    pub media_blobs: Vec<(String, Vec<u8>)>,
    /// Per-layer `DTKT` kit snapshots keyed by layer ID.
    pub kit_blobs: Vec<(String, Vec<u8>)>,
}

/// Zero-copy decoded `DTCD` document whose embedded per-layer snapshots borrow directly
/// from the caller's FlatBuffers slice.
#[derive(Debug, Clone, PartialEq)]
pub struct DecodedCanvasDocumentRef<'a> {
    /// Decoded domain canvas document.
    pub document: CanvasDocument,
    /// Whether any board's Twin scene was upgraded from legacy data during decoding.
    pub migrated_twin_scene: bool,
    /// Per-layer `DTCH` chart snapshots keyed by borrowed layer ID.
    pub chart_blobs: Vec<(&'a str, &'a [u8])>,
    /// Per-layer `DTCT` control snapshots keyed by borrowed layer ID.
    pub control_blobs: Vec<(&'a str, &'a [u8])>,
    /// Per-layer `DTMD`/`DTMR` media snapshots keyed by borrowed layer ID.
    pub media_blobs: Vec<(&'a str, &'a [u8])>,
    /// Per-layer `DTKT` kit snapshots keyed by borrowed layer ID.
    pub kit_blobs: Vec<(&'a str, &'a [u8])>,
}

/// Decoded active board stack and embedded component snapshots extracted from a `DTCD` buffer.
#[derive(Debug, Clone, PartialEq)]
pub struct DecodedBoardStack {
    /// Decoded active board stack.
    pub board: BoardLayerStack,
    /// Per-layer `DTCH` chart snapshots keyed by layer ID.
    pub chart_blobs: Vec<(String, Vec<u8>)>,
    /// Per-layer `DTCT` control snapshots keyed by layer ID.
    pub control_blobs: Vec<(String, Vec<u8>)>,
    /// Per-layer `DTMD`/`DTMR` media snapshots keyed by layer ID.
    pub media_blobs: Vec<(String, Vec<u8>)>,
    /// Per-layer `DTKT` kit snapshots keyed by layer ID.
    pub kit_blobs: Vec<(String, Vec<u8>)>,
}

#[derive(Default)]
struct BlobMap<'a> {
    charts: FxHashMap<&'a str, &'a [u8]>,
    controls: FxHashMap<&'a str, &'a [u8]>,
    media: FxHashMap<&'a str, &'a [u8]>,
    kits: FxHashMap<&'a str, &'a [u8]>,
}

#[derive(Default)]
struct ExtractedBlobRefs<'a> {
    charts: Vec<(&'a str, &'a [u8])>,
    controls: Vec<(&'a str, &'a [u8])>,
    media: Vec<(&'a str, &'a [u8])>,
    kits: Vec<(&'a str, &'a [u8])>,
    migrated_twin_scene: bool,
}

fn verifier_options() -> VerifierOptions {
    VerifierOptions {
        max_depth: 32,
        max_tables: 65_536,
        max_apparent_size: MAX_BUFFER_BYTES,
        ..Default::default()
    }
}

/// Encodes a [`CanvasDocument`] and per-layer component snapshots into a `DTCD` FlatBuffer.
#[must_use]
pub fn encode_canvas_document(
    doc: &CanvasDocument,
    chart_blobs: &[(&str, &[u8])],
    control_blobs: &[(&str, &[u8])],
    media_blobs: &[(&str, &[u8])],
    kit_blobs: &[(&str, &[u8])],
) -> Vec<u8> {
    let mut blobs = BlobMap::default();
    for (id, bytes) in chart_blobs {
        blobs.charts.insert(id, bytes);
    }
    for (id, bytes) in control_blobs {
        blobs.controls.insert(id, bytes);
    }
    for (id, bytes) in media_blobs {
        blobs.media.insert(id, bytes);
    }
    for (id, bytes) in kit_blobs {
        blobs.kits.insert(id, bytes);
    }

    encode_document(doc, &blobs, None)
}

/// Re-encodes a canvas document after editing its metadata or Twin scenes.
/// Layer order and IDs must match the source. Each component snapshot is copied from its
/// original layer, including when boards reuse the same layer IDs.
///
/// # Errors
/// Returns [`ProtocolError`] if the source isn't a structurally valid `DTCD` snapshot.
pub fn reencode_canvas_document(
    doc: &CanvasDocument,
    source: &[u8],
) -> Result<Vec<u8>, ProtocolError> {
    let source = read_snapshot(source)?;
    validate_source_layers(&doc.active_board, source.active_board())?;
    for (board, raw) in [
        (doc.foreboard.as_ref(), source.foreboard()),
        (doc.backboard.as_ref(), source.backboard()),
    ] {
        match (board, raw) {
            (Some(board), Some(raw)) => validate_source_layers(board, raw)?,
            (None, None) => {}
            _ => {
                return Err(ProtocolError::Validation(
                    "board roles differ from source snapshot".to_owned(),
                ));
            }
        }
    }
    Ok(encode_document(doc, &BlobMap::default(), Some(source)))
}

fn validate_source_layers(
    board: &BoardLayerStack,
    source: doc_wire::CanvasBoard<'_>,
) -> Result<(), ProtocolError> {
    let source_layers = source.layers();
    if source_layers.map_or(0, |layers| layers.len()) != board.layers.len() {
        return Err(ProtocolError::Validation(
            "layer count differs from source snapshot".to_owned(),
        ));
    }
    if let Some(source_layers) = source_layers {
        for (layer, raw) in board.layers.iter().zip(source_layers.iter()) {
            if layer.id != raw.id() {
                return Err(ProtocolError::Validation(
                    "layer IDs differ from source snapshot".to_owned(),
                ));
            }
            match (layer.twin_scene.as_deref(), raw.twin_scene()) {
                (Some(child), Some(raw_child)) => validate_source_layers(child, raw_child)?,
                (None, None) => {}
                _ => {
                    return Err(ProtocolError::Validation(
                        "embedded boards differ from source snapshot".to_owned(),
                    ));
                }
            }
        }
    }
    Ok(())
}

fn encode_document(
    doc: &CanvasDocument,
    blobs: &BlobMap<'_>,
    source: Option<doc_wire::CanvasDocumentSnapshot<'_>>,
) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let active_board = encode_board(
        &mut fbb,
        &doc.active_board,
        blobs,
        source.map(|snap| snap.active_board()),
    );
    let foreboard = doc.foreboard.as_ref().map(|board| {
        encode_board(
            &mut fbb,
            board,
            blobs,
            source.and_then(|snap| snap.foreboard()),
        )
    });
    let backboard = doc.backboard.as_ref().map(|board| {
        encode_board(
            &mut fbb,
            board,
            blobs,
            source.and_then(|snap| snap.backboard()),
        )
    });

    let selected_ids = if doc.selected_ids.is_empty() {
        None
    } else {
        let items: Vec<_> = doc
            .selected_ids
            .iter()
            .map(|id| fbb.create_string(id))
            .collect();
        Some(fbb.create_vector(&items))
    };

    let (zoom_is_fit, zoom_percent) = match doc.zoom {
        ZoomMode::Fit => (true, 100.0),
        ZoomMode::Percent(pct) => (false, pct),
    };
    let pan_offset = doc_wire::Vec2::new(doc.pan_offset[0], doc.pan_offset[1]);

    let root = doc_wire::CanvasDocumentSnapshot::create(
        &mut fbb,
        &doc_wire::CanvasDocumentSnapshotArgs {
            mode: encode_render_mode(doc.mode),
            active_role: encode_active_role(doc.active_role),
            active_board: Some(active_board),
            foreboard,
            backboard,
            selected_ids,
            show_grid: doc.show_grid,
            show_rulers: doc.show_rulers,
            zoom_is_fit,
            zoom_percent,
            pan_offset: Some(&pan_offset),
        },
    );
    doc_wire::finish_canvas_document_snapshot_buffer(&mut fbb, root);
    fbb.finished_data().to_vec()
}

fn read_snapshot(bytes: &[u8]) -> Result<doc_wire::CanvasDocumentSnapshot<'_>, ProtocolError> {
    const HEADER_LEN: usize = flatbuffers::SIZE_UOFFSET + flatbuffers::FILE_IDENTIFIER_LENGTH;
    if bytes.len() > MAX_BUFFER_BYTES {
        return Err(ProtocolError::BufferTooLarge {
            len: bytes.len(),
            limit: MAX_BUFFER_BYTES,
        });
    }
    if bytes.len() < HEADER_LEN || !doc_wire::canvas_document_snapshot_buffer_has_identifier(bytes)
    {
        return Err(ProtocolError::WrongIdentifier { expected: "DTCD" });
    }

    doc_wire::root_as_canvas_document_snapshot_with_opts(&verifier_options(), bytes)
        .map_err(ProtocolError::InvalidBuffer)
}

fn clone_blob_pairs(pairs: &[(&str, &[u8])]) -> Vec<(String, Vec<u8>)> {
    pairs
        .iter()
        .map(|(id, bytes)| ((*id).to_owned(), (*bytes).to_vec()))
        .collect()
}

/// Verifies and decodes a `DTCD` FlatBuffers document snapshot without copying embedded layer blobs.
///
/// # Errors
///
/// Returns [`ProtocolError`] when the buffer exceeds limits, lacks the `DTCD` file identifier,
/// fails FlatBuffers structural verification, or violates domain validation rules.
pub fn decode_canvas_document_borrowed<'a>(
    bytes: &'a [u8],
) -> Result<DecodedCanvasDocumentRef<'a>, ProtocolError> {
    let snap = read_snapshot(bytes)?;
    let mut extracted = ExtractedBlobRefs::default();
    let active_board = decode_board(snap.active_board(), &mut extracted, 0)?;
    let foreboard = snap
        .foreboard()
        .map(|board| decode_board(board, &mut extracted, 0))
        .transpose()?;
    let backboard = snap
        .backboard()
        .map(|board| decode_board(board, &mut extracted, 0))
        .transpose()?;

    let selected_ids = snap
        .selected_ids()
        .map(|ids| ids.iter().map(str::to_owned).collect())
        .unwrap_or_default();

    let zoom = if snap.zoom_is_fit() {
        ZoomMode::Fit
    } else {
        let pct = snap.zoom_percent();
        if pct.is_finite() && pct > 0.0 {
            ZoomMode::Percent(pct)
        } else {
            ZoomMode::Fit
        }
    };

    let pan_offset = snap
        .pan_offset()
        .map_or([0.0, 0.0], |offset| [offset.x(), offset.y()]);
    if !pan_offset.into_iter().all(f32::is_finite) {
        return Err(ProtocolError::Validation(
            "pan_offset must be finite".to_owned(),
        ));
    }

    blob_validation::validate_dtcd_blob_refs(
        &extracted.charts,
        &extracted.controls,
        &extracted.media,
        &extracted.kits,
    )?;

    Ok(DecodedCanvasDocumentRef {
        document: CanvasDocument {
            mode: decode_render_mode(snap.mode()),
            active_role: decode_active_role(snap.active_role()),
            active_board,
            foreboard,
            backboard,
            transition: None,
            selected_ids,
            show_grid: snap.show_grid(),
            show_rulers: snap.show_rulers(),
            zoom,
            pan_offset,
        },
        chart_blobs: extracted.charts,
        control_blobs: extracted.controls,
        media_blobs: extracted.media,
        kit_blobs: extracted.kits,
        migrated_twin_scene: extracted.migrated_twin_scene,
    })
}

/// Verifies and decodes a `DTCD` FlatBuffers document snapshot, upgrading legacy Twin scenes.
///
/// # Errors
///
/// Returns [`ProtocolError`] when the buffer exceeds limits, lacks the `DTCD` file identifier,
/// fails FlatBuffers structural verification, or violates domain validation rules.
pub fn decode_canvas_document(bytes: &[u8]) -> Result<DecodedCanvasDocument, ProtocolError> {
    let decoded = decode_canvas_document_borrowed(bytes)?;
    Ok(DecodedCanvasDocument {
        document: decoded.document,
        migrated_twin_scene: decoded.migrated_twin_scene,
        chart_blobs: clone_blob_pairs(&decoded.chart_blobs),
        control_blobs: clone_blob_pairs(&decoded.control_blobs),
        media_blobs: clone_blob_pairs(&decoded.media_blobs),
        kit_blobs: clone_blob_pairs(&decoded.kit_blobs),
    })
}

/// Decodes only the active [`BoardLayerStack`] and embedded snapshots from a `DTCD` buffer.
///
/// # Errors
///
/// Returns [`ProtocolError`] if verification or domain validation fails.
pub fn decode_board_stack(bytes: &[u8]) -> Result<DecodedBoardStack, ProtocolError> {
    let decoded = decode_canvas_document(bytes)?;
    Ok(DecodedBoardStack {
        board: decoded.document.active_board,
        chart_blobs: decoded.chart_blobs,
        control_blobs: decoded.control_blobs,
        media_blobs: decoded.media_blobs,
        kit_blobs: decoded.kit_blobs,
    })
}

fn encode_board<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    board: &BoardLayerStack,
    blobs: &BlobMap<'_>,
    source: Option<doc_wire::CanvasBoard<'_>>,
) -> WIPOffset<doc_wire::CanvasBoard<'a>> {
    let id = fbb.create_string(&board.id);
    let name = fbb.create_string(&board.name);
    let camera_pos = doc_wire::Vec3::new(
        board.camera.position[0],
        board.camera.position[1],
        board.camera.position[2],
    );
    let camera_target = doc_wire::Vec3::new(
        board.camera.target[0],
        board.camera.target[1],
        board.camera.target[2],
    );
    let camera = doc_wire::CameraPose::create(
        fbb,
        &doc_wire::CameraPoseArgs {
            position: Some(&camera_pos),
            target: Some(&camera_target),
        },
    );
    let settings = encode_board_settings(fbb, &board.settings);

    let source_layers = source.and_then(|raw| raw.layers());
    let layer_offsets: Vec<_> = board
        .layers
        .iter()
        .enumerate()
        .map(|(index, layer)| {
            let raw = source_layers
                .filter(|layers| index < layers.len())
                .map(|layers| layers.get(index))
                .filter(|raw| raw.id() == layer.id);
            encode_layer(fbb, layer, blobs, raw)
        })
        .collect();
    let layers = fbb.create_vector(&layer_offsets);

    let existing = board.twin_scene_doc.as_ref();
    let upgraded = twin_scene_migration::upgrade_scene(
        existing,
        board.view,
        board.camera,
        board.settings.background_color,
        &board.layers,
    );
    let twin_scene = upgraded
        .as_ref()
        .or(existing)
        .map(|doc| twin_v2_codec::encode_twin_scene_doc(fbb, doc));

    doc_wire::CanvasBoard::create(
        fbb,
        &doc_wire::CanvasBoardArgs {
            id: Some(id),
            name: Some(name),
            view: encode_scene_view(board.view),
            camera: Some(camera),
            settings: Some(settings),
            layers: Some(layers),
            twin_scene,
        },
    )
}

fn decode_board<'a>(
    wire: doc_wire::CanvasBoard<'a>,
    extracted: &mut ExtractedBlobRefs<'a>,
    depth: usize,
) -> Result<BoardLayerStack, ProtocolError> {
    if depth > MAX_EMBEDDED_DEPTH {
        return Err(ProtocolError::Validation(
            "embedded twin_scene nesting depth exceeded limit".to_owned(),
        ));
    }

    let id = wire.id();
    if id.trim().is_empty() {
        return Err(ProtocolError::Validation(
            "board id must not be empty".to_owned(),
        ));
    }

    let camera = match wire.camera() {
        Some(cam) => {
            let pos = cam.position();
            let target = cam.target();
            let pose = CameraPose {
                position: [pos.x(), pos.y(), pos.z()],
                target: [target.x(), target.y(), target.z()],
            };
            if !pose
                .position
                .into_iter()
                .chain(pose.target)
                .all(f32::is_finite)
                || pose.position == pose.target
            {
                return Err(ProtocolError::Validation(format!(
                    "board '{id}' camera position and target must be finite and distinct"
                )));
            }
            pose
        }
        None => CameraPose::default(),
    };

    let settings = decode_board_settings(wire.settings())?;

    let mut layers = Vec::new();
    if let Some(raw_layers) = wire.layers() {
        if raw_layers.len() > MAX_LAYERS_PER_BOARD {
            return Err(ProtocolError::Validation(format!(
                "board '{id}' exceeds {MAX_LAYERS_PER_BOARD} layers"
            )));
        }
        let mut seen = FxHashSet::with_capacity_and_hasher(raw_layers.len(), FxBuildHasher);
        for raw_layer in raw_layers {
            let layer = decode_layer(raw_layer, extracted, depth)?;
            if !seen.insert(layer.id.clone()) {
                return Err(ProtocolError::Validation(format!(
                    "duplicate layer id '{}' in board '{id}'",
                    layer.id
                )));
            }
            layers.push(layer);
        }
    }

    let mut twin_scene_doc = wire
        .twin_scene()
        .map(twin_v2_codec::decode_twin_scene_doc)
        .transpose()?;
    let view = decode_scene_view(wire.view());
    if let Some(upgraded) = twin_scene_migration::upgrade_scene(
        twin_scene_doc.as_ref(),
        view,
        camera,
        settings.background_color,
        &layers,
    ) {
        extracted.migrated_twin_scene = true;
        twin_scene_doc = Some(upgraded);
    }
    if let Some(ref doc) = twin_scene_doc {
        validate_twin_scene_doc(doc)?;
    }

    Ok(BoardLayerStack {
        id: id.to_owned(),
        name: wire.name().unwrap_or_default().to_owned(),
        view,
        camera,
        settings,
        layers,
        twin_scene_doc,
    })
}

fn encode_layer<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    layer: &LayerNode,
    blobs: &BlobMap<'_>,
    source: Option<doc_wire::CanvasLayer<'_>>,
) -> WIPOffset<doc_wire::CanvasLayer<'a>> {
    let id = fbb.create_string(&layer.id);
    let name = fbb.create_string(&layer.name);
    let group_id = layer.group_id.as_deref().map(|s| fbb.create_string(s));
    let parent_id = layer.parent_id.as_deref().map(|s| fbb.create_string(s));
    let preset_id = layer.preset_id.as_deref().map(|s| fbb.create_string(s));
    let style = encode_widget_style(fbb, &layer.style);
    let widget_config = encode_widget_config(fbb, &layer.widget_config);

    let copy_blob = |fbb: &mut FlatBufferBuilder<'a>, raw: Option<&[u8]>, by_id: Option<&[u8]>| {
        raw.or(by_id)
            .filter(|bytes| !bytes.is_empty())
            .map(|bytes| fbb.create_vector(bytes))
    };
    let chart_snapshot = copy_blob(
        fbb,
        source
            .and_then(|layer| layer.chart_snapshot())
            .map(|v| v.bytes()),
        blobs.charts.get(layer.id.as_str()).copied(),
    );
    let control_snapshot = copy_blob(
        fbb,
        source
            .and_then(|layer| layer.control_snapshot())
            .map(|v| v.bytes()),
        blobs.controls.get(layer.id.as_str()).copied(),
    );
    let media_snapshot = copy_blob(
        fbb,
        source
            .and_then(|layer| layer.media_snapshot())
            .map(|v| v.bytes()),
        blobs.media.get(layer.id.as_str()).copied(),
    );
    let kit_snapshot = copy_blob(
        fbb,
        source
            .and_then(|layer| layer.kit_snapshot())
            .map(|v| v.bytes()),
        blobs.kits.get(layer.id.as_str()).copied(),
    );

    let twin_scene = layer.twin_scene.as_deref().map(|board| {
        encode_board(
            fbb,
            board,
            blobs,
            source.and_then(|layer| layer.twin_scene()),
        )
    });
    let node_ext = layer
        .node_ext
        .as_deref()
        .map(|ext| twin_v2_codec::encode_node_ext(fbb, ext));

    let center = doc_wire::Vec3::new(layer.center[0], layer.center[1], layer.center[2]);
    let size = doc_wire::Vec3::new(layer.size[0], layer.size[1], layer.size[2]);
    let color = doc_wire::Rgb::new(layer.color[0], layer.color[1], layer.color[2]);

    doc_wire::CanvasLayer::create(
        fbb,
        &doc_wire::CanvasLayerArgs {
            id: Some(id),
            name: Some(name),
            group_id,
            category: encode_widget_category(layer.category),
            preset_id,
            center: Some(&center),
            size: Some(&size),
            color: Some(&color),
            hidden: layer.hidden,
            locked: layer.locked,
            style: Some(style),
            widget_config: Some(widget_config),
            has_chart: layer.has_chart || chart_snapshot.is_some(),
            chart_snapshot,
            control_snapshot,
            media_snapshot,
            twin_scene,
            kit_snapshot,
            parent_id,
            node_ext,
        },
    )
}

fn decode_layer<'a>(
    wire: doc_wire::CanvasLayer<'a>,
    extracted: &mut ExtractedBlobRefs<'a>,
    depth: usize,
) -> Result<LayerNode, ProtocolError> {
    let id = wire.id();
    if id.trim().is_empty() {
        return Err(ProtocolError::Validation(
            "layer id must not be empty".to_owned(),
        ));
    }

    let center = wire
        .center()
        .map_or([0.0, 0.0, 0.0], |v| [v.x(), v.y(), v.z()]);
    let size = wire
        .size()
        .map_or([1.0, 1.0, 1.0], |v| [v.x(), v.y(), v.z()]);
    let color = wire
        .color()
        .map_or([1.0, 1.0, 1.0], |c| [c.r(), c.g(), c.b()]);

    if !center.into_iter().all(f32::is_finite)
        || !size.into_iter().all(|v| v.is_finite() && v > 0.0)
        || !color
            .into_iter()
            .all(|c| c.is_finite() && (0.0..=1.0).contains(&c))
    {
        return Err(ProtocolError::Validation(format!(
            "layer '{id}' geometry or color out of bounds"
        )));
    }

    let style = decode_widget_style(wire.style())?;
    let widget_config = decode_widget_config(wire.widget_config())?;
    let preset_id = opt_non_empty(wire.preset_id());
    if preset_id.as_deref() == Some("3d-equipment")
        && let Some(ref content) = widget_config.content
        && !twin_v2_codec::is_safe_url(content)
    {
        return Err(ProtocolError::Validation(
            "3d-equipment widget config content contains unsafe URL".to_owned(),
        ));
    }

    let mut has_chart = wire.has_chart();
    if let Some(chart_bytes) = wire.chart_snapshot().filter(|b| !b.bytes().is_empty()) {
        has_chart = true;
        extracted.charts.push((id, chart_bytes.bytes()));
    }
    if let Some(ctrl_bytes) = wire.control_snapshot().filter(|b| !b.bytes().is_empty()) {
        extracted.controls.push((id, ctrl_bytes.bytes()));
    }
    if let Some(media_bytes) = wire.media_snapshot().filter(|b| !b.bytes().is_empty()) {
        extracted.media.push((id, media_bytes.bytes()));
    }
    if let Some(kit_bytes) = wire.kit_snapshot().filter(|b| !b.bytes().is_empty()) {
        extracted.kits.push((id, kit_bytes.bytes()));
    }

    let twin_scene = wire
        .twin_scene()
        .map(|board| decode_board(board, extracted, depth + 1).map(Box::new))
        .transpose()?;

    let node_ext = wire
        .node_ext()
        .map(|ext| twin_v2_codec::decode_node_ext(ext).map(Box::new))
        .transpose()?;

    Ok(LayerNode {
        id: id.to_owned(),
        name: wire.name().unwrap_or_default().to_owned(),
        group_id: opt_non_empty(wire.group_id()),
        parent_id: opt_non_empty(wire.parent_id()),
        category: decode_widget_category(wire.category()),
        preset_id,
        center,
        size,
        color,
        hidden: wire.hidden(),
        locked: wire.locked(),
        style,
        widget_config,
        has_chart,
        twin_scene,
        node_ext,
    })
}

fn encode_board_settings<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    settings: &BoardSettings,
) -> WIPOffset<doc_wire::BoardSettings<'a>> {
    let fill_color = rgba_wire(settings.fill_color);
    let bg_color = settings.background_color.map(rgba_wire);
    let background_media_key = settings
        .background_media_key
        .as_deref()
        .map(|s| fbb.create_string(s));
    let background_gradient_css = settings
        .background_gradient_css
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|s| fbb.create_string(s));
    let (np_enabled, np_top, np_right, np_bottom, np_left) = match settings.background_nine_patch {
        Some([top, right, bottom, left]) => (true, top, right, bottom, left),
        None => (false, 0.0, 0.0, 0.0, 0.0),
    };

    doc_wire::BoardSettings::create(
        fbb,
        &doc_wire::BoardSettingsArgs {
            width_px: settings.width_px,
            height_px: settings.height_px,
            display_mode: encode_display_mode(settings.display_mode),
            layout_mode: encode_layout_mode(settings.layout_mode),
            fill_color: Some(&fill_color),
            background_enabled: settings.background_enabled,
            background_color: bg_color.as_ref(),
            background_media_key,
            background_fill_mode: encode_bg_fill_mode(settings.background_fill_mode),
            background_blur_px: settings.background_blur_px,
            carousel_enabled: settings.carousel_enabled,
            carousel_animation: encode_carousel_anim(settings.carousel_animation),
            carousel_duration_sec: settings.carousel_duration_sec,
            carousel_interval_sec: settings.carousel_interval_sec,
            background_nine_patch_enabled: np_enabled,
            background_nine_patch_top: np_top,
            background_nine_patch_right: np_right,
            background_nine_patch_bottom: np_bottom,
            background_nine_patch_left: np_left,
            background_gradient_css,
        },
    )
}

fn decode_board_settings(
    wire: Option<doc_wire::BoardSettings<'_>>,
) -> Result<BoardSettings, ProtocolError> {
    let Some(w) = wire else {
        return Ok(BoardSettings::default());
    };
    let width_px = w.width_px();
    let height_px = w.height_px();
    let bg_blur = w.background_blur_px();
    let dur = w.carousel_duration_sec();
    let interval = w.carousel_interval_sec();
    if !width_px.is_finite()
        || width_px <= 0.0
        || !height_px.is_finite()
        || height_px <= 0.0
        || !bg_blur.is_finite()
        || bg_blur < 0.0
        || !dur.is_finite()
        || dur < 0.0
        || !interval.is_finite()
        || interval <= 0.0
    {
        return Err(ProtocolError::Validation(
            "board settings dimensions or timing out of bounds".to_owned(),
        ));
    }

    let background_media_key = opt_non_empty(w.background_media_key());
    if let Some(ref key) = background_media_key
        && !twin_v2_codec::is_safe_url(key)
    {
        return Err(ProtocolError::Validation(
            "board settings background_media_key contains unsafe URL".to_owned(),
        ));
    }

    let background_nine_patch = if w.background_nine_patch_enabled() {
        let top = w.background_nine_patch_top();
        let right = w.background_nine_patch_right();
        let bottom = w.background_nine_patch_bottom();
        let left = w.background_nine_patch_left();
        if [top, right, bottom, left]
            .into_iter()
            .all(|v| v.is_finite() && v >= 0.0)
        {
            Some([top, right, bottom, left])
        } else {
            None
        }
    } else {
        None
    };
    let background_gradient_css = opt_non_empty(w.background_gradient_css());

    Ok(BoardSettings {
        width_px,
        height_px,
        display_mode: decode_display_mode(w.display_mode()),
        layout_mode: decode_layout_mode(w.layout_mode()),
        fill_color: w.fill_color().map_or([0, 0, 0, 255], rgba_from_wire),
        background_enabled: w.background_enabled(),
        background_color: w.background_color().map(rgba_from_wire),
        background_media_key,
        background_fill_mode: decode_bg_fill_mode(w.background_fill_mode()),
        background_blur_px: bg_blur,
        carousel_enabled: w.carousel_enabled(),
        carousel_animation: decode_carousel_anim(w.carousel_animation()),
        carousel_duration_sec: dur,
        carousel_interval_sec: interval,
        background_nine_patch,
        background_gradient_css,
    })
}

fn encode_widget_style<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    style: &WidgetStyle,
) -> WIPOffset<doc_wire::WidgetStyle<'a>> {
    let border_color = style.border_color.map(rgba_wire);
    let panel_background = style.panel_background.map(rgba_wire);
    let panel_background_media_key = style
        .panel_background_media_key
        .as_deref()
        .map(|s| fbb.create_string(s));
    let panel_background_gradient_css = style
        .panel_background_gradient_css
        .as_deref()
        .map(|s| fbb.create_string(s));

    let (np_enabled, np_top, np_right, np_bottom, np_left) = match style.panel_background_nine_patch
    {
        Some([top, right, bottom, left]) => (true, top, right, bottom, left),
        None => (false, 0.0, 0.0, 0.0, 0.0),
    };

    doc_wire::WidgetStyle::create(
        fbb,
        &doc_wire::WidgetStyleArgs {
            rotation_deg: style.rotation_deg,
            opacity: style.opacity,
            border_radius: style.border_radius,
            border_width: style.border_width,
            border_color: border_color.as_ref(),
            panel_background: panel_background.as_ref(),
            font_size: style.font_size,
            border_style: encode_border_style(style.border_style),
            panel_background_media_key,
            panel_background_fill_mode: encode_bg_fill_mode(style.panel_background_fill_mode),
            panel_background_blur_px: style.panel_background_blur_px,
            rotate_x_deg: style.rotate_x_deg,
            rotate_y_deg: style.rotate_y_deg,
            panel_background_nine_patch_enabled: np_enabled,
            panel_background_nine_patch_top: np_top,
            panel_background_nine_patch_right: np_right,
            panel_background_nine_patch_bottom: np_bottom,
            panel_background_nine_patch_left: np_left,
            panel_background_gradient_css,
        },
    )
}

fn decode_widget_style(
    wire: Option<doc_wire::WidgetStyle<'_>>,
) -> Result<WidgetStyle, ProtocolError> {
    let Some(w) = wire else {
        return Ok(WidgetStyle::default());
    };
    let opacity = w.opacity();
    let rotation_deg = w.rotation_deg();
    let font_size = w.font_size();
    let border_radius = w.border_radius();
    let border_width = w.border_width();
    let blur = w.panel_background_blur_px();
    let rotate_x_deg = w.rotate_x_deg();
    let rotate_y_deg = w.rotate_y_deg();
    let np_enabled = w.panel_background_nine_patch_enabled();
    let np_top = w.panel_background_nine_patch_top();
    let np_right = w.panel_background_nine_patch_right();
    let np_bottom = w.panel_background_nine_patch_bottom();
    let np_left = w.panel_background_nine_patch_left();
    if !opacity.is_finite()
        || !(0.0..=1.0).contains(&opacity)
        || !rotation_deg.is_finite()
        || !font_size.is_finite()
        || font_size <= 0.0
        || !border_radius.is_finite()
        || border_radius < 0.0
        || !border_width.is_finite()
        || border_width < 0.0
        || !blur.is_finite()
        || blur < 0.0
        || !rotate_x_deg.is_finite()
        || !rotate_y_deg.is_finite()
        || (np_enabled
            && ([np_top, np_right, np_bottom, np_left]
                .into_iter()
                .any(|v| !v.is_finite() || v < 0.0)))
    {
        return Err(ProtocolError::Validation(
            "widget style numeric bounds invalid".to_owned(),
        ));
    }

    let panel_background_media_key = opt_non_empty(w.panel_background_media_key());
    if let Some(ref key) = panel_background_media_key
        && !twin_v2_codec::is_safe_url(key)
    {
        return Err(ProtocolError::Validation(
            "widget style panel_background_media_key contains unsafe URL".to_owned(),
        ));
    }

    let panel_background_nine_patch = if np_enabled {
        Some([
            np_top.clamp(0.0, 2000.0),
            np_right.clamp(0.0, 2000.0),
            np_bottom.clamp(0.0, 2000.0),
            np_left.clamp(0.0, 2000.0),
        ])
    } else {
        None
    };

    let panel_background_gradient_css = opt_non_empty(w.panel_background_gradient_css());
    if let Some(ref css) = panel_background_gradient_css
        && css.len() > 2048
    {
        return Err(ProtocolError::Validation(
            "widget style panel_background_gradient_css exceeds limit".to_owned(),
        ));
    }

    Ok(WidgetStyle {
        rotation_deg,
        opacity,
        border_radius,
        border_width,
        border_color: w.border_color().map(rgba_from_wire),
        panel_background: w.panel_background().map(rgba_from_wire),
        font_size,
        border_style: decode_border_style(w.border_style()),
        panel_background_media_key,
        panel_background_fill_mode: decode_bg_fill_mode(w.panel_background_fill_mode()),
        panel_background_blur_px: blur,
        rotate_x_deg,
        rotate_y_deg,
        panel_background_nine_patch,
        panel_background_gradient_css,
    })
}

fn encode_widget_config<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    cfg: &WidgetConfig,
) -> WIPOffset<doc_wire::WidgetConfig<'a>> {
    let title = cfg.title.as_deref().map(|s| fbb.create_string(s));
    let subtitle = cfg.subtitle.as_deref().map(|s| fbb.create_string(s));
    let value = cfg.value.as_deref().map(|s| fbb.create_string(s));
    let unit = cfg.unit.as_deref().map(|s| fbb.create_string(s));
    let trend = cfg.trend.as_deref().map(|s| fbb.create_string(s));
    let content = cfg.content.as_deref().map(|s| fbb.create_string(s));
    let button_text = cfg.button_text.as_deref().map(|s| fbb.create_string(s));
    let time_format = cfg.time_format.as_deref().map(|s| fbb.create_string(s));

    let options = if cfg.options.is_empty() {
        None
    } else {
        let items: Vec<_> = cfg.options.iter().map(|s| fbb.create_string(s)).collect();
        Some(fbb.create_vector(&items))
    };

    let text_columns = if cfg.text_columns.is_empty() {
        None
    } else {
        let items: Vec<_> = cfg
            .text_columns
            .iter()
            .map(|s| fbb.create_string(s))
            .collect();
        Some(fbb.create_vector(&items))
    };

    let text_rows = if cfg.text_rows.is_empty() {
        None
    } else {
        let rows: Vec<_> = cfg
            .text_rows
            .iter()
            .map(|row| {
                let cells: Vec<_> = row.iter().map(|c| fbb.create_string(c)).collect();
                let cells_vec = fbb.create_vector(&cells);
                doc_wire::TextRow::create(
                    fbb,
                    &doc_wire::TextRowArgs {
                        cells: Some(cells_vec),
                    },
                )
            })
            .collect();
        Some(fbb.create_vector(&rows))
    };

    let text_words = if cfg.text_words.is_empty() {
        None
    } else {
        let words: Vec<_> = cfg
            .text_words
            .iter()
            .map(|w| {
                let label = fbb.create_string(&w.label);
                doc_wire::TextWord::create(
                    fbb,
                    &doc_wire::TextWordArgs {
                        label: Some(label),
                        weight: w.weight,
                    },
                )
            })
            .collect();
        Some(fbb.create_vector(&words))
    };

    let cover_media_key = cfg.cover_media_key.as_deref().map(|s| fbb.create_string(s));
    let font_family = cfg.font_family.as_deref().map(|s| fbb.create_string(s));
    let text_overflow = cfg.text_overflow.as_deref().map(|s| fbb.create_string(s));
    let v_align = cfg.v_align.as_deref().map(|s| fbb.create_string(s));
    let glow_color = cfg.glow_color.map(rgba_wire);
    let shadow_color = cfg.shadow_color.map(rgba_wire);
    let animation_type = cfg.animation_type.as_deref().map(|s| fbb.create_string(s));
    let text_color = cfg.text_color.map(rgba_wire);
    let title_color = cfg.title_color.map(rgba_wire);
    let unit_color = cfg.unit_color.map(rgba_wire);
    let unit_position = cfg.unit_position.as_deref().map(|s| fbb.create_string(s));
    let number_prefix = cfg.number_prefix.as_deref().map(|s| fbb.create_string(s));
    let number_suffix = cfg.number_suffix.as_deref().map(|s| fbb.create_string(s));
    let trend_up_color = cfg.trend_up_color.map(rgba_wire);
    let trend_flat_color = cfg.trend_flat_color.map(rgba_wire);
    let trend_down_color = cfg.trend_down_color.map(rgba_wire);
    let trend_up_icon = cfg.trend_up_icon.as_deref().map(|s| fbb.create_string(s));
    let trend_flat_icon = cfg.trend_flat_icon.as_deref().map(|s| fbb.create_string(s));
    let trend_down_icon = cfg.trend_down_icon.as_deref().map(|s| fbb.create_string(s));
    let table_index_header = cfg
        .table_index_header
        .as_deref()
        .map(|s| fbb.create_string(s));
    let table_header_bg = cfg.table_header_bg.map(rgba_wire);
    let table_header_color = cfg.table_header_color.map(rgba_wire);
    let table_row_bg = cfg.table_row_bg.map(rgba_wire);
    let table_odd_row_bg = cfg.table_odd_row_bg.map(rgba_wire);
    let table_row_color = cfg.table_row_color.map(rgba_wire);
    let table_border_color = cfg.table_border_color.map(rgba_wire);
    let table_summary_label = cfg
        .table_summary_label
        .as_deref()
        .map(|s| fbb.create_string(s));
    let table_action_label = cfg
        .table_action_label
        .as_deref()
        .map(|s| fbb.create_string(s));
    let table_col_aligns = if cfg.table_col_aligns.is_empty() {
        None
    } else {
        let items: Vec<_> = cfg
            .table_col_aligns
            .iter()
            .copied()
            .map(encode_text_align)
            .collect();
        Some(fbb.create_vector(&items))
    };
    let report_merges = if cfg.report_merges.is_empty() {
        None
    } else {
        let items: Vec<_> = cfg
            .report_merges
            .iter()
            .map(|m| {
                doc_wire::TextReportMerge::create(
                    fbb,
                    &doc_wire::TextReportMergeArgs {
                        row: u32::try_from(m.row).unwrap_or(u32::MAX),
                        col: u32::try_from(m.col).unwrap_or(u32::MAX),
                        row_span: u32::try_from(m.row_span.max(1)).unwrap_or(1),
                        col_span: u32::try_from(m.col_span.max(1)).unwrap_or(1),
                    },
                )
            })
            .collect();
        Some(fbb.create_vector(&items))
    };
    let report_cell_styles = if cfg.report_cell_styles.is_empty() {
        None
    } else {
        let items: Vec<_> = cfg
            .report_cell_styles
            .iter()
            .map(|s| {
                let bg = s.bg.map(rgba_wire);
                let color = s.color.map(rgba_wire);
                doc_wire::TextReportCellStyle::create(
                    fbb,
                    &doc_wire::TextReportCellStyleArgs {
                        row: u32::try_from(s.row).unwrap_or(u32::MAX),
                        col: u32::try_from(s.col).unwrap_or(u32::MAX),
                        bg: bg.as_ref(),
                        color: color.as_ref(),
                        bold: s.bold,
                        text_align: encode_text_align(s.text_align),
                    },
                )
            })
            .collect();
        Some(fbb.create_vector(&items))
    };
    let cloud_colors = if cfg.cloud_colors.is_empty() {
        None
    } else {
        let items: Vec<_> = cfg.cloud_colors.iter().copied().map(rgba_wire).collect();
        Some(fbb.create_vector(&items))
    };
    let cloud_shape = cfg.cloud_shape.as_deref().map(|s| fbb.create_string(s));
    let cloud_angle_mode = cfg
        .cloud_angle_mode
        .as_deref()
        .map(|s| fbb.create_string(s));
    let flip_card_bg = cfg.flip_card_bg.map(rgba_wire);
    let flip_card_border = cfg.flip_card_border.map(rgba_wire);
    let selection_highlight_color = cfg.selection_highlight_color.map(rgba_wire);

    doc_wire::WidgetConfig::create(
        fbb,
        &doc_wire::WidgetConfigArgs {
            title,
            subtitle,
            value,
            unit,
            trend,
            content,
            text_align: encode_text_align(cfg.text_align),
            options,
            active_option: u32::try_from(cfg.active_option).unwrap_or(u32::MAX),
            checked: cfg.checked,
            button_text,
            time_format,
            animate: cfg.animate,
            text_columns,
            text_rows,
            text_words,
            text_show_value: cfg.text_show_value,
            mouse_through: cfg.mouse_through,
            should_load: cfg.should_load,
            cover_media_key,
            font_family,
            font_spacing: cfg.font_spacing,
            font_indent: cfg.font_indent,
            italic: cfg.italic,
            text_overflow,
            v_align,
            glow_color: glow_color.as_ref(),
            glow_blur: cfg.glow_blur,
            glow_offset_x: cfg.glow_offset_x,
            glow_offset_y: cfg.glow_offset_y,
            shadow_color: shadow_color.as_ref(),
            shadow_blur: cfg.shadow_blur,
            shadow_offset_x: cfg.shadow_offset_x,
            shadow_offset_y: cfg.shadow_offset_y,
            play_animation: cfg.play_animation,
            animation_type,
            animation_duration_sec: cfg.animation_duration_sec,
            animation_delay_sec: cfg.animation_delay_sec,
            animation_loop: cfg.animation_loop,
            line_height: cfg.line_height,
            text_color: text_color.as_ref(),
            title_color: title_color.as_ref(),
            title_font_size: cfg.title_font_size,
            unit_color: unit_color.as_ref(),
            unit_font_size: cfg.unit_font_size,
            unit_position,
            number_grouping: cfg.number_grouping,
            number_decimals: cfg.number_decimals,
            number_prefix,
            number_suffix,
            trend_up_color: trend_up_color.as_ref(),
            trend_flat_color: trend_flat_color.as_ref(),
            trend_down_color: trend_down_color.as_ref(),
            trend_up_icon,
            trend_flat_icon,
            trend_down_icon,
            table_index_header,
            table_index_start: cfg.table_index_start,
            table_index_width: cfg.table_index_width,
            table_header_bg: table_header_bg.as_ref(),
            table_header_color: table_header_color.as_ref(),
            table_row_bg: table_row_bg.as_ref(),
            table_odd_row_bg: table_odd_row_bg.as_ref(),
            table_row_color: table_row_color.as_ref(),
            table_border_color: table_border_color.as_ref(),
            table_show_grid: cfg.table_show_grid,
            table_show_summary: cfg.table_show_summary,
            table_summary_label,
            table_show_checkbox: cfg.table_show_checkbox,
            table_action_label,
            table_page_size: u32::try_from(cfg.table_page_size).unwrap_or(u32::MAX),
            table_current_page: u32::try_from(cfg.table_current_page).unwrap_or(u32::MAX),
            table_active_row: cfg.table_active_row,
            selection_highlight_color: selection_highlight_color.as_ref(),
            table_col_aligns,
            report_merges,
            report_cell_styles,
            cloud_colors,
            cloud_shape,
            cloud_padding: cfg.cloud_padding,
            cloud_show_tooltip: cfg.cloud_show_tooltip,
            cloud_angle_mode,
            flip_card_bg: flip_card_bg.as_ref(),
            flip_card_border: flip_card_border.as_ref(),
            flip_card_radius: cfg.flip_card_radius,
            flip_card_gap: cfg.flip_card_gap,
            flip_anim_duration_ms: cfg.flip_anim_duration_ms,
            flip_show_card: cfg.flip_show_card,
        },
    )
}

fn decode_widget_config(
    wire: Option<doc_wire::WidgetConfig<'_>>,
) -> Result<WidgetConfig, ProtocolError> {
    let Some(w) = wire else {
        return Ok(WidgetConfig::default());
    };
    let cover_media_key = opt_non_empty(w.cover_media_key());
    if let Some(ref key) = cover_media_key
        && !twin_v2_codec::is_safe_url(key)
    {
        return Err(ProtocolError::Validation(
            "widget config cover_media_key contains unsafe URL".to_owned(),
        ));
    }
    Ok(WidgetConfig {
        title: opt_non_empty(w.title()),
        subtitle: opt_non_empty(w.subtitle()),
        value: opt_non_empty(w.value()),
        unit: opt_non_empty(w.unit()),
        trend: opt_non_empty(w.trend()),
        content: opt_non_empty(w.content()),
        text_align: decode_text_align(w.text_align()),
        options: w
            .options()
            .map(|opts| opts.iter().map(str::to_owned).collect())
            .unwrap_or_default(),
        active_option: w.active_option() as usize,
        checked: w.checked(),
        button_text: opt_non_empty(w.button_text()),
        time_format: opt_non_empty(w.time_format()),
        animate: w.animate(),
        text_columns: w
            .text_columns()
            .map(|cols| cols.iter().map(str::to_owned).collect())
            .unwrap_or_default(),
        text_rows: w
            .text_rows()
            .map(|rows| {
                rows.iter()
                    .map(|row| {
                        row.cells()
                            .map(|cells| cells.iter().map(str::to_owned).collect())
                            .unwrap_or_default()
                    })
                    .collect()
            })
            .unwrap_or_default(),
        text_words: w
            .text_words()
            .map(|words| {
                words
                    .iter()
                    .map(|word| TextWord {
                        label: word.label().unwrap_or_default().to_owned(),
                        weight: word.weight(),
                    })
                    .collect()
            })
            .unwrap_or_default(),
        text_show_value: w.text_show_value(),
        mouse_through: w.mouse_through(),
        should_load: w.should_load(),
        cover_media_key,
        font_family: opt_non_empty(w.font_family()),
        font_spacing: w.font_spacing(),
        font_indent: w.font_indent(),
        italic: w.italic(),
        text_overflow: opt_non_empty(w.text_overflow()),
        v_align: opt_non_empty(w.v_align()),
        glow_color: w.glow_color().map(rgba_from_wire),
        glow_blur: w.glow_blur(),
        glow_offset_x: w.glow_offset_x(),
        glow_offset_y: w.glow_offset_y(),
        shadow_color: w.shadow_color().map(rgba_from_wire),
        shadow_blur: w.shadow_blur(),
        shadow_offset_x: w.shadow_offset_x(),
        shadow_offset_y: w.shadow_offset_y(),
        play_animation: w.play_animation(),
        animation_type: opt_non_empty(w.animation_type()),
        animation_duration_sec: w.animation_duration_sec(),
        animation_delay_sec: w.animation_delay_sec(),
        animation_loop: w.animation_loop(),
        line_height: w.line_height(),
        text_color: w.text_color().map(rgba_from_wire),
        title_color: w.title_color().map(rgba_from_wire),
        title_font_size: w.title_font_size(),
        unit_color: w.unit_color().map(rgba_from_wire),
        unit_font_size: w.unit_font_size(),
        unit_position: opt_non_empty(w.unit_position()),
        number_grouping: w.number_grouping(),
        number_decimals: w.number_decimals(),
        number_prefix: opt_non_empty(w.number_prefix()),
        number_suffix: opt_non_empty(w.number_suffix()),
        trend_up_color: w.trend_up_color().map(rgba_from_wire),
        trend_flat_color: w.trend_flat_color().map(rgba_from_wire),
        trend_down_color: w.trend_down_color().map(rgba_from_wire),
        trend_up_icon: opt_non_empty(w.trend_up_icon()),
        trend_flat_icon: opt_non_empty(w.trend_flat_icon()),
        trend_down_icon: opt_non_empty(w.trend_down_icon()),
        table_index_header: opt_non_empty(w.table_index_header()),
        table_index_start: w.table_index_start(),
        table_index_width: w.table_index_width(),
        table_header_bg: w.table_header_bg().map(rgba_from_wire),
        table_header_color: w.table_header_color().map(rgba_from_wire),
        table_row_bg: w.table_row_bg().map(rgba_from_wire),
        table_odd_row_bg: w.table_odd_row_bg().map(rgba_from_wire),
        table_row_color: w.table_row_color().map(rgba_from_wire),
        table_border_color: w.table_border_color().map(rgba_from_wire),
        table_show_grid: w.table_show_grid(),
        table_show_summary: w.table_show_summary(),
        table_summary_label: opt_non_empty(w.table_summary_label()),
        table_show_checkbox: w.table_show_checkbox(),
        table_action_label: opt_non_empty(w.table_action_label()),
        table_page_size: w.table_page_size() as usize,
        table_current_page: w.table_current_page() as usize,
        table_active_row: w.table_active_row(),
        selection_highlight_color: w.selection_highlight_color().map(rgba_from_wire),
        table_col_aligns: w
            .table_col_aligns()
            .map(|list| list.iter().map(decode_text_align).collect())
            .unwrap_or_default(),
        report_merges: w
            .report_merges()
            .map(|list| {
                list.iter()
                    .map(|m| TextReportMerge {
                        row: m.row() as usize,
                        col: m.col() as usize,
                        row_span: (m.row_span() as usize).max(1),
                        col_span: (m.col_span() as usize).max(1),
                    })
                    .collect()
            })
            .unwrap_or_default(),
        report_cell_styles: w
            .report_cell_styles()
            .map(|list| {
                list.iter()
                    .map(|s| TextReportCellStyle {
                        row: s.row() as usize,
                        col: s.col() as usize,
                        bg: s.bg().map(rgba_from_wire),
                        color: s.color().map(rgba_from_wire),
                        bold: s.bold(),
                        text_align: decode_text_align(s.text_align()),
                    })
                    .collect()
            })
            .unwrap_or_default(),
        cloud_colors: w
            .cloud_colors()
            .map(|list| list.iter().map(rgba_from_wire).collect())
            .unwrap_or_default(),
        cloud_shape: opt_non_empty(w.cloud_shape()),
        cloud_padding: w.cloud_padding(),
        cloud_show_tooltip: w.cloud_show_tooltip(),
        cloud_angle_mode: opt_non_empty(w.cloud_angle_mode()),
        flip_card_bg: w.flip_card_bg().map(rgba_from_wire),
        flip_card_border: w.flip_card_border().map(rgba_from_wire),
        flip_card_radius: w.flip_card_radius(),
        flip_card_gap: w.flip_card_gap(),
        flip_anim_duration_ms: w.flip_anim_duration_ms(),
        flip_show_card: w.flip_show_card(),
    })
}

fn opt_non_empty(s: Option<&str>) -> Option<String> {
    s.filter(|v| !v.is_empty()).map(str::to_owned)
}

fn rgba_wire([r, g, b, a]: [u8; 4]) -> doc_wire::Rgba {
    doc_wire::Rgba::new(r, g, b, a)
}

fn rgba_from_wire(c: &doc_wire::Rgba) -> [u8; 4] {
    [c.r(), c.g(), c.b(), c.a()]
}

fn encode_render_mode(m: RenderMode) -> doc_wire::RenderMode {
    match m {
        RenderMode::Editor => doc_wire::RenderMode::Editor,
        RenderMode::Preview => doc_wire::RenderMode::Preview,
        RenderMode::Published => doc_wire::RenderMode::Published,
    }
}

fn decode_render_mode(m: doc_wire::RenderMode) -> RenderMode {
    match m {
        doc_wire::RenderMode::Preview => RenderMode::Preview,
        doc_wire::RenderMode::Published => RenderMode::Published,
        _ => RenderMode::Editor,
    }
}

fn encode_active_role(r: ActiveRole) -> doc_wire::ActiveRole {
    match r {
        ActiveRole::Board => doc_wire::ActiveRole::Board,
        ActiveRole::Fore => doc_wire::ActiveRole::Fore,
        ActiveRole::Back => doc_wire::ActiveRole::Back,
    }
}

fn decode_active_role(r: doc_wire::ActiveRole) -> ActiveRole {
    match r {
        doc_wire::ActiveRole::Fore => ActiveRole::Fore,
        doc_wire::ActiveRole::Back => ActiveRole::Back,
        _ => ActiveRole::Board,
    }
}

fn encode_scene_view(v: SceneView) -> doc_wire::SceneView {
    match v {
        SceneView::Board => doc_wire::SceneView::Board,
        SceneView::Scene => doc_wire::SceneView::Scene,
    }
}

fn decode_scene_view(v: doc_wire::SceneView) -> SceneView {
    match v {
        doc_wire::SceneView::Scene => SceneView::Scene,
        _ => SceneView::Board,
    }
}

fn encode_display_mode(m: DisplayMode) -> doc_wire::DisplayMode {
    match m {
        DisplayMode::Contain => doc_wire::DisplayMode::Contain,
        DisplayMode::Cover => doc_wire::DisplayMode::Cover,
        DisplayMode::Responsive => doc_wire::DisplayMode::Responsive,
        DisplayMode::Original => doc_wire::DisplayMode::Original,
        DisplayMode::Stretch => doc_wire::DisplayMode::Stretch,
    }
}

fn decode_display_mode(m: doc_wire::DisplayMode) -> DisplayMode {
    match m {
        doc_wire::DisplayMode::Cover => DisplayMode::Cover,
        doc_wire::DisplayMode::Responsive => DisplayMode::Responsive,
        doc_wire::DisplayMode::Original => DisplayMode::Original,
        doc_wire::DisplayMode::Stretch => DisplayMode::Stretch,
        _ => DisplayMode::Contain,
    }
}

fn encode_layout_mode(m: LayoutMode) -> doc_wire::LayoutMode {
    match m {
        LayoutMode::Static => doc_wire::LayoutMode::Static,
        LayoutMode::Fluid => doc_wire::LayoutMode::Fluid,
    }
}

fn decode_layout_mode(m: doc_wire::LayoutMode) -> LayoutMode {
    match m {
        doc_wire::LayoutMode::Fluid => LayoutMode::Fluid,
        _ => LayoutMode::Static,
    }
}

fn encode_bg_fill_mode(m: BackgroundFillMode) -> doc_wire::BackgroundFillMode {
    match m {
        BackgroundFillMode::Stretch => doc_wire::BackgroundFillMode::Stretch,
        BackgroundFillMode::Tile => doc_wire::BackgroundFillMode::Tile,
        BackgroundFillMode::None => doc_wire::BackgroundFillMode::None,
    }
}

fn decode_bg_fill_mode(m: doc_wire::BackgroundFillMode) -> BackgroundFillMode {
    match m {
        doc_wire::BackgroundFillMode::Stretch => BackgroundFillMode::Stretch,
        doc_wire::BackgroundFillMode::None => BackgroundFillMode::None,
        _ => BackgroundFillMode::Tile,
    }
}

fn encode_carousel_anim(a: CarouselAnimation) -> doc_wire::CarouselAnimation {
    match a {
        CarouselAnimation::None => doc_wire::CarouselAnimation::None,
        CarouselAnimation::Fade => doc_wire::CarouselAnimation::Fade,
        CarouselAnimation::SlideX => doc_wire::CarouselAnimation::SlideX,
        CarouselAnimation::SlideY => doc_wire::CarouselAnimation::SlideY,
    }
}

fn decode_carousel_anim(a: doc_wire::CarouselAnimation) -> CarouselAnimation {
    match a {
        doc_wire::CarouselAnimation::Fade => CarouselAnimation::Fade,
        doc_wire::CarouselAnimation::SlideX => CarouselAnimation::SlideX,
        doc_wire::CarouselAnimation::SlideY => CarouselAnimation::SlideY,
        _ => CarouselAnimation::None,
    }
}

fn encode_widget_category(c: WidgetCategory) -> doc_wire::WidgetCategory {
    match c {
        WidgetCategory::Chart => doc_wire::WidgetCategory::Chart,
        WidgetCategory::Text => doc_wire::WidgetCategory::Text,
        WidgetCategory::Media => doc_wire::WidgetCategory::Media,
        WidgetCategory::Control => doc_wire::WidgetCategory::Control,
        WidgetCategory::Map => doc_wire::WidgetCategory::Map,
        WidgetCategory::ThreeD => doc_wire::WidgetCategory::ThreeD,
        WidgetCategory::Topology => doc_wire::WidgetCategory::Topology,
        WidgetCategory::Suite => doc_wire::WidgetCategory::Suite,
        WidgetCategory::Shape => doc_wire::WidgetCategory::Shape,
    }
}

fn decode_widget_category(c: doc_wire::WidgetCategory) -> WidgetCategory {
    match c {
        doc_wire::WidgetCategory::Chart => WidgetCategory::Chart,
        doc_wire::WidgetCategory::Text => WidgetCategory::Text,
        doc_wire::WidgetCategory::Media => WidgetCategory::Media,
        doc_wire::WidgetCategory::Control => WidgetCategory::Control,
        doc_wire::WidgetCategory::Map => WidgetCategory::Map,
        doc_wire::WidgetCategory::ThreeD => WidgetCategory::ThreeD,
        doc_wire::WidgetCategory::Topology => WidgetCategory::Topology,
        doc_wire::WidgetCategory::Suite => WidgetCategory::Suite,
        _ => WidgetCategory::Shape,
    }
}

fn encode_text_align(a: TextAlign) -> doc_wire::TextAlign {
    match a {
        TextAlign::Left => doc_wire::TextAlign::Left,
        TextAlign::Center => doc_wire::TextAlign::Center,
        TextAlign::Right => doc_wire::TextAlign::Right,
    }
}

fn decode_text_align(a: doc_wire::TextAlign) -> TextAlign {
    match a {
        doc_wire::TextAlign::Left => TextAlign::Left,
        doc_wire::TextAlign::Right => TextAlign::Right,
        _ => TextAlign::Center,
    }
}

fn encode_border_style(s: WidgetBorderStyle) -> doc_wire::WidgetBorderStyle {
    match s {
        WidgetBorderStyle::Solid => doc_wire::WidgetBorderStyle::Solid,
        WidgetBorderStyle::Dashed => doc_wire::WidgetBorderStyle::Dashed,
        WidgetBorderStyle::Dotted => doc_wire::WidgetBorderStyle::Dotted,
        WidgetBorderStyle::None => doc_wire::WidgetBorderStyle::None,
    }
}

fn decode_border_style(s: doc_wire::WidgetBorderStyle) -> WidgetBorderStyle {
    match s {
        doc_wire::WidgetBorderStyle::Dashed => WidgetBorderStyle::Dashed,
        doc_wire::WidgetBorderStyle::Dotted => WidgetBorderStyle::Dotted,
        doc_wire::WidgetBorderStyle::None => WidgetBorderStyle::None,
        _ => WidgetBorderStyle::Solid,
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use digitaltwin_scene::{
        ActiveRole, BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, LayerNode,
        RenderMode, SceneView, TwinAlphaBlendMode, TwinAoRegionConfig, TwinAtmosphereSettings,
        TwinAutoSelectMode, TwinBrushStroke, TwinCameraDef, TwinCameraKind, TwinCameraPresetView,
        TwinDataBinding, TwinDataBindingMode, TwinDistanceCheck, TwinEasingKind, TwinEmitterShape,
        TwinExtensionScript, TwinFaceCameraMode, TwinFast3dSnapshot, TwinFlylinePair,
        TwinGisImageryProvider, TwinGisProjection, TwinGisTerrainProvider, TwinGisVectorFormat,
        TwinHeatmapMode, TwinHeatmapPoint, TwinIndependentOrigin, TwinInteractionRule,
        TwinLayerSelectAnimMode, TwinLineKind, TwinLineSegment, TwinMarkerItem, TwinMarkerState,
        TwinMaterialDef, TwinMaterialKind, TwinMonomerZone, TwinNightSkySettings, TwinNodeExt,
        TwinNodeKind, TwinNodePayload, TwinNodePopup, TwinOutflowPoint, TwinPathTrailKind,
        TwinPbrMaterialConfig, TwinPopupMode, TwinPopupShowMode, TwinPrimitiveShape, TwinPropValue,
        TwinSceneDocument, TwinSceneNode, TwinSceneSettings, TwinShadowRangeMode, TwinSkySettings,
        TwinStreamerDirection, TwinTerrainFlattenZone, TwinTilesColorRule, TwinTransform3d,
        TwinVegetationInstance, TwinVideoFusionKind, TwinWaterKind, TwinWaterMaterialConfig,
        TwinWaterSurfaceType, TwinWaterWaveKind, TwinWaterWaveshape, WidgetCategory, WidgetConfig,
        WidgetStyle, ZoomMode,
    };

    use super::{
        CanvasEvent, FxDiagnosticCode, LayerMove, PlottingDiagnosticKind, ProtocolError,
        TelemetryWarningCode, decode_board_stack, decode_canvas_document,
        decode_canvas_document_borrowed, decode_canvas_event, encode_canvas_document,
        encode_canvas_event, is_safe_url, validate_twin_scene_doc,
    };

    fn sample_doc(twin_scene_doc: Option<TwinSceneDocument>) -> CanvasDocument {
        CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "board-1".to_owned(),
                name: "主场景".to_owned(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![LayerNode {
                    id: "layer-model".to_owned(),
                    name: "3D Model".to_owned(),
                    group_id: None,
                    parent_id: None,
                    category: WidgetCategory::ThreeD,
                    preset_id: Some("3d-model".to_owned()),
                    center: [0.0, 1.0, 0.0],
                    size: [2.0, 2.0, 2.0],
                    color: [1.0, 1.0, 1.0],
                    hidden: false,
                    locked: false,
                    style: WidgetStyle::default(),
                    widget_config: WidgetConfig::default(),
                    has_chart: false,
                    twin_scene: None,
                    node_ext: Some(Box::new(TwinNodeExt {
                        node_kind: Some(TwinNodeKind::GltfModel),
                        material_id: Some("mat-pbr".to_owned()),
                        payload: Some(TwinNodePayload::GltfModel {
                            model_url: "https://cdn.example.com/factory.glb".to_owned(),
                            show_sub_elements: true,
                            clipping_enabled: false,
                            clipping_normal: [0.0, 1.0, 0.0],
                            clipping_distance: 0.0,
                            animation_clips: vec!["idle".to_owned()],
                            active_clip: Some("idle".to_owned()),
                        }),
                        extra_props: BTreeMap::from([
                            ("tag".to_owned(), TwinPropValue::Str("pump".to_owned())),
                            ("rpm".to_owned(), TwinPropValue::Float(1450.0)),
                        ]),
                    })),
                }],
                twin_scene_doc,
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: vec!["layer-model".to_owned()],
            show_grid: true,
            show_rulers: true,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        }
    }

    fn all_30_payloads() -> Vec<(TwinNodeKind, TwinNodePayload)> {
        vec![
            (
                TwinNodeKind::TransformGroup,
                TwinNodePayload::TransformGroup {
                    kit_piece_type: Some("gate".to_owned()),
                    collapsed: false,
                },
            ),
            (
                TwinNodeKind::GltfModel,
                TwinNodePayload::GltfModel {
                    model_url: "/assets/pump.glb".to_owned(),
                    show_sub_elements: true,
                    clipping_enabled: false,
                    clipping_normal: [0.0, 1.0, 0.0],
                    clipping_distance: 0.0,
                    animation_clips: vec!["run".to_owned()],
                    active_clip: Some("run".to_owned()),
                },
            ),
            (
                TwinNodeKind::Primitive,
                TwinNodePayload::Primitive {
                    shape: TwinPrimitiveShape::Sphere,
                    radius: 1.5,
                    hemisphere_ratio: 0.5,
                    width: 2.0,
                    height: 2.0,
                    depth: 2.0,
                    subdivisions: 24,
                    polygon_points: vec![[0.0, 0.0], [1.0, 0.0], [1.0, 1.0]],
                    use_independent_origin: false,
                    follow_path_rotation: false,
                    receive_decals: true,
                    face_camera: TwinFaceCameraMode::None,
                    skip_shallow_water: false,
                    use_vertex_colors: false,
                    alpha_index: 0,
                    reflection_thickness: 0.0,
                    vr_ground: false,
                    heat_distortion: false,
                    is_room: false,
                    clipping_target_id: None,
                },
            ),
            (
                TwinNodeKind::InstancedMesh,
                TwinNodePayload::InstancedMesh {
                    source_model_url: "/assets/tree.glb".to_owned(),
                    instances: vec![TwinTransform3d {
                        position: [1.0, 0.0, 2.0],
                        rotation_deg: [0.0, 90.0, 0.0],
                        scale: [1.0, 1.0, 1.0],
                    }],
                    lod_distance: 150.0,
                },
            ),
            (
                TwinNodeKind::ParametricLine,
                TwinNodePayload::ParametricLine {
                    line_kind: TwinLineKind::Dashed,
                    points: vec![[0.0, 0.0, 0.0], [1.0, 2.0, 1.0]],
                    segments: vec![TwinLineSegment {
                        start: [0.0, 0.0, 0.0],
                        end: [2.0, 0.0, 2.0],
                    }],
                    color: "#00ff88".to_owned(),
                    width: 2.5,
                    dash_size: 0.5,
                    gap_size: 0.25,
                },
            ),
            (
                TwinNodeKind::GisImagery,
                TwinNodePayload::GisImagery {
                    provider: TwinGisImageryProvider::UrlTemplate,
                    preset_id: None,
                    url_template: Some("https://tiles.example.com/{z}/{x}/{y}.png".to_owned()),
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
                },
            ),
            (
                TwinNodeKind::GisTerrain,
                TwinNodePayload::GisTerrain {
                    provider: TwinGisTerrainProvider::CesiumTerrain,
                    preset_id: None,
                    url: Some("https://terrain.example.com/".to_owned()),
                    asset_id: None,
                    flatten_zones: vec![TwinTerrainFlattenZone {
                        id: "fz-1".to_owned(),
                        name: "Pad".to_owned(),
                        polygon: vec![[120.0, 30.2, 0.0], [120.1, 30.2, 0.0]],
                        height_offset: 2.0,
                    }],
                },
            ),
            (
                TwinNodeKind::Tiles3d,
                TwinNodePayload::Tiles3d {
                    tileset_url: "/kits/city/tileset.json".to_owned(),
                    lon_offset: 0.0,
                    lat_offset: 0.0,
                    height_offset: 0.0,
                    opacity: 1.0,
                    exposure: 1.0,
                    independent_lighting: false,
                    env_intensity: 1.0,
                    sun_intensity: 1.0,
                    brightness: 1.0,
                    contrast: 1.0,
                    hue: 0.0,
                    value: 1.0,
                    saturation: 1.0,
                    skip_levels: true,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    image_roughness: 0.8,
                    cache_mb: 256,
                    color_rules: vec![TwinTilesColorRule {
                        expression: "height > 20".to_owned(),
                        color: "#38bdf8".to_owned(),
                    }],
                    monomers: vec![TwinMonomerZone {
                        id: "floor-3".to_owned(),
                        name: "Floor 3".to_owned(),
                        polygon: vec![[0.0, 0.0, 0.0], [10.0, 0.0, 10.0]],
                        overlay_color: "#26c6da".to_owned(),
                        cull: false,
                        flatten: false,
                        height_offset: 0.0,
                        listen_hover: true,
                        cull_precision: 1.0,
                        popup_panel_uid: None,
                    }],
                },
            ),
            (
                TwinNodeKind::GisVector,
                TwinNodePayload::GisVector {
                    format: TwinGisVectorFormat::GeoJson,
                    url: "/assets/roads.geojson".to_owned(),
                    overlay_color: "#3388ff".to_owned(),
                    clickable: true,
                    selected_color: "#ffff00".to_owned(),
                    decimal_precision: 6,
                    height_property: Some("height".to_owned()),
                    show_label: true,
                    label_template: Some("{name}".to_owned()),
                    disable_depth_test: false,
                    extrude_scale: 1.0,
                },
            ),
            (
                TwinNodeKind::Water,
                TwinNodePayload::Water {
                    water_kind: TwinWaterKind::Lake,
                    wave_kind: TwinWaterWaveKind::Gerstner,
                    size_x: 100.0,
                    size_z: 100.0,
                    subdivisions: 32,
                    use_curve: false,
                    points: vec![],
                    width_ratio: 1.0,
                    smoothness: 0.8,
                    closed: true,
                    ssr_thickness: 0.5,
                },
            ),
            (
                TwinNodeKind::ShallowWater,
                TwinNodePayload::ShallowWater {
                    sim_width: 50.0,
                    sim_length: 50.0,
                    precision: 0.5,
                    update_speed: 1.0,
                    running: true,
                    refraction_color: "#1e88e5".to_owned(),
                    scatter_color: "#4fc3f7".to_owned(),
                    max_transparent_depth: 4.0,
                    foam_enabled: true,
                    outflow_points: vec![TwinOutflowPoint {
                        position: [0.0, 0.0, 0.0],
                        radius: 1.0,
                        flow_rate: 1.5,
                    }],
                },
            ),
            (
                TwinNodeKind::Terrain,
                TwinNodePayload::Terrain {
                    width: 200.0,
                    height: 200.0,
                    subdivisions: 64,
                    heightmap_url: Some("/assets/dem.png".to_owned()),
                    flatten_zones: vec![],
                },
            ),
            (
                TwinNodeKind::VegetationBrush,
                TwinNodePayload::VegetationBrush {
                    brush_radius: 5.0,
                    density: 1.0,
                    size_min: 0.8,
                    size_max: 1.2,
                    rot_min_deg: 0.0,
                    rot_max_deg: 360.0,
                    lod_distance: 200.0,
                    cull_distance: 500.0,
                    instances: vec![TwinVegetationInstance {
                        position: [3.0, 0.0, 4.0],
                        rotation_y_deg: 45.0,
                        scale: 1.1,
                        model_url: "/kits/assets/pine.glb".to_owned(),
                    }],
                },
            ),
            (
                TwinNodeKind::MaterialBrush,
                TwinNodePayload::MaterialBrush {
                    brush_radius: 4.0,
                    target_material_id: Some("mat-pbr".to_owned()),
                    strokes: vec![TwinBrushStroke {
                        points: vec![[0.0, 0.0, 0.0], [2.0, 0.0, 2.0]],
                        radius: 2.0,
                        strength: 0.8,
                    }],
                },
            ),
            (
                TwinNodeKind::Marker,
                TwinNodePayload::Marker {
                    marker_key: "sensor".to_owned(),
                    simultaneous_select: false,
                    click_to_deselect: true,
                    hide_unselected_on_select: false,
                    position_tween: true,
                    auto_select: TwinAutoSelectMode::None,
                    carousel_interval_sec: 3.0,
                    disable_lighting: true,
                    self_lit: true,
                    lod_distance: 300.0,
                    states: vec![TwinMarkerState {
                        state_id: "normal".to_owned(),
                        label: "Normal".to_owned(),
                        body_kind: 0,
                        body_url: None,
                        text_color: "#00e676".to_owned(),
                        text_size: 14.0,
                    }],
                    items: vec![TwinMarkerItem {
                        key: "sensor-a".to_owned(),
                        name: "Sensor A".to_owned(),
                        position: [1.0, 2.0, 3.0],
                        lon_lat_alt: [120.0, 30.2, 5.0],
                        use_geo: false,
                        state_id: "normal".to_owned(),
                        popup_panel_uid: None,
                    }],
                },
            ),
            (
                TwinNodeKind::Flyline,
                TwinNodePayload::Flyline {
                    pairs: vec![TwinFlylinePair {
                        id: "fl-1".to_owned(),
                        start: [0.0, 0.0, 0.0],
                        end: [10.0, 0.0, 10.0],
                        start_geo: [120.0, 30.2, 0.0],
                        end_geo: [120.1, 30.3, 0.0],
                        use_geo: false,
                        speed: 1.5,
                        curvature: 0.35,
                    }],
                    straight: false,
                    thickness: 0.4,
                    y_offset: 0.2,
                    base_texture_url: None,
                    emissive_texture_url: None,
                    uv_speed: 1.0,
                    tessellation: 24,
                    emissive_intensity: 1.8,
                    emissive_at_night: true,
                    albedo_color: Some("#38bdf8".to_owned()),
                    emissive_color: Some("#0ea5e9".to_owned()),
                    uv_direction: Some("forward".to_owned()),
                },
            ),
            (
                TwinNodeKind::Fence,
                TwinNodePayload::Fence {
                    points: vec![[0.0, 0.0, 0.0], [5.0, 0.0, 0.0], [5.0, 0.0, 5.0]],
                    straight: true,
                    height: 3.0,
                    y_offset: 0.0,
                    base_texture_url: None,
                    emissive_texture_url: None,
                    uv_speed: 1.0,
                    has_pipe: true,
                    pipe_radius: 0.1,
                    offset: [0.0, 0.2, 0.0],
                    closed: true,
                    emissive_intensity: 1.5,
                    emissive_at_night: false,
                    pipe_y_offset: 3.0,
                    albedo_color: Some("#22d3ee".to_owned()),
                    emissive_color: Some("#0284c7".to_owned()),
                    uv_direction: Some("up".to_owned()),
                },
            ),
            (
                TwinNodeKind::Pipeline,
                TwinNodePayload::Pipeline {
                    points: vec![[0.0, 0.5, 0.0], [8.0, 0.5, 0.0]],
                    radius: 0.35,
                    offset: [0.0, 0.0, 0.0],
                    lod_distance: 250.0,
                    connect_segments: true,
                    base_texture_url: None,
                    alpha_texture_url: None,
                    emissive_texture_url: None,
                    rough_metal_texture_url: None,
                    uv_speed: 2.0,
                    disable_lighting: false,
                    unlit: true,
                    emissive_intensity: 1.4,
                    emissive_at_night: false,
                    metallic: 0.65,
                    albedo_color: Some("#f59e0b".to_owned()),
                    emissive_color: Some("#d97706".to_owned()),
                },
            ),
            (
                TwinNodeKind::Streamer,
                TwinNodePayload::Streamer {
                    points: vec![[0.0, 0.1, 0.0], [6.0, 0.1, 0.0]],
                    width: 0.5,
                    offset: [0.0, 0.0, 0.0],
                    smoothness: 0.7,
                    speed: 1.5,
                    direction: TwinStreamerDirection::Forward,
                    texture_url: None,
                    gradient_colors: vec!["#ffd54f".to_owned(), "#ff9100".to_owned()],
                    emissive_intensity: 1.5,
                },
            ),
            (
                TwinNodeKind::Polygon,
                TwinNodePayload::Polygon {
                    points: vec![[0.0, 0.0, 0.0], [4.0, 0.0, 0.0], [4.0, 0.0, 4.0]],
                    curved: false,
                    thickness: 0.2,
                    color: "#4fc3f7".to_owned(),
                    texture_url: None,
                    offset: [0.0, 0.05, 0.0],
                    outline_color: Some("#bae6fd".to_owned()),
                    disable_lighting: false,
                    unlit: true,
                },
            ),
            (
                TwinNodeKind::Heatmap,
                TwinNodePayload::Heatmap {
                    mode: TwinHeatmapMode::Bar3d,
                    radius: 4.0,
                    intensity: 1.2,
                    precision: 0.5,
                    gradient_colors: vec!["#00e676".to_owned(), "#ff1744".to_owned()],
                    max_threshold: 100.0,
                    max_height: 6.0,
                    wireframe: false,
                    alpha_index: 1,
                    alpha_mode: TwinAlphaBlendMode::Combine,
                    points: vec![TwinHeatmapPoint {
                        position: [2.0, 0.0, 3.0],
                        lon_lat_alt: [0.0, 0.0, 0.0],
                        use_geo: false,
                        value: 82.0,
                    }],
                    render_mode: Some("bar3d".to_owned()),
                    blur: 0.85,
                    divisions: 48,
                    bar_size: 0.9,
                    bar_min_height: 0.3,
                    bar_bloom_weight: 1.2,
                    bar_gradient_weight: 0.6,
                    position_offset: [0.0, 0.1, 0.0],
                    rotation_y_offset: 15.0,
                    bump_texture_url: None,
                    opacity_texture_url: None,
                },
            ),
            (
                TwinNodeKind::VideoFusion,
                TwinNodePayload::VideoFusion {
                    kind: TwinVideoFusionKind::Projection,
                    target_node_ids: vec!["node-1".to_owned()],
                    fov: 60.0,
                    size: [16.0, 9.0],
                    near: 0.5,
                    far: 120.0,
                    depth_bias: 0.01,
                    video_url: "https://media.example.com/cam1.m3u8".to_owned(),
                    alpha: 0.85,
                    alpha_map_url: None,
                    camera_pose: Some(CameraPose::default()),
                    protocol_type: Some("hls".to_owned()),
                    hls_url: Some("https://media.example.com/cam1.m3u8".to_owned()),
                    rtsp_url: Some("rtsp://example.com/stream1".to_owned()),
                    rtsp_transport: Some("tcp".to_owned()),
                    allow_h265: true,
                    plane_distance: 12.0,
                    back_face_culling: true,
                },
            ),
            (
                TwinNodeKind::MilitaryPlot,
                TwinNodePayload::MilitaryPlot {
                    symbol_kind: "military-attack-arrow".to_owned(),
                    points: vec![[0.0, 0.0, 0.0], [4.0, 0.0, 2.0], [8.0, 0.0, 5.0]],
                    color: "#ff5252".to_owned(),
                    fill_color: "#ff8a80".to_owned(),
                    stroke_width: 2.0,
                    animated: true,
                    clamp_to_ground: false,
                    solid_height: 1.2,
                    active_outline_color: Some("#facc15".to_owned()),
                },
            ),
            (
                TwinNodeKind::PathAnimation,
                TwinNodePayload::PathAnimation {
                    target_node_id: "node-1".to_owned(),
                    waypoints: vec![[0.0, 0.0, 0.0], [10.0, 0.0, 0.0]],
                    trail_kind: TwinPathTrailKind::Pipe,
                    trail_size: 0.5,
                    passed_texture_url: None,
                    unpassed_texture_url: None,
                    playing: true,
                    loop_anim: true,
                    speed: 2.0,
                    start_frame: 0.0,
                    end_frame: 100.0,
                    ext: Default::default(),
                },
            ),
            (
                TwinNodeKind::LayerAnimation,
                TwinNodePayload::LayerAnimation {
                    target_building_id: "bldg-1".to_owned(),
                    expand_speed: 2.0,
                    collapse_speed: 2.0,
                    expand_distance: 4.0,
                    select_mode: TwinLayerSelectAnimMode::VerticalLift,
                    select_speed: 1.5,
                    reset_speed: 1.5,
                    easing: TwinEasingKind::ExpInOut,
                    select_distance: 3.0,
                    ext: Default::default(),
                },
            ),
            (
                TwinNodeKind::ExplodeAnimation,
                TwinNodePayload::ExplodeAnimation {
                    target_group_id: "grp-1".to_owned(),
                    explode_speed: 1.5,
                    gather_speed: 1.5,
                    distance_factor: 2.5,
                    ext: Default::default(),
                },
            ),
            (
                TwinNodeKind::CarouselAnimation,
                TwinNodePayload::CarouselAnimation {
                    target_node_ids: vec!["node-1".to_owned(), "node-2".to_owned()],
                    interval_sec: 4.0,
                    duration_sec: 1.0,
                    loop_anim: true,
                    playing: false,
                    ext: Default::default(),
                },
            ),
            (
                TwinNodeKind::ParticleSystem,
                TwinNodePayload::ParticleSystem {
                    use_gpu: true,
                    capacity: 1024,
                    texture_url: None,
                    update_speed: 0.02,
                    gravity: [0.0, -9.8, 0.0],
                    blend_mode: TwinAlphaBlendMode::Add,
                    emitter_shape: TwinEmitterShape::Cone,
                    emit_rate: 40,
                    min_power: 1.0,
                    max_power: 3.0,
                    min_size: 0.2,
                    max_size: 0.8,
                    min_life: 1.0,
                    max_life: 2.5,
                    color_start: "#ffab40".to_owned(),
                    color_end: "#ff3d00".to_owned(),
                    fluid_render: false,
                    ext: Default::default(),
                },
            ),
            (
                TwinNodeKind::SpotLight,
                TwinNodePayload::SpotLight {
                    enabled: true,
                    night_only: true,
                    intensity: 3.0,
                    volumetric_god_ray: false,
                    shadow_strength: 0.7,
                    color: "#fff8e1".to_owned(),
                    range_m: 35.0,
                    light_radius: 0.5,
                    cone_radius: 45.0,
                    direction: [0.0, -1.0, 0.2],
                },
            ),
            (
                TwinNodeKind::PointLight,
                TwinNodePayload::PointLight {
                    enabled: true,
                    night_only: false,
                    intensity: 2.0,
                    volumetric_god_ray: false,
                    shadow_strength: 0.4,
                    color: "#ffecb3".to_owned(),
                    range_m: 18.0,
                },
            ),
            (
                TwinNodeKind::VolumetricCloud,
                TwinNodePayload::VolumetricCloud {
                    enabled: true,
                    cloud_speed: 0.5,
                    cloud_density: 1.0,
                    cloud_scale: 3.0,
                    cloud_color: "#8fbbff66".to_owned(),
                },
            ),
            (
                TwinNodeKind::Panorama,
                TwinNodePayload::Panorama {
                    enabled: true,
                    texture_mode: "single".to_owned(),
                    media_type: "image".to_owned(),
                    preset_id: "sky-2".to_owned(),
                    texture_url: Some("/kits/panorama/sky-2.webp".to_owned()),
                    video_url: Some("/kits/assets/sky-loop.mp4".to_owned()),
                    cube_faces: [
                        Some("/kits/assets/px.png".to_owned()),
                        Some("/kits/assets/py.png".to_owned()),
                        Some("/kits/assets/pz.png".to_owned()),
                        Some("/kits/assets/nx.png".to_owned()),
                        Some("/kits/assets/ny.png".to_owned()),
                        Some("/kits/assets/nz.png".to_owned()),
                    ],
                    panorama_color: "#ffffffff".to_owned(),
                    skybox_color: "#000000".to_owned(),
                    intensity: 1.25,
                    follow_camera_id: Some("cam-main".to_owned()),
                    allow_pick: true,
                },
            ),
        ]
    }

    #[test]
    fn dtcd_roundtrips_all_30_twin_node_payloads_and_node_ext() {
        let mut nodes = Vec::new();
        for (idx, (kind, payload)) in all_30_payloads().into_iter().enumerate() {
            nodes.push(TwinSceneNode {
                id: format!("node-{idx}"),
                name: format!("Node {idx}"),
                parent_id: None,
                kind,
                visible: true,
                night_only: false,
                selectable: true,
                highlight_on_pick: false,
                highlight_color: None,
                position: [idx as f32, 0.0, 0.0],
                rotation_deg: [0.0, 0.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                independent_origin: Some(TwinIndependentOrigin {
                    enabled: true,
                    lon: 120.1,
                    lat: 30.3,
                    alt: 10.0,
                }),
                material_id: Some("mat-pbr".to_owned()),
                cast_shadows: true,
                receive_shadows: true,
                opacity: 1.0,
                collision: false,
                popup: Some(TwinNodePopup {
                    enabled: true,
                    panel_uid: Some("panel-1".to_owned()),
                    mode: TwinPopupMode::TwoDFollow,
                    size: [280.0, 160.0],
                    offset: [0.0, 1.5, 0.0],
                    face_mode: Some(TwinFaceCameraMode::Always),
                    show_mode: TwinPopupShowMode::Click,
                    sync_hover_click: false,
                }),
                distance_check: None,
                frustum_check: true,
                children: Vec::new(),
                payload: Some(payload),
                extra_props: BTreeMap::from([(
                    "flag".to_owned(),
                    TwinPropValue::Bool(idx.is_multiple_of(2)),
                )]),
                ..TwinSceneNode::default()
            });
        }

        let twin_doc = TwinSceneDocument {
            schema_version: 2,
            scene_settings: TwinSceneSettings::default(),
            sky: TwinSkySettings {
                atmosphere: TwinAtmosphereSettings::default(),
                ..TwinSkySettings::default()
            },
            cameras: vec![TwinCameraDef {
                id: "cam-main".to_owned(),
                name: "Main".to_owned(),
                kind: TwinCameraKind::ArcRotate,
                preset_avatar: None,
                pose: CameraPose {
                    position: [12.0, 8.0, 14.0],
                    target: [0.0, 0.0, 0.0],
                },
                ortho: false,
                ortho_width: None,
                fov: 55.0,
                near: 0.1,
                far: 10_000.0,
                limits: Default::default(),
                inertia: Default::default(),
                collision: Default::default(),
                auto_rotate: Default::default(),
                presets: vec![TwinCameraPresetView {
                    id: "preset-1".to_owned(),
                    name: "Gate".to_owned(),
                    position: [5.0, 4.0, 8.0],
                    target: [0.0, 1.0, 0.0],
                    duration_sec: 1.5,
                    ..TwinCameraPresetView::default()
                }],
                initial_preset_id: None,
                walk_path: vec![],
                speed: 5.0,
                follow_target_id: None,
                light3d_prerender_url: None,
                spatial_detection: false,
                ..TwinCameraDef::default()
            }],
            materials: vec![
                TwinMaterialDef {
                    id: "mat-pbr".to_owned(),
                    name: "Metal".to_owned(),
                    kind: TwinMaterialKind::Pbr,
                    pbr: Some(TwinPbrMaterialConfig {
                        alpha_cutoff: 0.75,
                        ..TwinPbrMaterialConfig::default()
                    }),
                    water: None,
                    ao_region: None,
                    extra_props: BTreeMap::from([
                        ("wireframe".to_owned(), TwinPropValue::Bool(true)),
                        ("specularIntensity".to_owned(), TwinPropValue::Float(1.25)),
                    ]),
                },
                TwinMaterialDef {
                    id: "mat-water".to_owned(),
                    name: "Lake".to_owned(),
                    kind: TwinMaterialKind::Water,
                    pbr: None,
                    water: Some(TwinWaterMaterialConfig {
                        waveshape_type: TwinWaterWaveshape::NormalMap,
                        water_type: TwinWaterSurfaceType::Pool,
                        use_vertex_displacement: true,
                        crest_foam_strength: 0.4,
                        bankside_foam_strength: 1.6,
                        wave_strength: [0.5, 2.0, 0.5],
                        foam_enabled: false,
                        ..TwinWaterMaterialConfig::default()
                    }),
                    ao_region: None,
                    extra_props: BTreeMap::new(),
                },
                TwinMaterialDef {
                    id: "mat-ao".to_owned(),
                    name: "AO".to_owned(),
                    kind: TwinMaterialKind::AoRegion,
                    pbr: None,
                    water: None,
                    ao_region: Some(TwinAoRegionConfig::default()),
                    extra_props: BTreeMap::new(),
                },
            ],
            nodes,
            cuboids: Vec::new(),
            interactions: vec![TwinInteractionRule {
                id: "rule-1".to_owned(),
                name: Some("Highlight".to_owned()),
                enabled: true,
                trigger: "object-click".to_owned(),
                target_node_id: Some("node-1".to_owned()),
                action: "fly-to-camera".to_owned(),
                target: "cam-main".to_owned(),
                event_name: None,
                action_payload: None,
                delay_ms: 0,
                order: Some("parallel".to_owned()),
                data_condition_id: None,
                target_state_id: None,
                trigger_threshold: Some(12.5),
            }],
            data_bindings: vec![TwinDataBinding {
                id: "bind-1".to_owned(),
                target_node_id: "node-14".to_owned(),
                mode: TwinDataBindingMode::LonLatAlt,
                source_id: Some("feed-1".to_owned()),
                field_map: BTreeMap::from([("x".to_owned(), "lon".to_owned())]),
                tween_ms: 300,
                micro_script: None,
            }],
            extensions: vec![TwinExtensionScript {
                id: "ext-1".to_owned(),
                target_node_id: Some("node-1".to_owned()),
                name: "Spin".to_owned(),
                enabled: false,
                code: "function on_tick(s) end".to_owned(),
            }],
            mercator_clamped: false,
        };

        let doc = sample_doc(Some(twin_doc));
        let bytes = encode_canvas_document(&doc, &[], &[], &[], &[]);
        assert_eq!(&bytes[4..8], b"DTCD");

        let decoded = decode_canvas_document(&bytes).expect("valid DTCD buffer");
        assert_eq!(decoded.document, doc);

        let board = decode_board_stack(&bytes).expect("valid board stack");
        assert_eq!(board.board, doc.active_board);
    }

    #[test]
    fn upgrades_legacy_cuboids_and_layers_on_all_board_roles() {
        use flatbuffers::FlatBufferBuilder;

        use super::{doc_wire as wire, read_snapshot, reencode_canvas_document};

        let mut fbb = FlatBufferBuilder::new();
        let id = fbb.create_string("block");
        let orphan = fbb.create_string("orphan");
        let center = wire::Vec3::new(1.0, 2.0, 3.0);
        let size = wire::Vec3::new(4.0, 5.0, 6.0);
        let color = wire::Rgb::new(1.0, 0.0, 0.0);
        let style = wire::WidgetStyle::create(
            &mut fbb,
            &wire::WidgetStyleArgs {
                rotation_deg: 15.0,
                rotate_x_deg: 12.0,
                rotate_y_deg: 3.0,
                opacity: 0.75,
                ..Default::default()
            },
        );
        let layer = wire::CanvasLayer::create(
            &mut fbb,
            &wire::CanvasLayerArgs {
                id: Some(id),
                center: Some(&center),
                size: Some(&size),
                color: Some(&color),
                hidden: true,
                locked: true,
                style: Some(style),
                ..Default::default()
            },
        );
        let duplicate = wire::TwinLegacyCuboid::create(
            &mut fbb,
            &wire::TwinLegacyCuboidArgs {
                id: Some(id),
                ..Default::default()
            },
        );
        let orphan = wire::TwinLegacyCuboid::create(
            &mut fbb,
            &wire::TwinLegacyCuboidArgs {
                id: Some(orphan),
                center: Some(&center),
                size: Some(&size),
                color: Some(&color),
                has_rotation: true,
                rotation: 22.0,
                has_opacity: true,
                opacity: 0.5,
                ..Default::default()
            },
        );
        let cuboids = fbb.create_vector(&[duplicate, orphan]);
        let v1 = wire::TwinSceneDocument::create(
            &mut fbb,
            &wire::TwinSceneDocumentArgs {
                schema_version: 1,
                cuboids: Some(cuboids),
                ..Default::default()
            },
        );
        let board_id = fbb.create_string("nested");
        let layers = fbb.create_vector(&[layer]);
        let nested = wire::CanvasBoard::create(
            &mut fbb,
            &wire::CanvasBoardArgs {
                id: Some(board_id),
                view: wire::SceneView::Scene,
                twin_scene: Some(v1),
                layers: Some(layers),
                ..Default::default()
            },
        );
        let layers_only = wire::CanvasBoard::create(
            &mut fbb,
            &wire::CanvasBoardArgs {
                id: Some(board_id),
                view: wire::SceneView::Scene,
                layers: Some(layers),
                ..Default::default()
            },
        );
        let wrapper_id = fbb.create_string("wrapper");
        let wrapper = wire::CanvasLayer::create(
            &mut fbb,
            &wire::CanvasLayerArgs {
                id: Some(wrapper_id),
                twin_scene: Some(nested),
                ..Default::default()
            },
        );
        let wrappers = fbb.create_vector(&[wrapper]);
        let board = wire::CanvasBoard::create(
            &mut fbb,
            &wire::CanvasBoardArgs {
                id: Some(board_id),
                layers: Some(wrappers),
                ..Default::default()
            },
        );
        let root = wire::CanvasDocumentSnapshot::create(
            &mut fbb,
            &wire::CanvasDocumentSnapshotArgs {
                active_board: Some(board),
                foreboard: Some(nested),
                backboard: Some(layers_only),
                ..Default::default()
            },
        );
        wire::finish_canvas_document_snapshot_buffer(&mut fbb, root);

        let bytes = fbb.finished_data();
        let decoded = decode_canvas_document(bytes).expect("read V1 DTCD");
        assert!(decoded.migrated_twin_scene);
        assert!(decoded.document.active_board.twin_scene_doc.is_none());
        let nested = decoded.document.active_board.layers[0]
            .twin_scene
            .as_ref()
            .expect("nested board");
        let scene = nested.twin_scene_doc.as_ref().expect("upgraded scene");
        assert_eq!(scene.schema_version, 2);
        assert!(scene.cuboids.is_empty());
        assert_eq!(scene.nodes.len(), 2);
        let node = &scene.nodes[0];
        assert_eq!(node.id, "block");
        assert_eq!(
            node.extra_props["sourceLayerId"],
            TwinPropValue::Str("block".to_owned())
        );
        assert_eq!(node.position, [1.0, 2.0, 3.0]);
        assert_eq!(node.rotation_deg, [12.0, -15.0, 3.0]);
        assert_eq!(node.opacity, 0.75);
        assert!(!node.visible && !node.selectable);
        assert!(matches!(
            node.payload,
            Some(TwinNodePayload::Primitive {
                width: 4.0,
                height: 5.0,
                depth: 6.0,
                ..
            })
        ));
        assert_eq!(scene.nodes[1].rotation_deg, [0.0, -22.0, 0.0]);
        assert_eq!(scene.nodes[1].opacity, 0.5);
        assert_eq!(scene.cameras[0].pose, nested.camera);

        let upgraded = reencode_canvas_document(&decoded.document, bytes).expect("write V2 DTCD");
        let raw = read_snapshot(&upgraded).expect("inspect V2 wire fields");
        for raw_board in [raw.foreboard(), raw.backboard()].into_iter().flatten() {
            let raw_scene = raw_board.twin_scene().expect("V2 board document");
            assert_eq!(raw_scene.schema_version(), 2);
            assert!(raw_scene.cuboids().is_none());
        }
        let reopened = decode_canvas_document(&upgraded).expect("reopen V2 DTCD");
        assert!(!reopened.migrated_twin_scene);
        assert_eq!(reopened.document, decoded.document);
    }

    #[test]
    fn rejects_dangerous_urls_and_out_of_bounds_scene_settings() {
        let mut doc = TwinSceneDocument {
            schema_version: 2,
            ..TwinSceneDocument::default()
        };
        doc.nodes.push(TwinSceneNode {
            id: "bad-url".to_owned(),
            name: "Bad".to_owned(),
            parent_id: None,
            kind: TwinNodeKind::GltfModel,
            visible: true,
            night_only: false,
            selectable: true,
            highlight_on_pick: false,
            highlight_color: None,
            position: [0.0, 0.0, 0.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            independent_origin: None,
            material_id: None,
            cast_shadows: true,
            receive_shadows: true,
            opacity: 1.0,
            collision: false,
            popup: None,
            distance_check: None,
            frustum_check: false,
            children: Vec::new(),
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "javascript:alert(1)".to_owned(),
                show_sub_elements: false,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: vec![],
                active_clip: None,
            }),
            extra_props: BTreeMap::new(),
            ..TwinSceneNode::default()
        });
        assert!(validate_twin_scene_doc(&doc).is_err());

        let mut svg_doc = TwinSceneDocument::default();
        svg_doc.sky.ibl.url = Some("data:image/svg+xml,<svg/>".to_owned());
        assert!(validate_twin_scene_doc(&svg_doc).is_err());

        let mut msaa_doc = TwinSceneDocument::default();
        msaa_doc.scene_settings.quality.msaa_samples = 3;
        assert!(validate_twin_scene_doc(&msaa_doc).is_err());

        let mut cam_doc = TwinSceneDocument::default();
        cam_doc.cameras.push(TwinCameraDef {
            id: "bad-cam".to_owned(),
            name: "Bad".to_owned(),
            kind: TwinCameraKind::ArcRotate,
            preset_avatar: None,
            pose: CameraPose {
                position: [0.0, 0.0, 0.0],
                target: [0.0, 0.0, 0.0],
            },
            ortho: false,
            ortho_width: None,
            fov: 200.0,
            near: 10.0,
            far: 5.0,
            limits: Default::default(),
            inertia: Default::default(),
            collision: Default::default(),
            auto_rotate: Default::default(),
            presets: vec![],
            initial_preset_id: None,
            walk_path: vec![],
            speed: 5.0,
            follow_target_id: None,
            light3d_prerender_url: None,
            spatial_detection: false,
            ..TwinCameraDef::default()
        });
        assert!(validate_twin_scene_doc(&cam_doc).is_err());
    }

    #[test]
    fn validate_twin_scene_doc_rejects_challenger_bypasses_and_allows_mirrored_scale() {
        let base_node = || TwinSceneNode {
            id: "node-1".to_owned(),
            name: "Node".to_owned(),
            parent_id: None,
            kind: TwinNodeKind::GltfModel,
            visible: true,
            night_only: false,
            selectable: true,
            highlight_on_pick: false,
            highlight_color: None,
            position: [0.0, 0.0, 0.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            independent_origin: None,
            material_id: None,
            cast_shadows: true,
            receive_shadows: true,
            opacity: 1.0,
            collision: false,
            popup: None,
            distance_check: None,
            frustum_check: false,
            children: Vec::new(),
            payload: None,
            extra_props: BTreeMap::new(),
            ..TwinSceneNode::default()
        };

        // Bypass #1: camera pose position == target (and preset position == target)
        let mut cam_same = TwinSceneDocument::default();
        cam_same.cameras.push(TwinCameraDef {
            id: "cam-eq".to_owned(),
            name: "Eq".to_owned(),
            kind: TwinCameraKind::ArcRotate,
            preset_avatar: None,
            pose: CameraPose {
                position: [5.0, 5.0, 5.0],
                target: [5.0, 5.0, 5.0],
            },
            ortho: false,
            ortho_width: None,
            fov: 45.0,
            near: 0.1,
            far: 1000.0,
            limits: Default::default(),
            inertia: Default::default(),
            collision: Default::default(),
            auto_rotate: Default::default(),
            presets: vec![],
            initial_preset_id: None,
            walk_path: vec![],
            speed: 1.0,
            follow_target_id: None,
            light3d_prerender_url: None,
            spatial_detection: false,
            ..TwinCameraDef::default()
        });
        assert!(validate_twin_scene_doc(&cam_same).is_err());

        // Bypass #2: node.position exceeds MAX_CAMERA_POS (1e38)
        let mut pos_oob = TwinSceneDocument::default();
        let mut n_pos = base_node();
        n_pos.position = [1.0e38, 0.0, 0.0];
        pos_oob.nodes.push(n_pos);
        assert!(validate_twin_scene_doc(&pos_oob).is_err());

        // Bypass #3: node.scale zero or 1e38 rejected, while negative-Z mirrored GLTF scale accepted
        let mut scale_zero = TwinSceneDocument::default();
        let mut n_sz = base_node();
        n_sz.scale = [0.0, 0.0, 0.0];
        scale_zero.nodes.push(n_sz);
        assert!(validate_twin_scene_doc(&scale_zero).is_err());

        let mut scale_oob = TwinSceneDocument::default();
        let mut n_soob = base_node();
        n_soob.scale = [1.0, 1.0e38, 1.0];
        scale_oob.nodes.push(n_soob);
        assert!(validate_twin_scene_doc(&scale_oob).is_err());

        for mirrored in [
            [1.0, 3.2, -1.0],
            [350.0, 350.0, -350.0],
            [10_000.0, 10_000.0, -10_000.0],
        ] {
            let mut mirror_doc = TwinSceneDocument::default();
            let mut n_mir = base_node();
            n_mir.scale = mirrored;
            mirror_doc.nodes.push(n_mir);
            assert!(
                validate_twin_scene_doc(&mirror_doc).is_ok(),
                "expected mirrored negative-Z scale {mirrored:?} to pass validation"
            );
        }

        // Bypass #4: distance_check near > far or near < 0
        let mut dc_bad = TwinSceneDocument::default();
        let mut n_dc = base_node();
        n_dc.distance_check = Some(TwinDistanceCheck {
            enabled: true,
            camera_id: None,
            near_m: 500.0,
            far_m: 10.0,
        });
        dc_bad.nodes.push(n_dc);
        assert!(validate_twin_scene_doc(&dc_bad).is_err());

        // Bypass #5: sky.sun.cascades == 0 or shadow_resolution out of bounds
        let mut sun_bad = TwinSceneDocument::default();
        sun_bad.sky.sun.cascades = 0;
        assert!(validate_twin_scene_doc(&sun_bad).is_err());
        let mut sun_res_bad = TwinSceneDocument::default();
        sun_res_bad.sky.sun.shadow_resolution = 64;
        assert!(validate_twin_scene_doc(&sun_res_bad).is_err());

        // Bypass #6: postProcess bloom.weight / dof / ao negative
        let mut bloom_bad = TwinSceneDocument::default();
        bloom_bad.scene_settings.post_process.bloom.weight = -1.0;
        assert!(validate_twin_scene_doc(&bloom_bad).is_err());
        let mut dof_bad = TwinSceneDocument::default();
        dof_bad.scene_settings.post_process.dof.factor = -0.5;
        assert!(validate_twin_scene_doc(&dof_bad).is_err());
        let mut ao_bad = TwinSceneDocument::default();
        ao_bad.scene_settings.post_process.ao.ssao_radius = -1.0;
        assert!(validate_twin_scene_doc(&ao_bad).is_err());

        // Bypass #6b: sky.atmosphere non-finite / out-of-range fields
        for mutate in [
            |a: &mut digitaltwin_scene::TwinAtmosphereSettings| a.rayleigh_scale = f32::NAN,
            |a: &mut digitaltwin_scene::TwinAtmosphereSettings| a.rayleigh_exponent = f32::INFINITY,
            |a: &mut digitaltwin_scene::TwinAtmosphereSettings| a.mie_scale = f32::NEG_INFINITY,
            |a: &mut digitaltwin_scene::TwinAtmosphereSettings| a.mie_exponent = f32::NAN,
            |a: &mut digitaltwin_scene::TwinAtmosphereSettings| a.anisotropy = f32::NAN,
            |a: &mut digitaltwin_scene::TwinAtmosphereSettings| a.anisotropy = 1.5,
        ] {
            let mut atmo_bad = TwinSceneDocument::default();
            mutate(&mut atmo_bad.sky.atmosphere);
            assert!(
                validate_twin_scene_doc(&atmo_bad).is_err(),
                "expected invalid sky.atmosphere to fail validation"
            );
        }

        // Bypass #7 & #8: extra_props URL keys (backgroundImage/flowMapUrl), control-char obfuscation, and arbitrary keys
        let mut url_key_bad = TwinSceneDocument::default();
        let mut n_u1 = base_node();
        n_u1.extra_props.insert(
            "backgroundImage".to_owned(),
            TwinPropValue::Str("file:///etc/passwd".to_owned()),
        );
        url_key_bad.nodes.push(n_u1);
        assert!(validate_twin_scene_doc(&url_key_bad).is_err());

        let mut tab_scheme_bad = TwinSceneDocument::default();
        let mut n_u2 = base_node();
        n_u2.extra_props.insert(
            "flowMapUrl".to_owned(),
            TwinPropValue::Str("java\tscript:alert(1)".to_owned()),
        );
        tab_scheme_bad.nodes.push(n_u2);
        assert!(validate_twin_scene_doc(&tab_scheme_bad).is_err());

        let mut any_key_bad = TwinSceneDocument::default();
        let mut n_u3 = base_node();
        n_u3.extra_props.insert(
            "customNote".to_owned(),
            TwinPropValue::StrList(vec!["data:image/svg+xml,<svg/>".to_owned()]),
        );
        any_key_bad.nodes.push(n_u3);
        assert!(validate_twin_scene_doc(&any_key_bad).is_err());

        // Benign colon string on non-URL key and builtin:// engine resource URIs remain allowed
        let mut benign_doc = TwinSceneDocument::default();
        let mut n_ok = base_node();
        n_ok.extra_props.insert(
            "displayTime".to_owned(),
            TwinPropValue::Str("10:24".to_owned()),
        );
        n_ok.extra_props.insert(
            "albedo-texture".to_owned(),
            TwinPropValue::Str("builtin://terrain-grass".to_owned()),
        );
        n_ok.extra_props.insert(
            "bump-texture".to_owned(),
            TwinPropValue::Str("builtin://terrain-land-normal".to_owned()),
        );
        benign_doc.nodes.push(n_ok);
        assert!(validate_twin_scene_doc(&benign_doc).is_ok());

        // node_ext extra_props URL validation also rejects on decode_canvas_document
        let mut ext_doc = sample_doc(None);
        ext_doc.active_board.layers[0].node_ext = Some(Box::new(TwinNodeExt {
            node_kind: Some(TwinNodeKind::GltfModel),
            material_id: None,
            payload: None,
            extra_props: BTreeMap::from([(
                "needleImage".to_owned(),
                TwinPropValue::Str("javascript:alert(1)".to_owned()),
            )]),
        }));
        let bad_dtcd = encode_canvas_document(&ext_doc, &[], &[], &[], &[]);
        assert!(decode_canvas_document(&bad_dtcd).is_err());

        // Protocol-relative & backslash-prefixed URLs must be rejected on node payloads
        for unsafe_url in [
            "//evil.example/payload.glb",
            "/\\evil.example/payload.glb",
            "\\\\evil.example\\payload.glb",
            "builtin://",
            "builtin://../etc/passwd",
            "builtin://..\\",
            "builtin://terrain-grass\nX",
            "builtin://terrain-grass\r\n",
            " builtin://terrain-grass ",
            "builtin:/terrain-grass",
            "resources/../../etc/passwd",
            "2e402660/city-builder/static/../../etc/passwd",
            "resources/./a.png",
            "resources//a.png",
            "resources/",
            "../etc/passwd",
            "/api/../etc/passwd",
            "builtin://javascript:alert(1)",
            "builtin://http://evil.com/x.glb",
            "builtin://a?b#c",
            "builtin://foo bar",
        ] {
            let mut proto_rel_doc = TwinSceneDocument::default();
            let mut n_rel = base_node();
            n_rel.payload = Some(TwinNodePayload::GltfModel {
                model_url: unsafe_url.to_owned(),
                show_sub_elements: false,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: vec![],
                active_clip: None,
            });
            proto_rel_doc.nodes.push(n_rel);
            assert!(
                validate_twin_scene_doc(&proto_rel_doc).is_err(),
                "expected protocol-relative/backslash/unsafe builtin URL {unsafe_url:?} to be rejected"
            );
        }

        for valid_rel in [
            "resources/Group 2.p_13.di",
            "resources/warmup-bj4vctz3bxbo.bin",
            "2e402660/city-builder/static/images/passTravelAlbedo.png",
            "/api/project-assets/abc/model.glb",
            "./assets/model.glb",
        ] {
            let mut rel_doc = TwinSceneDocument::default();
            let mut n_rel = base_node();
            n_rel.payload = Some(TwinNodePayload::GltfModel {
                model_url: valid_rel.to_owned(),
                show_sub_elements: false,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: vec![],
                active_clip: None,
            });
            rel_doc.nodes.push(n_rel);
            assert!(
                validate_twin_scene_doc(&rel_doc).is_ok(),
                "expected valid relative/asset URL {valid_rel:?} to pass"
            );
        }

        for valid_builtin in [
            "builtin://terrain-grass",
            "builtin://terrain-land",
            "builtin://terrain-land-normal",
            "builtin://shanhaibi-ground-grid",
            "BUILTIN://models/sub-dir/mesh_1.glb",
        ] {
            assert!(
                super::is_safe_builtin_uri(valid_builtin),
                "expected valid builtin URI {valid_builtin:?} to pass"
            );
        }
        for invalid_builtin in [
            "builtin://",
            "builtin://../etc/passwd",
            "builtin://..\\",
            "builtin://a/../b",
            "builtin://terrain-grass\nX",
            "builtin://javascript:alert(1)",
            "builtin://http://evil.com/x.glb",
            "builtin://a?b#c",
            "builtin://foo bar",
        ] {
            assert!(
                !super::is_safe_builtin_uri(invalid_builtin),
                "expected invalid builtin URI {invalid_builtin:?} to be rejected"
            );
        }

        // FX payloads: non-finite / negative / out-of-bounds fields must fail validation
        let fx_bad_payloads = [
            (
                TwinNodeKind::ExplodeAnimation,
                TwinNodePayload::ExplodeAnimation {
                    target_group_id: "g1".to_owned(),
                    explode_speed: 1.0,
                    gather_speed: 1.0,
                    distance_factor: f32::INFINITY,
                    ext: Default::default(),
                },
            ),
            (
                TwinNodeKind::ExplodeAnimation,
                TwinNodePayload::ExplodeAnimation {
                    target_group_id: "g1".to_owned(),
                    explode_speed: -1.0,
                    gather_speed: 1.0,
                    distance_factor: 1.0,
                    ext: Default::default(),
                },
            ),
            (
                TwinNodeKind::CarouselAnimation,
                TwinNodePayload::CarouselAnimation {
                    target_node_ids: vec!["n1".to_owned()],
                    interval_sec: f32::INFINITY,
                    duration_sec: 1.0,
                    loop_anim: true,
                    playing: true,
                    ext: Default::default(),
                },
            ),
            (
                TwinNodeKind::CarouselAnimation,
                TwinNodePayload::CarouselAnimation {
                    target_node_ids: vec!["n1".to_owned()],
                    interval_sec: 1.0,
                    duration_sec: -0.5,
                    loop_anim: true,
                    playing: true,
                    ext: Default::default(),
                },
            ),
            (
                TwinNodeKind::PathAnimation,
                TwinNodePayload::PathAnimation {
                    target_node_id: "n1".to_owned(),
                    waypoints: vec![[0.0, f32::NAN, 0.0], [1.0, 0.0, 0.0]],
                    trail_kind: TwinPathTrailKind::Pipe,
                    trail_size: 0.5,
                    passed_texture_url: None,
                    unpassed_texture_url: None,
                    playing: true,
                    loop_anim: true,
                    speed: 1.0,
                    start_frame: 0.0,
                    end_frame: 10.0,
                    ext: Default::default(),
                },
            ),
            (
                TwinNodeKind::PathAnimation,
                TwinNodePayload::PathAnimation {
                    target_node_id: "n1".to_owned(),
                    waypoints: vec![[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]],
                    trail_kind: TwinPathTrailKind::Pipe,
                    trail_size: 0.5,
                    passed_texture_url: None,
                    unpassed_texture_url: None,
                    playing: true,
                    loop_anim: true,
                    speed: 1.0,
                    start_frame: 20.0,
                    end_frame: 10.0,
                    ext: Default::default(),
                },
            ),
            (
                TwinNodeKind::LayerAnimation,
                TwinNodePayload::LayerAnimation {
                    target_building_id: "b1".to_owned(),
                    expand_speed: f32::NAN,
                    collapse_speed: 2.0,
                    expand_distance: 2.0,
                    select_mode: TwinLayerSelectAnimMode::VerticalLift,
                    select_speed: 2.0,
                    reset_speed: 2.0,
                    easing: TwinEasingKind::ExpOut,
                    select_distance: 4.0,
                    ext: Default::default(),
                },
            ),
            (
                TwinNodeKind::ParticleSystem,
                TwinNodePayload::ParticleSystem {
                    use_gpu: true,
                    capacity: 64,
                    texture_url: None,
                    update_speed: f32::INFINITY,
                    gravity: [0.0, -9.8, 0.0],
                    blend_mode: TwinAlphaBlendMode::Add,
                    emitter_shape: TwinEmitterShape::Point,
                    emit_rate: 10,
                    min_power: 1.0,
                    max_power: 2.0,
                    min_size: 0.2,
                    max_size: 0.4,
                    min_life: 0.5,
                    max_life: 1.5,
                    color_start: "#ffffff".to_owned(),
                    color_end: "#ffffff".to_owned(),
                    fluid_render: false,
                    ext: Default::default(),
                },
            ),
        ];
        for (kind, payload) in fx_bad_payloads {
            let mut fx_bad_doc = TwinSceneDocument::default();
            let mut n_fx = base_node();
            n_fx.kind = kind;
            n_fx.payload = Some(payload);
            fx_bad_doc.nodes.push(n_fx);
            assert!(
                validate_twin_scene_doc(&fx_bad_doc).is_err(),
                "expected invalid {kind:?} FX payload to fail validation"
            );
        }
    }

    #[test]
    fn dtev_roundtrips_all_events_without_json() {
        let events = vec![
            CanvasEvent::SelectionChanged {
                ids: vec!["a".to_owned(), "b".to_owned()],
            },
            CanvasEvent::MultiMoveCommitted {
                moves: vec![LayerMove {
                    id: "a".to_owned(),
                    center: [1.0, 2.0, 3.0],
                }],
                label: "Move".to_owned(),
            },
            CanvasEvent::LayerSelected {
                layer_id: "l1".to_owned(),
                node_id: Some("n1".to_owned()),
                ids: vec!["n1".to_owned()],
            },
            CanvasEvent::ObjectClicked {
                layer_id: "l1".to_owned(),
                node_id: "n1".to_owned(),
                hit_point: Some([1.5, 2.5, -3.0]),
                button: Some(0),
                monomer_id: Some("floor-2".to_owned()),
            },
            CanvasEvent::ObjectHoverEnter {
                layer_id: "l1".to_owned(),
                node_id: "n1".to_owned(),
                monomer_id: None,
            },
            CanvasEvent::ObjectHoverLeave {
                layer_id: "l1".to_owned(),
                node_id: "n1".to_owned(),
                monomer_id: None,
            },
            CanvasEvent::MarkerClicked {
                layer_id: "l1".to_owned(),
                node_id: "n1".to_owned(),
                marker_id: "m1".to_owned(),
                marker_key: Some("k1".to_owned()),
                marker_state: Some("alarm".to_owned()),
            },
            CanvasEvent::MarkerSelected {
                layer_id: "l1".to_owned(),
                node_id: "n1".to_owned(),
                marker_id: "m1".to_owned(),
                marker_key: None,
                marker_state: None,
            },
            CanvasEvent::MarkerDeselected {
                layer_id: "l1".to_owned(),
                node_id: "n1".to_owned(),
                marker_id: "m1".to_owned(),
                marker_key: Some("k1".to_owned()),
            },
            CanvasEvent::DistanceNear {
                layer_id: "l1".to_owned(),
                node_id: "n1".to_owned(),
                distance_m: 14.5,
            },
            CanvasEvent::DistanceFar {
                layer_id: "l1".to_owned(),
                node_id: "n1".to_owned(),
                distance_m: 120.0,
            },
            CanvasEvent::FrustumEnter {
                layer_id: "l1".to_owned(),
                node_id: "n1".to_owned(),
            },
            CanvasEvent::FrustumExit {
                layer_id: "l1".to_owned(),
                node_id: "n1".to_owned(),
            },
            CanvasEvent::TelemetryUpdated {
                fps: 59.8,
                visible_layers: 12,
                total_layers: 20,
                draw_calls: 120,
                vertices: 45_000,
                max_texture_px: 2048,
                gpu_tier: "high".to_owned(),
                light3d_active: false,
                origin_distance_m: 25.0,
                mercator_clamped: false,
                memory_mb: 128.5,
                warnings: vec!["none".to_owned()],
                warning_codes: vec![TelemetryWarningCode::LowFps],
                prepass_active: true,
                high_cost_fx_count: 2,
            },
            CanvasEvent::PresetViewReached {
                camera_id: "cam-main".to_owned(),
                preset_id: "preset-1".to_owned(),
            },
            CanvasEvent::WalkPatrolFinished {
                camera_id: "cam-walk".to_owned(),
            },
            CanvasEvent::PointerLockChanged {
                camera_id: "cam-fps".to_owned(),
                locked: true,
            },
            CanvasEvent::PlottingDiagnostic {
                layer_id: "twin-1".to_owned(),
                node_id: "mk-1".to_owned(),
                code: PlottingDiagnosticKind::ChineseCommaNormalized,
                message: "Normalized Chinese comma (，) in plotting field 'mark-offset'".to_owned(),
            },
            CanvasEvent::PlottingDiagnostic {
                layer_id: "".to_owned(),
                node_id: "mk-2".to_owned(),
                code: PlottingDiagnosticKind::DuplicateMarkerKey,
                message: "Duplicate mark-key 'dup' disambiguated to 'dup#2'".to_owned(),
            },
            CanvasEvent::FxDiagnostic {
                layer_id: "twin-1".to_owned(),
                node_id: "explode-1".to_owned(),
                code: FxDiagnosticCode::ExplodeAnimZeroPivots,
                message: "ExplodeAnimation 'explode-1' sub-meshes share (0,0,0) pivots".to_owned(),
            },
            CanvasEvent::FxDiagnostic {
                layer_id: "".to_owned(),
                node_id: "layer-1".to_owned(),
                code: FxDiagnosticCode::BuildingAnimNoFloors,
                message: "LayerAnimation 'layer-1' found no floor nodes".to_owned(),
            },
            CanvasEvent::CameraFocusNearVertical {
                camera_id: "cam-main".to_owned(),
                distance_m: 6.5,
                prev_distance_m: Some(12.0),
            },
            CanvasEvent::CameraFocusFarVertical {
                camera_id: "cam-main".to_owned(),
                distance_m: 28.0,
                prev_distance_m: None,
            },
            CanvasEvent::AssetLoadProgress {
                loading: 3,
                loaded: 5,
                failed: 1,
                revision: 9,
            },
        ];

        for evt in events {
            let bytes = encode_canvas_event(&evt);
            assert_eq!(&bytes[4..8], b"DTEV");
            let decoded = decode_canvas_event(&bytes).expect("valid DTEV");
            assert_eq!(decoded, evt);
        }
    }

    #[test]
    fn decode_clamps_web_mercator_latitudes_and_sets_mercator_clamped() {
        let mut doc = TwinSceneDocument::default();
        doc.nodes.push(TwinSceneNode {
            id: "gis-1".to_owned(),
            name: "Imagery".to_owned(),
            kind: TwinNodeKind::GisImagery,
            payload: Some(TwinNodePayload::GisImagery {
                provider: TwinGisImageryProvider::UrlTemplate,
                preset_id: None,
                url_template: Some("/tiles/{z}/{x}/{y}.png".to_owned()),
                wmts_layer: None,
                wmts_style: None,
                wmts_tile_matrix_set: None,
                asset_id: None,
                projection: TwinGisProjection::WebMercator,
                max_lod: 18,
                level0_tiles_x: 1,
                level0_tiles_y: 1,
                west_deg: -180.0,
                south_deg: -89.5,
                east_deg: 180.0,
                north_deg: 89.2,
                opacity: 1.0,
                brightness: 1.0,
                contrast: 1.0,
                hue: 0.0,
                saturation: 1.0,
                is_test_imagery: false,
            }),
            ..TwinSceneNode::default()
        });

        let bytes = encode_canvas_document(&sample_doc(Some(doc)), &[], &[], &[], &[]);
        let decoded = decode_canvas_document(&bytes).expect("valid DTCD");
        let twin = decoded
            .document
            .active_board
            .twin_scene_doc
            .expect("twin_scene_doc");
        assert!(twin.mercator_clamped);
        match &twin.nodes[0].payload {
            Some(TwinNodePayload::GisImagery {
                south_deg,
                north_deg,
                ..
            }) => {
                assert_eq!(*south_deg, -85.0);
                assert_eq!(*north_deg, 85.0);
            }
            other => panic!("unexpected payload: {other:?}"),
        }
    }

    #[test]
    fn dtcd_roundtrips_m2_1_wrapper_and_extended_twin_fields() {
        let mut doc = sample_doc(None);
        doc.active_board.view = SceneView::Board;
        doc.active_board.layers.push(LayerNode {
            id: "whaletwin-1".to_owned(),
            name: "3D场景".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::ThreeD,
            preset_id: Some("3d-whaletwin".to_owned()),
            center: [960.0, 540.0, 0.0],
            size: [1200.0, 720.0, 1.0],
            color: [1.0, 1.0, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle {
                rotate_x_deg: 12.5,
                rotate_y_deg: -8.0,
                ..WidgetStyle::default()
            },
            widget_config: WidgetConfig {
                mouse_through: true,
                should_load: false,
                cover_media_key: Some("/api/project-assets/cover.png".to_owned()),
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        });
        let mut twin = TwinSceneDocument::default();
        twin.scene_settings.child_selection_exclusive = true;
        twin.scene_settings.quality.high_depth_precision = true;
        twin.sky.sky_textures_cluster = vec!["/kits/assets/sky1.hdr".to_owned()];
        twin.sky.night_sky = TwinNightSkySettings {
            starry: 0.9,
            lunar_phase: 0.35,
            moon_scale: 1.5,
        };
        twin.sky.allow_pick = true;
        twin.sky.pick_distance = 350.0;
        twin.sky.sun.shadow_bias2 = 0.0001;
        twin.sky.sun.shadow_normal_bias = 0.0002;
        twin.sky.sun.shadow_normal_bias2 = 0.0003;
        twin.sky.sun.shadow_range_mode = TwinShadowRangeMode::AreaBox;
        twin.sky.sun.auto_calc_shadow_z_bounds = true;
        twin.sky.sun.shadow_area_center = [10.0, 0.0, -5.0];
        twin.sky.sun.shadow_area_size = Some([120.0, 60.0, 120.0]);
        twin.sky.sun.shadow_frustum_size = 2048.0;
        twin.sky.sun.shadow_lambda = 0.75;
        twin.sky.sun.sun_shadow_fill_light_color = Some("#223344".to_owned());
        twin.sky.sun.contact_shadows.step_count = 16;
        twin.sky.sun.contact_shadows.ray_length = 750.0;
        twin.sky.clouds.density_map_url = Some("/kits/assets/clouds.png".to_owned());
        twin.sky.atmosphere.mie_absorption_scale = 0.006;
        twin.sky.birds.position_range = [600.0, 80.0, 600.0];
        twin.cameras.push(TwinCameraDef {
            id: "cam-follow".to_owned(),
            name: "Follow".to_owned(),
            kind: TwinCameraKind::Follow,
            fov: 0.8,
            follow_distance: 15.0,
            follow_distance_limits: Some([4.0, 40.0]),
            follow_height_offset: 5.0,
            follow_height_offset_limits: Some([1.0, 20.0]),
            follow_rotation_deg: 25.0,
            follow_rotation_limits: Some([-90.0, 90.0]),
            view_size: 0.65,
            z_distance: [0.5, 8000.0],
            screen_offset: [0.1, -0.05],
            preheat_on_init: true,
            earth_perspective: true,
            perspective_vector: vec![1.0, 0.8, 120.0, 0.0, 0.0, 0.0],
            fast3d_index: Some(2),
            fast3d_snapshots: vec![TwinFast3dSnapshot {
                name: "snap-1".to_owned(),
                images: vec!["/kits/assets/snap1.png".to_owned()],
                viewpoint: Some("vp-1".to_owned()),
            }],
            wheel_fov: true,
            limit_up_move: false,
            arrow_key_control: false,
            angular_speed: 2.0,
            panning_speed: 1.5,
            wheel_precision: 5.0,
            rotation_deg: [10.0, 45.0, 0.0],
            camera_distance_check: true,
            check_camera: Some("cam-main".to_owned()),
            presets: vec![TwinCameraPresetView {
                id: "p1".to_owned(),
                name: "P1".to_owned(),
                position: [1.0, 2.0, 3.0],
                target: [0.0, 0.0, 0.0],
                duration_sec: 0.8,
                fov: Some(0.9),
                rotation_deg: Some([5.0, 10.0, 0.0]),
            }],
            ..TwinCameraDef::default()
        });
        doc.active_board.twin_scene_doc = Some(twin);

        let bytes = encode_canvas_document(&doc, &[], &[], &[], &[]);
        let decoded = decode_canvas_document(&bytes).expect("valid DTCD");
        let layer = decoded
            .document
            .active_board
            .layers
            .iter()
            .find(|l| l.id == "whaletwin-1")
            .expect("wrapper layer");
        assert_eq!(layer.style.rotate_x_deg, 12.5);
        assert_eq!(layer.style.rotate_y_deg, -8.0);
        assert!(layer.widget_config.mouse_through);
        assert!(!layer.widget_config.should_load);
        assert_eq!(
            layer.widget_config.cover_media_key.as_deref(),
            Some("/api/project-assets/cover.png")
        );

        let dt = decoded
            .document
            .active_board
            .twin_scene_doc
            .expect("twin_scene_doc");
        assert!(dt.scene_settings.child_selection_exclusive);
        assert!(dt.scene_settings.quality.high_depth_precision);
        assert_eq!(dt.sky.sky_textures_cluster, vec!["/kits/assets/sky1.hdr"]);
        assert_eq!(dt.sky.night_sky.moon_scale, 1.5);
        assert!(dt.sky.allow_pick);
        assert_eq!(dt.sky.pick_distance, 350.0);
        assert_eq!(dt.sky.sun.shadow_range_mode, TwinShadowRangeMode::AreaBox);
        assert_eq!(dt.sky.sun.shadow_area_size, Some([120.0, 60.0, 120.0]));
        assert_eq!(dt.sky.sun.contact_shadows.step_count, 16);
        assert_eq!(
            dt.sky.clouds.density_map_url.as_deref(),
            Some("/kits/assets/clouds.png")
        );
        assert_eq!(dt.sky.birds.position_range, [600.0, 80.0, 600.0]);
        let cam = &dt.cameras[0];
        assert_eq!(cam.fov, 0.8);
        assert_eq!(cam.follow_distance_limits, Some([4.0, 40.0]));
        assert_eq!(cam.fast3d_index, Some(2));
        assert_eq!(cam.fast3d_snapshots.len(), 1);
        assert!(!cam.limit_up_move);
        assert!(!cam.arrow_key_control);
        assert_eq!(cam.presets[0].fov, Some(0.9));
        assert_eq!(cam.presets[0].rotation_deg, Some([5.0, 10.0, 0.0]));
    }

    #[test]
    fn validate_twin_scene_doc_enforces_encoded_traversal_svg_and_water_bounds() {
        let make_model_doc = |model_url: &str| {
            let mut doc = TwinSceneDocument::default();
            doc.nodes.push(TwinSceneNode {
                id: "model-1".to_owned(),
                kind: TwinNodeKind::GltfModel,
                payload: Some(TwinNodePayload::GltfModel {
                    model_url: model_url.to_owned(),
                    show_sub_elements: true,
                    clipping_enabled: false,
                    clipping_normal: [0.0, 1.0, 0.0],
                    clipping_distance: 0.0,
                    animation_clips: vec![],
                    active_clip: None,
                }),
                ..TwinSceneNode::default()
            });
            doc
        };

        for bad_url in [
            "resources/%2e%2e/etc/passwd",
            "2e402660/city-builder/static/%2e%2e/%2e%2e/etc/passwd",
            "/api/%2e%2e/etc/passwd",
            "https://example.com/%2e%2e/secret.png",
            "https://example.com/%2E%2E/secret.png",
            "https://example.com/a%2f%2e%2e%2fsecret.png",
            "https://example.com/a%5csecret.png",
            "data:image/svg;base64,PHN2Zz4=",
            "//evil.com/a.png",
        ] {
            assert!(
                validate_twin_scene_doc(&make_model_doc(bad_url)).is_err(),
                "expected validate_twin_scene_doc to reject {bad_url:?}"
            );
        }

        for good_url in [
            "Resources/Group 2.p_13.di",
            "https://example.com/assets/model.glb?v=1#top",
            "/api/project-assets/2e402660/model.glb",
            "builtin://terrain-grass",
        ] {
            assert!(
                validate_twin_scene_doc(&make_model_doc(good_url)).is_ok(),
                "expected validate_twin_scene_doc to allow {good_url:?}"
            );
        }

        // Reject extreme Water points (1e38) & out-of-bounds Water parameters
        let mut bad_water = TwinSceneDocument::default();
        bad_water.nodes.push(TwinSceneNode {
            id: "water-huge".to_owned(),
            kind: TwinNodeKind::Water,
            payload: Some(TwinNodePayload::Water {
                water_kind: TwinWaterKind::Lake,
                wave_kind: TwinWaterWaveKind::Gerstner,
                size_x: 20.0,
                size_z: 20.0,
                subdivisions: 8,
                use_curve: true,
                points: vec![[1e38, 0.0, 0.0], [-1e38, 0.0, 1e38], [0.0, 0.0, -1e38]],
                width_ratio: 1.0,
                smoothness: 1.0,
                closed: true,
                ssr_thickness: 0.5,
            }),
            ..TwinSceneNode::default()
        });
        assert!(validate_twin_scene_doc(&bad_water).is_err());

        let mut bad_water_nan = TwinSceneDocument::default();
        bad_water_nan.nodes.push(TwinSceneNode {
            id: "water-nan".to_owned(),
            kind: TwinNodeKind::Water,
            payload: Some(TwinNodePayload::Water {
                water_kind: TwinWaterKind::River,
                wave_kind: TwinWaterWaveKind::Gerstner,
                size_x: f32::NAN,
                size_z: 20.0,
                subdivisions: 8,
                use_curve: false,
                points: vec![],
                width_ratio: 1.0,
                smoothness: 1.0,
                closed: false,
                ssr_thickness: 0.5,
            }),
            ..TwinSceneNode::default()
        });
        assert!(validate_twin_scene_doc(&bad_water_nan).is_err());
    }

    #[test]
    fn is_safe_url_and_dtcd_media_keys_reject_authority_traversal_and_unsafe_data_uris() {
        for bad_url in [
            "https://%2e%2e:8080/a.png",
            "https://user@%2e%2e/a.png",
            "https://%2f/a.png",
            "/%2f/evil.com",
            "/%2Fevil.com",
            "data:image/x-icon;base64,AA==",
            "data:image/png,hello",
            "data:image/svg+xml,<svg/>",
            "javascript:alert(1)",
        ] {
            assert!(
                !is_safe_url(bad_url),
                "expected is_safe_url to reject {bad_url:?}"
            );

            let mut bad_bg = sample_doc(None);
            bad_bg.active_board.settings.background_media_key = Some(bad_url.to_owned());
            let bytes = encode_canvas_document(&bad_bg, &[], &[], &[], &[]);
            assert!(
                matches!(
                    decode_canvas_document(&bytes),
                    Err(ProtocolError::Validation(_))
                ),
                "expected decode_canvas_document to reject unsafe background_media_key {bad_url:?}"
            );

            let mut bad_panel = sample_doc(None);
            bad_panel.active_board.layers[0]
                .style
                .panel_background_media_key = Some(bad_url.to_owned());
            let bytes = encode_canvas_document(&bad_panel, &[], &[], &[], &[]);
            assert!(
                matches!(
                    decode_canvas_document(&bytes),
                    Err(ProtocolError::Validation(_))
                ),
                "expected decode_canvas_document to reject unsafe panel_background_media_key {bad_url:?}"
            );
        }

        for good_url in [
            "bg-key",
            "kit-bg",
            "/api/project-assets/2e402660/bg.png",
            "https://cdn.example.com:8443/assets/bg.webp",
            "https://[::1]:8080/assets/bg.png",
            "data:image/png;base64,AAAA",
            "data:IMAGE/JPEG;base64,AAAA",
        ] {
            assert!(
                is_safe_url(good_url),
                "expected is_safe_url to allow {good_url:?}"
            );

            let mut ok_doc = sample_doc(None);
            ok_doc.active_board.settings.background_media_key = Some(good_url.to_owned());
            ok_doc.active_board.layers[0]
                .style
                .panel_background_media_key = Some(good_url.to_owned());
            let bytes = encode_canvas_document(&ok_doc, &[], &[], &[], &[]);
            let decoded = decode_canvas_document(&bytes).expect("valid media keys must decode");
            assert_eq!(
                decoded
                    .document
                    .active_board
                    .settings
                    .background_media_key
                    .as_deref(),
                Some(good_url)
            );
            assert_eq!(
                decoded.document.active_board.layers[0]
                    .style
                    .panel_background_media_key
                    .as_deref(),
                Some(good_url)
            );
        }
    }

    #[test]
    fn decodes_validates_cover_media_key_3d_equipment_content_and_preset_avatar() {
        for bad_data_uri in [
            "data:image/png;charset=utf-8,<script>alert(1)</script>",
            "data:image/png;charset=utf-8;base64,AAAA",
            "data:image/png;base64,",
            "data:image/png;base64,AAA",
            "data:image/png;base64,iVBORw0KGgo=/",
            "data:image/png;base64,AA=A",
            "javascript:alert(1)",
            "https://example.com/a.png\u{00a0}",
        ] {
            assert!(
                !crate::is_safe_url(bad_data_uri),
                "expected is_safe_url to reject {bad_data_uri:?}"
            );

            let mut doc = sample_doc(None);
            doc.active_board.layers[0].widget_config.cover_media_key =
                Some(bad_data_uri.to_owned());
            let bytes = encode_canvas_document(&doc, &[], &[], &[], &[]);
            assert!(
                matches!(
                    decode_canvas_document(&bytes),
                    Err(ProtocolError::Validation(_))
                ),
                "expected decode_canvas_document to reject unsafe cover_media_key {bad_data_uri:?}"
            );
        }

        for good_cover in [
            "cover-key",
            "/api/project-assets/2e402660/cover.png",
            "https://cdn.example.com/cover.webp",
            "data:image/png;base64,AAA=",
            "data:image/png;base64,AAAA",
        ] {
            let mut doc = sample_doc(None);
            doc.active_board.layers[0].widget_config.cover_media_key = Some(good_cover.to_owned());
            let bytes = encode_canvas_document(&doc, &[], &[], &[], &[]);
            let decoded = decode_canvas_document(&bytes).expect("valid cover_media_key");
            assert_eq!(
                decoded.document.active_board.layers[0]
                    .widget_config
                    .cover_media_key
                    .as_deref(),
                Some(good_cover)
            );
        }

        // Non-equipment text widget allows colons in content, while 3d-equipment validates content URL.
        let mut text_doc = sample_doc(None);
        text_doc.active_board.layers[0].preset_id = Some("basic-text".to_owned());
        text_doc.active_board.layers[0].widget_config.content = Some("Temp: 25°C".to_owned());
        let text_bytes = encode_canvas_document(&text_doc, &[], &[], &[], &[]);
        assert!(decode_canvas_document(&text_bytes).is_ok());

        let mut bad_equip = sample_doc(None);
        bad_equip.active_board.layers[0].preset_id = Some("3d-equipment".to_owned());
        bad_equip.active_board.layers[0].widget_config.content =
            Some("javascript:alert(1)".to_owned());
        let equip_bytes = encode_canvas_document(&bad_equip, &[], &[], &[], &[]);
        assert!(matches!(
            decode_canvas_document(&equip_bytes),
            Err(ProtocolError::Validation(_))
        ));

        // Camera preset_avatar validation in validate_twin_scene_doc.
        let mut bad_cam_doc = TwinSceneDocument::default();
        bad_cam_doc.cameras.push(TwinCameraDef {
            id: "cam-bad-avatar".to_owned(),
            preset_avatar: Some("javascript:alert(1)".to_owned()),
            ..TwinCameraDef::default()
        });
        assert!(validate_twin_scene_doc(&bad_cam_doc).is_err());

        let mut ok_cam_doc = TwinSceneDocument::default();
        ok_cam_doc.cameras.push(TwinCameraDef {
            id: "cam-ok-avatar".to_owned(),
            preset_avatar: Some("救护车(第3人称)".to_owned()),
            ..TwinCameraDef::default()
        });
        assert!(validate_twin_scene_doc(&ok_cam_doc).is_ok());
    }

    #[test]
    fn dtcd_validates_embedded_dtch_dtct_dtmd_dtkt_blobs_and_preserves_allowlists() {
        use crate::{
            chart_generated as cw, control_generated as ctw, kit_generated as kw,
            media_generated as mw,
        };

        let make_dtch = |tex_key: &str, ref_nan: bool| -> Vec<u8> {
            let mut fbb = flatbuffers::FlatBufferBuilder::new();
            let k = fbb.create_string(tex_key);
            let refs = if ref_nan {
                Some(fbb.create_vector(&[f64::NAN, 42.0]))
            } else {
                None
            };
            let style = cw::ChartStyle::create(
                &mut fbb,
                &cw::ChartStyleArgs {
                    bar_texture_key: Some(k),
                    reference_values: refs,
                    ..Default::default()
                },
            );
            let snap = cw::ChartSnapshot::create(
                &mut fbb,
                &cw::ChartSnapshotArgs {
                    layout: cw::ChartLayout::Columns,
                    style: Some(style),
                    ..Default::default()
                },
            );
            cw::finish_chart_snapshot_buffer(&mut fbb, snap);
            fbb.finished_data().to_vec()
        };

        let make_dtct = || -> Vec<u8> {
            let mut fbb = flatbuffers::FlatBufferBuilder::new();
            let snap = ctw::ControlSnapshot::create(
                &mut fbb,
                &ctw::ControlSnapshotArgs {
                    kind: ctw::ControlKind::Button,
                    ..Default::default()
                },
            );
            ctw::finish_control_snapshot_buffer(&mut fbb, snap);
            fbb.finished_data().to_vec()
        };

        let make_dtmd = |url: &str| -> Vec<u8> {
            let mut fbb = flatbuffers::FlatBufferBuilder::new();
            let u = fbb.create_string(url);
            let urls = fbb.create_vector(&[u]);
            let snap = mw::MediaSnapshot::create(
                &mut fbb,
                &mw::MediaSnapshotArgs {
                    kind: mw::MediaKind::Monitor,
                    src_urls: Some(urls),
                    ..Default::default()
                },
            );
            mw::finish_media_snapshot_buffer(&mut fbb, snap);
            fbb.finished_data().to_vec()
        };

        let make_dtkt = |bg_key: &str, opt_key: &str, opt_val: &str| -> Vec<u8> {
            let mut fbb = flatbuffers::FlatBufferBuilder::new();
            let bg = fbb.create_string(bg_key);
            let fill = kw::KitFillStyle::create(
                &mut fbb,
                &kw::KitFillStyleArgs {
                    bg_image_key: Some(bg),
                    ..Default::default()
                },
            );
            let ok = fbb.create_string(opt_key);
            let ov = fbb.create_string(opt_val);
            let ostr = kw::KitOptStr::create(&mut fbb, &kw::KitOptStrArgs { val: Some(ov) });
            let oentry = kw::KitOptionEntry::create(
                &mut fbb,
                &kw::KitOptionEntryArgs {
                    key: Some(ok),
                    val_type: kw::KitOptValue::KitOptStr,
                    val: Some(ostr.as_union_value()),
                },
            );
            let opts = fbb.create_vector(&[oentry]);
            let ptype = fbb.create_string("gis-imagery");
            let piece = kw::KitPiece3d::create(
                &mut fbb,
                &kw::KitPiece3dArgs {
                    piece_type: Some(ptype),
                    options: Some(opts),
                    ..Default::default()
                },
            );
            let pieces = fbb.create_vector(&[piece]);
            let wtype = fbb.create_string("widget.3d.city-builder");
            let base = fbb.create_string("/kits/assets/");
            let s3d = kw::KitScene3d::create(
                &mut fbb,
                &kw::KitScene3dArgs {
                    widget_type: Some(wtype),
                    base_assets_url: Some(base),
                    options: None,
                    pieces: Some(pieces),
                },
            );
            let snap = kw::KitSnapshot::create(
                &mut fbb,
                &kw::KitSnapshotArgs {
                    kind: kw::KitKind::Scene3D,
                    fill: Some(fill),
                    scene3d: Some(s3d),
                    ..Default::default()
                },
            );
            kw::finish_kit_snapshot_buffer(&mut fbb, snap);
            fbb.finished_data().to_vec()
        };

        let doc = sample_doc(None);
        let ok_dtch = make_dtch("data-wind:blue-pulse", true);
        let ok_dtch_tex = make_dtch("chart-texture:clear", false);
        let ok_dtch_case = make_dtch("chart-case:violet-icon", false);
        let ok_dtct = make_dtct();
        let ok_dtmd_rtsp = make_dtmd("rtsp://cam.local:554/stream1");
        let ok_dtmd_rtmp = make_dtmd("rtmp://live.example.com/app/stream");
        let ok_dtkt = make_dtkt("panel::bg", "rtsp-address", "rtsp://");
        let ok_dtkt_builtin = make_dtkt("panel::bg", "url", "builtin://terrain-grass");

        for (ch, md, kt) in [
            (&ok_dtch, &ok_dtmd_rtsp, &ok_dtkt),
            (&ok_dtch_tex, &ok_dtmd_rtmp, &ok_dtkt_builtin),
            (&ok_dtch_case, &ok_dtmd_rtsp, &ok_dtkt),
        ] {
            let bytes = encode_canvas_document(
                &doc,
                &[("layer-model", ch.as_slice())],
                &[("layer-model", ok_dtct.as_slice())],
                &[("layer-model", md.as_slice())],
                &[("layer-model", kt.as_slice())],
            );
            assert!(decode_canvas_document(&bytes).is_ok());
        }

        // Corrupt blobs and unsafe URLs inside blobs must be rejected.
        type BlobCase<'a> = (&'a [u8], &'a [u8], &'a [u8], &'a [u8]);
        let bad_cases: [BlobCase<'_>; 6] = [
            (b"not-dtch", &ok_dtct, &ok_dtmd_rtsp, &ok_dtkt),
            (
                &make_dtch("javascript:alert(1)", false),
                &ok_dtct,
                &ok_dtmd_rtsp,
                &ok_dtkt,
            ),
            (&ok_dtch, b"not-dtct", &ok_dtmd_rtsp, &ok_dtkt),
            (
                &ok_dtch,
                &ok_dtct,
                &make_dtmd("data:image/svg+xml,<svg/>"),
                &ok_dtkt,
            ),
            (
                &ok_dtch,
                &ok_dtct,
                &ok_dtmd_rtsp,
                &make_dtkt("javascript:alert(1)", "url", "/ok.png"),
            ),
            (
                &ok_dtch,
                &ok_dtct,
                &ok_dtmd_rtsp,
                &make_dtkt("panel::bg", "url", "data:image/png;charset=utf-8,xss"),
            ),
        ];
        for (ch, ct, md, kt) in bad_cases {
            let bytes = encode_canvas_document(
                &doc,
                &[("layer-model", ch)],
                &[("layer-model", ct)],
                &[("layer-model", md)],
                &[("layer-model", kt)],
            );
            assert!(
                decode_canvas_document(&bytes).is_err(),
                "expected decode_canvas_document to reject invalid/unsafe blob"
            );
        }
    }

    #[test]
    fn decode_layer_ignores_zero_byte_placeholder_snapshot_vectors_but_rejects_nonempty_invalid() {
        use super::{doc_wire, validate_dtcd_blobs};

        let build_raw_layer_dtcd = |layer_has_chart: bool,
                                    chart: Option<&[u8]>,
                                    control: Option<&[u8]>,
                                    media: Option<&[u8]>,
                                    kit: Option<&[u8]>|
         -> Vec<u8> {
            let mut fbb = flatbuffers::FlatBufferBuilder::new();
            let lid = fbb.create_string("whaletwin-main");
            let lname = fbb.create_string("鲸孪生场景");
            let preset = fbb.create_string("3d-whaletwin");
            let chart_vec = chart.map(|b| fbb.create_vector(b));
            let ctrl_vec = control.map(|b| fbb.create_vector(b));
            let media_vec = media.map(|b| fbb.create_vector(b));
            let kit_vec = kit.map(|b| fbb.create_vector(b));
            let center = doc_wire::Vec3::new(0.0, 0.0, 0.0);
            let size = doc_wire::Vec3::new(16.0, 1.0, 9.0);
            let color = doc_wire::Rgb::new(0.0, 0.54, 1.0);
            let layer = doc_wire::CanvasLayer::create(
                &mut fbb,
                &doc_wire::CanvasLayerArgs {
                    id: Some(lid),
                    name: Some(lname),
                    category: doc_wire::WidgetCategory::ThreeD,
                    preset_id: Some(preset),
                    center: Some(&center),
                    size: Some(&size),
                    color: Some(&color),
                    has_chart: layer_has_chart,
                    chart_snapshot: chart_vec,
                    control_snapshot: ctrl_vec,
                    media_snapshot: media_vec,
                    kit_snapshot: kit_vec,
                    ..Default::default()
                },
            );
            let layers = fbb.create_vector(&[layer]);
            let bid = fbb.create_string("board-pack");
            let bname = fbb.create_string("主看板");
            let cam_pos = doc_wire::Vec3::new(0.0, 10.0, 20.0);
            let cam_target = doc_wire::Vec3::new(0.0, 0.0, 0.0);
            let camera = doc_wire::CameraPose::create(
                &mut fbb,
                &doc_wire::CameraPoseArgs {
                    position: Some(&cam_pos),
                    target: Some(&cam_target),
                },
            );
            let board = doc_wire::CanvasBoard::create(
                &mut fbb,
                &doc_wire::CanvasBoardArgs {
                    id: Some(bid),
                    name: Some(bname),
                    view: doc_wire::SceneView::Board,
                    camera: Some(camera),
                    layers: Some(layers),
                    ..Default::default()
                },
            );
            let root = doc_wire::CanvasDocumentSnapshot::create(
                &mut fbb,
                &doc_wire::CanvasDocumentSnapshotArgs {
                    mode: doc_wire::RenderMode::Editor,
                    active_role: doc_wire::ActiveRole::Board,
                    active_board: Some(board),
                    ..Default::default()
                },
            );
            doc_wire::finish_canvas_document_snapshot_buffer(&mut fbb, root);
            fbb.finished_data().to_vec()
        };

        // 1. CanvasLayerT.pack() emits present 0-byte vectors (&[]) with has_chart=false.
        let empty_pack_bytes =
            build_raw_layer_dtcd(false, Some(&[]), Some(&[]), Some(&[]), Some(&[]));
        let decoded = decode_canvas_document(&empty_pack_bytes)
            .expect("0-byte CanvasLayerT.pack() snapshot vectors must decode as absent");
        assert!(!decoded.document.active_board.layers[0].has_chart);
        assert!(decoded.chart_blobs.is_empty());
        assert!(decoded.control_blobs.is_empty());
        assert!(decoded.media_blobs.is_empty());
        assert!(decoded.kit_blobs.is_empty());
        assert!(
            validate_dtcd_blobs(
                &decoded.chart_blobs,
                &decoded.control_blobs,
                &decoded.media_blobs,
                &decoded.kit_blobs,
            )
            .is_ok()
        );

        // 2. has_chart=true with 0-byte placeholder chart_snapshot preserves has_chart=true without invalid blob.
        let flagged_empty_bytes =
            build_raw_layer_dtcd(true, Some(&[]), Some(&[]), Some(&[]), Some(&[]));
        let flagged_decoded = decode_canvas_document(&flagged_empty_bytes)
            .expect("has_chart=true with 0-byte placeholder vector must preserve has_chart");
        assert!(flagged_decoded.document.active_board.layers[0].has_chart);
        assert!(flagged_decoded.chart_blobs.is_empty());

        // 3. encode_canvas_document with empty slices also decodes cleanly.
        let doc = sample_doc(None);
        let empty_encoded = encode_canvas_document(
            &doc,
            &[("layer-model", &[])],
            &[("layer-model", &[])],
            &[("layer-model", &[])],
            &[("layer-model", &[])],
        );
        let empty_roundtrip =
            decode_canvas_document(&empty_encoded).expect("empty blob slices decode as absent");
        assert!(!empty_roundtrip.document.active_board.layers[0].has_chart);
        assert!(empty_roundtrip.chart_blobs.is_empty());
        assert!(empty_roundtrip.control_blobs.is_empty());
        assert!(empty_roundtrip.media_blobs.is_empty());
        assert!(empty_roundtrip.kit_blobs.is_empty());

        // 4. Non-empty invalid / truncated blobs must still be rejected for every snapshot slot.
        for bad in [b"bad".as_slice(), b"DTCH", b"\x10\x00\x00\x00DTCH"] {
            let bytes = build_raw_layer_dtcd(false, Some(bad), Some(&[]), Some(&[]), Some(&[]));
            assert!(
                decode_canvas_document(&bytes).is_err(),
                "expected invalid chart_snapshot {bad:?} to be rejected"
            );
        }
        for bad in [b"bad".as_slice(), b"DTCT", b"\x10\x00\x00\x00DTCT"] {
            let bytes = build_raw_layer_dtcd(false, Some(&[]), Some(bad), Some(&[]), Some(&[]));
            assert!(
                decode_canvas_document(&bytes).is_err(),
                "expected invalid control_snapshot {bad:?} to be rejected"
            );
        }
        for bad in [b"bad".as_slice(), b"DTMD", b"\x10\x00\x00\x00DTMD"] {
            let bytes = build_raw_layer_dtcd(false, Some(&[]), Some(&[]), Some(bad), Some(&[]));
            assert!(
                decode_canvas_document(&bytes).is_err(),
                "expected invalid media_snapshot {bad:?} to be rejected"
            );
        }
        for bad in [b"bad".as_slice(), b"DTKT", b"\x10\x00\x00\x00DTKT"] {
            let bytes = build_raw_layer_dtcd(false, Some(&[]), Some(&[]), Some(&[]), Some(bad));
            assert!(
                decode_canvas_document(&bytes).is_err(),
                "expected invalid kit_snapshot {bad:?} to be rejected"
            );
        }
    }

    #[test]
    fn dtcd_roundtrips_panel_background_nine_patch() {
        let mut doc = sample_doc(None);
        doc.active_board.view = SceneView::Board;
        let base_layer = doc.active_board.layers[0].clone();

        let mut layer = base_layer.clone();
        layer.id = "chart-nine-patch".to_owned();
        layer.style.panel_background_fill_mode = digitaltwin_scene::BackgroundFillMode::Stretch;
        layer.style.panel_background_nine_patch = Some([12.0, 16.0, 14.0, 18.0]);
        layer.style.panel_background_gradient_css =
            Some("linear-gradient(90deg, #ff0000ff 0%, #00ff00ff 100%)".to_owned());
        doc.active_board.layers.push(layer);

        let mut plain_layer = base_layer;
        plain_layer.id = "chart-plain".to_owned();
        plain_layer.style.panel_background_nine_patch = None;
        doc.active_board.layers.push(plain_layer);

        let bytes = encode_canvas_document(&doc, &[], &[], &[], &[]);
        let decoded = decode_canvas_document(&bytes).expect("valid DTCD with nine patch");
        let np = decoded
            .document
            .active_board
            .layers
            .iter()
            .find(|l| l.id == "chart-nine-patch")
            .expect("nine patch layer");
        assert_eq!(
            np.style.panel_background_nine_patch,
            Some([12.0, 16.0, 14.0, 18.0])
        );
        assert_eq!(
            np.style.panel_background_gradient_css.as_deref(),
            Some("linear-gradient(90deg, #ff0000ff 0%, #00ff00ff 100%)")
        );
        let plain = decoded
            .document
            .active_board
            .layers
            .iter()
            .find(|l| l.id == "chart-plain")
            .expect("plain layer");
        assert_eq!(plain.style.panel_background_nine_patch, None);
    }

    #[test]
    fn decode_canvas_document_borrowed_aliases_input_buffer_without_copying() {
        use crate::{
            chart_generated as cw, control_generated as ctw, kit_generated as kw,
            media_generated as mw,
        };

        let mut doc = sample_doc(None);
        doc.active_board.view = SceneView::Board;
        let layer_id = doc.active_board.layers[0].id.clone();

        let chart_blob = {
            let mut fbb = flatbuffers::FlatBufferBuilder::new();
            let style = cw::ChartStyle::create(&mut fbb, &cw::ChartStyleArgs::default());
            let snap = cw::ChartSnapshot::create(
                &mut fbb,
                &cw::ChartSnapshotArgs {
                    layout: cw::ChartLayout::Columns,
                    style: Some(style),
                    ..Default::default()
                },
            );
            cw::finish_chart_snapshot_buffer(&mut fbb, snap);
            fbb.finished_data().to_vec()
        };
        let ctrl_blob = {
            let mut fbb = flatbuffers::FlatBufferBuilder::new();
            let snap = ctw::ControlSnapshot::create(&mut fbb, &ctw::ControlSnapshotArgs::default());
            ctw::finish_control_snapshot_buffer(&mut fbb, snap);
            fbb.finished_data().to_vec()
        };
        let media_blob = {
            let mut fbb = flatbuffers::FlatBufferBuilder::new();
            let snap = mw::MediaSnapshot::create(&mut fbb, &mw::MediaSnapshotArgs::default());
            mw::finish_media_snapshot_buffer(&mut fbb, snap);
            fbb.finished_data().to_vec()
        };
        let kit_blob = {
            let mut fbb = flatbuffers::FlatBufferBuilder::new();
            let snap = kw::KitSnapshot::create(&mut fbb, &kw::KitSnapshotArgs::default());
            kw::finish_kit_snapshot_buffer(&mut fbb, snap);
            fbb.finished_data().to_vec()
        };
        let bytes = encode_canvas_document(
            &doc,
            &[(layer_id.as_str(), chart_blob.as_slice())],
            &[(layer_id.as_str(), ctrl_blob.as_slice())],
            &[(layer_id.as_str(), media_blob.as_slice())],
            &[(layer_id.as_str(), kit_blob.as_slice())],
        );

        let borrowed = decode_canvas_document_borrowed(&bytes).expect("borrowed DTCD decode");
        let owned = decode_canvas_document(&bytes).expect("owned DTCD decode");
        assert_eq!(borrowed.document, owned.document);

        let buf_start = bytes.as_ptr() as usize;
        let buf_end = buf_start + bytes.len();
        let assert_in_slice = |slice: &[u8]| {
            let start = slice.as_ptr() as usize;
            let end = start + slice.len();
            assert!(
                start >= buf_start && end <= buf_end,
                "borrowed blob slice must alias caller buffer",
            );
        };
        assert_eq!(borrowed.chart_blobs.len(), 1);
        assert_eq!(borrowed.control_blobs.len(), 1);
        assert_eq!(borrowed.media_blobs.len(), 1);
        assert_eq!(borrowed.kit_blobs.len(), 1);
        for (_, b) in borrowed
            .chart_blobs
            .iter()
            .chain(&borrowed.control_blobs)
            .chain(&borrowed.media_blobs)
            .chain(&borrowed.kit_blobs)
        {
            assert_in_slice(b);
        }
        assert_eq!(borrowed.chart_blobs[0].1, chart_blob.as_slice());
        assert_eq!(borrowed.control_blobs[0].1, ctrl_blob.as_slice());
        assert_eq!(borrowed.media_blobs[0].1, media_blob.as_slice());
        assert_eq!(borrowed.kit_blobs[0].1, kit_blob.as_slice());
    }
}
