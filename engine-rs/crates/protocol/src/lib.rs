//! Binary FlatBuffers wire formats (`DTSC`, `DTCD`, `DTEV`, `DTDF`) for digital twin scenes, boards, events, and data feeds.

pub mod canvas_wire;
pub mod published_project;
pub mod realtime_wire;

use std::{error::Error, fmt};

use digitaltwin_scene::{CameraPose, Scene, SceneCuboid};
use flatbuffers::FlatBufferBuilder;

pub use canvas_wire::{
    CanvasEvent, DecodedBoardStack, DecodedCanvasDocument, DecodedCanvasDocumentRef,
    FxDiagnosticCode, LayerMove, PlottingDiagnosticKind, ProtocolError, TelemetryWarningCode,
    decode_board_stack, decode_canvas_document, decode_canvas_document_borrowed,
    decode_canvas_event, encode_canvas_document, encode_canvas_event,
    has_encoded_or_literal_traversal, is_safe_builtin_uri, is_safe_chart_texture_or_url,
    is_safe_dir_or_url, is_safe_http_authority, is_safe_kit_image_key, is_safe_media_stream_url,
    is_safe_raster_data_image_uri, is_safe_url, reencode_canvas_document, validate_dtcd_blob_refs,
    validate_dtcd_blobs, validate_dtch_blob, validate_dtct_blob, validate_dtkt_blob,
    validate_dtmd_blob, validate_twin_scene_doc,
};
pub use published_project::{
    PublishedAssetEntry, PublishedBoardEntry, PublishedProjectError, PublishedProjectPackage,
    PublishedTextureEntry, decode_published_project, encode_published_project,
};

// FlatBuffers-generated modules are outside the hand-written style contract.
#[rustfmt::skip]
#[allow(
    unused_imports, dead_code, unsafe_op_in_unsafe_fn, clippy::all,
    clippy::unwrap_used, clippy::undocumented_unsafe_blocks
)]
mod canvas_document_generated;
#[rustfmt::skip]
#[allow(
    unused_imports, dead_code, unsafe_op_in_unsafe_fn, clippy::all,
    clippy::unwrap_used, clippy::undocumented_unsafe_blocks
)]
mod canvas_event_generated;
#[rustfmt::skip]
#[allow(
    unused_imports, dead_code, unsafe_op_in_unsafe_fn, clippy::all,
    clippy::unwrap_used, clippy::undocumented_unsafe_blocks,
    clippy::missing_errors_doc, clippy::missing_panics_doc
)]
pub mod chart_generated;
#[rustfmt::skip]
#[allow(
    unused_imports, dead_code, unsafe_op_in_unsafe_fn, clippy::all,
    clippy::unwrap_used, clippy::undocumented_unsafe_blocks,
    clippy::missing_errors_doc, clippy::missing_panics_doc
)]
pub mod control_generated;
#[rustfmt::skip]
#[allow(
    unused_imports, dead_code, unsafe_op_in_unsafe_fn, clippy::all,
    clippy::unwrap_used, clippy::undocumented_unsafe_blocks,
    clippy::missing_errors_doc, clippy::missing_panics_doc
)]
pub mod data_feed_generated;
#[rustfmt::skip]
#[allow(
    unused_imports, dead_code, unsafe_op_in_unsafe_fn, clippy::all,
    clippy::unwrap_used, clippy::undocumented_unsafe_blocks,
    clippy::missing_errors_doc, clippy::missing_panics_doc
)]
pub mod kit_generated;
#[rustfmt::skip]
#[allow(
    unused_imports, dead_code, unsafe_op_in_unsafe_fn, clippy::all,
    clippy::unwrap_used, clippy::undocumented_unsafe_blocks,
    clippy::missing_errors_doc, clippy::missing_panics_doc
)]
pub mod media_generated;
#[rustfmt::skip]
#[allow(
    unused_imports, dead_code, unsafe_op_in_unsafe_fn, clippy::all,
    clippy::unwrap_used, clippy::undocumented_unsafe_blocks,
    clippy::missing_errors_doc, clippy::missing_panics_doc
)]
pub mod published_project_generated;
#[rustfmt::skip]
#[allow(
    unused_imports, dead_code, unsafe_op_in_unsafe_fn, clippy::all,
    clippy::unwrap_used, clippy::undocumented_unsafe_blocks
)]
mod scene_snapshot_generated;

use scene_snapshot_generated::digital_twin::protocol as wire;

/// An invalid scene snapshot or wire buffer.
#[derive(Debug)]
#[non_exhaustive]
pub enum SceneSnapshotError {
    /// The bytes lack the scene snapshot file identifier.
    WrongIdentifier,
    /// The FlatBuffers verifier rejected the buffer layout.
    InvalidBuffer(flatbuffers::InvalidFlatbuffer),
    /// The camera position and target are not finite and distinct.
    InvalidCamera,
    /// A cuboid has an invalid center, size or color.
    InvalidCuboid {
        /// Index in the snapshot's cuboid vector.
        index: usize,
    },
}

impl fmt::Display for SceneSnapshotError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::WrongIdentifier => f.write_str("expected a DTSC scene snapshot"),
            Self::InvalidBuffer(err) => write!(f, "invalid FlatBuffers scene snapshot: {err}"),
            Self::InvalidCamera => {
                f.write_str("camera position and target must be finite and distinct")
            }
            Self::InvalidCuboid { index } => write!(
                f,
                "cuboid {index} must have a finite center, positive finite dimensions and sRGB values between 0 and 1"
            ),
        }
    }
}

impl Error for SceneSnapshotError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::InvalidBuffer(err) => Some(err),
            _ => None,
        }
    }
}

/// Encodes a scene as a FlatBuffer with the `DTSC` identifier.
///
/// # Errors
///
/// Returns an error when the scene contains an invalid camera or cuboid.
pub fn encode_scene_snapshot(scene: &Scene) -> Result<Vec<u8>, SceneSnapshotError> {
    validate_scene(scene)?;

    let mut builder = FlatBufferBuilder::new();
    let camera = wire::CameraPose::create(
        &mut builder,
        &wire::CameraPoseArgs {
            position: Some(&to_wire_vec3(scene.camera.position)),
            target: Some(&to_wire_vec3(scene.camera.target)),
        },
    );

    let mut cuboids = Vec::with_capacity(scene.cuboids.len());
    for cuboid in &scene.cuboids {
        let [red, green, blue] = cuboid.color;
        cuboids.push(wire::SceneCuboid::create(
            &mut builder,
            &wire::SceneCuboidArgs {
                center: Some(&to_wire_vec3(cuboid.center)),
                size: Some(&to_wire_vec3(cuboid.size)),
                color: Some(&wire::Rgb::new(red, green, blue)),
            },
        ));
    }

    let cuboids = builder.create_vector(&cuboids);
    let root = wire::SceneSnapshot::create(
        &mut builder,
        &wire::SceneSnapshotArgs {
            camera: Some(camera),
            cuboids: Some(cuboids),
        },
    );
    wire::finish_scene_snapshot_buffer(&mut builder, root);

    Ok(builder.finished_data().to_vec())
}

/// Verifies and decodes a `DTSC` scene snapshot without a size prefix.
///
/// # Errors
///
/// Returns an error for an incorrect identifier, malformed FlatBuffer or
/// invalid scene values.
pub fn decode_scene_snapshot(bytes: &[u8]) -> Result<Scene, SceneSnapshotError> {
    const HEADER_LEN: usize = flatbuffers::SIZE_UOFFSET + flatbuffers::FILE_IDENTIFIER_LENGTH;

    if bytes.len() < HEADER_LEN || !wire::scene_snapshot_buffer_has_identifier(bytes) {
        return Err(SceneSnapshotError::WrongIdentifier);
    }

    let snapshot =
        wire::root_as_scene_snapshot(bytes).map_err(SceneSnapshotError::InvalidBuffer)?;
    let camera = snapshot.camera();
    let scene = Scene {
        camera: CameraPose {
            position: from_wire_vec3(camera.position()),
            target: from_wire_vec3(camera.target()),
        },
        cuboids: snapshot
            .cuboids()
            .iter()
            .map(|cuboid| {
                let color = cuboid.color();
                SceneCuboid {
                    center: from_wire_vec3(cuboid.center()),
                    size: from_wire_vec3(cuboid.size()),
                    color: [color.red(), color.green(), color.blue()],
                }
            })
            .collect(),
    };
    validate_scene(&scene)?;
    Ok(scene)
}

fn to_wire_vec3([x, y, z]: [f32; 3]) -> wire::Vec3 {
    wire::Vec3::new(x, y, z)
}

fn from_wire_vec3(vector: &wire::Vec3) -> [f32; 3] {
    [vector.x(), vector.y(), vector.z()]
}

fn validate_scene(scene: &Scene) -> Result<(), SceneSnapshotError> {
    let camera = &scene.camera;
    if !camera
        .position
        .into_iter()
        .chain(camera.target)
        .all(f32::is_finite)
        || camera.position == camera.target
    {
        return Err(SceneSnapshotError::InvalidCamera);
    }

    for (index, cuboid) in scene.cuboids.iter().enumerate() {
        if !cuboid.center.into_iter().all(f32::is_finite)
            || !cuboid
                .size
                .into_iter()
                .all(|size| size.is_finite() && size > 0.0)
            || !cuboid
                .color
                .into_iter()
                .all(|color| (0.0..=1.0).contains(&color))
        {
            return Err(SceneSnapshotError::InvalidCuboid { index });
        }
    }
    Ok(())
}
