//! 3D Tiles (`tileset.json`, `.b3dm`/`.pnts`/`.i3dm`/`.cmpt`), ECEF->ENU & Z-up->Y-up conversion,
//! SSE LOD traversal, lighting overrides, `TwinTilesColorRule`, and `Tiles3dRuntimeStats` (`F10.3`, `U7.4`, `E7`).

use std::{collections::VecDeque, f32::consts::FRAC_PI_2, path::Path};

use bevy::{
    asset::{AssetEvent, AssetId, LoadState, RenderAssetUsages},
    camera::{primitives::MeshAabb, visibility::RenderLayers},
    ecs::message::MessageCursor,
    gltf::Gltf,
    light::NotShadowCaster,
    math::DMat4,
    mesh::{Indices, MeshAccessError, PrimitiveTopology},
    platform::collections::HashMap,
    prelude::*,
    world_serialization::{WorldAssetRoot, WorldInstanceReady},
};
use digitaltwin_scene::{TwinNodePayload, TwinTilesColorRule};

use crate::{
    asset_hub::{BinaryAssetHub, load_gltf_with_gpu_textures, normalize_obj3_bytes},
    gis::{
        json_mini::{JsonValue, parse_json},
        monomer::{Tiles3dChildMeshMarker, spawn_monomer_zones_for_tiles3d},
    },
    models::GpuOnlyMeshTelemetry,
    postfx::{
        parse_hex_color,
        quality::{enu_offset_vec3, resolve_world_origin_llh},
    },
    registry::{NodeVisualRegistry, NodeWorldBounds},
    scene3d::{NodeSpawnContext, NodeSpawnOutcome, TwinSceneEntity},
};

/// Maximum points decoded into a single `.pnts` mesh (`200k * 4 = 800k < 1M` vertices `U8.2`).
pub const MAX_PNTS_POINTS: usize = 200_000;
/// Maximum recursion depth for nested `.cmpt` composite tiles.
pub const MAX_CMPT_DEPTH: u8 = 8;
/// **E7**: Draw-call warning threshold for active 3D Tiles draw calls.
pub const TILES3D_DRAW_CALL_WARN_THRESHOLD: u32 = 1_000;

/// 3D Tiles `boundingVolume` union (`box`, `sphere`, or `region`).
#[derive(Debug, Clone, PartialEq)]
pub enum TileBoundingVolume {
    /// Oriented bounding box: `[cx, cy, cz, xx, xy, xz, yx, yy, yz, zx, zy, zz]`.
    Box([f64; 12]),
    /// Bounding sphere: `[cx, cy, cz, radius]`.
    Sphere([f64; 4]),
    /// Geographic region: `[west_rad, south_rad, east_rad, north_rad, min_height, max_height]`.
    Region([f64; 6]),
}

/// 3D Tiles refinement policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TileRefine {
    /// Additive refinement (`ADD`).
    Add,
    /// Replacement refinement (`REPLACE`).
    #[default]
    Replace,
}

/// Parsed node inside a `tileset.json` hierarchy.
#[derive(Debug, Clone, PartialEq)]
pub struct TileNode {
    /// Optional bounding volume.
    pub bounding_volume: Option<TileBoundingVolume>,
    /// Geometric error in meters.
    pub geometric_error: f64,
    /// Optional local refinement override.
    pub refine: Option<TileRefine>,
    /// Column-major 4x4 transform matrix (defaults to identity).
    pub transform: [f64; 16],
    /// Content URIs (`content.uri`/`content.url` and 3D Tiles 1.1 `contents[].uri`).
    pub content_uris: Vec<String>,
    /// Child tile nodes.
    pub children: Vec<TileNode>,
}

impl TileNode {
    /// Returns the maximum hierarchy depth rooted at this node (`1` for a leaf).
    #[must_use]
    pub fn max_depth(&self) -> u32 {
        let mut child_max = 0_u32;
        for child in &self.children {
            child_max = child_max.max(child.max_depth());
        }
        1 + child_max
    }

    /// Flattens tile nodes carrying content URIs along with accumulated transforms and depth.
    #[must_use]
    pub fn collect_content_entries(&self) -> Vec<FlattenedTileContent> {
        let mut out = Vec::new();
        self.collect_content_recursive(
            DMat4::IDENTITY,
            self.refine.unwrap_or(TileRefine::Replace),
            0,
            &mut out,
        );
        out
    }

    fn has_content_in_subtree(&self) -> bool {
        !self.content_uris.is_empty() || self.children.iter().any(Self::has_content_in_subtree)
    }

    fn collect_content_recursive(
        &self,
        parent_mat: DMat4,
        inherited_refine: TileRefine,
        depth: u32,
        out: &mut Vec<FlattenedTileContent>,
    ) {
        let local = DMat4::from_cols_array(&self.transform);
        let world_mat = parent_mat * local;
        let refine = self.refine.unwrap_or(inherited_refine);
        let is_leaf = !self.children.iter().any(Self::has_content_in_subtree);
        for uri in &self.content_uris {
            out.push(FlattenedTileContent {
                uri: uri.clone(),
                geometric_error: self.geometric_error,
                refine,
                depth,
                bounding_volume: self.bounding_volume.clone(),
                transform: world_mat.to_cols_array(),
                is_leaf,
            });
        }
        for child in &self.children {
            child.collect_content_recursive(world_mat, refine, depth + 1, out);
        }
    }
}

/// Flattened tile content descriptor extracted from a [`TilesetJson`].
#[derive(Debug, Clone, PartialEq)]
pub struct FlattenedTileContent {
    /// Tile content URI (relative or absolute).
    pub uri: String,
    /// Geometric error in meters.
    pub geometric_error: f64,
    /// Effective refinement strategy.
    pub refine: TileRefine,
    /// Depth inside the tileset tree (`0` = root).
    pub depth: u32,
    /// Optional tile bounding volume.
    pub bounding_volume: Option<TileBoundingVolume>,
    /// Accumulated column-major 4x4 transform.
    pub transform: [f64; 16],
    /// True when no descendant subtree contains tile content.
    pub is_leaf: bool,
}

/// Parsed 3D Tiles `tileset.json` root document.
#[derive(Debug, Clone, PartialEq)]
pub struct TilesetJson {
    /// `asset.version` (e.g. `"1.0"` or `"1.1"`).
    pub asset_version: String,
    /// `asset.gltfUpAxis` (`"Y"` default, or `"Z"` / `"X"`).
    pub gltf_up_axis: String,
    /// Root tileset geometric error in meters.
    pub geometric_error: f64,
    /// Root tile hierarchy node.
    pub root: TileNode,
}

impl TilesetJson {
    /// Returns the maximum hierarchy depth of `root`.
    #[must_use]
    pub fn max_hierarchy_depth(&self) -> u32 {
        self.root.max_depth()
    }
}

const IDENTITY_MAT4_F64: [f64; 16] = [
    1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
];

fn parse_bounding_volume(val: &JsonValue) -> Option<TileBoundingVolume> {
    if let Some(arr) = val.get("box").and_then(JsonValue::as_array)
        && arr.len() >= 12
    {
        let mut out = [0.0_f64; 12];
        for (i, dst) in out.iter_mut().enumerate() {
            *dst = arr[i].as_f64()?;
        }
        return Some(TileBoundingVolume::Box(out));
    }
    if let Some(arr) = val.get("sphere").and_then(JsonValue::as_array)
        && arr.len() >= 4
    {
        return Some(TileBoundingVolume::Sphere([
            arr[0].as_f64()?,
            arr[1].as_f64()?,
            arr[2].as_f64()?,
            arr[3].as_f64()?,
        ]));
    }
    if let Some(arr) = val.get("region").and_then(JsonValue::as_array)
        && arr.len() >= 6
    {
        return Some(TileBoundingVolume::Region([
            arr[0].as_f64()?,
            arr[1].as_f64()?,
            arr[2].as_f64()?,
            arr[3].as_f64()?,
            arr[4].as_f64()?,
            arr[5].as_f64()?,
        ]));
    }
    None
}

fn parse_tile_node(val: &JsonValue, depth: usize) -> Result<TileNode, String> {
    if depth > 48 {
        return Err("tileset.json child hierarchy exceeds max depth 48".to_owned());
    }
    let bounding_volume = val.get("boundingVolume").and_then(parse_bounding_volume);
    let geometric_error = val
        .get("geometricError")
        .and_then(JsonValue::as_f64)
        .unwrap_or(0.0);
    let refine = match val.get("refine").and_then(JsonValue::as_str) {
        Some(s) if s.eq_ignore_ascii_case("ADD") => Some(TileRefine::Add),
        Some(s) if s.eq_ignore_ascii_case("REPLACE") => Some(TileRefine::Replace),
        _ => None,
    };
    let mut transform = IDENTITY_MAT4_F64;
    if let Some(arr) = val.get("transform").and_then(JsonValue::as_array)
        && arr.len() >= 16
    {
        for (i, dst) in transform.iter_mut().enumerate() {
            if let Some(v) = arr[i].as_f64() {
                *dst = v;
            }
        }
    }

    let mut content_uris = Vec::new();
    if let Some(content) = val.get("content")
        && let Some(uri) = content
            .get("uri")
            .or_else(|| content.get("url"))
            .and_then(JsonValue::as_str)
    {
        let trimmed = uri.trim();
        if !trimmed.is_empty() {
            content_uris.push(trimmed.to_owned());
        }
    }
    if let Some(contents) = val.get("contents").and_then(JsonValue::as_array) {
        for item in contents {
            if let Some(uri) = item
                .get("uri")
                .or_else(|| item.get("url"))
                .and_then(JsonValue::as_str)
            {
                let trimmed = uri.trim();
                if !trimmed.is_empty() {
                    content_uris.push(trimmed.to_owned());
                }
            }
        }
    }

    let mut children = Vec::new();
    if let Some(child_arr) = val.get("children").and_then(JsonValue::as_array) {
        for child_val in child_arr {
            children.push(parse_tile_node(child_val, depth + 1)?);
        }
    }

    Ok(TileNode {
        bounding_volume,
        geometric_error,
        refine,
        transform,
        content_uris,
        children,
    })
}

/// Parses a `tileset.json` byte slice using pure-Rust [`parse_json`] (zero `serde_json`).
///
/// # Errors
/// Returns a descriptive error string if the JSON is malformed or missing `root`.
pub fn parse_tileset_json(bytes: &[u8]) -> Result<TilesetJson, String> {
    let json = parse_json(bytes)?;
    let asset = json.get("asset");
    let asset_version = asset
        .and_then(|a| a.get("version"))
        .and_then(JsonValue::as_str)
        .unwrap_or("1.0")
        .to_owned();
    let gltf_up_axis = asset
        .and_then(|a| a.get("gltfUpAxis"))
        .and_then(JsonValue::as_str)
        .unwrap_or("Y")
        .to_ascii_uppercase();
    let geometric_error = json
        .get("geometricError")
        .and_then(JsonValue::as_f64)
        .unwrap_or(0.0);
    let root_val = json
        .get("root")
        .ok_or_else(|| "tileset.json missing 'root' object".to_owned())?;
    let root = parse_tile_node(root_val, 0)?;
    Ok(TilesetJson {
        asset_version,
        gltf_up_axis,
        geometric_error,
        root,
    })
}

/// Resolves a relative child tile URI against its parent `tileset_url`.
#[must_use]
pub fn resolve_relative_uri(base_url: &str, child_uri: &str) -> String {
    let child = child_uri.trim();
    if child.is_empty()
        || child.starts_with('/')
        || child.starts_with("http://")
        || child.starts_with("https://")
        || child.starts_with("mem://")
        || child.starts_with("data:")
    {
        return child.to_owned();
    }
    let clean_base = base_url.split(['?', '#']).next().unwrap_or(base_url).trim();
    let dir = match clean_base.rsplit_once('/') {
        Some((prefix, _)) => prefix,
        None => "",
    };
    let clean_child = child.trim_start_matches("./");
    if dir.is_empty() {
        clean_child.to_owned()
    } else {
        format!("{dir}/{clean_child}")
    }
}

/// Converts a WGS84 ECEF `[x, y, z]` coordinate into Bevy ENU (`East=+X, Up=+Y, North=-Z`)
/// relative to `origin_llh = [lon_deg, lat_deg, alt_m]`.
#[must_use]
pub fn ecef_to_enu_vec3(ecef: [f64; 3], origin_llh: [f64; 3]) -> Vec3 {
    if !ecef.iter().all(|v| v.is_finite()) || !origin_llh.iter().all(|v| v.is_finite()) {
        return Vec3::ZERO;
    }
    const WGS84_A: f64 = 6_378_137.0;
    const WGS84_E2: f64 = 6.694_379_990_141_316e-3;
    let lat_rad = origin_llh[1].clamp(-90.0, 90.0).to_radians();
    let lon_rad = origin_llh[0].to_radians();
    let (sin_lat, cos_lat) = lat_rad.sin_cos();
    let (sin_lon, cos_lon) = lon_rad.sin_cos();
    let n = WGS84_A / (1.0 - WGS84_E2 * sin_lat * sin_lat).sqrt();
    let ox = (n + origin_llh[2]) * cos_lat * cos_lon;
    let oy = (n + origin_llh[2]) * cos_lat * sin_lon;
    let oz = (n * (1.0 - WGS84_E2) + origin_llh[2]) * sin_lat;

    let dx = ecef[0] - ox;
    let dy = ecef[1] - oy;
    let dz = ecef[2] - oz;

    let east = -sin_lon * dx + cos_lon * dy;
    let north = -sin_lat * cos_lon * dx - sin_lat * sin_lon * dy + cos_lat * dz;
    let up = cos_lat * cos_lon * dx + cos_lat * sin_lon * dy + sin_lat * dz;
    Vec3::new(east as f32, up as f32, (-north) as f32)
}

/// Converts a 3D Tiles column-major 4x4 transform into a Bevy ENU [`Transform`],
/// converting ECEF coordinates (`|t| > 100 km`) and Z-up glTF axes (`-PI/2` around X) cleanly.
#[must_use]
pub fn tile_transform_to_enu(
    matrix: &[f64; 16],
    origin_llh: [f64; 3],
    offset_enu: Vec3,
    gltf_up_axis: &str,
) -> Transform {
    let mat = DMat4::from_cols_array(matrix);
    let (scale_d, rot_d, trans_d) = mat.to_scale_rotation_translation();
    let is_ecef = trans_d.length() > 100_000.0;
    let base_pos = if is_ecef {
        ecef_to_enu_vec3([trans_d.x, trans_d.y, trans_d.z], origin_llh)
    } else {
        Vec3::new(trans_d.x as f32, trans_d.y as f32, trans_d.z as f32)
    };

    let mut rot = Quat::from_xyzw(
        rot_d.x as f32,
        rot_d.y as f32,
        rot_d.z as f32,
        rot_d.w as f32,
    );
    if gltf_up_axis.eq_ignore_ascii_case("Z") {
        rot *= Quat::from_rotation_x(-FRAC_PI_2);
    }
    let scale = Vec3::new(
        if scale_d.x.is_finite() && scale_d.x.abs() > 1e-4 {
            scale_d.x as f32
        } else {
            1.0
        },
        if scale_d.y.is_finite() && scale_d.y.abs() > 1e-4 {
            scale_d.y as f32
        } else {
            1.0
        },
        if scale_d.z.is_finite() && scale_d.z.abs() > 1e-4 {
            scale_d.z as f32
        } else {
            1.0
        },
    );
    Transform::from_translation(base_pos + offset_enu)
        .with_rotation(rot)
        .with_scale(scale)
}

/// Extracts a local `(center, half_extents)` AABB from a [`TileBoundingVolume`].
#[must_use]
pub fn bounding_volume_local_aabb(bv: &TileBoundingVolume, origin_llh: [f64; 3]) -> (Vec3, Vec3) {
    match bv {
        TileBoundingVolume::Box(b) => {
            let raw_c = [b[0], b[1], b[2]];
            let mag = (raw_c[0] * raw_c[0] + raw_c[1] * raw_c[1] + raw_c[2] * raw_c[2]).sqrt();
            let center = if mag > 100_000.0 {
                ecef_to_enu_vec3(raw_c, origin_llh)
            } else {
                Vec3::new(raw_c[0] as f32, raw_c[1] as f32, raw_c[2] as f32)
            };
            let hx = (b[3].abs() + b[6].abs() + b[9].abs()) as f32;
            let hy = (b[4].abs() + b[7].abs() + b[10].abs()) as f32;
            let hz = (b[5].abs() + b[8].abs() + b[11].abs()) as f32;
            (center, Vec3::new(hx.max(0.2), hy.max(0.2), hz.max(0.2)))
        }
        TileBoundingVolume::Sphere(s) => {
            let raw_c = [s[0], s[1], s[2]];
            let mag = (raw_c[0] * raw_c[0] + raw_c[1] * raw_c[1] + raw_c[2] * raw_c[2]).sqrt();
            let center = if mag > 100_000.0 {
                ecef_to_enu_vec3(raw_c, origin_llh)
            } else {
                Vec3::new(raw_c[0] as f32, raw_c[1] as f32, raw_c[2] as f32)
            };
            let r = (s[3].abs() as f32).max(0.2);
            (center, Vec3::splat(r))
        }
        TileBoundingVolume::Region(r) => {
            let w_deg = r[0].to_degrees();
            let s_deg = r[1].to_degrees();
            let e_deg = r[2].to_degrees();
            let n_deg = r[3].to_degrees();
            let sw = enu_offset_vec3(
                w_deg,
                s_deg,
                r[4],
                origin_llh[0],
                origin_llh[1],
                origin_llh[2],
            );
            let ne = enu_offset_vec3(
                e_deg,
                n_deg,
                r[5],
                origin_llh[0],
                origin_llh[1],
                origin_llh[2],
            );
            let center = (sw + ne) * 0.5;
            let half = ((ne - sw).abs() * 0.5).max(Vec3::splat(0.5));
            (center, half)
        }
    }
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Result<u32, String> {
    let slice = bytes
        .get(offset..offset + 4)
        .ok_or_else(|| format!("unexpected EOF reading u32 at offset {offset}"))?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_f32_le(bytes: &[u8], offset: usize) -> Result<f32, String> {
    let slice = bytes
        .get(offset..offset + 4)
        .ok_or_else(|| format!("unexpected EOF reading f32 at offset {offset}"))?;
    Ok(f32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_u16_le(bytes: &[u8], offset: usize) -> Result<u16, String> {
    let slice = bytes
        .get(offset..offset + 2)
        .ok_or_else(|| format!("unexpected EOF reading u16 at offset {offset}"))?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

fn extract_rtc_center(ft: &JsonValue) -> Option<[f64; 3]> {
    let arr = ft.get("RTC_CENTER")?.as_array()?;
    if arr.len() < 3 {
        return None;
    }
    Some([arr[0].as_f64()?, arr[1].as_f64()?, arr[2].as_f64()?])
}

/// Decoded `.b3dm` (Batched 3D Model) tile payload.
#[derive(Debug, Clone)]
pub struct B3dmPayload {
    /// Optional `RTC_CENTER` relative-to-center coordinate.
    pub rtc_center: Option<[f64; 3]>,
    /// Parsed `featureTableJSON`.
    pub feature_table: Option<JsonValue>,
    /// Parsed `batchTableJSON`.
    pub batch_table: Option<JsonValue>,
    /// Normalized `.glb` binary payload (`obj3\x02` already rewritten to `glTF\x02`).
    pub glb_bytes: Vec<u8>,
}

struct ParsedB3dmHeader {
    rtc_center: Option<[f64; 3]>,
    feature_table: Option<JsonValue>,
    batch_table: Option<JsonValue>,
    glb_start: usize,
    byte_len: usize,
}

fn parse_b3dm_header(bytes: &[u8]) -> Result<ParsedB3dmHeader, String> {
    if bytes.len() < 28 {
        return Err("b3dm payload shorter than 28-byte header".to_owned());
    }
    if &bytes[0..4] != b"b3dm" {
        return Err("invalid b3dm magic bytes".to_owned());
    }
    let version = read_u32_le(bytes, 4)?;
    if version != 1 {
        return Err(format!("unsupported b3dm version {version}"));
    }
    let byte_len = read_u32_le(bytes, 8)? as usize;
    if byte_len < 28 || byte_len > bytes.len() {
        return Err(format!(
            "invalid b3dm byteLength {byte_len} (payload len {})",
            bytes.len()
        ));
    }
    let ft_json_len = read_u32_le(bytes, 12)? as usize;
    let ft_bin_len = read_u32_le(bytes, 16)? as usize;
    let bt_json_len = read_u32_le(bytes, 20)? as usize;
    let bt_bin_len = read_u32_le(bytes, 24)? as usize;

    let ft_json_end = 28usize
        .checked_add(ft_json_len)
        .ok_or_else(|| "b3dm featureTableJSON length overflow".to_owned())?;
    let ft_bin_end = ft_json_end
        .checked_add(ft_bin_len)
        .ok_or_else(|| "b3dm featureTableBinary length overflow".to_owned())?;
    let bt_json_end = ft_bin_end
        .checked_add(bt_json_len)
        .ok_or_else(|| "b3dm batchTableJSON length overflow".to_owned())?;
    let glb_start = bt_json_end
        .checked_add(bt_bin_len)
        .ok_or_else(|| "b3dm batchTableBinary length overflow".to_owned())?;
    if glb_start > byte_len {
        return Err("b3dm header tables exceed byteLength".to_owned());
    }
    if byte_len - glb_start < 12 {
        return Err("b3dm embedded glTF payload is empty or truncated".to_owned());
    }

    let feature_table = if ft_json_len > 0 {
        let slice = bytes[28..ft_json_end].trim_ascii();
        if slice.is_empty() {
            None
        } else {
            Some(parse_json(slice)?)
        }
    } else {
        None
    };
    let batch_table = if bt_json_len > 0 {
        let slice = bytes[ft_bin_end..bt_json_end].trim_ascii();
        if slice.is_empty() {
            None
        } else {
            Some(parse_json(slice)?)
        }
    } else {
        None
    };
    let rtc_center = feature_table.as_ref().and_then(extract_rtc_center);

    Ok(ParsedB3dmHeader {
        rtc_center,
        feature_table,
        batch_table,
        glb_start,
        byte_len,
    })
}

/// Extracts an embedded `.glb` payload in-place by shifting `[start..end]` to offset 0 and
/// rewriting `obj3\x02` headers without allocating a second buffer.
fn extract_embedded_glb_in_place(mut bytes: Vec<u8>, start: usize, end: usize) -> Vec<u8> {
    let glb_len = end - start;
    if start > 0 {
        bytes.copy_within(start..end, 0);
    }
    bytes.truncate(glb_len);
    // Avoid retaining multi-MB dead slack when a pathological tile has a massive feature/batch
    // table and tiny embedded GLB, while keeping zero reallocations for normal tiles.
    if bytes.capacity() > glb_len.saturating_mul(2)
        && bytes.capacity().saturating_sub(glb_len) > 64 * 1024
    {
        bytes.shrink_to_fit();
    }
    normalize_obj3_bytes(bytes)
}

/// Parses an owned `.b3dm` buffer without cloning its embedded `.glb` payload.
///
/// # Errors
/// Returns an error if the header, section lengths, or embedded `.glb` slice are invalid.
pub fn parse_b3dm_owned(bytes: Vec<u8>) -> Result<B3dmPayload, String> {
    let hdr = parse_b3dm_header(&bytes)?;
    let glb_bytes = extract_embedded_glb_in_place(bytes, hdr.glb_start, hdr.byte_len);
    Ok(B3dmPayload {
        rtc_center: hdr.rtc_center,
        feature_table: hdr.feature_table,
        batch_table: hdr.batch_table,
        glb_bytes,
    })
}

/// Parses a 3D Tiles `.b3dm` payload without `unsafe` code.
///
/// # Errors
/// Returns an error if the header, section lengths, or embedded `.glb` slice are invalid.
pub fn parse_b3dm(bytes: &[u8]) -> Result<B3dmPayload, String> {
    let hdr = parse_b3dm_header(bytes)?;
    let glb_bytes = normalize_obj3_bytes(bytes[hdr.glb_start..hdr.byte_len].to_vec());
    Ok(B3dmPayload {
        rtc_center: hdr.rtc_center,
        feature_table: hdr.feature_table,
        batch_table: hdr.batch_table,
        glb_bytes,
    })
}

/// Decoded `.pnts` (Point Cloud) tile payload.
#[derive(Debug, Clone)]
pub struct PntsPayload {
    /// Total point count declared in `POINTS_LENGTH`.
    pub points_length: usize,
    /// Optional `RTC_CENTER`.
    pub rtc_center: Option<[f64; 3]>,
    /// Decoded point positions (already decimated if > [`MAX_PNTS_POINTS`]).
    pub positions: Vec<[f32; 3]>,
    /// Decoded RGBA vertex colors (`0.0..=1.0`).
    pub colors: Vec<[f32; 4]>,
}

/// Parses a 3D Tiles `.pnts` point cloud payload cleanly without `unsafe`.
///
/// # Errors
/// Returns an error if the header, feature table, or point buffers are invalid.
pub fn parse_pnts(bytes: &[u8]) -> Result<PntsPayload, String> {
    if bytes.len() < 28 {
        return Err("pnts payload shorter than 28-byte header".to_owned());
    }
    if &bytes[0..4] != b"pnts" {
        return Err("invalid pnts magic bytes".to_owned());
    }
    let version = read_u32_le(bytes, 4)?;
    if version != 1 {
        return Err(format!("unsupported pnts version {version}"));
    }
    let byte_len = read_u32_le(bytes, 8)? as usize;
    if byte_len < 28 || byte_len > bytes.len() {
        return Err("invalid pnts byteLength".to_owned());
    }
    let ft_json_len = read_u32_le(bytes, 12)? as usize;
    let ft_bin_len = read_u32_le(bytes, 16)? as usize;
    let ft_json_end = 28usize
        .checked_add(ft_json_len)
        .ok_or_else(|| "pnts featureTableJSON overflow".to_owned())?;
    let ft_bin_end = ft_json_end
        .checked_add(ft_bin_len)
        .ok_or_else(|| "pnts featureTableBinary overflow".to_owned())?;
    if ft_bin_end > byte_len {
        return Err("pnts feature table exceeds byteLength".to_owned());
    }

    let ft = parse_json(bytes[28..ft_json_end].trim_ascii())?;
    let ft_bin = &bytes[ft_json_end..ft_bin_end];
    let points_length = ft
        .get("POINTS_LENGTH")
        .and_then(JsonValue::as_usize)
        .ok_or_else(|| "pnts missing POINTS_LENGTH".to_owned())?;
    let rtc_center = extract_rtc_center(&ft);

    let pos_off = ft
        .get("POSITION")
        .and_then(|v| v.get("byteOffset"))
        .and_then(JsonValue::as_usize);
    let qpos_off = ft
        .get("POSITION_QUANTIZED")
        .and_then(|v| v.get("byteOffset"))
        .and_then(JsonValue::as_usize);
    let q_offset = ft
        .get("QUANTIZED_VOLUME_OFFSET")
        .and_then(JsonValue::as_array)
        .and_then(|a| {
            (a.len() >= 3).then_some([
                a[0].as_f64()? as f32,
                a[1].as_f64()? as f32,
                a[2].as_f64()? as f32,
            ])
        })
        .unwrap_or([0.0, 0.0, 0.0]);
    let q_scale = ft
        .get("QUANTIZED_VOLUME_SCALE")
        .and_then(JsonValue::as_array)
        .and_then(|a| {
            (a.len() >= 3).then_some([
                a[0].as_f64()? as f32,
                a[1].as_f64()? as f32,
                a[2].as_f64()? as f32,
            ])
        })
        .unwrap_or([1.0, 1.0, 1.0]);

    let rgb_off = ft
        .get("RGB")
        .and_then(|v| v.get("byteOffset"))
        .and_then(JsonValue::as_usize);
    let rgba_off = ft
        .get("RGBA")
        .and_then(|v| v.get("byteOffset"))
        .and_then(JsonValue::as_usize);
    let const_rgba = ft
        .get("CONSTANT_RGBA")
        .and_then(JsonValue::as_array)
        .and_then(|a| {
            (a.len() >= 4).then_some([
                (a[0].as_f64()? as f32) / 255.0,
                (a[1].as_f64()? as f32) / 255.0,
                (a[2].as_f64()? as f32) / 255.0,
                (a[3].as_f64()? as f32) / 255.0,
            ])
        })
        .unwrap_or([0.85, 0.90, 0.96, 1.0]);

    let stride = (points_length / MAX_PNTS_POINTS.max(1)).max(1);
    let out_cap = points_length.div_ceil(stride).min(MAX_PNTS_POINTS);
    let mut positions = Vec::with_capacity(out_cap);
    let mut colors = Vec::with_capacity(out_cap);

    for idx in (0..points_length).step_by(stride) {
        if positions.len() >= MAX_PNTS_POINTS {
            break;
        }
        let p = if let Some(off) = pos_off {
            let base = off + idx * 12;
            [
                read_f32_le(ft_bin, base)?,
                read_f32_le(ft_bin, base + 4)?,
                read_f32_le(ft_bin, base + 8)?,
            ]
        } else if let Some(off) = qpos_off {
            let base = off + idx * 6;
            let qx = f32::from(read_u16_le(ft_bin, base)?) / 65_535.0;
            let qy = f32::from(read_u16_le(ft_bin, base + 2)?) / 65_535.0;
            let qz = f32::from(read_u16_le(ft_bin, base + 4)?) / 65_535.0;
            [
                q_offset[0] + qx * q_scale[0],
                q_offset[1] + qy * q_scale[1],
                q_offset[2] + qz * q_scale[2],
            ]
        } else {
            return Err("pnts missing POSITION and POSITION_QUANTIZED".to_owned());
        };
        if !p.iter().all(|v| v.is_finite()) {
            continue;
        }
        positions.push(p);

        let col = if let Some(off) = rgba_off {
            let base = off + idx * 4;
            if base + 3 < ft_bin.len() {
                [
                    f32::from(ft_bin[base]) / 255.0,
                    f32::from(ft_bin[base + 1]) / 255.0,
                    f32::from(ft_bin[base + 2]) / 255.0,
                    f32::from(ft_bin[base + 3]) / 255.0,
                ]
            } else {
                const_rgba
            }
        } else if let Some(off) = rgb_off {
            let base = off + idx * 3;
            if base + 2 < ft_bin.len() {
                [
                    f32::from(ft_bin[base]) / 255.0,
                    f32::from(ft_bin[base + 1]) / 255.0,
                    f32::from(ft_bin[base + 2]) / 255.0,
                    1.0,
                ]
            } else {
                const_rgba
            }
        } else {
            const_rgba
        };
        colors.push(col);
    }

    Ok(PntsPayload {
        points_length,
        rtc_center,
        positions,
        colors,
    })
}

/// Builds a micro-quad `TriangleList` [`Mesh`] from a decoded [`PntsPayload`] (`<= 200k` points).
#[must_use]
pub fn build_pnts_mesh(pnts: &PntsPayload, point_size: f32) -> Mesh {
    let half = if point_size.is_finite() {
        (point_size * 0.5).clamp(0.01, 2.0)
    } else {
        0.06
    };
    let count = pnts.positions.len().min(MAX_PNTS_POINTS);
    let mut positions = Vec::with_capacity(count * 4);
    let mut normals = Vec::with_capacity(count * 4);
    let mut colors = Vec::with_capacity(count * 4);
    let mut indices = Vec::with_capacity(count * 6);

    for (i, pos) in pnts.positions.iter().take(count).enumerate() {
        let col = pnts.colors.get(i).copied().unwrap_or([0.9, 0.9, 0.9, 1.0]);
        let base = (i * 4) as u32;
        positions.push([pos[0] - half, pos[1] - half, pos[2]]);
        positions.push([pos[0] + half, pos[1] - half, pos[2]]);
        positions.push([pos[0] + half, pos[1] + half, pos[2]]);
        positions.push([pos[0] - half, pos[1] + half, pos[2]]);
        normals.extend_from_slice(&[[0.0, 1.0, 0.0]; 4]);
        colors.extend_from_slice(&[col; 4]);
        indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::RENDER_WORLD,
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, colors);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

/// glTF source embedded or referenced by an `.i3dm` tile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum I3dmGltfSource {
    /// External URI (`gltfFormat == 0`).
    Uri(String),
    /// Embedded `.glb` payload (`gltfFormat == 1`).
    EmbeddedGlb(Vec<u8>),
}

/// Decoded `.i3dm` (Instanced 3D Model) tile payload.
#[derive(Debug, Clone)]
pub struct I3dmPayload {
    /// Header `gltfFormat` (`0` = URI, `1` = embedded GLB).
    pub gltf_format: u32,
    /// Declared `INSTANCES_LENGTH`.
    pub instances_length: usize,
    /// Optional `RTC_CENTER`.
    pub rtc_center: Option<[f64; 3]>,
    /// Decoded per-instance transforms.
    pub instance_transforms: Vec<Transform>,
    /// Target glTF URI or embedded `.glb` bytes.
    pub gltf_source: I3dmGltfSource,
}

struct ParsedI3dmHeader {
    gltf_format: u32,
    instances_length: usize,
    rtc_center: Option<[f64; 3]>,
    instance_transforms: Vec<Transform>,
    gltf_start: usize,
    byte_len: usize,
}

fn parse_i3dm_header(bytes: &[u8]) -> Result<ParsedI3dmHeader, String> {
    if bytes.len() < 32 {
        return Err("i3dm payload shorter than 32-byte header".to_owned());
    }
    if &bytes[0..4] != b"i3dm" {
        return Err("invalid i3dm magic bytes".to_owned());
    }
    let version = read_u32_le(bytes, 4)?;
    if version != 1 {
        return Err(format!("unsupported i3dm version {version}"));
    }
    let byte_len = read_u32_le(bytes, 8)? as usize;
    if byte_len < 32 || byte_len > bytes.len() {
        return Err("invalid i3dm byteLength".to_owned());
    }
    let ft_json_len = read_u32_le(bytes, 12)? as usize;
    let ft_bin_len = read_u32_le(bytes, 16)? as usize;
    let bt_json_len = read_u32_le(bytes, 20)? as usize;
    let bt_bin_len = read_u32_le(bytes, 24)? as usize;
    let gltf_format = read_u32_le(bytes, 28)?;
    if gltf_format > 1 {
        return Err(format!("unsupported i3dm gltfFormat {gltf_format}"));
    }

    let ft_json_end = 32usize
        .checked_add(ft_json_len)
        .ok_or_else(|| "i3dm featureTableJSON overflow".to_owned())?;
    let ft_bin_end = ft_json_end
        .checked_add(ft_bin_len)
        .ok_or_else(|| "i3dm featureTableBinary overflow".to_owned())?;
    let gltf_start = ft_bin_end
        .checked_add(bt_json_len)
        .and_then(|v| v.checked_add(bt_bin_len))
        .ok_or_else(|| "i3dm batch table overflow".to_owned())?;
    if gltf_start > byte_len {
        return Err("i3dm tables exceed byteLength".to_owned());
    }

    let ft = parse_json(bytes[32..ft_json_end].trim_ascii())?;
    let ft_bin = &bytes[ft_json_end..ft_bin_end];
    let instances_length = ft
        .get("INSTANCES_LENGTH")
        .and_then(JsonValue::as_usize)
        .ok_or_else(|| "i3dm missing INSTANCES_LENGTH".to_owned())?;
    let rtc_center = extract_rtc_center(&ft);

    let pos_off = ft
        .get("POSITION")
        .and_then(|v| v.get("byteOffset"))
        .and_then(JsonValue::as_usize);
    let up_off = ft
        .get("NORMAL_UP")
        .and_then(|v| v.get("byteOffset"))
        .and_then(JsonValue::as_usize);
    let right_off = ft
        .get("NORMAL_RIGHT")
        .and_then(|v| v.get("byteOffset"))
        .and_then(JsonValue::as_usize);
    let scale_off = ft
        .get("SCALE")
        .and_then(|v| v.get("byteOffset"))
        .and_then(JsonValue::as_usize);
    let scale_non_uniform_off = ft
        .get("SCALE_NON_UNIFORM")
        .and_then(|v| v.get("byteOffset"))
        .and_then(JsonValue::as_usize);

    let max_instances = instances_length.min(50_000);
    let mut instance_transforms = Vec::with_capacity(max_instances);
    for idx in 0..max_instances {
        let pos = if let Some(off) = pos_off {
            let base = off + idx * 12;
            Vec3::new(
                read_f32_le(ft_bin, base)?,
                read_f32_le(ft_bin, base + 4)?,
                read_f32_le(ft_bin, base + 8)?,
            )
        } else {
            Vec3::ZERO
        };

        let rot = if let (Some(u_off), Some(r_off)) = (up_off, right_off) {
            let ub = u_off + idx * 12;
            let rb = r_off + idx * 12;
            let up = Vec3::new(
                read_f32_le(ft_bin, ub)?,
                read_f32_le(ft_bin, ub + 4)?,
                read_f32_le(ft_bin, ub + 8)?,
            )
            .normalize_or_zero();
            let right = Vec3::new(
                read_f32_le(ft_bin, rb)?,
                read_f32_le(ft_bin, rb + 4)?,
                read_f32_le(ft_bin, rb + 8)?,
            )
            .normalize_or_zero();
            let forward = right.cross(up).normalize_or_zero();
            if up.length_squared() > 0.5 && right.length_squared() > 0.5 {
                Quat::from_mat3(&Mat3::from_cols(right, up, forward))
            } else {
                Quat::IDENTITY
            }
        } else {
            Quat::IDENTITY
        };

        let scale = if let Some(off) = scale_non_uniform_off {
            let base = off + idx * 12;
            Vec3::new(
                read_f32_le(ft_bin, base)?,
                read_f32_le(ft_bin, base + 4)?,
                read_f32_le(ft_bin, base + 8)?,
            )
        } else if let Some(off) = scale_off {
            Vec3::splat(read_f32_le(ft_bin, off + idx * 4)?)
        } else {
            Vec3::ONE
        };

        instance_transforms.push(
            Transform::from_translation(pos)
                .with_rotation(rot)
                .with_scale(scale),
        );
    }

    Ok(ParsedI3dmHeader {
        gltf_format,
        instances_length,
        rtc_center,
        instance_transforms,
        gltf_start,
        byte_len,
    })
}

/// Parses an owned `.i3dm` buffer without cloning its embedded `.glb` payload (`gltfFormat == 1`).
///
/// # Errors
/// Returns an error if the header, feature table, or instance buffers are invalid.
pub fn parse_i3dm_owned(bytes: Vec<u8>) -> Result<I3dmPayload, String> {
    let hdr = parse_i3dm_header(&bytes)?;
    let gltf_source = if hdr.gltf_format == 0 {
        let uri = std::str::from_utf8(&bytes[hdr.gltf_start..hdr.byte_len])
            .map_err(|_| "i3dm glTF URI is not valid UTF-8".to_owned())?
            .trim_end_matches('\0')
            .trim()
            .to_owned();
        I3dmGltfSource::Uri(uri)
    } else {
        I3dmGltfSource::EmbeddedGlb(extract_embedded_glb_in_place(
            bytes,
            hdr.gltf_start,
            hdr.byte_len,
        ))
    };
    Ok(I3dmPayload {
        gltf_format: hdr.gltf_format,
        instances_length: hdr.instances_length,
        rtc_center: hdr.rtc_center,
        instance_transforms: hdr.instance_transforms,
        gltf_source,
    })
}

/// Parses a 3D Tiles `.i3dm` instanced model tile payload without `unsafe`.
///
/// # Errors
/// Returns an error if the header, feature table, or instance buffers are invalid.
pub fn parse_i3dm(bytes: &[u8]) -> Result<I3dmPayload, String> {
    let hdr = parse_i3dm_header(bytes)?;
    let gltf_slice = &bytes[hdr.gltf_start..hdr.byte_len];
    let gltf_source = if hdr.gltf_format == 0 {
        let uri = std::str::from_utf8(gltf_slice)
            .map_err(|_| "i3dm glTF URI is not valid UTF-8".to_owned())?
            .trim_end_matches('\0')
            .trim()
            .to_owned();
        I3dmGltfSource::Uri(uri)
    } else {
        I3dmGltfSource::EmbeddedGlb(normalize_obj3_bytes(gltf_slice.to_vec()))
    };
    Ok(I3dmPayload {
        gltf_format: hdr.gltf_format,
        instances_length: hdr.instances_length,
        rtc_center: hdr.rtc_center,
        instance_transforms: hdr.instance_transforms,
        gltf_source,
    })
}

/// Decoded inner tile chunk extracted from a `.cmpt` composite or standalone tile payload.
#[derive(Debug, Clone)]
pub enum DecodedTileChunk {
    /// Batched 3D model.
    B3dm(B3dmPayload),
    /// Point cloud.
    Pnts(PntsPayload),
    /// Instanced 3D model.
    I3dm(I3dmPayload),
}

/// Recursively decodes a `.cmpt` composite tile payload up to [`MAX_CMPT_DEPTH`] (`8`).
///
/// # Errors
/// Returns an error if the composite header, inner chunk bounds, or recursion depth are invalid.
pub fn decode_cmpt_tiles(bytes: &[u8], depth: u8) -> Result<Vec<DecodedTileChunk>, String> {
    if depth > MAX_CMPT_DEPTH {
        return Err(format!(
            "cmpt recursion exceeded max depth {MAX_CMPT_DEPTH}"
        ));
    }
    if bytes.len() < 16 {
        return Err("cmpt payload shorter than 16-byte header".to_owned());
    }
    if &bytes[0..4] != b"cmpt" {
        return Err("invalid cmpt magic bytes".to_owned());
    }
    let version = read_u32_le(bytes, 4)?;
    if version != 1 {
        return Err(format!("unsupported cmpt version {version}"));
    }
    let byte_len = read_u32_le(bytes, 8)? as usize;
    if byte_len < 16 || byte_len > bytes.len() {
        return Err("invalid cmpt byteLength".to_owned());
    }
    let tiles_len = read_u32_le(bytes, 12)? as usize;
    let mut cursor = 16usize;
    let mut out = Vec::new();
    for _ in 0..tiles_len {
        if cursor + 12 > byte_len {
            return Err("cmpt inner tile truncated".to_owned());
        }
        let inner_magic = &bytes[cursor..cursor + 4];
        let inner_len = read_u32_le(bytes, cursor + 8)? as usize;
        let inner_end = cursor
            .checked_add(inner_len)
            .ok_or_else(|| "cmpt inner tile length overflow".to_owned())?;
        if inner_len < 12 || inner_end > byte_len {
            return Err("cmpt inner tile exceeds composite bounds".to_owned());
        }
        let inner = &bytes[cursor..inner_end];
        match inner_magic {
            b"b3dm" => out.push(DecodedTileChunk::B3dm(parse_b3dm(inner)?)),
            b"pnts" => out.push(DecodedTileChunk::Pnts(parse_pnts(inner)?)),
            b"i3dm" => out.push(DecodedTileChunk::I3dm(parse_i3dm(inner)?)),
            b"cmpt" => out.extend(decode_cmpt_tiles(inner, depth + 1)?),
            other => {
                return Err(format!(
                    "unsupported inner cmpt magic {:?}",
                    String::from_utf8_lossy(other)
                ));
            }
        }
        cursor = inner_end;
    }
    Ok(out)
}

fn parse_rule_literal_number(raw: &str) -> Option<f64> {
    raw.trim().parse::<f64>().ok().filter(|v| v.is_finite())
}

fn eval_single_rule_expr(expr: &str, attrs: &[(String, JsonValue)]) -> bool {
    let trimmed = expr.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("true")
        || trimmed.eq_ignore_ascii_case("default")
        || trimmed == "*"
    {
        return true;
    }

    let ops = [">=", "<=", "!=", "==", ">", "<"];
    for op in ops {
        if let Some((lhs_raw, rhs_raw)) = trimmed.split_once(op) {
            let key = lhs_raw
                .trim()
                .trim_start_matches("${")
                .trim_end_matches('}')
                .trim();
            let rhs = rhs_raw.trim().trim_matches('\'').trim_matches('"');
            let Some((_, val)) = attrs.iter().find(|(k, _)| k == key) else {
                return false;
            };
            if let (Some(lv), Some(rv)) = (val.as_f64(), parse_rule_literal_number(rhs)) {
                return match op {
                    "==" => (lv - rv).abs() < 1e-6,
                    "!=" => (lv - rv).abs() >= 1e-6,
                    ">=" => lv >= rv,
                    "<=" => lv <= rv,
                    ">" => lv > rv,
                    "<" => lv < rv,
                    _ => false,
                };
            }
            if let Some(ls) = val.as_str() {
                return match op {
                    "==" => ls == rhs,
                    "!=" => ls != rhs,
                    _ => false,
                };
            }
            if let Some(lb) = val.as_bool() {
                let rb = rhs.eq_ignore_ascii_case("true");
                return match op {
                    "==" => lb == rb,
                    "!=" => lb != rb,
                    _ => false,
                };
            }
            return false;
        }
    }
    false
}

/// Evaluates [`TwinTilesColorRule`] expressions in order and returns the first matching [`Color`].
#[must_use]
pub fn evaluate_color_rules(
    rules: &[TwinTilesColorRule],
    attrs: &[(String, JsonValue)],
) -> Option<Color> {
    for rule in rules {
        if eval_single_rule_expr(&rule.expression, attrs)
            && let Some(col) = parse_hex_color(&rule.color)
        {
            return Some(col);
        }
    }
    None
}

/// Lighting and color modulation configuration for a `Tiles3d` node (`F10.3`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Tiles3dLightingConfig {
    /// Node opacity (`0.0..=1.0`).
    pub opacity: f32,
    /// Exposure multiplier.
    pub exposure: f32,
    /// When true, applies `env_intensity` and `sun_intensity` multipliers.
    pub independent_lighting: bool,
    /// Environment ambient/emissive boost.
    pub env_intensity: f32,
    /// Sun diffuse multiplier.
    pub sun_intensity: f32,
    /// Brightness multiplier.
    pub brightness: f32,
    /// Contrast multiplier.
    pub contrast: f32,
    /// Hue rotation in degrees.
    pub hue: f32,
    /// HSV value multiplier.
    pub value: f32,
    /// Saturation multiplier.
    pub saturation: f32,
}

impl Default for Tiles3dLightingConfig {
    fn default() -> Self {
        Self {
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
        }
    }
}

fn sanitize_f32(v: f32, min: f32, max: f32, default: f32) -> f32 {
    if v.is_finite() {
        v.clamp(min, max)
    } else {
        default
    }
}

/// Computes the resolved `(base_color, alpha_mode)` for `Tiles3d` lighting/exposure/HSV adjustments.
#[must_use]
fn resolve_tiles3d_lighting_color_and_alpha(
    base_tint: Color,
    cfg: &Tiles3dLightingConfig,
) -> (Color, AlphaMode) {
    let s = base_tint.to_srgba();
    let sr = sanitize_f32(s.red, 0.0, 10.0, 0.0);
    let sg = sanitize_f32(s.green, 0.0, 10.0, 0.0);
    let sb = sanitize_f32(s.blue, 0.0, 10.0, 0.0);
    let sa = sanitize_f32(s.alpha, 0.0, 1.0, 1.0);

    let light_gain = if cfg.independent_lighting {
        let env_i = sanitize_f32(cfg.env_intensity, 0.0, 4.0, 1.0);
        let sun_i = sanitize_f32(cfg.sun_intensity, 0.0, 4.0, 1.0);
        sanitize_f32(0.5 * env_i + 0.5 * sun_i, 0.05, 4.0, 1.0)
    } else {
        1.0
    };
    let gain = sanitize_f32(cfg.exposure, 0.05, 4.0, 1.0)
        * sanitize_f32(cfg.brightness, 0.0, 4.0, 1.0)
        * sanitize_f32(cfg.value, 0.0, 4.0, 1.0)
        * light_gain;
    let contrast = sanitize_f32(cfg.contrast, 0.0, 4.0, 1.0);
    let sat = sanitize_f32(cfg.saturation, 0.0, 4.0, 1.0);

    let mut r = ((sr * gain) - 0.5) * contrast + 0.5;
    let mut g = ((sg * gain) - 0.5) * contrast + 0.5;
    let mut b = ((sb * gain) - 0.5) * contrast + 0.5;
    let lum = 0.299 * r + 0.587 * g + 0.114 * b;
    r = lum + (r - lum) * sat;
    g = lum + (g - lum) * sat;
    b = lum + (b - lum) * sat;

    if cfg.hue.is_finite() && cfg.hue.abs() > 1e-3 {
        let (sin_a, cos_a) = cfg.hue.to_radians().sin_cos();
        let k: f32 = 1.0 / 3.0;
        let sq = k.sqrt();
        let m00 = cos_a + (1.0 - cos_a) * k;
        let m01 = k * (1.0 - cos_a) - sq * sin_a;
        let m02 = k * (1.0 - cos_a) + sq * sin_a;
        let nr = r * m00 + g * m01 + b * m02;
        let ng = r * m02 + g * m00 + b * m01;
        let nb = r * m01 + g * m02 + b * m00;
        r = nr;
        g = ng;
        b = nb;
    }

    let opacity = sanitize_f32(cfg.opacity, 0.0, 1.0, 1.0);
    let alpha = sanitize_f32(sa * opacity, 0.0, 1.0, 1.0);
    let base_color = Color::srgba(
        sanitize_f32(r, 0.0, 1.0, 0.0),
        sanitize_f32(g, 0.0, 1.0, 0.0),
        sanitize_f32(b, 0.0, 1.0, 0.0),
        alpha,
    );
    let alpha_mode = if alpha < 0.99 {
        AlphaMode::Blend
    } else {
        AlphaMode::Opaque
    };
    (base_color, alpha_mode)
}

/// Applies `Tiles3d` lighting/exposure/HSV adjustments onto a [`StandardMaterial`].
pub fn apply_tiles3d_lighting_to_material(
    mat: &mut StandardMaterial,
    base_tint: Color,
    cfg: &Tiles3dLightingConfig,
) {
    let (base_color, alpha_mode) = resolve_tiles3d_lighting_color_and_alpha(base_tint, cfg);
    mat.base_color = base_color;
    mat.alpha_mode = alpha_mode;
}

/// Computes Screen-Space Error (SSE) in pixels for a 3D tile at `distance` meters.
#[must_use]
pub fn compute_tile_sse(
    geometric_error: f64,
    viewport_h: f32,
    distance: f32,
    fov_y_rad: f32,
) -> f32 {
    if !geometric_error.is_finite() || geometric_error <= 0.0 {
        return 0.0;
    }
    let d = distance.max(0.25);
    let denom = d * 2.0 * (fov_y_rad.clamp(0.1, 2.8) * 0.5).tan();
    if denom <= 1e-5 {
        return f32::MAX;
    }
    ((geometric_error as f32) * viewport_h.max(100.0)) / denom
}

/// Runtime telemetry stats for active 3D Tiles hierarchies (**E7**).
#[derive(Resource, Default, Debug, Clone)]
pub struct Tiles3dRuntimeStats {
    /// Active tile draw-call count across all loaded tilesets.
    pub active_draw_calls: u32,
    /// Maximum tileset hierarchy depth observed across active nodes.
    pub max_hierarchy_depth: u32,
    /// True when `active_draw_calls > TILES3D_DRAW_CALL_WARN_THRESHOLD` (`1000`, **E7**).
    pub draw_call_warning: bool,
    /// Total bytes retained in the 3D Tiles `mem://tiles3d/` LRU cache.
    pub cache_bytes_used: usize,
}

impl Tiles3dRuntimeStats {
    /// Updates draw-call counter and **E7** threshold flag (`> 1000`).
    pub fn update_draw_calls(&mut self, active_draw_calls: u32, max_hierarchy_depth: u32) {
        self.active_draw_calls = active_draw_calls;
        self.max_hierarchy_depth = max_hierarchy_depth;
        self.draw_call_warning = active_draw_calls > TILES3D_DRAW_CALL_WARN_THRESHOLD;
    }
}

#[derive(Clone)]
struct CachedExtractedB3dm {
    mem_rel_path: String,
    batch_table: Option<JsonValue>,
}

#[derive(Clone)]
enum CachedI3dmSource {
    Uri(String),
    MemGlb(String),
}

#[derive(Clone)]
struct CachedExtractedI3dm {
    source: CachedI3dmSource,
    instance_transforms: Vec<Transform>,
}

/// Cached parsed `tileset.json` documents and LRU-bounded `mem://tiles3d/` GLB entries.
#[derive(Resource, Default)]
pub struct Tiles3dRuntimeCache {
    tilesets: HashMap<String, (usize, TilesetJson)>,
    mem_lru: VecDeque<(String, usize)>,
    total_mem_bytes: usize,
    extracted_b3dms: HashMap<String, CachedExtractedB3dm>,
    extracted_i3dms: HashMap<String, CachedExtractedI3dm>,
    gpu_only_mesh_telemetry: HashMap<AssetId<Mesh>, GpuOnlyMeshTelemetry>,
}

impl Tiles3dRuntimeCache {
    /// Looks up or parses a `tileset.json` blob keyed by `(url, byte_len)`.
    ///
    /// # Errors
    /// Returns a parse error string if `bytes` is not valid `tileset.json`.
    pub fn get_or_parse_tileset(
        &mut self,
        url: &str,
        bytes: &[u8],
    ) -> Result<&TilesetJson, String> {
        let len = bytes.len();
        let needs_parse = self
            .tilesets
            .get(url)
            .is_none_or(|(cached_len, _)| *cached_len != len);
        if needs_parse {
            let parsed = parse_tileset_json(bytes)?;
            self.tilesets.insert(url.to_owned(), (len, parsed));
        }
        Ok(&self.tilesets[url].1)
    }

    fn remove_lru_entry(&mut self, mem_rel_path: &str) {
        if let Some(pos) = self.mem_lru.iter().position(|(p, _)| p == mem_rel_path)
            && let Some((_, prev_len)) = self.mem_lru.remove(pos)
        {
            self.total_mem_bytes = self.total_mem_bytes.saturating_sub(prev_len);
        }
    }

    fn touch_mem_glb(&mut self, mem_rel_path: &str) {
        if let Some(pos) = self.mem_lru.iter().position(|(p, _)| p == mem_rel_path)
            && let Some(entry) = self.mem_lru.remove(pos)
        {
            self.mem_lru.push_back(entry);
        }
    }

    /// Tracks an inserted `mem://tiles3d/...` GLB byte buffer against `budget_mb`.
    pub fn record_mem_glb(&mut self, mem_rel_path: String, bytes_len: usize, budget_mb: u32) {
        self.remove_lru_entry(&mem_rel_path);
        self.total_mem_bytes = self.total_mem_bytes.saturating_add(bytes_len);
        self.mem_lru.push_back((mem_rel_path, bytes_len));
        let max_bytes = (budget_mb.max(16) as usize).saturating_mul(1024 * 1024);
        while self.total_mem_bytes > max_bytes && self.mem_lru.len() > 1 {
            if let Some((_, evicted)) = self.mem_lru.pop_front() {
                self.total_mem_bytes = self.total_mem_bytes.saturating_sub(evicted);
            }
        }
    }

    /// Tracks an inserted `mem://tiles3d/...` GLB byte buffer and removes evicted entries from `mem_dir`.
    pub fn record_mem_glb_with_evict(
        &mut self,
        mem_rel_path: String,
        bytes_len: usize,
        budget_mb: u32,
        mem_dir: &bevy::asset::io::memory::Dir,
    ) {
        self.remove_lru_entry(&mem_rel_path);
        // Any previously cached URI pointing at an overwritten `mem_rel_path` is now stale;
        // callers insert the new URI mapping immediately after calling this method.
        self.extracted_b3dms
            .retain(|_, cached| cached.mem_rel_path != mem_rel_path);
        self.extracted_i3dms.retain(|_, cached| {
            !matches!(&cached.source, CachedI3dmSource::MemGlb(p) if p == &mem_rel_path)
        });
        self.total_mem_bytes = self.total_mem_bytes.saturating_add(bytes_len);
        self.mem_lru.push_back((mem_rel_path, bytes_len));
        let max_bytes = (budget_mb.max(16) as usize).saturating_mul(1024 * 1024);
        while self.total_mem_bytes > max_bytes && self.mem_lru.len() > 1 {
            if let Some((evicted_path, evicted)) = self.mem_lru.pop_front() {
                self.total_mem_bytes = self.total_mem_bytes.saturating_sub(evicted);
                mem_dir.remove_asset(Path::new(&evicted_path));
                self.extracted_b3dms
                    .retain(|_, cached| cached.mem_rel_path != evicted_path);
                self.extracted_i3dms.retain(|_, cached| {
                    !matches!(&cached.source, CachedI3dmSource::MemGlb(p) if p == &evicted_path)
                });
            }
        }
    }

    fn has_extracted(&self, uri: &str, mem_dir: &bevy::asset::io::memory::Dir) -> bool {
        self.get_extracted_b3dm(uri, mem_dir).is_some()
            || self.get_extracted_i3dm(uri, mem_dir).is_some()
    }

    fn get_extracted_b3dm(
        &self,
        uri: &str,
        mem_dir: &bevy::asset::io::memory::Dir,
    ) -> Option<&CachedExtractedB3dm> {
        let cached = self.extracted_b3dms.get(uri)?;
        mem_dir
            .get_asset(Path::new(&cached.mem_rel_path))
            .is_some()
            .then_some(cached)
    }

    fn get_extracted_i3dm(
        &self,
        uri: &str,
        mem_dir: &bevy::asset::io::memory::Dir,
    ) -> Option<&CachedExtractedI3dm> {
        let cached = self.extracted_i3dms.get(uri)?;
        match &cached.source {
            CachedI3dmSource::Uri(_) => Some(cached),
            CachedI3dmSource::MemGlb(rel) => mem_dir
                .get_asset(Path::new(rel))
                .is_some()
                .then_some(cached),
        }
    }

    /// Returns currently tracked LRU cache usage in bytes.
    #[must_use]
    pub const fn total_mem_bytes(&self) -> usize {
        self.total_mem_bytes
    }

    pub(crate) fn record_gpu_only_mesh_telemetry(
        &mut self,
        id: AssetId<Mesh>,
        telemetry: GpuOnlyMeshTelemetry,
    ) {
        self.gpu_only_mesh_telemetry.insert(id, telemetry);
    }

    pub(crate) fn remove_gpu_only_mesh_telemetry(&mut self, id: AssetId<Mesh>) {
        self.gpu_only_mesh_telemetry.remove(&id);
    }

    /// Returns cached [`GpuOnlyMeshTelemetry`] for a `RenderAssetUsages::RENDER_WORLD` mesh, if tracked.
    #[must_use]
    pub fn gpu_only_mesh_telemetry(&self, id: AssetId<Mesh>) -> Option<GpuOnlyMeshTelemetry> {
        self.gpu_only_mesh_telemetry.get(&id).copied()
    }
}

/// Captures lightweight [`GpuOnlyMeshTelemetry`] for `RenderAssetUsages::RENDER_WORLD` meshes
/// after `AssetEventSystems` and before `ExtractSchedule` strips their CPU vertex attributes,
/// pruning entries when `AssetEvent::Unused` fires (or `AssetEvent::Removed` for `AssetId::Uuid`,
/// which is not handle-counted and never emits `Unused`) so the map cannot grow unbounded.
pub(crate) fn record_tiles3d_gpu_only_mesh_telemetry(
    mut cursor: Local<MessageCursor<AssetEvent<Mesh>>>,
    events: Option<Res<Messages<AssetEvent<Mesh>>>>,
    meshes: Option<Res<Assets<Mesh>>>,
    mut cache: ResMut<Tiles3dRuntimeCache>,
) {
    let Some(events) = events.as_deref() else {
        return;
    };
    let meshes = meshes.as_deref();
    for event in cursor.read(events) {
        match *event {
            AssetEvent::Added { id } | AssetEvent::Modified { id } => {
                let Some(mesh) = meshes.and_then(|assets| assets.get(id)) else {
                    continue;
                };
                if mesh.asset_usage == RenderAssetUsages::RENDER_WORLD {
                    match mesh.try_attribute(Mesh::ATTRIBUTE_POSITION) {
                        Ok(_) => {
                            if let Some(tel) = GpuOnlyMeshTelemetry::from_mesh(mesh) {
                                cache.record_gpu_only_mesh_telemetry(id, tel);
                            }
                        }
                        Err(MeshAccessError::ExtractedToRenderWorld) => {}
                        Err(MeshAccessError::NotFound) => {
                            cache.remove_gpu_only_mesh_telemetry(id);
                        }
                    }
                } else {
                    cache.remove_gpu_only_mesh_telemetry(id);
                }
            }
            AssetEvent::Unused { id }
            | AssetEvent::Removed {
                id: id @ AssetId::Uuid { .. },
            } => {
                cache.remove_gpu_only_mesh_telemetry(id);
            }
            AssetEvent::Removed { .. } | AssetEvent::LoadedWithDependencies { .. } => {}
        }
    }
}

/// Attaches [`GpuOnlyMeshTelemetry`] to descendant `Mesh3d` entities spawned by a 3D Tiles
/// `WorldAssetRoot` (`.b3dm`/`.i3dm`/`.cmpt`) whose meshes use `RenderAssetUsages::RENDER_WORLD`
/// so `compute_slot_draw_telemetry` stays accurate after CPU vertex attributes are extracted.
#[allow(clippy::type_complexity, clippy::too_many_arguments)]
pub(crate) fn on_tiles3d_world_instance_ready(
    scene_ready: On<WorldInstanceReady>,
    mut commands: Commands,
    roots: Query<(), Or<(With<Tiles3dNodeRuntime>, With<Tiles3dChildMeshMarker>)>>,
    children_q: Query<&Children>,
    nested_roots: Query<(), With<WorldAssetRoot>>,
    mesh_q: Query<(&Mesh3d, Option<&GpuOnlyMeshTelemetry>)>,
    meshes: Option<Res<Assets<Mesh>>>,
    cache: Option<Res<Tiles3dRuntimeCache>>,
) {
    let root = scene_ready.entity;
    if !roots.contains(root) {
        return;
    }
    let meshes = meshes.as_deref();
    let cache = cache.as_deref();
    let mut stack: Vec<Entity> = children_q
        .get(root)
        .map(|kids| kids.iter().collect())
        .unwrap_or_default();
    while let Some(desc) = stack.pop() {
        if nested_roots.contains(desc) {
            continue;
        }
        if let Ok(kids) = children_q.get(desc) {
            stack.extend(kids.iter());
        }
        let Ok((mesh3d, existing_tel)) = mesh_q.get(desc) else {
            continue;
        };
        if existing_tel.is_some() {
            continue;
        }
        let mesh_id = mesh3d.0.id();
        let telemetry = match meshes.and_then(|assets| assets.get(mesh_id)) {
            Some(mesh) if mesh.asset_usage == RenderAssetUsages::RENDER_WORLD => {
                GpuOnlyMeshTelemetry::from_mesh(mesh)
                    .or_else(|| cache.and_then(|c| c.gpu_only_mesh_telemetry(mesh_id)))
            }
            Some(_) => None,
            None => cache.and_then(|c| c.gpu_only_mesh_telemetry(mesh_id)),
        };
        if let Some(tel) = telemetry {
            commands.entity(desc).try_insert(tel);
        }
    }
}

/// Per-tile LOD & lighting runtime state attached to each active `Tiles3d` child entity.
#[derive(Component, Debug, Clone)]
pub struct Tiles3dNodeRuntime {
    /// Canvas slot index.
    pub slot: usize,
    /// Parent `Tiles3d` node ID.
    pub node_id: String,
    /// Tile geometric error in meters.
    pub geometric_error: f64,
    /// Tile hierarchy depth (`0` = root).
    pub depth: u32,
    /// Maximum hierarchy depth of owning tileset.
    pub max_depth: u32,
    /// Skip intermediate LOD levels when camera is close.
    pub skip_levels: bool,
    /// Prefer leaf tiles regardless of SSE.
    pub prefer_leaf_tiles: bool,
    /// Keep hidden tiles loaded in scene hierarchy.
    pub preload_hidden: bool,
    /// SSE threshold (`image_roughness`).
    pub sse_threshold: f32,
    /// Lighting & color modulation config.
    pub lighting: Tiles3dLightingConfig,
    /// Optional material handle for lighting modulation.
    pub material: Option<Handle<StandardMaterial>>,
    /// Base color tint before lighting modulation.
    pub base_tint: Color,
    /// True if this tile is a leaf tile (no children).
    pub is_leaf: bool,
}

/// Pending asynchronous 3D Tiles root state polled by [`poll_pending_tiles3d`].
#[derive(Component, Debug, Clone)]
pub struct PendingTiles3d {
    /// Canvas slot index.
    pub slot: usize,
    /// `Tiles3d` node ID.
    pub node_id: String,
    /// Configured `tileset_url`.
    pub tileset_url: String,
    /// ENU origin `[lon, lat, alt]`.
    pub origin_llh: [f64; 3],
    /// `(lon_offset, lat_offset, height_offset)` converted to ENU meters.
    pub offset_enu: Vec3,
    /// SSE threshold (`image_roughness`).
    pub sse_threshold: f32,
    /// Skip intermediate LOD levels.
    pub skip_levels: bool,
    /// Prefer leaf tiles.
    pub prefer_leaf_tiles: bool,
    /// Preload hidden tiles.
    pub preload_hidden: bool,
    /// LRU cache budget in MiB.
    pub cache_mb: u32,
    /// Lighting overrides.
    pub lighting: Tiles3dLightingConfig,
    /// Conditional color rules.
    pub color_rules: Vec<TwinTilesColorRule>,
    /// True when node is visible.
    pub visible: bool,
    /// True if `tileset.json` has been parsed and child tiles queued.
    pub tileset_parsed: bool,
    /// Placeholder entity despawned once real tiles instantiate.
    pub proxy_entity: Option<Entity>,
    /// Queued child glTF handles awaiting `LoadState::Loaded`.
    pub pending_gltfs: Vec<PendingTileGltf>,
    /// Total hierarchy depth of parsed tileset.
    pub max_depth: u32,
}

/// Pending child glTF tile spawned via `MemoryAssetDir` or [`BinaryAssetHub`].
#[derive(Debug, Clone)]
pub struct PendingTileGltf {
    /// Tile content URI.
    pub uri: String,
    /// Spawned tile entity.
    pub entity: Entity,
    /// Handle to loaded [`Gltf`].
    pub handle: Option<Handle<Gltf>>,
    /// True once instantiated (`WorldAssetRoot`) or failed.
    pub resolved: bool,
}

fn build_oblique_proxy_mesh() -> Mesh {
    // Low-poly stepped urban block cluster representing an oblique 3D Tiles volume while loading.
    Mesh::from(Cuboid::new(4.4, 2.2, 3.6))
}

/// Spawns a `TwinNodeKind::Tiles3d` root entity, monomer overlays, and initial tileset/proxy (`F10.3`).
pub fn spawn_tiles3d_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    let (
        tileset_url,
        lon_offset,
        lat_offset,
        height_offset,
        opacity,
        exposure,
        independent_lighting,
        env_intensity,
        sun_intensity,
        brightness,
        contrast,
        hue,
        value,
        saturation,
        skip_levels,
        prefer_leaf_tiles,
        preload_hidden,
        image_roughness,
        cache_mb,
        color_rules,
        monomers,
    ) = match &ctx.node.payload {
        Some(TwinNodePayload::Tiles3d {
            tileset_url,
            lon_offset,
            lat_offset,
            height_offset,
            opacity,
            exposure,
            independent_lighting,
            env_intensity,
            sun_intensity,
            brightness,
            contrast,
            hue,
            value,
            saturation,
            skip_levels,
            prefer_leaf_tiles,
            preload_hidden,
            image_roughness,
            cache_mb,
            color_rules,
            monomers,
        }) => (
            tileset_url.clone(),
            *lon_offset,
            *lat_offset,
            *height_offset,
            *opacity,
            *exposure,
            *independent_lighting,
            *env_intensity,
            *sun_intensity,
            *brightness,
            *contrast,
            *hue,
            *value,
            *saturation,
            *skip_levels,
            *prefer_leaf_tiles,
            *preload_hidden,
            *image_roughness,
            *cache_mb,
            color_rules.clone(),
            monomers.clone(),
        ),
        _ => (
            String::new(),
            0.0,
            0.0,
            0.0,
            1.0,
            1.0,
            false,
            1.0,
            1.0,
            1.0,
            1.0,
            0.0,
            1.0,
            1.0,
            true,
            false,
            false,
            16.0,
            512,
            Vec::new(),
            Vec::new(),
        ),
    };

    let origin_llh = resolve_world_origin_llh(&ctx.twin_doc.scene_settings.world_origin);
    let offset_enu = if lon_offset.abs() > 1e-9 || lat_offset.abs() > 1e-9 {
        enu_offset_vec3(
            origin_llh[0] + lon_offset,
            origin_llh[1] + lat_offset,
            origin_llh[2] + height_offset,
            origin_llh[0],
            origin_llh[1],
            origin_llh[2],
        )
    } else {
        Vec3::new(
            0.0,
            if height_offset.is_finite() {
                height_offset as f32
            } else {
                0.0
            },
            0.0,
        )
    };

    let lighting = Tiles3dLightingConfig {
        opacity: sanitize_f32(opacity * ctx.node.opacity, 0.0, 1.0, 1.0),
        exposure,
        independent_lighting,
        env_intensity,
        sun_intensity,
        brightness,
        contrast,
        hue,
        value,
        saturation,
    };

    let mut proxy_mat = StandardMaterial {
        base_color: Color::srgba(0.68, 0.72, 0.78, 0.42 * lighting.opacity),
        alpha_mode: AlphaMode::Blend,
        perceptual_roughness: 0.72,
        ..default()
    };
    let rule_tint =
        evaluate_color_rules(&color_rules, &[]).unwrap_or(Color::srgb(0.75, 0.78, 0.82));
    apply_tiles3d_lighting_to_material(&mut proxy_mat, rule_tint, &lighting);
    if ctx.selected {
        proxy_mat.emissive = LinearRgba::rgb(0.05, 0.30, 0.65);
    } else if ctx.hovered {
        proxy_mat.emissive = LinearRgba::rgb(0.03, 0.16, 0.36);
    }
    let proxy_mat_handle = ctx.materials.add(proxy_mat);
    let proxy_mesh_handle = ctx.meshes.add(build_oblique_proxy_mesh());

    let mut local_tf = ctx.local_transform;
    local_tf.translation += offset_enu;
    let mut world_tf = ctx.world_transform;
    world_tf.translation += offset_enu;

    let mut root_cmd = ctx.commands.spawn((
        local_tf,
        if ctx.node.visible {
            Visibility::Inherited
        } else {
            Visibility::Hidden
        },
        ctx.render_layer.clone(),
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: true,
        },
    ));
    if let Some(parent) = ctx.parent_entity {
        root_cmd.insert(ChildOf(parent));
    }
    let root_entity = root_cmd.id();

    let proxy_entity = ctx
        .commands
        .spawn((
            Mesh3d(proxy_mesh_handle),
            MeshMaterial3d(proxy_mat_handle.clone()),
            Transform::from_xyz(0.0, 1.1, 0.0),
            Visibility::Inherited,
            ctx.render_layer.clone(),
            NotShadowCaster,
            TwinSceneEntity {
                slot: ctx.slot,
                layer_id: ctx.node.id.clone(),
                is_root: false,
            },
            ChildOf(root_entity),
        ))
        .id();

    ctx.commands.entity(root_entity).insert(PendingTiles3d {
        slot: ctx.slot,
        node_id: ctx.node.id.clone(),
        tileset_url,
        origin_llh,
        offset_enu,
        sse_threshold: image_roughness.max(1.0),
        skip_levels,
        prefer_leaf_tiles,
        preload_hidden,
        cache_mb,
        lighting,
        color_rules,
        visible: ctx.node.visible,
        tileset_parsed: false,
        proxy_entity: Some(proxy_entity),
        pending_gltfs: Vec::new(),
        max_depth: 1,
    });

    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, root_entity);
    ctx.visual_registry
        .register_child(ctx.slot, &ctx.node.id, proxy_entity);
    ctx.visual_registry
        .register_material(ctx.slot, &ctx.node.id, proxy_mat_handle);
    ctx.visual_registry.set_world_bounds(
        ctx.slot,
        &ctx.node.id,
        NodeWorldBounds {
            center: [
                world_tf.translation.x,
                world_tf.translation.y + 1.1,
                world_tf.translation.z,
            ],
            size: [
                (ctx.node.scale[0].abs() * 8.0).max(6.0),
                (ctx.node.scale[1].abs() * 3.0).max(2.6),
                (ctx.node.scale[2].abs() * 8.0).max(6.0),
            ],
        },
    );

    spawn_monomer_zones_for_tiles3d(ctx, root_entity, &monomers, 6.0);
    NodeSpawnOutcome::Handled
}

fn hash_tile_uri_128(uri: &str) -> (u64, u64) {
    let mut h1: u64 = 0xcbf2_9ce4_8422_2325 ^ (uri.len() as u64);
    let mut h2: u64 = 0x9e37_79b9_7f4a_7c15 ^ (uri.len() as u64).rotate_left(19);
    for &b in uri.as_bytes() {
        h1 = (h1 ^ u64::from(b)).wrapping_mul(0x0000_0100_0000_01b3);
        h2 = (h2 ^ u64::from(b).rotate_left(7)).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
    h1 ^= h1 >> 33;
    h2 ^= h2 >> 29;
    (h1, h2)
}

fn make_mem_glb_uri_path(uri: &str) -> String {
    let (h1, h2) = hash_tile_uri_128(uri);
    format!("tiles3d/u_{h1:016x}_{h2:016x}.glb")
}

fn make_mem_glb_sub_rel_path(slot: usize, node_id: &str, idx: usize, sub_i: usize) -> String {
    let clean_id: String = node_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    format!("tiles3d/slot_{slot}_{clean_id}_{idx}_sub_{sub_i}.glb")
}

#[allow(clippy::too_many_arguments)]
fn spawn_i3dm_instance_entities(
    commands: &mut Commands,
    asset_server: Option<&AssetServer>,
    visual_registry: &mut NodeVisualRegistry,
    extra_pending: &mut Vec<PendingTileGltf>,
    parent_entity: Entity,
    slot: usize,
    node_id: &str,
    resolved_uri: String,
    handle: Option<Handle<Gltf>>,
    transforms: &[Transform],
) -> bool {
    let fallback = [Transform::IDENTITY];
    let iter_slice = if transforms.is_empty() {
        &fallback[..]
    } else {
        transforms
    };

    let mut any_spawned = false;
    for &inst_tf in iter_slice {
        let inst_entity = commands
            .spawn((
                inst_tf,
                Visibility::Inherited,
                RenderLayers::layer(slot),
                TwinSceneEntity {
                    slot,
                    layer_id: node_id.to_owned(),
                    is_root: false,
                },
                Tiles3dChildMeshMarker {
                    slot,
                    node_id: node_id.to_owned(),
                    base_local_pos: inst_tf.translation,
                    base_local_scale: inst_tf.scale,
                    monomer_culled: false,
                },
                ChildOf(parent_entity),
            ))
            .id();
        visual_registry.register_child(slot, node_id, inst_entity);
        any_spawned = true;
        if handle.is_some() || asset_server.is_some() {
            extra_pending.push(PendingTileGltf {
                uri: resolved_uri.clone(),
                entity: inst_entity,
                handle: handle.clone(),
                resolved: false,
            });
        }
    }
    any_spawned && handle.is_none() && asset_server.is_none()
}

#[allow(clippy::too_many_arguments)]
fn queue_i3dm_instances(
    commands: &mut Commands,
    hub: &BinaryAssetHub,
    asset_server: Option<&AssetServer>,
    cache: &mut Tiles3dRuntimeCache,
    visual_registry: &mut NodeVisualRegistry,
    extra_pending: &mut Vec<PendingTileGltf>,
    parent_entity: Entity,
    base_uri: &str,
    slot: usize,
    node_id: &str,
    cache_mb: u32,
    idx: usize,
    sub_i: usize,
    i3dm: I3dmPayload,
    cache_key: Option<&str>,
) -> bool {
    let (cached_source, resolved_uri, handle) = match i3dm.gltf_source {
        I3dmGltfSource::Uri(uri) => {
            let resolved = resolve_relative_uri(base_uri, &uri);
            let h = hub.resolve_gltf(&resolved).cloned();
            (CachedI3dmSource::Uri(resolved.clone()), resolved, h)
        }
        I3dmGltfSource::EmbeddedGlb(glb) => {
            let rel = make_mem_glb_sub_rel_path(slot, node_id, idx, sub_i);
            let len = glb.len();
            hub.mem_dir().insert_asset(Path::new(&rel), glb);
            cache.record_mem_glb_with_evict(rel.clone(), len, cache_mb, hub.mem_dir());
            let mem_uri = format!("mem://{rel}");
            let h = asset_server.map(|s| {
                load_gltf_with_gpu_textures(s, mem_uri.clone(), RenderAssetUsages::RENDER_WORLD)
            });
            (CachedI3dmSource::MemGlb(rel), mem_uri, h)
        }
    };

    let any_resolved = spawn_i3dm_instance_entities(
        commands,
        asset_server,
        visual_registry,
        extra_pending,
        parent_entity,
        slot,
        node_id,
        resolved_uri,
        handle,
        &i3dm.instance_transforms,
    );
    if let Some(uri_key) = cache_key {
        cache.extracted_i3dms.insert(
            uri_key.to_owned(),
            CachedExtractedI3dm {
                source: cached_source,
                instance_transforms: i3dm.instance_transforms,
            },
        );
    }
    any_resolved
}

#[allow(clippy::too_many_arguments)]
fn queue_cached_i3dm_instances(
    commands: &mut Commands,
    hub: &BinaryAssetHub,
    asset_server: Option<&AssetServer>,
    visual_registry: &mut NodeVisualRegistry,
    extra_pending: &mut Vec<PendingTileGltf>,
    parent_entity: Entity,
    slot: usize,
    node_id: &str,
    cached: &CachedExtractedI3dm,
) -> bool {
    let (resolved_uri, handle) = match &cached.source {
        CachedI3dmSource::Uri(resolved) => (resolved.clone(), hub.resolve_gltf(resolved).cloned()),
        CachedI3dmSource::MemGlb(rel) => {
            let mem_uri = format!("mem://{rel}");
            let h = asset_server.map(|s| {
                load_gltf_with_gpu_textures(s, mem_uri.clone(), RenderAssetUsages::RENDER_WORLD)
            });
            (mem_uri, h)
        }
    };
    spawn_i3dm_instance_entities(
        commands,
        asset_server,
        visual_registry,
        extra_pending,
        parent_entity,
        slot,
        node_id,
        resolved_uri,
        handle,
        &cached.instance_transforms,
    )
}

/// Polls pending `Tiles3d` nodes against [`BinaryAssetHub`] (`tileset.json`, `.b3dm`/`.pnts`/`.i3dm`/`.cmpt`,
/// `.glb`) and [`AssetServer`] `LoadState`.
#[allow(clippy::too_many_arguments)]
pub fn poll_pending_tiles3d(
    mut commands: Commands,
    mut binary_hub: Option<ResMut<BinaryAssetHub>>,
    asset_server: Option<Res<AssetServer>>,
    gltfs: Option<Res<Assets<Gltf>>>,
    mut cache: ResMut<Tiles3dRuntimeCache>,
    mut stats: ResMut<Tiles3dRuntimeStats>,
    mut meshes: ResMut<Assets<Mesh>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    mut visual_registry: ResMut<NodeVisualRegistry>,
    tile_rts: Query<&Tiles3dNodeRuntime>,
    mut query: Query<(Entity, &mut PendingTiles3d)>,
) {
    let Some(hub) = binary_hub.as_deref_mut() else {
        return;
    };

    for (root_entity, mut pending) in &mut query {
        if !pending.tileset_parsed && !pending.tileset_url.is_empty() {
            let url = pending.tileset_url.clone();
            if let Some(json_bytes) = hub.get_json_blob(&url) {
                if let Ok(tileset) = cache.get_or_parse_tileset(&url, json_bytes).cloned() {
                    pending.max_depth = tileset.max_hierarchy_depth();
                    let entries = tileset.root.collect_content_entries();
                    let mut min_pt = Vec3::splat(f32::MAX);
                    let mut max_pt = Vec3::splat(f32::MIN);
                    let mut any_bounds = false;

                    for entry in &entries {
                        let bounding_radius = if let Some(bv) = &entry.bounding_volume {
                            let (c, h) = bounding_volume_local_aabb(bv, pending.origin_llh);
                            min_pt = min_pt.min(c - h);
                            max_pt = max_pt.max(c + h);
                            any_bounds = true;
                            h.length()
                        } else {
                            0.0
                        };
                        let resolved_uri = resolve_relative_uri(&url, &entry.uri);
                        let tile_tf = tile_transform_to_enu(
                            &entry.transform,
                            pending.origin_llh,
                            Vec3::ZERO,
                            &tileset.gltf_up_axis,
                        );
                        let tile_entity = commands
                            .spawn((
                                tile_tf,
                                Visibility::Inherited,
                                RenderLayers::layer(pending.slot),
                                TwinSceneEntity {
                                    slot: pending.slot,
                                    layer_id: pending.node_id.clone(),
                                    is_root: false,
                                },
                                Tiles3dChildMeshMarker {
                                    slot: pending.slot,
                                    node_id: pending.node_id.clone(),
                                    base_local_pos: tile_tf.translation,
                                    base_local_scale: tile_tf.scale,
                                    monomer_culled: false,
                                },
                                Tiles3dNodeRuntime {
                                    slot: pending.slot,
                                    node_id: pending.node_id.clone(),
                                    geometric_error: entry.geometric_error,
                                    depth: entry.depth,
                                    max_depth: pending.max_depth,
                                    skip_levels: pending.skip_levels,
                                    prefer_leaf_tiles: pending.prefer_leaf_tiles,
                                    preload_hidden: pending.preload_hidden,
                                    sse_threshold: pending.sse_threshold,
                                    lighting: pending.lighting,
                                    material: None,
                                    base_tint: Color::WHITE,
                                    is_leaf: entry.is_leaf,
                                },
                                Tiles3dLodExt {
                                    bounding_radius,
                                    refine_add: entry.refine == TileRefine::Add,
                                },
                                ChildOf(root_entity),
                            ))
                            .id();
                        visual_registry.register_child(pending.slot, &pending.node_id, tile_entity);
                        pending.pending_gltfs.push(PendingTileGltf {
                            uri: resolved_uri,
                            entity: tile_entity,
                            handle: None,
                            resolved: false,
                        });
                    }

                    if any_bounds {
                        let center = (min_pt + max_pt) * 0.5 + pending.offset_enu;
                        let size = (max_pt - min_pt).max(Vec3::splat(0.5));
                        visual_registry.set_world_bounds(
                            pending.slot,
                            &pending.node_id,
                            NodeWorldBounds {
                                center: center.into(),
                                size: size.into(),
                            },
                        );
                    }
                    pending.tileset_parsed = true;
                }
            } else if hub.get_tiles3d_blob(&url).is_some()
                || cache.has_extracted(&url, hub.mem_dir())
                || hub.resolve_gltf(&url).is_some()
            {
                // Direct single-tile `.b3dm`/`.pnts`/`.i3dm`/`.cmpt`/`.glb` URL without `tileset.json`
                let tile_entity = commands
                    .spawn((
                        Transform::IDENTITY,
                        Visibility::Inherited,
                        RenderLayers::layer(pending.slot),
                        TwinSceneEntity {
                            slot: pending.slot,
                            layer_id: pending.node_id.clone(),
                            is_root: false,
                        },
                        Tiles3dChildMeshMarker {
                            slot: pending.slot,
                            node_id: pending.node_id.clone(),
                            base_local_pos: Vec3::ZERO,
                            base_local_scale: Vec3::ONE,
                            monomer_culled: false,
                        },
                        Tiles3dNodeRuntime {
                            slot: pending.slot,
                            node_id: pending.node_id.clone(),
                            geometric_error: 0.0,
                            depth: 0,
                            max_depth: 1,
                            skip_levels: pending.skip_levels,
                            prefer_leaf_tiles: pending.prefer_leaf_tiles,
                            preload_hidden: pending.preload_hidden,
                            sse_threshold: pending.sse_threshold,
                            lighting: pending.lighting,
                            material: None,
                            base_tint: Color::WHITE,
                            is_leaf: true,
                        },
                        ChildOf(root_entity),
                    ))
                    .id();
                visual_registry.register_child(pending.slot, &pending.node_id, tile_entity);
                pending.pending_gltfs.push(PendingTileGltf {
                    uri: url,
                    entity: tile_entity,
                    handle: None,
                    resolved: false,
                });
                pending.tileset_parsed = true;
            }
        }

        // Resolve queued tile URIs (direct GLTF handle or binary `.b3dm`/`.pnts`/`.i3dm`/`.cmpt` blob).
        let slot = pending.slot;
        let node_id = pending.node_id.clone();
        let root_tileset_url = pending.tileset_url.clone();
        let origin_llh = pending.origin_llh;
        let sse_threshold = pending.sse_threshold;
        let skip_levels = pending.skip_levels;
        let prefer_leaf_tiles = pending.prefer_leaf_tiles;
        let preload_hidden = pending.preload_hidden;
        let cache_mb = pending.cache_mb;
        let lighting = pending.lighting;
        let color_rules = pending.color_rules.clone();
        let mut expanded_max_depth = pending.max_depth;
        let mut any_resolved = false;
        let mut extra_pending: Vec<PendingTileGltf> = Vec::new();

        for (idx, item) in pending.pending_gltfs.iter_mut().enumerate() {
            if item.resolved {
                continue;
            }
            if item.handle.is_none() {
                let blob_magic: Option<[u8; 4]> = hub
                    .get_tiles3d_blob(&item.uri)
                    .and_then(|bytes| bytes.get(0..4)?.try_into().ok());
                if let Some(gltf_handle) = hub.resolve_gltf(&item.uri).cloned() {
                    item.handle = Some(gltf_handle);
                } else if blob_magic == Some(*b"b3dm") {
                    cache.extracted_b3dms.remove(&item.uri);
                    if let Some(owned_bytes) = hub.take_tiles3d_blob(&item.uri)
                        && let Ok(b3dm) = parse_b3dm_owned(owned_bytes)
                    {
                        let bt_attrs = extract_batch_table_first_attrs(b3dm.batch_table.as_ref());
                        if let Some(rule_col) = evaluate_color_rules(&color_rules, &bt_attrs) {
                            commands
                                .entity(item.entity)
                                .insert(Tiles3dBatchRuleTint(rule_col));
                        }
                        let rel = make_mem_glb_uri_path(&item.uri);
                        let len = b3dm.glb_bytes.len();
                        hub.mem_dir().insert_asset(Path::new(&rel), b3dm.glb_bytes);
                        cache.record_mem_glb_with_evict(rel.clone(), len, cache_mb, hub.mem_dir());
                        cache.extracted_b3dms.insert(
                            item.uri.clone(),
                            CachedExtractedB3dm {
                                mem_rel_path: rel.clone(),
                                batch_table: b3dm.batch_table,
                            },
                        );
                        if let Some(server) = asset_server.as_deref() {
                            item.handle = Some(load_gltf_with_gpu_textures(
                                server,
                                format!("mem://{rel}"),
                                RenderAssetUsages::RENDER_WORLD,
                            ));
                        } else {
                            item.resolved = true;
                            any_resolved = true;
                        }
                    } else {
                        item.resolved = true;
                    }
                } else if blob_magic == Some(*b"i3dm") {
                    cache.extracted_i3dms.remove(&item.uri);
                    if let Some(owned_bytes) = hub.take_tiles3d_blob(&item.uri)
                        && let Ok(i3dm) = parse_i3dm_owned(owned_bytes)
                        && queue_i3dm_instances(
                            &mut commands,
                            hub,
                            asset_server.as_deref(),
                            &mut cache,
                            &mut visual_registry,
                            &mut extra_pending,
                            item.entity,
                            &item.uri,
                            slot,
                            &node_id,
                            cache_mb,
                            idx,
                            0,
                            i3dm,
                            Some(&item.uri),
                        )
                    {
                        any_resolved = true;
                    }
                    item.resolved = true;
                } else if let Some(tile_bytes) = hub.get_tiles3d_blob(&item.uri) {
                    if tile_bytes.starts_with(b"pnts") {
                        if let Ok(pnts) = parse_pnts(tile_bytes) {
                            let pnts_mesh = build_pnts_mesh(&pnts, 0.08);
                            let pnts_aabb = pnts_mesh.get_aabb();
                            let pnts_tel =
                                crate::models::GpuOnlyMeshTelemetry::from_mesh(&pnts_mesh);
                            let mesh_handle = meshes.add(pnts_mesh);
                            let mut mat = StandardMaterial {
                                base_color: Color::WHITE,
                                unlit: true,
                                cull_mode: None,
                                ..default()
                            };
                            let tint =
                                evaluate_color_rules(&color_rules, &[]).unwrap_or(Color::WHITE);
                            apply_tiles3d_lighting_to_material(&mut mat, tint, &lighting);
                            let mat_handle = materials.add(mat);
                            let mut ecmd = commands.entity(item.entity);
                            ecmd.insert((
                                Mesh3d(mesh_handle),
                                MeshMaterial3d(mat_handle.clone()),
                                NotShadowCaster,
                            ));
                            if let Some(aabb) = pnts_aabb {
                                ecmd.insert(aabb);
                            }
                            if let Some(tel) = pnts_tel {
                                ecmd.insert(tel);
                            }
                            visual_registry.register_material(slot, &node_id, mat_handle);
                            any_resolved = true;
                        }
                        item.resolved = true;
                    } else if tile_bytes.starts_with(b"cmpt") {
                        if let Ok(chunks) = decode_cmpt_tiles(tile_bytes, 0) {
                            for (sub_i, chunk) in chunks.into_iter().enumerate() {
                                match chunk {
                                    DecodedTileChunk::Pnts(pnts) => {
                                        let pnts_mesh = build_pnts_mesh(&pnts, 0.08);
                                        let pnts_aabb = pnts_mesh.get_aabb();
                                        let pnts_tel =
                                            crate::models::GpuOnlyMeshTelemetry::from_mesh(
                                                &pnts_mesh,
                                            );
                                        let mesh_handle = meshes.add(pnts_mesh);
                                        let mut mat = StandardMaterial {
                                            base_color: Color::WHITE,
                                            unlit: true,
                                            cull_mode: None,
                                            ..default()
                                        };
                                        let tint = evaluate_color_rules(&color_rules, &[])
                                            .unwrap_or(Color::WHITE);
                                        apply_tiles3d_lighting_to_material(
                                            &mut mat, tint, &lighting,
                                        );
                                        let mat_handle = materials.add(mat);
                                        let mut sub_cmd = commands.spawn((
                                            Mesh3d(mesh_handle),
                                            MeshMaterial3d(mat_handle.clone()),
                                            Transform::IDENTITY,
                                            Visibility::Inherited,
                                            RenderLayers::layer(slot),
                                            NotShadowCaster,
                                            ChildOf(item.entity),
                                        ));
                                        if let Some(aabb) = pnts_aabb {
                                            sub_cmd.insert(aabb);
                                        }
                                        if let Some(tel) = pnts_tel {
                                            sub_cmd.insert(tel);
                                        }
                                        let sub_e = sub_cmd.id();
                                        visual_registry.register_child(slot, &node_id, sub_e);
                                        visual_registry
                                            .register_material(slot, &node_id, mat_handle);
                                        any_resolved = true;
                                    }
                                    DecodedTileChunk::B3dm(b3dm) => {
                                        let rel =
                                            make_mem_glb_sub_rel_path(slot, &node_id, idx, sub_i);
                                        let len = b3dm.glb_bytes.len();
                                        hub.mem_dir().insert_asset(Path::new(&rel), b3dm.glb_bytes);
                                        cache.record_mem_glb_with_evict(
                                            rel.clone(),
                                            len,
                                            cache_mb,
                                            hub.mem_dir(),
                                        );
                                        let sub_e = commands
                                            .spawn((
                                                Transform::IDENTITY,
                                                Visibility::Inherited,
                                                RenderLayers::layer(slot),
                                                TwinSceneEntity {
                                                    slot,
                                                    layer_id: node_id.clone(),
                                                    is_root: false,
                                                },
                                                Tiles3dChildMeshMarker {
                                                    slot,
                                                    node_id: node_id.clone(),
                                                    base_local_pos: Vec3::ZERO,
                                                    base_local_scale: Vec3::ONE,
                                                    monomer_culled: false,
                                                },
                                                ChildOf(item.entity),
                                            ))
                                            .id();
                                        visual_registry.register_child(slot, &node_id, sub_e);
                                        if let Some(server) = asset_server.as_deref() {
                                            extra_pending.push(PendingTileGltf {
                                                uri: format!("mem://{rel}"),
                                                entity: sub_e,
                                                handle: Some(load_gltf_with_gpu_textures(
                                                    server,
                                                    format!("mem://{rel}"),
                                                    RenderAssetUsages::RENDER_WORLD,
                                                )),
                                                resolved: false,
                                            });
                                        } else {
                                            any_resolved = true;
                                        }
                                    }
                                    DecodedTileChunk::I3dm(i3dm) => {
                                        if queue_i3dm_instances(
                                            &mut commands,
                                            hub,
                                            asset_server.as_deref(),
                                            &mut cache,
                                            &mut visual_registry,
                                            &mut extra_pending,
                                            item.entity,
                                            &item.uri,
                                            slot,
                                            &node_id,
                                            cache_mb,
                                            idx,
                                            sub_i,
                                            i3dm,
                                            None,
                                        ) {
                                            any_resolved = true;
                                        }
                                    }
                                }
                            }
                        }
                        item.resolved = true;
                    }
                } else if let Some(cached_b3dm) =
                    cache.get_extracted_b3dm(&item.uri, hub.mem_dir()).cloned()
                {
                    cache.touch_mem_glb(&cached_b3dm.mem_rel_path);
                    let bt_attrs =
                        extract_batch_table_first_attrs(cached_b3dm.batch_table.as_ref());
                    if let Some(rule_col) = evaluate_color_rules(&color_rules, &bt_attrs) {
                        commands
                            .entity(item.entity)
                            .insert(Tiles3dBatchRuleTint(rule_col));
                    }
                    if let Some(server) = asset_server.as_deref() {
                        item.handle = Some(load_gltf_with_gpu_textures(
                            server,
                            format!("mem://{}", cached_b3dm.mem_rel_path),
                            RenderAssetUsages::RENDER_WORLD,
                        ));
                    } else {
                        item.resolved = true;
                        any_resolved = true;
                    }
                } else if let Some(cached_i3dm) =
                    cache.get_extracted_i3dm(&item.uri, hub.mem_dir()).cloned()
                {
                    if let CachedI3dmSource::MemGlb(rel) = &cached_i3dm.source {
                        cache.touch_mem_glb(rel);
                    }
                    if queue_cached_i3dm_instances(
                        &mut commands,
                        hub,
                        asset_server.as_deref(),
                        &mut visual_registry,
                        &mut extra_pending,
                        item.entity,
                        slot,
                        &node_id,
                        &cached_i3dm,
                    ) {
                        any_resolved = true;
                    }
                    item.resolved = true;
                } else if item.uri != root_tileset_url
                    && let Some(sub_json_bytes) = hub.get_json_blob(&item.uri)
                {
                    let base_depth = tile_rts.get(item.entity).map_or(1, |rt| rt.depth + 1);
                    if base_depth <= 16
                        && let Ok(sub_tileset) = cache
                            .get_or_parse_tileset(&item.uri, sub_json_bytes)
                            .cloned()
                    {
                        let sub_max = base_depth.saturating_add(sub_tileset.max_hierarchy_depth());
                        expanded_max_depth = expanded_max_depth.max(sub_max);
                        for sub_entry in &sub_tileset.root.collect_content_entries() {
                            let sub_radius = sub_entry.bounding_volume.as_ref().map_or(0.0, |bv| {
                                bounding_volume_local_aabb(bv, origin_llh).1.length()
                            });
                            let sub_uri = resolve_relative_uri(&item.uri, &sub_entry.uri);
                            let sub_tf = tile_transform_to_enu(
                                &sub_entry.transform,
                                origin_llh,
                                Vec3::ZERO,
                                &sub_tileset.gltf_up_axis,
                            );
                            let sub_entity = commands
                                .spawn((
                                    sub_tf,
                                    Visibility::Inherited,
                                    RenderLayers::layer(slot),
                                    TwinSceneEntity {
                                        slot,
                                        layer_id: node_id.clone(),
                                        is_root: false,
                                    },
                                    Tiles3dChildMeshMarker {
                                        slot,
                                        node_id: node_id.clone(),
                                        base_local_pos: sub_tf.translation,
                                        base_local_scale: sub_tf.scale,
                                        monomer_culled: false,
                                    },
                                    Tiles3dNodeRuntime {
                                        slot,
                                        node_id: node_id.clone(),
                                        geometric_error: sub_entry.geometric_error,
                                        depth: base_depth.saturating_add(sub_entry.depth),
                                        max_depth: expanded_max_depth,
                                        skip_levels,
                                        prefer_leaf_tiles,
                                        preload_hidden,
                                        sse_threshold,
                                        lighting,
                                        material: None,
                                        base_tint: Color::WHITE,
                                        is_leaf: sub_entry.is_leaf,
                                    },
                                    Tiles3dLodExt {
                                        bounding_radius: sub_radius,
                                        refine_add: sub_entry.refine == TileRefine::Add,
                                    },
                                    ChildOf(item.entity),
                                ))
                                .id();
                            visual_registry.register_child(slot, &node_id, sub_entity);
                            extra_pending.push(PendingTileGltf {
                                uri: sub_uri,
                                entity: sub_entity,
                                handle: None,
                                resolved: false,
                            });
                        }
                        any_resolved = true;
                    }
                    item.resolved = true;
                }
            }
        }

        if expanded_max_depth > pending.max_depth {
            pending.max_depth = expanded_max_depth;
        }
        if !extra_pending.is_empty() {
            pending.pending_gltfs.extend(extra_pending);
        }

        for item in &mut pending.pending_gltfs {
            if item.resolved {
                continue;
            }
            if let (Some(gltf_handle), Some(server)) =
                (item.handle.as_ref(), asset_server.as_deref())
            {
                match server.load_state(gltf_handle.id()) {
                    LoadState::Loaded => {
                        if let Some(gltf) = gltfs.as_deref().and_then(|g| g.get(gltf_handle))
                            && let Some(scene) =
                                gltf.default_scene.as_ref().or_else(|| gltf.scenes.first())
                        {
                            commands
                                .entity(item.entity)
                                .try_insert(WorldAssetRoot(scene.clone()));
                            any_resolved = true;
                        }
                        item.resolved = true;
                    }
                    LoadState::Failed(_) => {
                        item.resolved = true;
                    }
                    LoadState::NotLoaded | LoadState::Loading => {}
                }
            }
        }

        if any_resolved && let Some(proxy) = pending.proxy_entity.take() {
            commands.entity(proxy).try_despawn();
        }
    }

    let cache_bytes = cache.total_mem_bytes();
    if stats.cache_bytes_used != cache_bytes {
        stats.cache_bytes_used = cache_bytes;
    }
}

#[derive(Component, Clone, Copy)]
pub struct Tiles3dBatchRuleTint(pub Color);

/// Extended OGC 3D Tiles bounding-volume & refinement metadata attached alongside [`Tiles3dNodeRuntime`].
#[derive(Component, Debug, Clone, Copy)]
pub struct Tiles3dLodExt {
    /// Bounding volume half-diagonal radius in meters used for surface-distance SSE evaluation.
    pub bounding_radius: f32,
    /// True when tile uses `TileRefine::Add` (additive refinement keeps coarse parent visible).
    pub refine_add: bool,
}

#[derive(Component, Clone, Copy)]
pub struct Tiles3dDescendantBaseColor(pub Color);

fn extract_batch_table_first_attrs(bt: Option<&JsonValue>) -> Vec<(String, JsonValue)> {
    let Some(JsonValue::Object(map)) = bt else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(map.len());
    for (k, v) in map {
        let sample = match v {
            JsonValue::Array(arr) => arr.first().cloned().unwrap_or(JsonValue::Null),
            other => other.clone(),
        };
        out.push((k.clone(), sample));
    }
    out
}

#[derive(Default)]
struct NodeLodInfo {
    has_coarse_parent: bool,
    has_leaf_child: bool,
    min_visible_coarse_depth: Option<u32>,
}

/// Evaluates SSE-based LOD visibility, lighting overrides, descendant `.b3dm` material tinting,
/// and **E7** draw-call budget across active `Tiles3d` nodes.
#[allow(clippy::too_many_arguments, clippy::type_complexity)]
pub fn update_tiles3d_lod_and_lighting(
    mut commands: Commands,
    mut stats: ResMut<Tiles3dRuntimeStats>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    cameras: Query<
        (
            Option<&Camera>,
            &GlobalTransform,
            &Projection,
            Option<&RenderLayers>,
        ),
        With<Camera3d>,
    >,
    children_q: Query<&Children>,
    sub_tile_q: Query<(), With<Tiles3dNodeRuntime>>,
    mut desc_mat_q: Query<(
        &mut MeshMaterial3d<StandardMaterial>,
        Option<&Tiles3dDescendantBaseColor>,
        Option<&RenderLayers>,
    )>,
    mut tiles: Query<(
        Entity,
        &mut Visibility,
        &GlobalTransform,
        &Tiles3dNodeRuntime,
        Option<&Tiles3dChildMeshMarker>,
        Option<&Tiles3dBatchRuleTint>,
        Option<&Tiles3dLodExt>,
    )>,
) {
    if tiles.is_empty() {
        if stats.active_draw_calls != 0 || stats.max_hierarchy_depth != 0 || stats.draw_call_warning
        {
            stats.update_draw_calls(0, 0);
        }
        return;
    }

    let mut visible_count = 0_u32;
    let mut max_depth = 0_u32;
    let mut lod_by_node: HashMap<usize, HashMap<String, NodeLodInfo>> = HashMap::new();
    let mut cached_sse: HashMap<Entity, (f32, f32)> = HashMap::new();

    for (entity, _, tile_gt, rt, _, _, lod_ext) in &tiles {
        max_depth = max_depth.max(rt.max_depth);

        let mut cam_dist = 20.0_f32;
        let mut fov_y = 0.8_f32;
        let mut viewport_h = 720.0_f32;
        let bounding_r = lod_ext.map_or(0.0, |e| e.bounding_radius.max(0.0));
        for (cam_opt, cam_gt, proj, cam_layers) in &cameras {
            let layer_match =
                cam_layers.is_none_or(|rl| rl.intersects(&RenderLayers::layer(rt.slot)));
            if !layer_match {
                continue;
            }
            let center_dist = cam_gt.translation().distance(tile_gt.translation());
            cam_dist = (center_dist - bounding_r).max(0.25);
            if let Some(vp_sz) = cam_opt.and_then(Camera::logical_viewport_size) {
                viewport_h = vp_sz.y.max(100.0);
            }
            if let Projection::Perspective(p) = proj {
                fov_y = p.fov;
            }
            break;
        }

        let sse = compute_tile_sse(rt.geometric_error, viewport_h, cam_dist, fov_y);
        cached_sse.insert(entity, (cam_dist, sse));

        let slot_map = lod_by_node.entry(rt.slot).or_default();
        let info = if let Some(existing) = slot_map.get_mut(rt.node_id.as_str()) {
            existing
        } else {
            slot_map.entry(rt.node_id.clone()).or_default()
        };
        if rt.is_leaf {
            info.has_leaf_child = true;
        } else {
            info.has_coarse_parent = true;
            let skipped = rt.prefer_leaf_tiles
                || (rt.skip_levels && rt.depth == 0 && cam_dist < 25.0 && rt.max_depth > 1);
            if !skipped && sse < rt.sse_threshold {
                info.min_visible_coarse_depth = Some(
                    info.min_visible_coarse_depth
                        .map_or(rt.depth, |d| d.min(rt.depth)),
                );
            }
        }
    }

    let mut desc_stack: Vec<Entity> = Vec::new();
    for (entity, mut vis, _, rt, marker, rule_tint, lod_ext) in &mut tiles {
        let (cam_dist, sse) = cached_sse.get(&entity).copied().unwrap_or((20.0, 0.0));
        let info = lod_by_node
            .get(&rt.slot)
            .and_then(|m| m.get(rt.node_id.as_str()))
            .map(|i| {
                (
                    i.has_coarse_parent,
                    i.has_leaf_child,
                    i.min_visible_coarse_depth,
                )
            })
            .unwrap_or((false, false, None));
        let (has_coarse_parent, has_leaf_child, min_visible_coarse_depth) = info;
        let refine_add = lod_ext.is_some_and(|e| e.refine_add);

        let show = if rt.is_leaf {
            if !has_coarse_parent || rt.max_depth <= 1 || rt.prefer_leaf_tiles {
                true
            } else {
                min_visible_coarse_depth.is_none() || sse >= rt.sse_threshold
            }
        } else if refine_add {
            true
        } else {
            let has_children = rt.max_depth > rt.depth + 1 || has_leaf_child;
            let skipped = rt.prefer_leaf_tiles
                || (rt.skip_levels && rt.depth == 0 && cam_dist < 25.0 && rt.max_depth > 1);
            if !has_children {
                true
            } else if skipped {
                false
            } else {
                sse < rt.sse_threshold && min_visible_coarse_depth == Some(rt.depth)
            }
        };

        let monomer_culled = marker.is_some_and(|m| m.monomer_culled);
        let effective_show = show && !monomer_culled;
        let target_vis = if effective_show {
            visible_count += 1;
            Visibility::Inherited
        } else {
            Visibility::Hidden
        };
        if *vis != target_vis {
            *vis = target_vis;
        }

        let effective_tint = rule_tint.map_or(rt.base_tint, |t| t.0);
        if let Some(mat_h) = rt.material.as_ref() {
            let (target_color, target_alpha_mode) =
                resolve_tiles3d_lighting_color_and_alpha(effective_tint, &rt.lighting);
            if let Some(cur) = materials.get(mat_h)
                && (cur.base_color != target_color || cur.alpha_mode != target_alpha_mode)
                && let Some(mut mat) = materials.get_mut(mat_h)
            {
                mat.base_color = target_color;
                mat.alpha_mode = target_alpha_mode;
            }
        } else if effective_show {
            let slot_layer = RenderLayers::layer(rt.slot);
            desc_stack.clear();
            if let Ok(direct_children) = children_q.get(entity) {
                desc_stack.extend(direct_children.iter());
            }
            while let Some(desc) = desc_stack.pop() {
                // Do not traverse into nested child `Tiles3dNodeRuntime` sub-tiles; each tile owns its own
                // tint/lighting rules so parent/child tiles cannot ping-pong `AssetEvent::Modified`.
                if sub_tile_q.contains(desc) {
                    continue;
                }
                if let Ok(grand_children) = children_q.get(desc) {
                    desc_stack.extend(grand_children.iter());
                }
                let Ok((mut mat3d, orig_col, existing_rl)) = desc_mat_q.get_mut(desc) else {
                    continue;
                };
                if existing_rl.is_none_or(|rl| *rl != slot_layer) {
                    commands.entity(desc).insert(slot_layer.clone());
                }
                let compute_target = |base_col: Color| {
                    let combined_tint = if rule_tint.is_some() {
                        let bs = base_col.to_srgba();
                        let ts = effective_tint.to_srgba();
                        Color::srgba(
                            bs.red * ts.red,
                            bs.green * ts.green,
                            bs.blue * ts.blue,
                            bs.alpha * ts.alpha,
                        )
                    } else {
                        base_col
                    };
                    resolve_tiles3d_lighting_color_and_alpha(combined_tint, &rt.lighting)
                };
                if let Some(saved) = orig_col {
                    let (target_color, target_alpha_mode) = compute_target(saved.0);
                    if let Some(cur) = materials.get(&mat3d.0)
                        && (cur.base_color != target_color || cur.alpha_mode != target_alpha_mode)
                        && let Some(mut mat) = materials.get_mut(&mat3d.0)
                    {
                        mat.base_color = target_color;
                        mat.alpha_mode = target_alpha_mode;
                    }
                } else if let Some(mut orig_mat) = materials.get(&mat3d.0).cloned() {
                    let base_col = orig_mat.base_color;
                    let (target_color, target_alpha_mode) = compute_target(base_col);
                    orig_mat.base_color = target_color;
                    orig_mat.alpha_mode = target_alpha_mode;
                    let cloned_h = materials.add(orig_mat);
                    mat3d.0 = cloned_h;
                    commands
                        .entity(desc)
                        .insert(Tiles3dDescendantBaseColor(base_col));
                }
            }
        }
    }

    let next_warning = visible_count > TILES3D_DRAW_CALL_WARN_THRESHOLD;
    if stats.active_draw_calls != visible_count
        || stats.max_hierarchy_depth != max_depth
        || stats.draw_call_warning != next_warning
    {
        stats.update_draw_calls(visible_count, max_depth);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn push_u32(buf: &mut Vec<u8>, v: u32) {
        buf.extend_from_slice(&v.to_le_bytes());
    }

    #[test]
    fn parses_real_sample_tileset_fixture_and_oblique_glb_from_kits_assets() {
        let tileset_path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../backend\u{200c}/kits/assets/tileset.json"
        );
        let bytes = std::fs::read(tileset_path).expect("sample tileset.json fixture present");
        let parsed = parse_tileset_json(&bytes).expect("valid sample tileset.json");
        assert_eq!(parsed.asset_version, "1.0");
        assert_eq!(parsed.gltf_up_axis, "Y");
        assert_eq!(parsed.max_hierarchy_depth(), 2);
        let entries = parsed.root.collect_content_entries();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].uri, "tiles/oblique_sample.glb");
        assert_eq!(
            resolve_relative_uri("/kits/assets/tileset.json", &entries[0].uri),
            "/kits/assets/tiles/oblique_sample.glb"
        );

        let glb_path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../backend\u{200c}/kits/assets/tiles/oblique_sample.glb"
        );
        let glb = std::fs::read(glb_path).expect("oblique_sample.glb fixture present");
        assert!(glb.len() >= 28);
        assert!(glb.starts_with(b"glTF\x02\x00\x00\x00"));
        let total_len = u32::from_le_bytes([glb[8], glb[9], glb[10], glb[11]]) as usize;
        assert_eq!(total_len, glb.len());
        let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
        assert_eq!(&glb[16..20], b"JSON");
        let json_val = parse_json(&glb[20..20 + json_len]).expect("valid glTF JSON chunk");
        assert_eq!(
            json_val
                .get("asset")
                .and_then(|a| a.get("version"))
                .and_then(JsonValue::as_str),
            Some("2.0")
        );
    }

    #[test]
    fn decodes_b3dm_pnts_i3dm_and_cmpt_without_unsafe() {
        // 1. B3DM with obj3 magic normalization
        let ft_json = br#"{"RTC_CENTER":[10.0,20.0,30.0]}   "#;
        let bt_json = br#"{"height":[12.5]} "#;
        let fake_glb = b"obj3\x02\x00\x00\x00\x14\x00\x00\x00\x00\x00\x00\x00";
        let mut b3dm = Vec::new();
        b3dm.extend_from_slice(b"b3dm");
        push_u32(&mut b3dm, 1);
        push_u32(
            &mut b3dm,
            (28 + ft_json.len() + bt_json.len() + fake_glb.len()) as u32,
        );
        push_u32(&mut b3dm, ft_json.len() as u32);
        push_u32(&mut b3dm, 0);
        push_u32(&mut b3dm, bt_json.len() as u32);
        push_u32(&mut b3dm, 0);
        b3dm.extend_from_slice(ft_json);
        b3dm.extend_from_slice(bt_json);
        b3dm.extend_from_slice(fake_glb);

        let decoded_b3dm = parse_b3dm(&b3dm).expect("valid b3dm");
        assert_eq!(decoded_b3dm.rtc_center, Some([10.0, 20.0, 30.0]));
        assert!(decoded_b3dm.glb_bytes.starts_with(b"glTF\x02"));

        // 2. PNTS with 2 points
        let pnts_ft =
            br#"{"POINTS_LENGTH":2,"POSITION":{"byteOffset":0},"RGB":{"byteOffset":24}}   "#;
        let mut pnts_bin = Vec::new();
        for f in [0.0_f32, 1.0, 2.0, 3.0, 4.0, 5.0] {
            pnts_bin.extend_from_slice(&f.to_le_bytes());
        }
        pnts_bin.extend_from_slice(&[255, 0, 0, 0, 255, 0]);
        let mut pnts = Vec::new();
        pnts.extend_from_slice(b"pnts");
        push_u32(&mut pnts, 1);
        push_u32(&mut pnts, (28 + pnts_ft.len() + pnts_bin.len()) as u32);
        push_u32(&mut pnts, pnts_ft.len() as u32);
        push_u32(&mut pnts, pnts_bin.len() as u32);
        push_u32(&mut pnts, 0);
        push_u32(&mut pnts, 0);
        pnts.extend_from_slice(pnts_ft);
        pnts.extend_from_slice(&pnts_bin);

        let decoded_pnts = parse_pnts(&pnts).expect("valid pnts");
        assert_eq!(decoded_pnts.points_length, 2);
        let pnts_mesh = build_pnts_mesh(&decoded_pnts, 0.1);
        assert_eq!(pnts_mesh.count_vertices(), 8);
        assert_eq!(pnts_mesh.asset_usage, RenderAssetUsages::RENDER_WORLD);

        // 3. I3DM with URI
        let i3dm_ft = br#"{"INSTANCES_LENGTH":1,"POSITION":{"byteOffset":0}}   "#;
        let mut i3dm_bin = Vec::new();
        for f in [1.0_f32, 2.0, 3.0] {
            i3dm_bin.extend_from_slice(&f.to_le_bytes());
        }
        let uri = b"tree.glb";
        let mut i3dm = Vec::new();
        i3dm.extend_from_slice(b"i3dm");
        push_u32(&mut i3dm, 1);
        push_u32(
            &mut i3dm,
            (32 + i3dm_ft.len() + i3dm_bin.len() + uri.len()) as u32,
        );
        push_u32(&mut i3dm, i3dm_ft.len() as u32);
        push_u32(&mut i3dm, i3dm_bin.len() as u32);
        push_u32(&mut i3dm, 0);
        push_u32(&mut i3dm, 0);
        push_u32(&mut i3dm, 0); // gltfFormat = URI
        i3dm.extend_from_slice(i3dm_ft);
        i3dm.extend_from_slice(&i3dm_bin);
        i3dm.extend_from_slice(uri);

        let decoded_i3dm = parse_i3dm(&i3dm).expect("valid i3dm");
        assert_eq!(decoded_i3dm.instances_length, 1);
        assert_eq!(
            decoded_i3dm.gltf_source,
            I3dmGltfSource::Uri("tree.glb".to_owned())
        );

        // 4. CMPT wrapping b3dm + pnts
        let mut cmpt = Vec::new();
        cmpt.extend_from_slice(b"cmpt");
        push_u32(&mut cmpt, 1);
        push_u32(&mut cmpt, (16 + b3dm.len() + pnts.len()) as u32);
        push_u32(&mut cmpt, 2);
        cmpt.extend_from_slice(&b3dm);
        cmpt.extend_from_slice(&pnts);
        let chunks = decode_cmpt_tiles(&cmpt, 0).expect("valid cmpt");
        assert_eq!(chunks.len(), 2);
    }

    #[test]
    fn evaluates_color_rules_e7_threshold_and_ecef_to_enu() {
        let rules = vec![
            TwinTilesColorRule {
                expression: "${height} >= 50".to_owned(),
                color: "#ef4444".to_owned(),
            },
            TwinTilesColorRule {
                expression: "default".to_owned(),
                color: "#38bdf8".to_owned(),
            },
        ];
        let attrs_high = vec![("height".to_owned(), JsonValue::Number(75.0))];
        let col_high = evaluate_color_rules(&rules, &attrs_high).expect("rule match");
        assert!(col_high.to_srgba().red > 0.8);

        let attrs_low = vec![("height".to_owned(), JsonValue::Number(10.0))];
        let col_low = evaluate_color_rules(&rules, &attrs_low).expect("default match");
        assert!(col_low.to_srgba().blue > 0.8);

        let mut stats = Tiles3dRuntimeStats::default();
        stats.update_draw_calls(1000, 3);
        assert!(!stats.draw_call_warning);
        stats.update_draw_calls(1001, 3);
        assert!(stats.draw_call_warning);

        // ECEF origin roundtrip -> (0, 0, 0)
        let origin: [f64; 3] = [120.0, 30.28, 12.0];
        let lat = origin[1].to_radians();
        let lon = origin[0].to_radians();
        let n: f64 = 6_378_137.0 / (1.0 - 6.694_379_990_141_316e-3 * lat.sin().powi(2)).sqrt();
        let ecef = [
            (n + origin[2]) * lat.cos() * lon.cos(),
            (n + origin[2]) * lat.cos() * lon.sin(),
            (n * (1.0 - 6.694_379_990_141_316e-3) + origin[2]) * lat.sin(),
        ];
        let local = ecef_to_enu_vec3(ecef, origin);
        assert!(local.length() < 1e-3);
    }

    #[test]
    fn sanitizes_nan_in_apply_tiles3d_lighting_to_material() {
        let mut mat = StandardMaterial::default();
        let cfg = Tiles3dLightingConfig {
            opacity: f32::NAN,
            exposure: f32::NAN,
            independent_lighting: true,
            env_intensity: f32::NAN,
            sun_intensity: f32::NAN,
            brightness: f32::NAN,
            contrast: f32::NAN,
            hue: f32::NAN,
            value: f32::NAN,
            saturation: f32::NAN,
        };
        apply_tiles3d_lighting_to_material(&mut mat, Color::srgba(0.5, 0.25, 0.75, 0.9), &cfg);
        let s = mat.base_color.to_srgba();
        assert!(
            s.red.is_finite() && s.green.is_finite() && s.blue.is_finite() && s.alpha.is_finite(),
            "expected finite base_color channels, got {s:?}"
        );
        assert!((s.alpha - 0.9).abs() < 1e-4);
    }

    #[test]
    fn update_tiles3d_lod_shows_coarse_at_far_distance_and_leaf_at_near_distance() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Tiles3dRuntimeStats>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.add_systems(Update, update_tiles3d_lod_and_lighting);

        let cam_entity = app
            .world_mut()
            .spawn((
                Camera3d::default(),
                Projection::Perspective(PerspectiveProjection::default()),
                GlobalTransform::from_xyz(0.0, 0.0, 10_000.0),
            ))
            .id();

        let coarse = app
            .world_mut()
            .spawn((
                Visibility::Inherited,
                GlobalTransform::IDENTITY,
                Tiles3dNodeRuntime {
                    slot: 0,
                    node_id: "tiles-lod".to_owned(),
                    geometric_error: 32.0,
                    depth: 0,
                    max_depth: 2,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    sse_threshold: 16.0,
                    lighting: Tiles3dLightingConfig::default(),
                    material: None,
                    base_tint: Color::WHITE,
                    is_leaf: false,
                },
            ))
            .id();
        let leaf = app
            .world_mut()
            .spawn((
                Visibility::Inherited,
                GlobalTransform::IDENTITY,
                Tiles3dNodeRuntime {
                    slot: 0,
                    node_id: "tiles-lod".to_owned(),
                    geometric_error: 0.0,
                    depth: 1,
                    max_depth: 2,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    sse_threshold: 16.0,
                    lighting: Tiles3dLightingConfig::default(),
                    material: None,
                    base_tint: Color::WHITE,
                    is_leaf: true,
                },
            ))
            .id();
        let single_level_leaf = app
            .world_mut()
            .spawn((
                Visibility::Hidden,
                GlobalTransform::IDENTITY,
                Tiles3dNodeRuntime {
                    slot: 0,
                    node_id: "tiles-single".to_owned(),
                    geometric_error: 0.0,
                    depth: 0,
                    max_depth: 1,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    sse_threshold: 16.0,
                    lighting: Tiles3dLightingConfig::default(),
                    material: None,
                    base_tint: Color::WHITE,
                    is_leaf: true,
                },
            ))
            .id();

        // Far distance (10,000 m): coarse visible, leaf hidden, single-level leaf visible
        app.update();
        assert_eq!(
            *app.world().entity(coarse).get::<Visibility>().expect("vis"),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world().entity(leaf).get::<Visibility>().expect("vis"),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world()
                .entity(single_level_leaf)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Inherited
        );

        // Near distance (20 m): coarse hidden, leaf visible
        *app.world_mut()
            .entity_mut(cam_entity)
            .get_mut::<GlobalTransform>()
            .expect("cam tf") = GlobalTransform::from_xyz(0.0, 0.0, 20.0);
        app.update();
        assert_eq!(
            *app.world().entity(coarse).get::<Visibility>().expect("vis"),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world().entity(leaf).get::<Visibility>().expect("vis"),
            Visibility::Inherited
        );
    }

    #[test]
    fn poll_pending_tiles3d_spawns_all_cmpt_chunks_and_i3dm_instances() {
        // Build two distinct embedded b3dm payloads
        let make_b3dm = |marker: u8| -> Vec<u8> {
            let fake_glb = [
                b'g', b'l', b'T', b'F', 2, 0, 0, 0, 12, 0, 0, 0, marker, 0, 0, 0,
            ];
            let mut b3dm = Vec::new();
            b3dm.extend_from_slice(b"b3dm");
            push_u32(&mut b3dm, 1);
            push_u32(&mut b3dm, (28 + fake_glb.len()) as u32);
            push_u32(&mut b3dm, 0);
            push_u32(&mut b3dm, 0);
            push_u32(&mut b3dm, 0);
            push_u32(&mut b3dm, 0);
            b3dm.extend_from_slice(&fake_glb);
            b3dm
        };
        let b3dm_a = make_b3dm(1);
        let b3dm_b = make_b3dm(2);

        // Build 1-point pnts
        let pnts_ft = br#"{"POINTS_LENGTH":1,"POSITION":{"byteOffset":0}}   "#;
        let mut pnts_bin = Vec::new();
        for f in [0.0_f32, 1.0, 0.0] {
            pnts_bin.extend_from_slice(&f.to_le_bytes());
        }
        let mut pnts = Vec::new();
        pnts.extend_from_slice(b"pnts");
        push_u32(&mut pnts, 1);
        push_u32(&mut pnts, (28 + pnts_ft.len() + pnts_bin.len()) as u32);
        push_u32(&mut pnts, pnts_ft.len() as u32);
        push_u32(&mut pnts, pnts_bin.len() as u32);
        push_u32(&mut pnts, 0);
        push_u32(&mut pnts, 0);
        pnts.extend_from_slice(pnts_ft);
        pnts.extend_from_slice(&pnts_bin);

        // Build 2-instance i3dm with embedded GLB
        let i3dm_ft = br#"{"INSTANCES_LENGTH":2,"POSITION":{"byteOffset":0}}   "#;
        let mut i3dm_bin = Vec::new();
        for f in [1.0_f32, 2.0, 3.0, 4.0, 5.0, 6.0] {
            i3dm_bin.extend_from_slice(&f.to_le_bytes());
        }
        let emb_glb = b"glTF\x02\x00\x00\x00\x10\x00\x00\x00\x03\x00\x00\x00";
        let mut i3dm = Vec::new();
        i3dm.extend_from_slice(b"i3dm");
        push_u32(&mut i3dm, 1);
        push_u32(
            &mut i3dm,
            (32 + i3dm_ft.len() + i3dm_bin.len() + emb_glb.len()) as u32,
        );
        push_u32(&mut i3dm, i3dm_ft.len() as u32);
        push_u32(&mut i3dm, i3dm_bin.len() as u32);
        push_u32(&mut i3dm, 0);
        push_u32(&mut i3dm, 0);
        push_u32(&mut i3dm, 1); // embedded GLB
        i3dm.extend_from_slice(i3dm_ft);
        i3dm.extend_from_slice(&i3dm_bin);
        i3dm.extend_from_slice(emb_glb);

        // Composite CMPT holding b3dm_a + b3dm_b + pnts + i3dm
        let mut cmpt = Vec::new();
        cmpt.extend_from_slice(b"cmpt");
        push_u32(&mut cmpt, 1);
        push_u32(
            &mut cmpt,
            (16 + b3dm_a.len() + b3dm_b.len() + pnts.len() + i3dm.len()) as u32,
        );
        push_u32(&mut cmpt, 4);
        cmpt.extend_from_slice(&b3dm_a);
        cmpt.extend_from_slice(&b3dm_b);
        cmpt.extend_from_slice(&pnts);
        cmpt.extend_from_slice(&i3dm);

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        let mem_dir = bevy::asset::io::memory::Dir::default();
        let mut hub = BinaryAssetHub::with_dir(mem_dir.clone());
        let mut pending_blobs = HashMap::from([
            (
                "mem://multi.cmpt".to_owned(),
                ("application/octet-stream".to_owned(), cmpt),
            ),
            (
                "mem://solo.i3dm".to_owned(),
                ("application/octet-stream".to_owned(), i3dm),
            ),
        ]);
        let mut init_images = Assets::<Image>::default();
        hub.ingest_pending_assets(&mut pending_blobs, &HashMap::new(), None, &mut init_images);

        app.insert_resource(hub);
        app.init_resource::<Tiles3dRuntimeCache>();
        app.init_resource::<Tiles3dRuntimeStats>();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.add_systems(Update, poll_pending_tiles3d);

        let cmpt_root = app.world_mut().spawn_empty().id();
        let cmpt_tile = app.world_mut().spawn(ChildOf(cmpt_root)).id();
        app.world_mut()
            .entity_mut(cmpt_root)
            .insert(PendingTiles3d {
                slot: 0,
                node_id: "cmpt-node".to_owned(),
                tileset_url: "mem://multi.cmpt".to_owned(),
                origin_llh: [0.0, 0.0, 0.0],
                offset_enu: Vec3::ZERO,
                sse_threshold: 16.0,
                skip_levels: false,
                prefer_leaf_tiles: false,
                preload_hidden: false,
                cache_mb: 64,
                lighting: Tiles3dLightingConfig::default(),
                color_rules: Vec::new(),
                visible: true,
                tileset_parsed: true,
                proxy_entity: None,
                pending_gltfs: vec![PendingTileGltf {
                    uri: "mem://multi.cmpt".to_owned(),
                    entity: cmpt_tile,
                    handle: None,
                    resolved: false,
                }],
                max_depth: 1,
            });

        let i3dm_root = app.world_mut().spawn_empty().id();
        let i3dm_tile = app.world_mut().spawn(ChildOf(i3dm_root)).id();
        app.world_mut()
            .entity_mut(i3dm_root)
            .insert(PendingTiles3d {
                slot: 0,
                node_id: "i3dm-node".to_owned(),
                tileset_url: "mem://solo.i3dm".to_owned(),
                origin_llh: [0.0, 0.0, 0.0],
                offset_enu: Vec3::ZERO,
                sse_threshold: 16.0,
                skip_levels: false,
                prefer_leaf_tiles: false,
                preload_hidden: false,
                cache_mb: 64,
                lighting: Tiles3dLightingConfig::default(),
                color_rules: Vec::new(),
                visible: true,
                tileset_parsed: true,
                proxy_entity: None,
                pending_gltfs: vec![PendingTileGltf {
                    uri: "mem://solo.i3dm".to_owned(),
                    entity: i3dm_tile,
                    handle: None,
                    resolved: false,
                }],
                max_depth: 1,
            });

        app.update();

        // Both b3dm chunks + i3dm embedded GLB must be written into mem_dir (not just the first b3dm)
        assert!(
            mem_dir
                .get_asset(Path::new("tiles3d/slot_0_cmpt_node_0_sub_0.glb"))
                .is_some(),
            "first b3dm chunk in cmpt must be loaded into mem_dir"
        );
        assert!(
            mem_dir
                .get_asset(Path::new("tiles3d/slot_0_cmpt_node_0_sub_1.glb"))
                .is_some(),
            "second b3dm chunk in cmpt must also be loaded into mem_dir"
        );
        assert!(
            mem_dir
                .get_asset(Path::new("tiles3d/slot_0_cmpt_node_0_sub_3.glb"))
                .is_some(),
            "i3dm chunk in cmpt must be loaded into mem_dir"
        );
        assert!(
            mem_dir
                .get_asset(Path::new("tiles3d/slot_0_i3dm_node_0_sub_0.glb"))
                .is_some(),
            "standalone i3dm embedded GLB must be loaded into mem_dir"
        );

        // Verify cmpt_tile spawned 5 children: 2 b3dm + 1 pnts + 2 i3dm instances
        let cmpt_children: Vec<Entity> = app
            .world()
            .entity(cmpt_tile)
            .get::<Children>()
            .expect("cmpt children")
            .iter()
            .collect();
        assert_eq!(cmpt_children.len(), 5);

        // Verify standalone i3dm_tile spawned 2 instance children with matching translations
        let i3dm_children: Vec<Entity> = app
            .world()
            .entity(i3dm_tile)
            .get::<Children>()
            .expect("i3dm instance children")
            .iter()
            .collect();
        assert_eq!(i3dm_children.len(), 2);
        let t0 = app
            .world()
            .entity(i3dm_children[0])
            .get::<Transform>()
            .expect("tf0")
            .translation;
        let t1 = app
            .world()
            .entity(i3dm_children[1])
            .get::<Transform>()
            .expect("tf1")
            .translation;
        assert!((t0 - Vec3::new(1.0, 2.0, 3.0)).length() < 1e-4);
        assert!((t1 - Vec3::new(4.0, 5.0, 6.0)).length() < 1e-4);
    }

    #[test]
    fn two_level_tileset_nonzero_leaf_err_derives_is_leaf_and_hides_far() {
        let tileset_json = br#"{
            "asset": { "version": "1.0" },
            "geometricError": 64.0,
            "root": {
                "boundingVolume": { "box": [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10] },
                "geometricError": 32.0,
                "refine": "REPLACE",
                "content": { "uri": "coarse.glb" },
                "children": [
                    {
                        "boundingVolume": { "box": [0, 0, 0, 5, 0, 0, 0, 5, 0, 0, 0, 5] },
                        "geometricError": 0.5,
                        "content": { "uri": "leaf.glb" }
                    }
                ]
            }
        }"#;

        let parsed = parse_tileset_json(tileset_json).expect("valid 2-level tileset");
        let entries = parsed.root.collect_content_entries();
        assert_eq!(entries.len(), 2);
        assert!(
            !entries[0].is_leaf,
            "coarse root with child must not be leaf"
        );
        assert!(
            entries[1].is_leaf,
            "deepest child with geometricError 0.5 must derive is_leaf = true"
        );

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        let mem_dir = bevy::asset::io::memory::Dir::default();
        let mut hub = BinaryAssetHub::with_dir(mem_dir);
        let mut pending_blobs = HashMap::from([(
            "mem://two_level/tileset.json".to_owned(),
            ("application/json".to_owned(), tileset_json.to_vec()),
        )]);
        let mut init_images = Assets::<Image>::default();
        hub.ingest_pending_assets(&mut pending_blobs, &HashMap::new(), None, &mut init_images);

        app.insert_resource(hub);
        app.init_resource::<Tiles3dRuntimeCache>();
        app.init_resource::<Tiles3dRuntimeStats>();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.add_systems(
            Update,
            (
                poll_pending_tiles3d,
                update_tiles3d_lod_and_lighting.after(poll_pending_tiles3d),
            ),
        );

        app.world_mut().spawn((
            Camera3d::default(),
            Projection::Perspective(PerspectiveProjection::default()),
            GlobalTransform::from_xyz(0.0, 0.0, 10_000.0),
        ));

        app.world_mut().spawn(PendingTiles3d {
            slot: 0,
            node_id: "tiles-leaf-err".to_owned(),
            tileset_url: "mem://two_level/tileset.json".to_owned(),
            origin_llh: [0.0, 0.0, 0.0],
            offset_enu: Vec3::ZERO,
            sse_threshold: 16.0,
            skip_levels: false,
            prefer_leaf_tiles: false,
            preload_hidden: false,
            cache_mb: 64,
            lighting: Tiles3dLightingConfig::default(),
            color_rules: Vec::new(),
            visible: true,
            tileset_parsed: false,
            proxy_entity: None,
            pending_gltfs: Vec::new(),
            max_depth: 1,
        });

        // Update twice so newly spawned tile Transforms propagate to GlobalTransform before LOD check
        app.update();
        app.update();

        let mut query = app
            .world_mut()
            .query::<(&Tiles3dNodeRuntime, &Visibility)>();
        let mut coarse_vis = None;
        let mut leaf_vis = None;
        for (rt, vis) in query.iter(app.world()) {
            if rt.depth == 0 {
                assert!(!rt.is_leaf);
                coarse_vis = Some(*vis);
            } else if rt.depth == 1 {
                assert!(rt.is_leaf);
                leaf_vis = Some(*vis);
            }
        }
        assert_eq!(coarse_vis, Some(Visibility::Inherited));
        assert_eq!(leaf_vis, Some(Visibility::Hidden));
    }

    #[test]
    fn update_tiles3d_lod_and_lighting_skips_get_mut_on_idle_frames() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()));
        app.init_asset::<StandardMaterial>();
        app.init_resource::<Tiles3dRuntimeStats>();
        app.add_systems(Update, update_tiles3d_lod_and_lighting);

        app.world_mut().spawn((
            Camera3d::default(),
            Projection::Perspective(PerspectiveProjection::default()),
            GlobalTransform::from_xyz(0.0, 0.0, 10.0),
        ));

        let direct_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let desc_orig_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color: Color::srgba(0.8, 0.6, 0.4, 1.0),
                ..default()
            });

        let direct_tile = app
            .world_mut()
            .spawn((
                Visibility::Inherited,
                GlobalTransform::IDENTITY,
                Tiles3dNodeRuntime {
                    slot: 0,
                    node_id: "tile-direct".to_owned(),
                    depth: 0,
                    max_depth: 1,
                    is_leaf: true,
                    geometric_error: 0.0,
                    sse_threshold: 16.0,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    base_tint: Color::srgba(0.7, 0.7, 0.7, 1.0),
                    lighting: Tiles3dLightingConfig::default(),
                    material: Some(direct_mat.clone()),
                },
            ))
            .id();

        let gltf_tile = app
            .world_mut()
            .spawn((
                Visibility::Inherited,
                GlobalTransform::IDENTITY,
                Tiles3dNodeRuntime {
                    slot: 0,
                    node_id: "tile-gltf".to_owned(),
                    depth: 0,
                    max_depth: 1,
                    is_leaf: true,
                    geometric_error: 0.0,
                    sse_threshold: 16.0,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    base_tint: Color::WHITE,
                    lighting: Tiles3dLightingConfig::default(),
                    material: None,
                },
            ))
            .id();

        let gltf_desc = app
            .world_mut()
            .spawn((MeshMaterial3d(desc_orig_mat), ChildOf(gltf_tile)))
            .id();

        // Setup ticks: apply initial lighting and clone GLTF descendant material.
        app.update();
        app.update();

        let cloned_desc_mat_id = app
            .world()
            .entity(gltf_desc)
            .get::<MeshMaterial3d<StandardMaterial>>()
            .expect("desc material")
            .0
            .id();
        let direct_mat_id = direct_mat.id();

        let mut cursor = app
            .world()
            .resource::<Messages<AssetEvent<StandardMaterial>>>()
            .get_cursor();
        let _ = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .count();

        // Idle tick: neither direct tile nor GLTF descendant material should emit Modified.
        app.update();
        let idle_modified: Vec<_> = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .filter_map(|ev| match ev {
                AssetEvent::Modified { id } => Some(*id),
                _ => None,
            })
            .collect();
        assert!(
            idle_modified.is_empty(),
            "idle Tiles3d LOD/lighting frame must not emit AssetEvent::Modified, got: {idle_modified:?}"
        );

        // Mutate tint on both tiles -> both materials must update and emit Modified.
        app.world_mut()
            .entity_mut(direct_tile)
            .insert(Tiles3dBatchRuleTint(Color::srgba(0.2, 0.4, 0.8, 1.0)));
        app.world_mut()
            .entity_mut(gltf_tile)
            .insert(Tiles3dBatchRuleTint(Color::srgba(0.5, 0.5, 0.5, 1.0)));
        app.update();
        let tint_modified: Vec<_> = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .filter_map(|ev| match ev {
                AssetEvent::Modified { id } => Some(*id),
                _ => None,
            })
            .collect();
        assert!(tint_modified.contains(&direct_mat_id));
        assert!(tint_modified.contains(&cloned_desc_mat_id));

        // Next idle tick after tint change -> zero Modified events again.
        app.update();
        let post_tint_idle = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .any(|ev| matches!(ev, AssetEvent::Modified { .. }));
        assert!(
            !post_tint_idle,
            "idle frame after Tiles3d tint update must not emit AssetEvent::Modified"
        );

        // Mutate opacity on direct tile -> alpha_mode switches to Blend and emits Modified once.
        app.world_mut()
            .entity_mut(direct_tile)
            .get_mut::<Tiles3dNodeRuntime>()
            .expect("direct rt")
            .lighting
            .opacity = 0.5;
        app.update();
        assert_eq!(
            app.world()
                .resource::<Assets<StandardMaterial>>()
                .get(direct_mat_id)
                .expect("direct mat")
                .alpha_mode,
            AlphaMode::Blend
        );
        let opacity_modified = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .any(|ev| matches!(ev, AssetEvent::Modified { id } if *id == direct_mat_id));
        assert!(opacity_modified);

        app.update();
        let post_opacity_idle = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .any(|ev| matches!(ev, AssetEvent::Modified { .. }));
        assert!(
            !post_opacity_idle,
            "idle frame after Tiles3d opacity update must not emit AssetEvent::Modified"
        );
    }

    #[test]
    fn update_tiles3d_lod_and_lighting_handles_nested_subtiles_linear_nan_and_visibility_toggle() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()));
        app.init_asset::<StandardMaterial>();
        app.init_resource::<Tiles3dRuntimeStats>();
        app.add_systems(Update, update_tiles3d_lod_and_lighting);

        app.world_mut().spawn((
            Camera3d::default(),
            Projection::Perspective(PerspectiveProjection::default()),
            GlobalTransform::from_xyz(0.0, 0.0, 10.0),
        ));

        let desc_linear_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color: Color::LinearRgba(LinearRgba::new(0.5, 0.25, 0.125, 1.0)),
                alpha_mode: AlphaMode::Mask(0.5),
                ..default()
            });
        let desc_nan_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color: Color::srgba(f32::NAN, 0.5, 0.25, 1.0),
                alpha_mode: AlphaMode::Mask(f32::NAN),
                ..default()
            });

        // Parent external sub-tileset container (untinted, additive refinement) with a visible
        // child sub-tile carrying a batch rule tint. High parent geometric_error forces refinement
        // so both parent (refine_add) and leaf child have effective_show == true simultaneously.
        let parent_tile = app
            .world_mut()
            .spawn((
                Visibility::Inherited,
                GlobalTransform::IDENTITY,
                Tiles3dNodeRuntime {
                    slot: 0,
                    node_id: "nested-tileset".to_owned(),
                    depth: 0,
                    max_depth: 2,
                    is_leaf: false,
                    geometric_error: 100.0,
                    sse_threshold: 16.0,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    base_tint: Color::WHITE,
                    lighting: Tiles3dLightingConfig::default(),
                    material: None,
                },
                Tiles3dLodExt {
                    bounding_radius: 1.0,
                    refine_add: true,
                },
            ))
            .id();

        let child_tint = Color::srgba(0.2, 0.4, 0.8, 1.0);
        let child_tile = app
            .world_mut()
            .spawn((
                Visibility::Inherited,
                GlobalTransform::IDENTITY,
                Tiles3dNodeRuntime {
                    slot: 0,
                    node_id: "nested-tileset".to_owned(),
                    depth: 1,
                    max_depth: 2,
                    is_leaf: true,
                    geometric_error: 0.0,
                    sse_threshold: 16.0,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    base_tint: Color::WHITE,
                    lighting: Tiles3dLightingConfig::default(),
                    material: None,
                },
                Tiles3dChildMeshMarker {
                    slot: 0,
                    node_id: "nested-tileset".to_owned(),
                    base_local_pos: Vec3::ZERO,
                    base_local_scale: Vec3::ONE,
                    monomer_culled: false,
                },
                Tiles3dBatchRuleTint(child_tint),
                ChildOf(parent_tile),
            ))
            .id();

        let child_desc_linear = app
            .world_mut()
            .spawn((MeshMaterial3d(desc_linear_mat), ChildOf(child_tile)))
            .id();
        let child_desc_nan = app
            .world_mut()
            .spawn((MeshMaterial3d(desc_nan_mat), ChildOf(child_tile)))
            .id();

        // Setup ticks: isolate descendant materials and normalize LinearRgba/Mask/NaN.
        app.update();
        app.update();
        assert_eq!(
            *app.world()
                .entity(parent_tile)
                .get::<Visibility>()
                .expect("parent vis"),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world()
                .entity(child_tile)
                .get::<Visibility>()
                .expect("child vis"),
            Visibility::Inherited
        );

        let linear_mat_id = app
            .world()
            .entity(child_desc_linear)
            .get::<MeshMaterial3d<StandardMaterial>>()
            .expect("linear desc mat")
            .0
            .id();
        let nan_mat_id = app
            .world()
            .entity(child_desc_nan)
            .get::<MeshMaterial3d<StandardMaterial>>()
            .expect("nan desc mat")
            .0
            .id();

        let linear_resolved = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(linear_mat_id)
            .expect("resolved linear mat");
        let expected_linear_col = {
            let bs = Color::LinearRgba(LinearRgba::new(0.5, 0.25, 0.125, 1.0)).to_srgba();
            let ts = child_tint.to_srgba();
            resolve_tiles3d_lighting_color_and_alpha(
                Color::srgba(
                    bs.red * ts.red,
                    bs.green * ts.green,
                    bs.blue * ts.blue,
                    bs.alpha * ts.alpha,
                ),
                &Tiles3dLightingConfig::default(),
            )
            .0
        };
        assert_eq!(
            linear_resolved.base_color, expected_linear_col,
            "parent tile must not clobber child sub-tile batch rule tint"
        );
        assert_eq!(linear_resolved.alpha_mode, AlphaMode::Opaque);

        let nan_resolved = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(nan_mat_id)
            .expect("resolved nan mat");
        assert!(nan_resolved.base_color.to_srgba().red.is_finite());
        assert_eq!(nan_resolved.alpha_mode, AlphaMode::Opaque);

        let mut cursor = app
            .world()
            .resource::<Messages<AssetEvent<StandardMaterial>>>()
            .get_cursor();
        let _ = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .count();

        // Idle frame: zero Modified events (no parent/child ping-pong, no NaN/LinearRgba re-writes).
        app.update();
        let idle_modified: Vec<_> = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .filter_map(|ev| match ev {
                AssetEvent::Modified { id } => Some(*id),
                _ => None,
            })
            .collect();
        assert!(
            idle_modified.is_empty(),
            "nested sub-tiles and normalized LinearRgba/NaN descendants must emit zero Modified on idle frames, got: {idle_modified:?}"
        );

        // Hide child tile via monomer_culled, mutate lighting opacity while hidden, then show again.
        app.world_mut()
            .entity_mut(child_tile)
            .get_mut::<Tiles3dChildMeshMarker>()
            .expect("marker")
            .monomer_culled = true;
        app.world_mut()
            .entity_mut(child_tile)
            .get_mut::<Tiles3dNodeRuntime>()
            .expect("child rt")
            .lighting
            .opacity = 0.4;
        app.update();
        assert_eq!(
            *app.world()
                .entity(child_tile)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Hidden
        );
        assert!(
            !cursor
                .read(
                    app.world()
                        .resource::<Messages<AssetEvent<StandardMaterial>>>()
                )
                .any(|ev| matches!(ev, AssetEvent::Modified { .. })),
            "hidden tile must not mutate descendant materials"
        );

        // Re-show child tile -> descendants update once to Blend, then stay idle with zero Modified.
        app.world_mut()
            .entity_mut(child_tile)
            .get_mut::<Tiles3dChildMeshMarker>()
            .expect("marker")
            .monomer_culled = false;
        app.update();
        assert_eq!(
            *app.world()
                .entity(child_tile)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Inherited
        );
        assert_eq!(
            app.world()
                .resource::<Assets<StandardMaterial>>()
                .get(linear_mat_id)
                .expect("linear mat")
                .alpha_mode,
            AlphaMode::Blend
        );
        let reshow_modified: Vec<_> = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .filter_map(|ev| match ev {
                AssetEvent::Modified { id } => Some(*id),
                _ => None,
            })
            .collect();
        assert!(reshow_modified.contains(&linear_mat_id));
        assert!(reshow_modified.contains(&nan_mat_id));

        app.update();
        assert!(
            !cursor
                .read(
                    app.world()
                        .resource::<Messages<AssetEvent<StandardMaterial>>>()
                )
                .any(|ev| matches!(ev, AssetEvent::Modified { .. })),
            "idle frame after Hidden -> Inherited recovery must emit zero Modified events"
        );
    }

    #[test]
    fn parse_b3dm_and_i3dm_owned_shift_embedded_glb_in_place_without_reallocating() {
        let push_u32 = |buf: &mut Vec<u8>, v: u32| buf.extend_from_slice(&v.to_le_bytes());

        // B3DM with obj3\x02 header embedded GLB -> shifts in-place & normalizes magic to glTF.
        let ft_json = br#"{"BATCH_LENGTH":1,"RTC_CENTER":[1,2,3]}  "#;
        let bt_json = br#"{"height":[88]} "#;
        let mut embedded_obj3 = Vec::new();
        embedded_obj3.extend_from_slice(b"obj3");
        push_u32(&mut embedded_obj3, 2);
        push_u32(&mut embedded_obj3, 20);
        embedded_obj3.extend_from_slice(&[0xAA; 8]);

        let mut b3dm_raw = Vec::new();
        b3dm_raw.extend_from_slice(b"b3dm");
        push_u32(&mut b3dm_raw, 1);
        push_u32(
            &mut b3dm_raw,
            (28 + ft_json.len() + bt_json.len() + embedded_obj3.len()) as u32,
        );
        push_u32(&mut b3dm_raw, ft_json.len() as u32);
        push_u32(&mut b3dm_raw, 0);
        push_u32(&mut b3dm_raw, bt_json.len() as u32);
        push_u32(&mut b3dm_raw, 0);
        b3dm_raw.extend_from_slice(ft_json);
        b3dm_raw.extend_from_slice(bt_json);
        b3dm_raw.extend_from_slice(&embedded_obj3);

        let borrowed_b3dm = parse_b3dm(&b3dm_raw).expect("borrowed b3dm");
        let b3dm_ptr = b3dm_raw.as_ptr();
        let owned_b3dm = parse_b3dm_owned(b3dm_raw).expect("owned b3dm");
        assert_eq!(owned_b3dm.glb_bytes.as_ptr(), b3dm_ptr);
        assert_eq!(owned_b3dm.glb_bytes, borrowed_b3dm.glb_bytes);
        assert_eq!(&owned_b3dm.glb_bytes[0..4], b"glTF");
        assert_eq!(owned_b3dm.rtc_center, Some([1.0, 2.0, 3.0]));

        // I3DM with embedded GLB -> shifts in-place without reallocating.
        let i3dm_ft = br#"{"INSTANCES_LENGTH":1,"POSITION":{"byteOffset":0}}      "#;
        let mut i3dm_bin = Vec::new();
        for f in [4.0_f32, 5.0, 6.0] {
            i3dm_bin.extend_from_slice(&f.to_le_bytes());
        }
        let mut embedded_glb = Vec::new();
        embedded_glb.extend_from_slice(b"glTF");
        push_u32(&mut embedded_glb, 2);
        push_u32(&mut embedded_glb, 16);
        embedded_glb.extend_from_slice(&[0x55; 4]);

        let mut i3dm_raw = Vec::new();
        i3dm_raw.extend_from_slice(b"i3dm");
        push_u32(&mut i3dm_raw, 1);
        push_u32(
            &mut i3dm_raw,
            (32 + i3dm_ft.len() + i3dm_bin.len() + embedded_glb.len()) as u32,
        );
        push_u32(&mut i3dm_raw, i3dm_ft.len() as u32);
        push_u32(&mut i3dm_raw, i3dm_bin.len() as u32);
        push_u32(&mut i3dm_raw, 0);
        push_u32(&mut i3dm_raw, 0);
        push_u32(&mut i3dm_raw, 1); // gltfFormat = embedded GLB
        i3dm_raw.extend_from_slice(i3dm_ft);
        i3dm_raw.extend_from_slice(&i3dm_bin);
        i3dm_raw.extend_from_slice(&embedded_glb);

        let borrowed_i3dm = parse_i3dm(&i3dm_raw).expect("borrowed i3dm");
        let i3dm_ptr = i3dm_raw.as_ptr();
        let owned_i3dm = parse_i3dm_owned(i3dm_raw).expect("owned i3dm");
        assert_eq!(owned_i3dm.instances_length, borrowed_i3dm.instances_length);
        assert_eq!(owned_i3dm.gltf_source, borrowed_i3dm.gltf_source);
        match owned_i3dm.gltf_source {
            I3dmGltfSource::EmbeddedGlb(glb) => {
                assert_eq!(glb.as_ptr(), i3dm_ptr);
                assert_eq!(glb, embedded_glb);
            }
            I3dmGltfSource::Uri(_) => panic!("expected EmbeddedGlb"),
        }
    }

    #[test]
    fn poll_pending_tiles3d_consumes_b3dm_blob_and_reuses_cached_extraction_on_respawn() {
        let push_u32 = |buf: &mut Vec<u8>, v: u32| buf.extend_from_slice(&v.to_le_bytes());

        let bt_json = br#"{"height":[100]}"#;
        let mut embedded_glb = Vec::new();
        embedded_glb.extend_from_slice(b"glTF");
        push_u32(&mut embedded_glb, 2);
        push_u32(&mut embedded_glb, 12);

        let mut b3dm_raw = Vec::new();
        b3dm_raw.extend_from_slice(b"b3dm");
        push_u32(&mut b3dm_raw, 1);
        push_u32(
            &mut b3dm_raw,
            (28 + bt_json.len() + embedded_glb.len()) as u32,
        );
        push_u32(&mut b3dm_raw, 0);
        push_u32(&mut b3dm_raw, 0);
        push_u32(&mut b3dm_raw, bt_json.len() as u32);
        push_u32(&mut b3dm_raw, 0);
        b3dm_raw.extend_from_slice(bt_json);
        b3dm_raw.extend_from_slice(&embedded_glb);

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<BinaryAssetHub>();
        app.init_resource::<Tiles3dRuntimeCache>();
        app.init_resource::<Tiles3dRuntimeStats>();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.add_systems(Update, poll_pending_tiles3d);

        let tile_url = "/assets/city/tile_0.b3dm";
        let mut pending_bin = HashMap::new();
        pending_bin.insert(
            tile_url.to_owned(),
            ("application/octet-stream".to_owned(), b3dm_raw),
        );
        let mut images = Assets::<Image>::default();
        app.world_mut()
            .resource_mut::<BinaryAssetHub>()
            .ingest_pending_assets(&mut pending_bin, &HashMap::new(), None, &mut images);
        assert!(
            app.world()
                .resource::<BinaryAssetHub>()
                .get_tiles3d_blob(tile_url)
                .is_some()
        );

        let spawn_pending = |world: &mut World, node_id: &str| {
            world
                .spawn(PendingTiles3d {
                    slot: 0,
                    node_id: node_id.to_owned(),
                    tileset_url: tile_url.to_owned(),
                    origin_llh: [120.0, 30.0, 0.0],
                    offset_enu: Vec3::ZERO,
                    sse_threshold: 16.0,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    cache_mb: 64,
                    lighting: Tiles3dLightingConfig::default(),
                    color_rules: vec![TwinTilesColorRule {
                        expression: "${height} >= 50".to_owned(),
                        color: "#ef4444".to_owned(),
                    }],
                    visible: true,
                    tileset_parsed: false,
                    proxy_entity: None,
                    pending_gltfs: Vec::new(),
                    max_depth: 1,
                })
                .id()
        };

        let first = spawn_pending(app.world_mut(), "tiles-a");
        app.update();

        // Raw `.b3dm` blob should have been consumed out of BinaryAssetHub after in-place extraction.
        assert!(
            app.world()
                .resource::<BinaryAssetHub>()
                .get_tiles3d_blob(tile_url)
                .is_none(),
            "raw b3dm blob should be consumed from BinaryAssetHub once extracted"
        );
        let first_pending = app
            .world()
            .entity(first)
            .get::<PendingTiles3d>()
            .expect("first pending");
        assert!(first_pending.tileset_parsed);
        assert_eq!(first_pending.pending_gltfs.len(), 1);
        assert!(first_pending.pending_gltfs[0].resolved);
        assert!(
            app.world()
                .entity(first_pending.pending_gltfs[0].entity)
                .get::<Tiles3dBatchRuleTint>()
                .is_some()
        );

        // Respawn a second node referencing the same direct `.b3dm` URI without re-uploading raw bytes.
        let second = spawn_pending(app.world_mut(), "tiles-b");
        app.update();
        let second_pending = app
            .world()
            .entity(second)
            .get::<PendingTiles3d>()
            .expect("second pending");
        assert!(second_pending.tileset_parsed);
        assert_eq!(second_pending.pending_gltfs.len(), 1);
        assert!(second_pending.pending_gltfs[0].resolved);
        assert!(
            app.world()
                .entity(second_pending.pending_gltfs[0].entity)
                .get::<Tiles3dBatchRuleTint>()
                .is_some(),
            "cached b3dm batch_table rule tint should apply on respawn"
        );
    }

    #[test]
    fn extracted_b3dm_uri_paths_avoid_collisions_and_lru_deduplicates_re_inserts() {
        let dir = bevy::asset::io::memory::Dir::default();
        let mut cache = Tiles3dRuntimeCache::default();

        let rel_a = make_mem_glb_uri_path("/assets/city/tile_a.b3dm");
        let rel_b = make_mem_glb_uri_path("/assets/city/tile_b.b3dm");
        assert_ne!(
            rel_a, rel_b,
            "distinct tile URIs must map to distinct mem_dir paths"
        );

        dir.insert_asset(Path::new(&rel_a), b"glTF_A".to_vec());
        cache.record_mem_glb_with_evict(rel_a.clone(), 6, 16, &dir);
        dir.insert_asset(Path::new(&rel_b), b"glTF_B".to_vec());
        cache.record_mem_glb_with_evict(rel_b.clone(), 6, 16, &dir);
        assert_eq!(cache.total_mem_bytes(), 12);

        // Re-inserting `rel_a` must update total_mem_bytes without double-counting or self-eviction,
        // and must invalidate any stale URI mapping that previously pointed at that path.
        cache.extracted_b3dms.insert(
            "/assets/city/stale_tile.b3dm".to_owned(),
            CachedExtractedB3dm {
                mem_rel_path: rel_a.clone(),
                batch_table: None,
            },
        );
        dir.insert_asset(Path::new(&rel_a), b"glTF_A_v2!".to_vec());
        cache.record_mem_glb_with_evict(rel_a.clone(), 10, 16, &dir);
        assert_eq!(cache.total_mem_bytes(), 16);
        assert!(
            cache
                .get_extracted_b3dm("/assets/city/stale_tile.b3dm", &dir)
                .is_none(),
            "overwriting a mem_dir path must invalidate stale cached URI mappings to that path"
        );
        assert_eq!(
            dir.get_asset(Path::new(&rel_a))
                .expect("tile A preserved")
                .value(),
            b"glTF_A_v2!"
        );
        assert_eq!(
            dir.get_asset(Path::new(&rel_b))
                .expect("tile B preserved")
                .value(),
            b"glTF_B"
        );
    }

    #[test]
    fn tiles3d_b3dm_i3dm_and_cmpt_load_render_world_textures_and_meshes_and_preserve_telemetry() {
        use bevy::{
            asset::{
                AssetApp, AssetMetaCheck, AssetPlugin, LoadState,
                io::{AssetSourceBuilder, memory::MemoryAssetReader},
            },
            gltf::{GltfMaterial, GltfMesh, GltfPlugin},
            image::{CompressedImageFormatSupport, CompressedImageFormats, ImagePlugin},
            mesh::skinning::SkinnedMeshInverseBindposes,
            world_serialization::WorldSerializationPlugin,
        };

        let (glb, _, _, _) = crate::asset_hub::build_test_gltf_and_glb_fixtures();
        let push_u32 = |buf: &mut Vec<u8>, v: u32| buf.extend_from_slice(&v.to_le_bytes());

        let wrap_b3dm = |payload: &[u8]| {
            let mut out = Vec::with_capacity(28 + payload.len());
            out.extend_from_slice(b"b3dm");
            push_u32(&mut out, 1);
            push_u32(&mut out, (28 + payload.len()) as u32);
            push_u32(&mut out, 0);
            push_u32(&mut out, 0);
            push_u32(&mut out, 0);
            push_u32(&mut out, 0);
            out.extend_from_slice(payload);
            out
        };

        let b3dm_bytes = wrap_b3dm(&glb);

        let i3dm_ft = br#"{"INSTANCES_LENGTH":1,"POSITION":{"byteOffset":0}}   "#;
        let i3dm_bin = [0_u8; 12];
        let mut i3dm_bytes = Vec::new();
        i3dm_bytes.extend_from_slice(b"i3dm");
        push_u32(&mut i3dm_bytes, 1);
        push_u32(
            &mut i3dm_bytes,
            (32 + i3dm_ft.len() + i3dm_bin.len() + glb.len()) as u32,
        );
        push_u32(&mut i3dm_bytes, i3dm_ft.len() as u32);
        push_u32(&mut i3dm_bytes, i3dm_bin.len() as u32);
        push_u32(&mut i3dm_bytes, 0);
        push_u32(&mut i3dm_bytes, 0);
        push_u32(&mut i3dm_bytes, 1);
        i3dm_bytes.extend_from_slice(i3dm_ft);
        i3dm_bytes.extend_from_slice(&i3dm_bin);
        i3dm_bytes.extend_from_slice(&glb);

        let inner_b3dm = wrap_b3dm(&glb);
        let mut cmpt_bytes = Vec::new();
        cmpt_bytes.extend_from_slice(b"cmpt");
        push_u32(&mut cmpt_bytes, 1);
        push_u32(&mut cmpt_bytes, (16 + inner_b3dm.len()) as u32);
        push_u32(&mut cmpt_bytes, 1);
        cmpt_bytes.extend_from_slice(&inner_b3dm);

        let mem_dir = bevy::asset::io::memory::Dir::default();
        let reader_dir = mem_dir.clone();

        let mut app = App::new();
        app.register_asset_source(
            "mem",
            AssetSourceBuilder::new(move || {
                Box::new(MemoryAssetReader {
                    root: reader_dir.clone(),
                })
            }),
        );
        app.insert_resource(crate::MemoryAssetDir(mem_dir));
        app.insert_resource(CompressedImageFormatSupport(CompressedImageFormats::NONE));
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin {
                meta_check: AssetMetaCheck::Never,
                ..default()
            },
            TransformPlugin,
            ImagePlugin::default(),
            WorldSerializationPlugin,
            GltfPlugin::default(),
            crate::TwinScene3dPlugin,
        ));
        app.register_asset_loader(bevy::image::ImageLoader::new(CompressedImageFormats::NONE));
        app.init_asset::<SkinnedMeshInverseBindposes>();
        app.register_type::<Mesh3d>();
        app.register_type::<MeshMaterial3d<StandardMaterial>>();
        app.register_type::<bevy::camera::primitives::Aabb>();
        app.register_type::<Children>();
        app.register_type::<ChildOf>();
        app.register_type::<bevy::gltf::GltfMeshName>();
        app.register_type::<bevy::gltf::GltfMaterialName>();
        app.register_type::<bevy::gltf::GltfExtras>();
        app.register_type::<bevy::gltf::GltfSceneExtras>();
        app.register_type::<bevy::gltf::GltfMeshExtras>();
        app.register_type::<bevy::gltf::GltfMaterialExtras>();
        app.register_type::<Name>();
        app.register_type::<Transform>();
        app.register_type::<GlobalTransform>();
        app.register_type::<TransformTreeChanged>();
        app.register_type::<Visibility>();
        app.register_type::<InheritedVisibility>();
        app.register_type::<ViewVisibility>();
        app.register_type::<bevy::camera::visibility::VisibilityClass>();
        app.finish();
        app.cleanup();

        let mut pending_bin = HashMap::from([
            (
                "/assets/tiles/a.b3dm".to_owned(),
                ("application/octet-stream".to_owned(), b3dm_bytes),
            ),
            (
                "/assets/tiles/b.i3dm".to_owned(),
                ("application/octet-stream".to_owned(), i3dm_bytes),
            ),
            (
                "/assets/tiles/c.cmpt".to_owned(),
                ("application/octet-stream".to_owned(), cmpt_bytes),
            ),
        ]);
        let asset_server = app.world().resource::<AssetServer>().clone();
        let mut images_tmp = std::mem::take(&mut *app.world_mut().resource_mut::<Assets<Image>>());
        app.world_mut()
            .resource_mut::<BinaryAssetHub>()
            .ingest_pending_assets(
                &mut pending_bin,
                &HashMap::new(),
                Some(&asset_server),
                &mut images_tmp,
            );
        *app.world_mut().resource_mut::<Assets<Image>>() = images_tmp;

        let spawn_pending = |world: &mut World, node_id: &str, url: &str| {
            world
                .spawn(PendingTiles3d {
                    slot: 0,
                    node_id: node_id.to_owned(),
                    tileset_url: url.to_owned(),
                    origin_llh: [120.0, 30.0, 0.0],
                    offset_enu: Vec3::ZERO,
                    sse_threshold: 16.0,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    cache_mb: 64,
                    lighting: Tiles3dLightingConfig::default(),
                    color_rules: Vec::new(),
                    visible: true,
                    tileset_parsed: false,
                    proxy_entity: None,
                    pending_gltfs: Vec::new(),
                    max_depth: 1,
                })
                .id()
        };

        let roots = [
            (
                "b3dm",
                spawn_pending(app.world_mut(), "n-b3dm", "/assets/tiles/a.b3dm"),
            ),
            (
                "i3dm",
                spawn_pending(app.world_mut(), "n-i3dm", "/assets/tiles/b.i3dm"),
            ),
            (
                "cmpt",
                spawn_pending(app.world_mut(), "n-cmpt", "/assets/tiles/c.cmpt"),
            ),
        ];

        for _ in 0..300 {
            app.update();
            let all_loaded = roots.iter().all(|(_, e)| {
                app.world()
                    .entity(*e)
                    .get::<PendingTiles3d>()
                    .is_some_and(|p| {
                        p.tileset_parsed
                            && !p.pending_gltfs.is_empty()
                            && p.pending_gltfs.iter().all(|item| {
                                item.resolved
                                    && item.handle.as_ref().is_none_or(|h| {
                                        matches!(
                                            asset_server.get_load_state(h),
                                            Some(LoadState::Loaded)
                                        )
                                    })
                            })
                    })
            });
            if all_loaded {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }

        // Flush `WorldAssetSpawner` + `WorldInstanceReady` + `PostUpdate` mesh telemetry capture.
        for _ in 0..5 {
            app.update();
        }

        let mut loaded_mesh_ids = Vec::new();
        for (label, root) in roots {
            let handles: Vec<Handle<Gltf>> = app
                .world()
                .entity(root)
                .get::<PendingTiles3d>()
                .expect(label)
                .pending_gltfs
                .iter()
                .filter_map(|item| item.handle.clone())
                .collect();
            assert!(!handles.is_empty(), "{label}: expected queued GLTF handle");
            let gltfs = app.world().resource::<Assets<Gltf>>();
            let gmeshes = app.world().resource::<Assets<GltfMesh>>();
            let meshes = app.world().resource::<Assets<Mesh>>();
            let gltf_mats = app.world().resource::<Assets<GltfMaterial>>();
            let images = app.world().resource::<Assets<Image>>();
            let cache = app.world().resource::<Tiles3dRuntimeCache>();
            for handle in handles {
                let gltf = gltfs.get(&handle).expect(label);
                let gm = gmeshes
                    .get(gltf.meshes.first().expect("mesh"))
                    .expect("gltf mesh");
                let prim = gm.primitives.first().expect("primitive");
                let mesh = meshes.get(&prim.mesh).expect("mesh asset");
                assert_eq!(
                    mesh.asset_usage,
                    RenderAssetUsages::RENDER_WORLD,
                    "{label}: embedded 3D Tiles mesh must use RENDER_WORLD"
                );
                assert_eq!(
                    cache.gpu_only_mesh_telemetry(prim.mesh.id()),
                    Some(GpuOnlyMeshTelemetry {
                        vertex_count: 3,
                        approx_bytes: 36,
                    }),
                    "{label}: cache must record GpuOnlyMeshTelemetry before extraction"
                );
                loaded_mesh_ids.push(prim.mesh.id());

                let mat = gltf_mats
                    .get(gltf.materials.first().expect("material"))
                    .expect("gltf material");
                let tex = mat.base_color_texture.as_ref().expect("base color texture");
                let img = images.get(tex).expect("image asset");
                assert_eq!(
                    img.asset_usage,
                    RenderAssetUsages::RENDER_WORLD,
                    "{label}: embedded 3D Tiles texture must use RENDER_WORLD"
                );
            }
        }

        // Simulate `RenderMesh::take_gpu_data` stripping CPU attributes; AABB and telemetry must survive.
        {
            let mut meshes = app.world_mut().resource_mut::<Assets<Mesh>>();
            for &mesh_id in &loaded_mesh_ids {
                if let Some(mut mesh) = meshes.get_mut(mesh_id) {
                    let _ = mesh.take_gpu_data();
                    assert!(
                        mesh.try_attribute(Mesh::ATTRIBUTE_POSITION).is_err(),
                        "CPU position attribute must be extracted"
                    );
                    assert!(
                        mesh.get_aabb().is_some(),
                        "Mesh::take_gpu_data must preserve cached AABB"
                    );
                }
            }
        }

        // `compute_slot_draw_telemetry` must still count all 3 tiles' vertices via GpuOnlyMeshTelemetry.
        let mut sys_state: bevy::ecs::system::SystemState<(
            Res<Assets<Mesh>>,
            crate::SlotDrawTelemetryQueries<'_, '_>,
        )> = bevy::ecs::system::SystemState::new(app.world_mut());
        let (meshes_res, tel_q) = sys_state.get(app.world()).expect("telemetry state");
        let (draws, verts, mesh_bytes) = crate::compute_slot_draw_telemetry(0, &meshes_res, &tel_q);
        assert_eq!(draws, 3);
        assert_eq!(verts, 9);
        assert_eq!(mesh_bytes, 108);

        // Respawn cached `.b3dm` and `.i3dm` AFTER extraction to verify `on_tiles3d_world_instance_ready`
        // pulls `GpuOnlyMeshTelemetry` from `Tiles3dRuntimeCache` when CPU attributes are already gone.
        let cached_b3dm_root = spawn_pending(app.world_mut(), "n-b3dm-2", "/assets/tiles/a.b3dm");
        let cached_i3dm_root = spawn_pending(app.world_mut(), "n-i3dm-2", "/assets/tiles/b.i3dm");
        for _ in 0..8 {
            app.update();
        }
        let (meshes_res, tel_q) = sys_state.get(app.world()).expect("telemetry state");
        let (draws2, verts2, mesh_bytes2) =
            crate::compute_slot_draw_telemetry(0, &meshes_res, &tel_q);
        assert_eq!(draws2, 5);
        assert_eq!(verts2, 15);
        assert_eq!(mesh_bytes2, 180);

        // Despawn all tile roots (and their spawned `WorldAssetRoot` children) so `Handle<Gltf>` and
        // `Handle<Mesh>` drop; `AssetEvent::Unused` must prune the telemetry cache without leaking.
        for (_, root) in roots {
            app.world_mut().entity_mut(root).despawn();
        }
        app.world_mut().entity_mut(cached_b3dm_root).despawn();
        app.world_mut().entity_mut(cached_i3dm_root).despawn();
        for _ in 0..5 {
            app.update();
        }
        let cache = app.world().resource::<Tiles3dRuntimeCache>();
        for mesh_id in &loaded_mesh_ids {
            assert_eq!(
                cache.gpu_only_mesh_telemetry(*mesh_id),
                None,
                "telemetry cache entry must be pruned on AssetEvent::Unused"
            );
        }

        // Respawn cached `.b3dm` and `.i3dm` AFTER full despawn + `AssetEvent::Unused` so
        // `AssetServer` reloads fresh `RENDER_WORLD` assets from `mem://` and restores telemetry.
        let reloaded_b3dm = spawn_pending(app.world_mut(), "n-b3dm-3", "/assets/tiles/a.b3dm");
        let reloaded_i3dm = spawn_pending(app.world_mut(), "n-i3dm-3", "/assets/tiles/b.i3dm");
        for _ in 0..300 {
            app.update();
            let ready = [reloaded_b3dm, reloaded_i3dm].into_iter().all(|e| {
                app.world()
                    .entity(e)
                    .get::<PendingTiles3d>()
                    .is_some_and(|p| {
                        p.tileset_parsed
                            && !p.pending_gltfs.is_empty()
                            && p.pending_gltfs.iter().all(|item| item.resolved)
                    })
            });
            if ready {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        for _ in 0..5 {
            app.update();
        }
        let reloaded_mesh_ids: Vec<AssetId<Mesh>> = {
            let mut ids = Vec::new();
            let gltfs = app.world().resource::<Assets<Gltf>>();
            let gmeshes = app.world().resource::<Assets<GltfMesh>>();
            let meshes = app.world().resource::<Assets<Mesh>>();
            for e in [reloaded_b3dm, reloaded_i3dm] {
                for item in &app
                    .world()
                    .entity(e)
                    .get::<PendingTiles3d>()
                    .expect("reloaded")
                    .pending_gltfs
                {
                    if let Some(h) = item.handle.as_ref() {
                        let gltf = gltfs.get(h).expect("reloaded gltf");
                        let gm = gmeshes.get(&gltf.meshes[0]).expect("reloaded gmesh");
                        let mesh_id = gm.primitives[0].mesh.id();
                        assert_eq!(
                            meshes.get(mesh_id).expect("reloaded mesh").asset_usage,
                            RenderAssetUsages::RENDER_WORLD
                        );
                        assert!(!loaded_mesh_ids.contains(&mesh_id));
                        ids.push(mesh_id);
                    }
                }
            }
            ids
        };
        assert_eq!(reloaded_mesh_ids.len(), 2);
        {
            let mut meshes = app.world_mut().resource_mut::<Assets<Mesh>>();
            for &mesh_id in &reloaded_mesh_ids {
                if let Some(mut mesh) = meshes.get_mut(mesh_id) {
                    let _ = mesh.take_gpu_data();
                }
            }
        }
        app.update();
        let (meshes_res, tel_q) = sys_state.get(app.world()).expect("telemetry state");
        assert_eq!(
            crate::compute_slot_draw_telemetry(0, &meshes_res, &tel_q),
            (2, 6, 72)
        );

        // Same-frame despawn + respawn of cached `.b3dm` before `track_assets` runs must also keep
        // telemetry intact via `Tiles3dRuntimeCache`.
        app.world_mut().entity_mut(reloaded_b3dm).despawn();
        let same_frame_b3dm = spawn_pending(app.world_mut(), "n-b3dm-4", "/assets/tiles/a.b3dm");
        for _ in 0..8 {
            app.update();
        }
        let (meshes_res, tel_q) = sys_state.get(app.world()).expect("telemetry state");
        assert_eq!(
            crate::compute_slot_draw_telemetry(0, &meshes_res, &tel_q),
            (2, 6, 72)
        );
        app.world_mut().entity_mut(same_frame_b3dm).despawn();
        app.world_mut().entity_mut(reloaded_i3dm).despawn();
        for _ in 0..5 {
            app.update();
        }
    }

    #[test]
    fn record_tiles3d_gpu_only_mesh_telemetry_distinguishes_extracted_from_positionless_and_main_world()
     {
        use bevy::asset::{AssetApp, AssetEventSystems, AssetPlugin};

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()))
            .init_asset::<Mesh>()
            .init_resource::<Tiles3dRuntimeCache>()
            .add_systems(
                PostUpdate,
                record_tiles3d_gpu_only_mesh_telemetry.after(AssetEventSystems),
            );
        app.finish();
        app.cleanup();

        let make_mesh = |verts: usize, usage: RenderAssetUsages| {
            let mut mesh = Mesh::new(PrimitiveTopology::TriangleList, usage);
            if verts > 0 {
                mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, vec![[0.0_f32; 3]; verts]);
            }
            mesh
        };

        // 1. Added RENDER_WORLD mesh with 3 vertices -> recorded.
        let handle = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(make_mesh(3, RenderAssetUsages::RENDER_WORLD));
        let id = handle.id();
        app.update();
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeCache>()
                .gpu_only_mesh_telemetry(id),
            Some(GpuOnlyMeshTelemetry {
                vertex_count: 3,
                approx_bytes: 36,
            })
        );

        // 2. Modified after extraction (`ExtractedToRenderWorld`) -> preserves cached telemetry.
        {
            let mut meshes = app.world_mut().resource_mut::<Assets<Mesh>>();
            let mut m = meshes.get_mut(id).expect("mesh");
            let _ = m.take_gpu_data().expect("extract mesh");
        }
        app.update();
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeCache>()
                .gpu_only_mesh_telemetry(id),
            Some(GpuOnlyMeshTelemetry {
                vertex_count: 3,
                approx_bytes: 36,
            })
        );

        // 3. Modified with updated 6-vertex RENDER_WORLD mesh -> updates cached telemetry.
        let _ = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .insert(id, make_mesh(6, RenderAssetUsages::RENDER_WORLD));
        app.update();
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeCache>()
                .gpu_only_mesh_telemetry(id),
            Some(GpuOnlyMeshTelemetry {
                vertex_count: 6,
                approx_bytes: 72,
            })
        );

        // 4. Modified to positionless RENDER_WORLD mesh (`NotFound`) -> evicts stale entry.
        let _ = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .insert(id, make_mesh(0, RenderAssetUsages::RENDER_WORLD));
        app.update();
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeCache>()
                .gpu_only_mesh_telemetry(id),
            None
        );

        // 5. Re-record then switch to MAIN_WORLD | RENDER_WORLD -> evicts entry.
        let _ = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .insert(id, make_mesh(4, RenderAssetUsages::RENDER_WORLD));
        app.update();
        assert!(
            app.world()
                .resource::<Tiles3dRuntimeCache>()
                .gpu_only_mesh_telemetry(id)
                .is_some()
        );
        let _ = app.world_mut().resource_mut::<Assets<Mesh>>().insert(
            id,
            make_mesh(
                4,
                RenderAssetUsages::MAIN_WORLD | RenderAssetUsages::RENDER_WORLD,
            ),
        );
        app.update();
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeCache>()
                .gpu_only_mesh_telemetry(id),
            None
        );

        // 6. Re-record, call `Assets::remove` while handle is alive, then drop handle ->
        //    `AssetEvent::Unused` still fires and evicts the entry.
        let _ = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .insert(id, make_mesh(5, RenderAssetUsages::RENDER_WORLD));
        app.update();
        let _ = app.world_mut().resource_mut::<Assets<Mesh>>().remove(id);
        drop(handle);
        app.update();
        app.update();
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeCache>()
                .gpu_only_mesh_telemetry(id),
            None
        );

        // 7. `AssetId::Uuid` entries are not handle-counted and never emit `AssetEvent::Unused`;
        //    `Assets::remove` emits `AssetEvent::Removed` and must prune the entry immediately.
        let uuid_id: AssetId<Mesh> = AssetId::Uuid {
            uuid: bevy::asset::uuid::Uuid::from_u128(0x0123_4567_89ab_cdef_fedc_ba98_7654_3210),
        };
        let _ = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .insert(uuid_id, make_mesh(9, RenderAssetUsages::RENDER_WORLD));
        app.update();
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeCache>()
                .gpu_only_mesh_telemetry(uuid_id),
            Some(GpuOnlyMeshTelemetry {
                vertex_count: 9,
                approx_bytes: 108,
            })
        );
        let _ = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .remove(uuid_id);
        app.update();
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeCache>()
                .gpu_only_mesh_telemetry(uuid_id),
            None,
            "removed UUID RENDER_WORLD mesh must not leak in gpu_only_mesh_telemetry"
        );
    }
}
