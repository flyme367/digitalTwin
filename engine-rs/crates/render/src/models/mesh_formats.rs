//! Pure-Rust decoders and asset cache for `.obj`, `.stl`, `.ply`, and `.splat` 3D geometry.
//!
//! Zero `unsafe` and zero `bytemuck`: all binary formats are parsed via explicit endianness
//! byte-slice helpers and bounded to respect the `U8.2` 1M-vertex budget.

use std::io::Cursor;

use bevy::{
    asset::RenderAssetUsages,
    camera::primitives::{Aabb, MeshAabb},
    mesh::{Indices, PrimitiveTopology},
    platform::collections::HashMap,
    prelude::*,
};

use crate::{asset_hub::extract_clean_extension, models::GpuOnlyMeshTelemetry};

/// Maximum number of point/Gaussian splats materialized per mesh (`200k * 4 = 800k < 1M` vertices).
pub const MAX_SPLAT_COUNT: usize = 200_000;
/// Maximum triangles accepted from a binary STL header to guard against corrupted lengths.
const MAX_STL_TRIANGLES: usize = 2_000_000;
/// Maximum vertices accepted from a PLY header.
const MAX_PLY_VERTICES: usize = 2_000_000;
/// Maximum faces accepted from a PLY header.
const MAX_PLY_FACES: usize = 2_000_000;

/// Decoded mesh geometry and material hints returned by [`parse_mesh_from_bytes`].
#[derive(Debug, Clone)]
pub struct DecodedMeshAsset {
    /// Constructed Bevy `TriangleList` mesh.
    pub mesh: Mesh,
    /// True when `Mesh::ATTRIBUTE_COLOR` was populated.
    pub has_vertex_colors: bool,
    /// True when the asset is an unlit point-cloud / Gaussian splat quad cloud.
    pub is_point_splat: bool,
}

/// Cached GPU handles for decoded non-glTF geometry assets keyed by asset URL.
#[derive(Resource, Default)]
pub struct ModelsMeshCache {
    entries: HashMap<String, CachedMeshEntry>,
}

/// Cached GPU mesh and material flags for a decoded geometry URL.
#[derive(Debug, Clone)]
pub struct CachedMeshEntry {
    /// Shared Bevy mesh handle (reused across `InstancedMesh` and repeated nodes).
    pub mesh: Handle<Mesh>,
    /// Precomputed local AABB so `RENDER_WORLD`-only meshes preserve culling and world bounds.
    pub aabb: Option<Aabb>,
    /// Precomputed vertex/byte telemetry for `RENDER_WORLD`-only meshes after CPU extraction.
    pub telemetry: Option<GpuOnlyMeshTelemetry>,
    /// Whether the mesh contains `Mesh::ATTRIBUTE_COLOR`.
    pub has_vertex_colors: bool,
    /// Whether the mesh represents unlit point/Gaussian splats.
    pub is_point_splat: bool,
    /// Byte length at decode time to invalidate stale entries if overwritten.
    pub byte_len: usize,
}

impl ModelsMeshCache {
    /// Looks up or decodes and caches a `.obj`/`.stl`/`.ply`/`.splat` geometry blob.
    ///
    /// # Errors
    /// Returns an error string if the format is unsupported or the payload is invalid.
    pub fn get_or_decode(
        &mut self,
        key: &str,
        bytes: &[u8],
        meshes: &mut Assets<Mesh>,
    ) -> Result<CachedMeshEntry, String> {
        if let Some(existing) = self.entries.get(key)
            && existing.byte_len == bytes.len()
        {
            return Ok(existing.clone());
        }
        let decoded = parse_mesh_from_bytes(key, bytes)?;
        let aabb = decoded.mesh.get_aabb();
        let telemetry = GpuOnlyMeshTelemetry::from_mesh(&decoded.mesh);
        let entry = CachedMeshEntry {
            mesh: meshes.add(decoded.mesh),
            aabb,
            telemetry,
            has_vertex_colors: decoded.has_vertex_colors,
            is_point_splat: decoded.is_point_splat,
            byte_len: bytes.len(),
        };
        self.entries.insert(key.to_owned(), entry.clone());
        Ok(entry)
    }

    /// Returns an already-cached mesh entry by key, if present.
    #[must_use]
    pub fn get(&self, key: &str) -> Option<&CachedMeshEntry> {
        self.entries.get(key)
    }
}

/// Extracts `<kind>/<subtype>` MIME from an extensionless `/api/project-assets/<id>/<kind>/<subtype>` URL.
fn extract_api_project_asset_mime(key: &str) -> Option<String> {
    let clean = key.split(['?', '#']).next().unwrap_or(key).trim();
    let marker = "api/project-assets/";
    let idx = clean.find(marker)?;
    if idx > 0 && !matches!(clean.as_bytes()[idx - 1], b'/' | b'\\') {
        return None;
    }
    let rest = &clean[idx + marker.len()..];
    let mut parts = rest.split('/').filter(|seg| !seg.is_empty());
    let _id = parts.next()?;
    let kind = parts.next()?;
    let subtype = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    Some(format!(
        "{}/{}",
        kind.to_ascii_lowercase(),
        subtype.to_ascii_lowercase()
    ))
}

fn mime_to_geometry_ext(mime: &str) -> Option<&'static str> {
    match mime.to_ascii_lowercase().as_str() {
        "model/obj" => Some("obj"),
        "model/stl" | "application/sla" => Some("stl"),
        "model/ply" | "application/ply" => Some("ply"),
        "model/splat" => Some("splat"),
        "model/fbx" | "application/octet-stream+fbx" => Some("fbx"),
        _ => None,
    }
}

fn sniff_geometry_format(bytes: &[u8]) -> Option<&'static str> {
    if bytes.is_empty() || bytes.starts_with(b"glTF") || bytes.starts_with(b"obj3") {
        return None;
    }
    if bytes.starts_with(b"Kaydara FBX Binary  \0") {
        return Some("fbx");
    }
    let trimmed = bytes.trim_ascii_start();
    if (trimmed.starts_with(b"; FBX") || trimmed.starts_with(b"FBXHeaderExtension:"))
        && let Ok(text) = std::str::from_utf8(bytes)
        && text.contains("PolygonVertexIndex")
    {
        return Some("fbx");
    }
    if (trimmed.starts_with(b"ply\n")
        || trimmed.starts_with(b"ply\r\n")
        || trimmed.starts_with(b"ply "))
        && find_ply_header_end(bytes).is_some()
    {
        return Some("ply");
    }
    if bytes.len() >= 5
        && trimmed
            .get(..5)
            .is_some_and(|p| p.eq_ignore_ascii_case(b"solid"))
        && let Ok(text) = std::str::from_utf8(bytes)
    {
        let lower = text.to_ascii_lowercase();
        if lower.contains("facet") && (lower.contains("endsolid") || lower.contains("vertex")) {
            return Some("stl");
        }
    }
    if bytes.len() >= 84 {
        let count_bytes: [u8; 4] = [bytes[80], bytes[81], bytes[82], bytes[83]];
        let tri_count = u32::from_le_bytes(count_bytes) as usize;
        if tri_count > 0
            && tri_count <= MAX_STL_TRIANGLES
            && tri_count
                .checked_mul(50)
                .and_then(|body| body.checked_add(84))
                == Some(bytes.len())
        {
            return Some("stl");
        }
    }
    if !bytes.contains(&0)
        && let Ok(text) = std::str::from_utf8(bytes)
        && text.lines().any(|line| {
            let t = line.trim_start();
            t.starts_with("v ") || t.starts_with("vn ") || t.starts_with("f ")
        })
    {
        return Some("obj");
    }
    if bytes.len() >= 32 && bytes.len().is_multiple_of(32) {
        let all_finite = bytes.as_chunks::<32>().0.iter().take(16).all(|rec| {
            (0..6).all(|i| {
                let off = i * 4;
                f32::from_le_bytes([rec[off], rec[off + 1], rec[off + 2], rec[off + 3]]).is_finite()
            })
        });
        if all_finite {
            return Some("splat");
        }
    }
    None
}

fn decode_geometry_ext(ext: &str, bytes: &[u8]) -> Result<DecodedMeshAsset, String> {
    match ext {
        "obj" => decode_obj(bytes),
        "stl" => decode_stl(bytes),
        "ply" => decode_ply(bytes),
        "splat" => decode_splat(bytes),
        "fbx" => decode_fbx(bytes),
        other => Err(format!("unsupported geometry extension: {other}")),
    }
}

/// Returns `true` when `url_or_ext` refers to a geometry blob handled by [`parse_mesh_from_bytes`].
#[must_use]
pub fn is_extended_geometry_url(url_or_ext: &str) -> bool {
    if mime_to_geometry_ext(url_or_ext.trim()).is_some() {
        return true;
    }
    if matches!(
        extract_clean_extension(url_or_ext).as_deref(),
        Some("obj" | "stl" | "ply" | "splat" | "fbx")
    ) {
        return true;
    }
    matches!(
        extract_api_project_asset_mime(url_or_ext).as_deref(),
        Some(
            "model/obj"
                | "model/stl"
                | "application/sla"
                | "model/ply"
                | "application/ply"
                | "model/splat"
                | "model/fbx"
                | "application/octet-stream"
        )
    )
}

/// Parses raw bytes for `.obj`, `.stl`, `.ply`, or `.splat` (by URL extension, `/api/project-assets/...`
/// MIME suffix, raw extension, or magic/header sniffing for extensionless URLs).
///
/// # Errors
/// Returns a descriptive error if the extension/format is unsupported or the data is malformed/empty.
pub fn parse_mesh_from_bytes(key_or_ext: &str, bytes: &[u8]) -> Result<DecodedMeshAsset, String> {
    if bytes.is_empty() {
        return Err("empty geometry payload".to_owned());
    }
    if let Some(ext) = extract_clean_extension(key_or_ext) {
        return decode_geometry_ext(&ext, bytes);
    }
    if let Some(mime) = extract_api_project_asset_mime(key_or_ext) {
        if let Some(ext) = mime_to_geometry_ext(&mime) {
            return decode_geometry_ext(ext, bytes);
        }
        if mime == "application/octet-stream" {
            return match sniff_geometry_format(bytes) {
                Some(ext) => decode_geometry_ext(ext, bytes),
                None => {
                    Err("unrecognized geometry payload for application/octet-stream".to_owned())
                }
            };
        }
        return Err(format!("unsupported geometry MIME: {mime}"));
    }

    let raw = key_or_ext
        .trim()
        .trim_start_matches('.')
        .to_ascii_lowercase();
    if let Some(ext) = mime_to_geometry_ext(&raw) {
        return decode_geometry_ext(ext, bytes);
    }
    match raw.as_str() {
        "obj" | "stl" | "ply" | "splat" | "fbx" => decode_geometry_ext(&raw, bytes),
        other => match sniff_geometry_format(bytes) {
            Some(ext) => decode_geometry_ext(ext, bytes),
            None => Err(format!("unsupported geometry extension: {other}")),
        },
    }
}

fn default_obj_load_options() -> tobj::LoadOptions {
    tobj::LoadOptions {
        single_index: true,
        triangulate: true,
        ..tobj::LoadOptions::default()
    }
}

const MAX_FBX_VERTICES: usize = 1_000_000;
const MAX_FBX_DECOMPRESSED_BYTES: u64 = 64 * 1024 * 1024;
const MAX_FBX_NODE_DEPTH: usize = 32;

#[derive(Default)]
struct FbxGeometryAccum {
    positions: Vec<[f32; 3]>,
    normals: Vec<[f32; 3]>,
    uvs: Vec<[f32; 2]>,
    colors: Vec<[f32; 4]>,
    indices: Vec<u32>,
    has_material_colors: bool,
}

#[derive(Debug, Clone)]
struct FbxModelTransform {
    translation: Vec3,
    rotation_deg: Vec3,
    scale: Vec3,
}

impl Default for FbxModelTransform {
    fn default() -> Self {
        Self {
            translation: Vec3::ZERO,
            rotation_deg: Vec3::ZERO,
            scale: Vec3::ONE,
        }
    }
}

impl FbxModelTransform {
    fn to_mat4(&self) -> Mat4 {
        let rx = if self.rotation_deg.x.is_finite() {
            self.rotation_deg.x.to_radians()
        } else {
            0.0
        };
        let ry = if self.rotation_deg.y.is_finite() {
            self.rotation_deg.y.to_radians()
        } else {
            0.0
        };
        let rz = if self.rotation_deg.z.is_finite() {
            self.rotation_deg.z.to_radians()
        } else {
            0.0
        };
        // FBX default eEulerXYZ applies X, then Y, then Z => R_z * R_y * R_x = EulerRot::ZYX(rz, ry, rx).
        let rot = Quat::from_euler(EulerRot::ZYX, rz, ry, rx);
        let t = if self.translation.is_finite() {
            self.translation
        } else {
            Vec3::ZERO
        };
        let s = if self.scale.is_finite() {
            self.scale
        } else {
            Vec3::ONE
        };
        Mat4::from_scale_rotation_translation(s, rot, t)
    }
}

#[derive(Default)]
struct FbxRawGeometry {
    id: i64,
    verts: Option<Vec<f32>>,
    indices: Option<Vec<i32>>,
    normals: Option<Vec<f32>>,
    normal_indices: Option<Vec<i32>>,
    normal_mapping: String,
    uvs: Option<Vec<f32>>,
    uv_indices: Option<Vec<i32>>,
    uv_mapping: String,
}

#[derive(Default)]
struct FbxParsedScene {
    geometries: Vec<FbxRawGeometry>,
    models: HashMap<i64, FbxModelTransform>,
    materials: HashMap<i64, [f32; 4]>,
    connections: Vec<(i64, i64)>,
}

fn push_fbx_geometry(
    accum: &mut FbxGeometryAccum,
    geom: &FbxRawGeometry,
    world_matrix: Mat4,
    material_rgba: Option<[f32; 4]>,
) -> Result<(), String> {
    let (Some(verts), Some(poly_indices)) = (geom.verts.as_deref(), geom.indices.as_deref()) else {
        return Ok(());
    };
    if verts.len() < 9 || !verts.len().is_multiple_of(3) {
        return Ok(());
    }
    let vert_count = verts.len() / 3;
    let base = accum.positions.len() as u32;
    let mat3 = Mat3::from_mat4(world_matrix);
    let det = mat3.determinant();
    let normal_mat = if det.is_finite() && det.abs() > 1e-8 {
        mat3.inverse().transpose()
    } else {
        Mat3::IDENTITY
    };
    let flip_winding = det.is_finite() && det < 0.0;

    let mut ctrl_positions = Vec::with_capacity(vert_count);
    for chunk in verts.as_chunks::<3>().0 {
        if !chunk.iter().all(|v| v.is_finite()) {
            return Err("FBX contains non-finite vertex coordinates".to_owned());
        }
        ctrl_positions.push(
            world_matrix
                .transform_point3(Vec3::from_array(*chunk))
                .to_array(),
        );
    }

    let normal_mapping = geom.normal_mapping.as_str();
    let uv_mapping = geom.uv_mapping.as_str();
    let normal_needs_split = normal_mapping.eq_ignore_ascii_case("ByPolygonVertex")
        || normal_mapping.eq_ignore_ascii_case("ByPolygon")
        || geom.normal_indices.is_some();
    let uv_needs_split = uv_mapping.eq_ignore_ascii_case("ByPolygonVertex")
        || uv_mapping.eq_ignore_ascii_case("ByPolygon")
        || geom.uv_indices.is_some();

    let lookup_normal = |ctrl_idx: usize, pv_idx: usize, poly_idx: usize| -> Option<[f32; 3]> {
        let arr = geom.normals.as_deref()?;
        let base_idx = if normal_mapping.eq_ignore_ascii_case("ByPolygonVertex") {
            pv_idx
        } else if normal_mapping.eq_ignore_ascii_case("ByPolygon") {
            poly_idx
        } else if normal_mapping.eq_ignore_ascii_case("AllSame") {
            0
        } else {
            ctrl_idx
        };
        let mapped = if let Some(idxs) = geom.normal_indices.as_deref() {
            usize::try_from(*idxs.get(base_idx)?).ok()?
        } else {
            base_idx
        };
        let off = mapped.checked_mul(3)?;
        let n = normal_mat * Vec3::new(*arr.get(off)?, *arr.get(off + 1)?, *arr.get(off + 2)?);
        let len = n.length();
        if len > 1e-6 && len.is_finite() {
            Some((n / len).to_array())
        } else {
            Some([0.0, 1.0, 0.0])
        }
    };
    let lookup_uv = |ctrl_idx: usize, pv_idx: usize, poly_idx: usize| -> Option<[f32; 2]> {
        let arr = geom.uvs.as_deref()?;
        let base_idx = if uv_mapping.eq_ignore_ascii_case("ByPolygonVertex") {
            pv_idx
        } else if uv_mapping.eq_ignore_ascii_case("ByPolygon") {
            poly_idx
        } else if uv_mapping.eq_ignore_ascii_case("AllSame") {
            0
        } else {
            ctrl_idx
        };
        let mapped = if let Some(idxs) = geom.uv_indices.as_deref() {
            usize::try_from(*idxs.get(base_idx)?).ok()?
        } else {
            base_idx
        };
        let off = mapped.checked_mul(2)?;
        let u = *arr.get(off)?;
        let v = *arr.get(off + 1)?;
        if u.is_finite() && v.is_finite() {
            Some([u, 1.0 - v])
        } else {
            Some([0.0, 0.0])
        }
    };

    let had_normals = accum.normals.len() == base as usize;
    let had_uvs = accum.uvs.len() == base as usize;
    let emit_normals = had_normals && geom.normals.is_some();
    let emit_uvs = had_uvs && geom.uvs.is_some();
    let need_split = (emit_normals && normal_needs_split) || (emit_uvs && uv_needs_split);

    let push_tri = |indices: &mut Vec<u32>, a: u32, b: u32, c: u32| {
        if flip_winding {
            indices.push(a);
            indices.push(c);
            indices.push(b);
        } else {
            indices.push(a);
            indices.push(b);
            indices.push(c);
        }
    };

    if need_split {
        let mut ring: Vec<u32> = Vec::with_capacity(8);
        let mut poly_idx = 0_usize;
        for (pv_idx, &raw_idx) in poly_indices.iter().enumerate() {
            let is_end = raw_idx < 0;
            let actual = if is_end {
                raw_idx.checked_neg().and_then(|v| v.checked_sub(1))
            } else {
                Some(raw_idx)
            };
            if let Some(idx) = actual
                && idx >= 0
                && (idx as usize) < vert_count
            {
                if accum.positions.len().saturating_add(1) > MAX_FBX_VERTICES {
                    return Err(format!(
                        "FBX vertex count exceeds {MAX_FBX_VERTICES} budget"
                    ));
                }
                let ci = idx as usize;
                let v_idx = u32::try_from(accum.positions.len())
                    .map_err(|_| "FBX vertex index overflow".to_owned())?;
                accum.positions.push(ctrl_positions[ci]);
                if emit_normals {
                    accum
                        .normals
                        .push(lookup_normal(ci, pv_idx, poly_idx).unwrap_or([0.0, 1.0, 0.0]));
                }
                if emit_uvs {
                    accum
                        .uvs
                        .push(lookup_uv(ci, pv_idx, poly_idx).unwrap_or([0.0, 0.0]));
                }
                ring.push(v_idx);
            }
            if is_end {
                if ring.len() >= 3 {
                    let v0 = ring[0];
                    for pair in ring[1..].windows(2) {
                        push_tri(&mut accum.indices, v0, pair[0], pair[1]);
                    }
                }
                ring.clear();
                poly_idx += 1;
            }
        }
        if ring.len() >= 3 {
            let v0 = ring[0];
            for pair in ring[1..].windows(2) {
                push_tri(&mut accum.indices, v0, pair[0], pair[1]);
            }
        }
    } else {
        if accum.positions.len().saturating_add(vert_count) > MAX_FBX_VERTICES {
            return Err(format!(
                "FBX vertex count exceeds {MAX_FBX_VERTICES} budget"
            ));
        }
        accum.positions.extend_from_slice(&ctrl_positions);
        if emit_normals {
            for ci in 0..vert_count {
                accum
                    .normals
                    .push(lookup_normal(ci, ci, 0).unwrap_or([0.0, 1.0, 0.0]));
            }
        }
        if emit_uvs {
            for ci in 0..vert_count {
                accum.uvs.push(lookup_uv(ci, ci, 0).unwrap_or([0.0, 0.0]));
            }
        }
        let mut ring: Vec<u32> = Vec::with_capacity(8);
        for &raw_idx in poly_indices {
            let is_end = raw_idx < 0;
            let actual = if is_end {
                raw_idx.checked_neg().and_then(|v| v.checked_sub(1))
            } else {
                Some(raw_idx)
            };
            if let Some(idx) = actual
                && idx >= 0
                && (idx as usize) < vert_count
            {
                ring.push(base + idx as u32);
            }
            if is_end {
                if ring.len() >= 3 {
                    let v0 = ring[0];
                    for pair in ring[1..].windows(2) {
                        push_tri(&mut accum.indices, v0, pair[0], pair[1]);
                    }
                }
                ring.clear();
            }
        }
        if ring.len() >= 3 {
            let v0 = ring[0];
            for pair in ring[1..].windows(2) {
                push_tri(&mut accum.indices, v0, pair[0], pair[1]);
            }
        }
    }

    if let Some(rgba) = material_rgba {
        if !accum.has_material_colors && base > 0 {
            accum.colors.resize(base as usize, [1.0, 1.0, 1.0, 1.0]);
        }
        accum.has_material_colors = true;
        accum.colors.resize(accum.positions.len(), rgba);
    } else if accum.has_material_colors {
        accum
            .colors
            .resize(accum.positions.len(), [1.0, 1.0, 1.0, 1.0]);
    }
    Ok(())
}

fn resolve_fbx_model_world_mat(
    model_id: i64,
    models: &HashMap<i64, FbxModelTransform>,
    parent_map: &HashMap<i64, i64>,
) -> Mat4 {
    let mut chain = Vec::new();
    let mut visited = Vec::with_capacity(8);
    let mut cur = Some(model_id);
    while let Some(id) = cur {
        if visited.len() > 64 || visited.contains(&id) {
            break;
        }
        visited.push(id);
        if let Some(tf) = models.get(&id) {
            chain.push(tf.to_mat4());
        }
        cur = parent_map.get(&id).copied();
    }
    let mut world = Mat4::IDENTITY;
    for m in chain.into_iter().rev() {
        world *= m;
    }
    world
}

fn build_fbx_accum_from_scene(parsed: FbxParsedScene) -> Result<FbxGeometryAccum, String> {
    let mut geom_to_models: HashMap<i64, Vec<i64>> = HashMap::new();
    let mut model_to_mat: HashMap<i64, [f32; 4]> = HashMap::new();
    let mut model_parent: HashMap<i64, i64> = HashMap::new();

    for &(child_id, parent_id) in &parsed.connections {
        if parsed.models.contains_key(&parent_id) {
            if let Some(&rgba) = parsed.materials.get(&child_id) {
                model_to_mat.entry(parent_id).or_insert(rgba);
            } else if parsed.models.contains_key(&child_id) && child_id != parent_id {
                model_parent.entry(child_id).or_insert(parent_id);
            } else {
                geom_to_models.entry(child_id).or_default().push(parent_id);
            }
        }
    }

    let fallback_mat = if parsed.materials.len() == 1 {
        parsed.materials.values().next().copied()
    } else {
        None
    };

    let mut accum = FbxGeometryAccum::default();
    for geom in &parsed.geometries {
        if geom.verts.is_none() || geom.indices.is_none() {
            continue;
        }
        if let Some(model_ids) = (geom.id != 0)
            .then(|| geom_to_models.get(&geom.id))
            .flatten()
            && !model_ids.is_empty()
        {
            for &mid in model_ids {
                let world = resolve_fbx_model_world_mat(mid, &parsed.models, &model_parent);
                let mat = model_to_mat.get(&mid).copied().or(fallback_mat);
                push_fbx_geometry(&mut accum, geom, world, mat)?;
            }
        } else {
            push_fbx_geometry(&mut accum, geom, Mat4::IDENTITY, fallback_mat)?;
        }
    }
    Ok(accum)
}

fn finalize_fbx_mesh(accum: FbxGeometryAccum) -> Result<DecodedMeshAsset, String> {
    if accum.positions.is_empty() || accum.indices.len() < 3 {
        return Err("FBX file contains no valid mesh geometry".to_owned());
    }
    let normals = if accum.normals.len() == accum.positions.len() {
        accum.normals
    } else {
        let mut calc = vec![[0.0f32; 3]; accum.positions.len()];
        for tri in accum.indices.as_chunks::<3>().0 {
            let (i0, i1, i2) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
            let a = Vec3::from_array(accum.positions[i0]);
            let b = Vec3::from_array(accum.positions[i1]);
            let c = Vec3::from_array(accum.positions[i2]);
            let n = (b - a).cross(c - a);
            for idx in [i0, i1, i2] {
                calc[idx][0] += n.x;
                calc[idx][1] += n.y;
                calc[idx][2] += n.z;
            }
        }
        for n in &mut calc {
            let v = Vec3::from_array(*n);
            let l = v.length();
            *n = if l > 1e-6 && l.is_finite() {
                (v / l).to_array()
            } else {
                [0.0, 1.0, 0.0]
            };
        }
        calc
    };
    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    let has_uvs = accum.uvs.len() == accum.positions.len();
    let has_colors = accum.has_material_colors && accum.colors.len() == accum.positions.len();
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, accum.positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    if has_uvs {
        mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, accum.uvs);
    }
    if has_colors {
        mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, accum.colors);
    }
    mesh.insert_indices(Indices::U32(accum.indices));
    Ok(DecodedMeshAsset {
        mesh,
        has_vertex_colors: has_colors,
        is_point_splat: false,
    })
}

fn read_fbx_u32(bytes: &[u8], offset: usize) -> Result<u32, String> {
    let slice = bytes
        .get(offset..offset + 4)
        .ok_or_else(|| "truncated FBX u32".to_owned())?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_fbx_u64(bytes: &[u8], offset: usize) -> Result<u64, String> {
    let slice = bytes
        .get(offset..offset + 8)
        .ok_or_else(|| "truncated FBX u64".to_owned())?;
    Ok(u64::from_le_bytes([
        slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6], slice[7],
    ]))
}

fn decode_fbx_array_bytes<'a>(
    bytes: &'a [u8],
    pos: usize,
    elem_size: usize,
) -> Result<(std::borrow::Cow<'a, [u8]>, usize), String> {
    let arr_len = read_fbx_u32(bytes, pos)? as usize;
    let encoding = read_fbx_u32(bytes, pos + 4)?;
    let comp_len = read_fbx_u32(bytes, pos + 8)? as usize;
    let data_start = pos + 12;
    let data_end = data_start
        .checked_add(comp_len)
        .ok_or_else(|| "FBX property array overflow".to_owned())?;
    let payload = bytes
        .get(data_start..data_end)
        .ok_or_else(|| "truncated FBX property array".to_owned())?;
    let expected = arr_len
        .checked_mul(elem_size)
        .ok_or_else(|| "FBX array byte size overflow".to_owned())?;
    if expected as u64 > MAX_FBX_DECOMPRESSED_BYTES {
        return Err("FBX array exceeds maximum memory budget".to_owned());
    }
    if encoding == 0 {
        return Ok((std::borrow::Cow::Borrowed(payload), data_end));
    }
    if encoding == 1 {
        use std::io::Read;
        let decoder = flate2::read::ZlibDecoder::new(Cursor::new(payload));
        let mut out = Vec::with_capacity(expected.min(1024 * 1024));
        decoder
            .take(MAX_FBX_DECOMPRESSED_BYTES + 1)
            .read_to_end(&mut out)
            .map_err(|err| format!("FBX zlib decode failed: {err}"))?;
        if out.len() as u64 > MAX_FBX_DECOMPRESSED_BYTES {
            return Err("FBX decompressed array exceeds limit".to_owned());
        }
        return Ok((std::borrow::Cow::Owned(out), data_end));
    }
    Err(format!("unsupported FBX array encoding: {encoding}"))
}

fn read_fbx_f32_array(bytes: &[u8], prop_start: usize) -> Result<Option<Vec<f32>>, String> {
    let Some(&tag) = bytes.get(prop_start) else {
        return Ok(None);
    };
    match tag {
        b'd' => {
            let (raw, _) = decode_fbx_array_bytes(bytes, prop_start + 1, 8)?;
            let mut out = Vec::with_capacity(raw.len() / 8);
            for chunk in raw.as_chunks::<8>().0 {
                out.push(f64::from_le_bytes(*chunk) as f32);
            }
            Ok(Some(out))
        }
        b'f' => {
            let (raw, _) = decode_fbx_array_bytes(bytes, prop_start + 1, 4)?;
            let mut out = Vec::with_capacity(raw.len() / 4);
            for chunk in raw.as_chunks::<4>().0 {
                out.push(f32::from_le_bytes(*chunk));
            }
            Ok(Some(out))
        }
        _ => Ok(None),
    }
}

fn read_fbx_i32_array(bytes: &[u8], prop_start: usize) -> Result<Option<Vec<i32>>, String> {
    let Some(&tag) = bytes.get(prop_start) else {
        return Ok(None);
    };
    if tag != b'i' {
        return Ok(None);
    }
    let (raw, _) = decode_fbx_array_bytes(bytes, prop_start + 1, 4)?;
    let mut out = Vec::with_capacity(raw.len() / 4);
    for chunk in raw.as_chunks::<4>().0 {
        out.push(i32::from_le_bytes(*chunk));
    }
    Ok(Some(out))
}

fn parse_fbx_bin_header(
    bytes: &[u8],
    offset: usize,
    is_64: bool,
) -> Result<(usize, usize, usize, usize, String), String> {
    let (end_offset, num_props, prop_len, name_len_off, hdr_end) = if is_64 {
        (
            usize::try_from(read_fbx_u64(bytes, offset)?)
                .map_err(|_| "FBX 64-bit end offset overflow".to_owned())?,
            usize::try_from(read_fbx_u64(bytes, offset + 8)?)
                .map_err(|_| "FBX 64-bit prop count overflow".to_owned())?,
            usize::try_from(read_fbx_u64(bytes, offset + 16)?)
                .map_err(|_| "FBX 64-bit prop len overflow".to_owned())?,
            offset + 24,
            offset + 25,
        )
    } else {
        (
            usize::try_from(read_fbx_u32(bytes, offset)?)
                .map_err(|_| "FBX end offset overflow".to_owned())?,
            usize::try_from(read_fbx_u32(bytes, offset + 4)?)
                .map_err(|_| "FBX prop count overflow".to_owned())?,
            usize::try_from(read_fbx_u32(bytes, offset + 8)?)
                .map_err(|_| "FBX prop len overflow".to_owned())?,
            offset + 12,
            offset + 13,
        )
    };
    if end_offset == 0 && num_props == 0 && prop_len == 0 {
        return Ok((0, 0, 0, hdr_end, String::new()));
    }
    let name_len = usize::from(
        *bytes
            .get(name_len_off)
            .ok_or_else(|| "truncated FBX name len".to_owned())?,
    );
    let name_end = hdr_end
        .checked_add(name_len)
        .ok_or_else(|| "FBX name overflow".to_owned())?;
    let name_bytes = bytes
        .get(hdr_end..name_end)
        .ok_or_else(|| "truncated FBX node name".to_owned())?;
    let name = String::from_utf8_lossy(name_bytes).into_owned();
    let children_start = name_end
        .checked_add(prop_len)
        .ok_or_else(|| "FBX prop list overflow".to_owned())?;
    if children_start > end_offset || end_offset > bytes.len() {
        return Err("corrupt FBX node bounds".to_owned());
    }
    Ok((end_offset, num_props, name_end, children_start, name))
}

type FbxScalarProp = (Option<i64>, Option<f32>, Option<String>);

fn read_fbx_scalar_props(
    bytes: &[u8],
    prop_start: usize,
    prop_end: usize,
    num_props: usize,
) -> Result<Vec<FbxScalarProp>, String> {
    let mut out = Vec::with_capacity(num_props.min(12));
    let mut pos = prop_start;
    for _ in 0..num_props {
        let Some(&tag) = bytes.get(pos) else {
            return Err("truncated FBX prop".to_owned());
        };
        pos += 1;
        match tag {
            b'Y' => {
                let s = bytes.get(pos..pos + 2).ok_or("truncated FBX i16")?;
                let v = i16::from_le_bytes([s[0], s[1]]);
                out.push((Some(i64::from(v)), Some(f32::from(v)), None));
                pos += 2;
            }
            b'C' => {
                let v = *bytes.get(pos).ok_or("truncated FBX bool")?;
                out.push((Some(i64::from(v)), Some(f32::from(v)), None));
                pos += 1;
            }
            b'I' => {
                let v = read_fbx_u32(bytes, pos)? as i32;
                out.push((Some(i64::from(v)), Some(v as f32), None));
                pos += 4;
            }
            b'F' => {
                let s = bytes.get(pos..pos + 4).ok_or("truncated FBX f32")?;
                let v = f32::from_le_bytes([s[0], s[1], s[2], s[3]]);
                out.push((None, Some(v), None));
                pos += 4;
            }
            b'D' => {
                let s = bytes.get(pos..pos + 8).ok_or("truncated FBX f64")?;
                let v = f64::from_le_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]]);
                out.push((None, Some(v as f32), None));
                pos += 8;
            }
            b'L' => {
                let v = read_fbx_u64(bytes, pos)? as i64;
                out.push((Some(v), Some(v as f32), None));
                pos += 8;
            }
            b'S' | b'R' => {
                let len = read_fbx_u32(bytes, pos)? as usize;
                let end = pos
                    .checked_add(4)
                    .and_then(|s| s.checked_add(len))
                    .ok_or("FBX string overflow")?;
                let slice = bytes.get(pos + 4..end).ok_or("truncated FBX string")?;
                let s = if tag == b'S' {
                    Some(String::from_utf8_lossy(slice).into_owned())
                } else {
                    None
                };
                out.push((None, None, s));
                pos = end;
            }
            b'f' | b'd' | b'i' | b'l' | b'b' => {
                let comp_len = read_fbx_u32(bytes, pos + 8)? as usize;
                pos = pos
                    .checked_add(12)
                    .and_then(|s| s.checked_add(comp_len))
                    .ok_or("FBX array skip overflow")?;
                out.push((None, None, None));
            }
            _ => return Err("unknown FBX prop tag".to_owned()),
        }
        if pos > prop_end {
            return Err("FBX prop out of bounds".to_owned());
        }
    }
    Ok(out)
}

fn walk_fbx_geometry_node(
    bytes: &[u8],
    start: usize,
    end: usize,
    is_64: bool,
    depth: usize,
    in_layer: Option<&str>,
    geom: &mut FbxRawGeometry,
) -> Result<(), String> {
    if depth > MAX_FBX_NODE_DEPTH {
        return Err("FBX geometry nesting depth exceeded".to_owned());
    }
    let mut off = start;
    while off < end {
        let (node_end, num_props, prop_start, children_start, name) =
            parse_fbx_bin_header(bytes, off, is_64)?;
        if node_end == 0 {
            break;
        }
        match name.as_str() {
            "Vertices" if num_props > 0 => {
                geom.verts = read_fbx_f32_array(bytes, prop_start)?;
            }
            "PolygonVertexIndex" if num_props > 0 => {
                geom.indices = read_fbx_i32_array(bytes, prop_start)?;
            }
            "Normals" if num_props > 0 && geom.normals.is_none() => {
                geom.normals = read_fbx_f32_array(bytes, prop_start)?;
            }
            "NormalsIndex" if num_props > 0 && geom.normal_indices.is_none() => {
                geom.normal_indices = read_fbx_i32_array(bytes, prop_start)?;
            }
            "UV" if num_props > 0 && geom.uvs.is_none() => {
                geom.uvs = read_fbx_f32_array(bytes, prop_start)?;
            }
            "UVIndex" if num_props > 0 && geom.uv_indices.is_none() => {
                geom.uv_indices = read_fbx_i32_array(bytes, prop_start)?;
            }
            "MappingInformationType" if num_props > 0 => {
                if let Ok(props) = read_fbx_scalar_props(bytes, prop_start, children_start, 1)
                    && let Some(m) = props.first().and_then(|e| e.2.as_deref())
                {
                    match in_layer {
                        Some("LayerElementNormal") if geom.normal_mapping.is_empty() => {
                            geom.normal_mapping = m.to_owned();
                        }
                        Some("LayerElementUV") if geom.uv_mapping.is_empty() => {
                            geom.uv_mapping = m.to_owned();
                        }
                        _ => {}
                    }
                }
            }
            "LayerElementNormal" if children_start < node_end => {
                walk_fbx_geometry_node(
                    bytes,
                    children_start,
                    node_end,
                    is_64,
                    depth + 1,
                    Some("LayerElementNormal"),
                    geom,
                )?;
            }
            "LayerElementUV" if children_start < node_end => {
                walk_fbx_geometry_node(
                    bytes,
                    children_start,
                    node_end,
                    is_64,
                    depth + 1,
                    Some("LayerElementUV"),
                    geom,
                )?;
            }
            _ => {}
        }
        off = node_end;
    }
    Ok(())
}

fn walk_fbx_binary(
    bytes: &[u8],
    start: usize,
    end: usize,
    is_64: bool,
    depth: usize,
    scene: &mut FbxParsedScene,
) -> Result<(), String> {
    if depth > MAX_FBX_NODE_DEPTH {
        return Err("FBX nesting depth exceeded".to_owned());
    }
    let mut off = start;
    while off < end {
        let (node_end, num_props, prop_start, children_start, name) =
            parse_fbx_bin_header(bytes, off, is_64)?;
        if node_end == 0 {
            break;
        }
        if name == "Geometry" {
            let id = read_fbx_scalar_props(bytes, prop_start, children_start, num_props.min(1))
                .ok()
                .and_then(|p| p.first().and_then(|e| e.0))
                .unwrap_or(0);
            let mut geom = FbxRawGeometry {
                id,
                ..FbxRawGeometry::default()
            };
            walk_fbx_geometry_node(
                bytes,
                children_start,
                node_end,
                is_64,
                depth + 1,
                None,
                &mut geom,
            )?;
            scene.geometries.push(geom);
        } else if name == "Model" {
            let id = read_fbx_scalar_props(bytes, prop_start, children_start, num_props.min(1))
                .ok()
                .and_then(|p| p.first().and_then(|e| e.0))
                .unwrap_or(0);
            let mut tf = FbxModelTransform::default();
            let mut sub = children_start;
            while sub < node_end {
                let (se, _, _, sc, sname) = parse_fbx_bin_header(bytes, sub, is_64)?;
                if se == 0 {
                    break;
                }
                if sname == "Properties70" && sc < se {
                    let mut p_off = sc;
                    while p_off < se {
                        let (pe, pnp, pps, pcs, pname) = parse_fbx_bin_header(bytes, p_off, is_64)?;
                        if pe == 0 {
                            break;
                        }
                        if pname == "P"
                            && pnp >= 7
                            && let Ok(props) = read_fbx_scalar_props(bytes, pps, pcs, pnp)
                            && let Some(key) = props.first().and_then(|e| e.2.as_deref())
                        {
                            let nums: Vec<f32> = props[4..].iter().filter_map(|e| e.1).collect();
                            if nums.len() >= 3 {
                                let v = Vec3::new(nums[0], nums[1], nums[2]);
                                match key {
                                    "Lcl Translation" => tf.translation = v,
                                    "Lcl Rotation" => tf.rotation_deg = v,
                                    "Lcl Scaling" => tf.scale = v,
                                    _ => {}
                                }
                            }
                        }
                        p_off = pe;
                    }
                }
                sub = se;
            }
            if id != 0 {
                scene.models.insert(id, tf);
            }
        } else if name == "Material" {
            let id = read_fbx_scalar_props(bytes, prop_start, children_start, num_props.min(1))
                .ok()
                .and_then(|p| p.first().and_then(|e| e.0))
                .unwrap_or(0);
            let mut rgba = [0.85_f32, 0.85, 0.85, 1.0];
            let mut sub = children_start;
            while sub < node_end {
                let (se, _, _, sc, sname) = parse_fbx_bin_header(bytes, sub, is_64)?;
                if se == 0 {
                    break;
                }
                if sname == "Properties70" && sc < se {
                    let mut p_off = sc;
                    while p_off < se {
                        let (pe, pnp, pps, pcs, pname) = parse_fbx_bin_header(bytes, p_off, is_64)?;
                        if pe == 0 {
                            break;
                        }
                        if pname == "P"
                            && pnp >= 5
                            && let Ok(props) = read_fbx_scalar_props(bytes, pps, pcs, pnp)
                            && let Some(key) = props.first().and_then(|e| e.2.as_deref())
                        {
                            let nums: Vec<f32> = props[4..].iter().filter_map(|e| e.1).collect();
                            match key {
                                "DiffuseColor" | "Diffuse" | "BaseColor" if nums.len() >= 3 => {
                                    rgba[0] = nums[0].clamp(0.0, 1.0);
                                    rgba[1] = nums[1].clamp(0.0, 1.0);
                                    rgba[2] = nums[2].clamp(0.0, 1.0);
                                }
                                "Opacity" if !nums.is_empty() => {
                                    rgba[3] = nums[0].clamp(0.0, 1.0);
                                }
                                _ => {}
                            }
                        }
                        p_off = pe;
                    }
                }
                sub = se;
            }
            if id != 0 {
                scene.materials.insert(id, rgba);
            }
        } else if name == "C" && num_props >= 3 {
            if let Ok(props) = read_fbx_scalar_props(bytes, prop_start, children_start, num_props)
                && let (Some(c_id), Some(p_id)) = (
                    props.get(1).and_then(|e| e.0),
                    props.get(2).and_then(|e| e.0),
                )
            {
                scene.connections.push((c_id, p_id));
            }
        } else if (name == "Objects" || name == "Connections") && children_start < node_end {
            walk_fbx_binary(bytes, children_start, node_end, is_64, depth + 1, scene)?;
        }
        off = node_end;
    }
    Ok(())
}

fn decode_fbx_binary(bytes: &[u8]) -> Result<DecodedMeshAsset, String> {
    if bytes.len() < 27 {
        return Err("truncated binary FBX header".to_owned());
    }
    let version = read_fbx_u32(bytes, 23)?;
    let is_64 = version >= 7500;
    let mut scene = FbxParsedScene::default();
    walk_fbx_binary(bytes, 27, bytes.len(), is_64, 0, &mut scene)?;
    let accum = build_fbx_accum_from_scene(scene)?;
    finalize_fbx_mesh(accum)
}

fn find_ascii_fbx_matching_brace(s: &str, open_idx: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut depth = 0_usize;
    let mut in_str = false;
    let mut i = open_idx;
    while i < bytes.len() {
        let b = bytes[i];
        if in_str {
            if b == b'"' {
                in_str = false;
            }
        } else if b == b'"' {
            in_str = true;
        } else if b == b'{' {
            depth += 1;
        } else if b == b'}' {
            depth = depth.saturating_sub(1);
            if depth == 0 {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

fn find_ascii_fbx_key_colon(section: &str, key: &str) -> Option<usize> {
    let needle = format!("{key}:");
    let bytes = section.as_bytes();
    let mut search_from = 0_usize;
    while let Some(rel) = section[search_from..].find(&needle) {
        let abs = search_from + rel;
        let boundary_ok =
            abs == 0 || !(bytes[abs - 1].is_ascii_alphanumeric() || bytes[abs - 1] == b'_');
        if boundary_ok {
            return Some(abs);
        }
        search_from = abs + 1;
    }
    None
}

fn extract_ascii_fbx_block<'a>(section: &'a str, key: &str) -> Option<&'a str> {
    let rel = find_ascii_fbx_key_colon(section, key)?;
    let after = rel + key.len() + 1;
    let open = section[after..].find('{')?;
    let open_abs = after + open;
    let close_abs = find_ascii_fbx_matching_brace(section, open_abs)?;
    Some(&section[open_abs + 1..close_abs])
}

fn extract_ascii_fbx_first_array(section: &str, key: &str) -> Option<String> {
    let body = extract_ascii_fbx_block(section, key)?;
    let a_idx = find_ascii_fbx_key_colon(body, "a")?;
    Some(body[a_idx + 2..].trim().to_owned())
}

fn extract_ascii_fbx_quoted(section: &str, key: &str) -> Option<String> {
    let rel = find_ascii_fbx_key_colon(section, key)?;
    let rest = &section[rel + key.len() + 1..];
    let q1 = rest.find('"')?;
    let after_q1 = &rest[q1 + 1..];
    let q2 = after_q1.find('"')?;
    Some(after_q1[..q2].to_owned())
}

fn parse_ascii_fbx_header_id(header: &str) -> i64 {
    header
        .split(',')
        .next()
        .and_then(|s| s.trim().parse::<i64>().ok())
        .unwrap_or(0)
}

fn decode_fbx_ascii(bytes: &[u8]) -> Result<DecodedMeshAsset, String> {
    let text = std::str::from_utf8(bytes).map_err(|_| "invalid UTF-8 in ASCII FBX".to_owned())?;
    if !text.contains("Vertices:") || !text.contains("PolygonVertexIndex:") {
        return Err("ASCII FBX missing Vertices or PolygonVertexIndex blocks".to_owned());
    }
    let parse_f32s = |s: String| -> Vec<f32> {
        s.split(|c: char| c == ',' || c.is_ascii_whitespace())
            .filter(|t| !t.is_empty())
            .filter_map(|t| t.parse::<f32>().ok())
            .collect()
    };
    let parse_i32s = |s: String| -> Vec<i32> {
        s.split(|c: char| c == ',' || c.is_ascii_whitespace())
            .filter(|t| !t.is_empty())
            .filter_map(|t| t.parse::<i32>().ok())
            .collect()
    };
    let mut scene = FbxParsedScene::default();
    let mut cursor = 0_usize;
    while cursor < text.len() {
        let rest = &text[cursor..];
        let next_obj = ["Geometry", "Model", "Material"]
            .into_iter()
            .filter_map(|kw| find_ascii_fbx_key_colon(rest, kw).map(|pos| (pos, kw)))
            .min_by_key(|(pos, _)| *pos);
        let Some((rel, kw)) = next_obj else {
            break;
        };
        let after_kw = cursor + rel + kw.len() + 1;
        let Some(open_rel) = text[after_kw..].find('{') else {
            break;
        };
        let open_abs = after_kw + open_rel;
        let Some(close_abs) = find_ascii_fbx_matching_brace(text, open_abs) else {
            break;
        };
        let header = text[after_kw..open_abs].trim();
        let body = &text[open_abs + 1..close_abs];
        let id = parse_ascii_fbx_header_id(header);
        match kw {
            "Geometry" => {
                let verts = extract_ascii_fbx_first_array(body, "Vertices").map(parse_f32s);
                let indices =
                    extract_ascii_fbx_first_array(body, "PolygonVertexIndex").map(parse_i32s);
                let norm_scope =
                    extract_ascii_fbx_block(body, "LayerElementNormal").unwrap_or(body);
                let normals = extract_ascii_fbx_first_array(norm_scope, "Normals").map(parse_f32s);
                let normal_indices =
                    extract_ascii_fbx_first_array(norm_scope, "NormalsIndex").map(parse_i32s);
                let normal_mapping = extract_ascii_fbx_quoted(norm_scope, "MappingInformationType")
                    .unwrap_or_default();
                let uv_scope = extract_ascii_fbx_block(body, "LayerElementUV").unwrap_or(body);
                let uvs = extract_ascii_fbx_first_array(uv_scope, "UV").map(parse_f32s);
                let uv_indices = extract_ascii_fbx_first_array(uv_scope, "UVIndex").map(parse_i32s);
                let uv_mapping = extract_ascii_fbx_quoted(uv_scope, "MappingInformationType")
                    .unwrap_or_default();
                scene.geometries.push(FbxRawGeometry {
                    id,
                    verts,
                    indices,
                    normals,
                    normal_indices,
                    normal_mapping,
                    uvs,
                    uv_indices,
                    uv_mapping,
                });
            }
            "Model" if id != 0 => {
                let mut tf = FbxModelTransform::default();
                for line in body.lines() {
                    let t = line.trim();
                    let Some(p_rest) = t.strip_prefix("P:") else {
                        continue;
                    };
                    let parts: Vec<&str> = p_rest.split(',').map(str::trim).collect();
                    if parts.len() >= 7 {
                        let key = parts[0].trim_matches('"');
                        let nums: Vec<f32> = parts[4..]
                            .iter()
                            .filter_map(|s| s.parse::<f32>().ok())
                            .collect();
                        if nums.len() >= 3 {
                            let v = Vec3::new(nums[0], nums[1], nums[2]);
                            match key {
                                "Lcl Translation" => tf.translation = v,
                                "Lcl Rotation" => tf.rotation_deg = v,
                                "Lcl Scaling" => tf.scale = v,
                                _ => {}
                            }
                        }
                    }
                }
                scene.models.insert(id, tf);
            }
            "Material" if id != 0 => {
                let mut rgba = [0.85_f32, 0.85, 0.85, 1.0];
                for line in body.lines() {
                    let t = line.trim();
                    let Some(p_rest) = t.strip_prefix("P:") else {
                        continue;
                    };
                    let parts: Vec<&str> = p_rest.split(',').map(str::trim).collect();
                    if parts.len() >= 5 {
                        let key = parts[0].trim_matches('"');
                        let nums: Vec<f32> = parts[4..]
                            .iter()
                            .filter_map(|s| s.parse::<f32>().ok())
                            .collect();
                        match key {
                            "DiffuseColor" | "Diffuse" | "BaseColor" if nums.len() >= 3 => {
                                rgba[0] = nums[0].clamp(0.0, 1.0);
                                rgba[1] = nums[1].clamp(0.0, 1.0);
                                rgba[2] = nums[2].clamp(0.0, 1.0);
                            }
                            "Opacity" if !nums.is_empty() => {
                                rgba[3] = nums[0].clamp(0.0, 1.0);
                            }
                            _ => {}
                        }
                    }
                }
                scene.materials.insert(id, rgba);
            }
            _ => {}
        }
        cursor = close_abs + 1;
    }

    for line in text.lines() {
        let t = line.trim();
        let Some(c_rest) = t.strip_prefix("C:") else {
            continue;
        };
        let parts: Vec<&str> = c_rest.split(',').map(str::trim).collect();
        if parts.len() >= 3
            && let (Ok(c_id), Ok(p_id)) = (parts[1].parse::<i64>(), parts[2].parse::<i64>())
        {
            scene.connections.push((c_id, p_id));
        }
    }

    let accum = build_fbx_accum_from_scene(scene)?;
    finalize_fbx_mesh(accum)
}

fn decode_fbx(bytes: &[u8]) -> Result<DecodedMeshAsset, String> {
    if bytes.starts_with(b"Kaydara FBX Binary  \0") {
        decode_fbx_binary(bytes)
    } else {
        decode_fbx_ascii(bytes)
    }
}

fn decode_obj(bytes: &[u8]) -> Result<DecodedMeshAsset, String> {
    let mut cursor = Cursor::new(bytes);
    let (models, _) = tobj::load_obj_buf(&mut cursor, &default_obj_load_options(), |_| {
        Ok((Vec::new(), Default::default()))
    })
    .map_err(|err| format!("failed to parse OBJ: {err}"))?;

    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut normals: Vec<[f32; 3]> = Vec::new();
    let mut uvs: Vec<[f32; 2]> = Vec::new();
    let mut colors: Vec<[f32; 4]> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    let mut has_any_normals = true;
    let mut has_any_colors = false;

    for model in models {
        let m = model.mesh;
        if m.positions.len() < 3 || m.indices.is_empty() {
            continue;
        }
        let vertex_count = m.positions.len() / 3;
        let base_vertex = u32::try_from(positions.len())
            .map_err(|_| "OBJ vertex count exceeds u32 index limit".to_owned())?;

        for i in 0..vertex_count {
            let x = m.positions[i * 3];
            let y = m.positions[i * 3 + 1];
            let z = m.positions[i * 3 + 2];
            positions.push([
                if x.is_finite() { x } else { 0.0 },
                if y.is_finite() { y } else { 0.0 },
                if z.is_finite() { z } else { 0.0 },
            ]);
        }

        if m.normals.len() >= vertex_count * 3 {
            for i in 0..vertex_count {
                let nx = m.normals[i * 3];
                let ny = m.normals[i * 3 + 1];
                let nz = m.normals[i * 3 + 2];
                let v = Vec3::new(nx, ny, nz).normalize_or_zero();
                normals.push(if v.length_squared() > 0.0 {
                    v.to_array()
                } else {
                    [0.0, 1.0, 0.0]
                });
            }
        } else {
            has_any_normals = false;
            normals.resize(positions.len(), [0.0, 1.0, 0.0]);
        }

        if m.texcoords.len() >= vertex_count * 2 {
            for i in 0..vertex_count {
                let u = m.texcoords[i * 2];
                let v = m.texcoords[i * 2 + 1];
                uvs.push([
                    if u.is_finite() { u } else { 0.0 },
                    if v.is_finite() { 1.0 - v } else { 0.0 },
                ]);
            }
        } else {
            uvs.resize(positions.len(), [0.0, 0.0]);
        }

        if m.vertex_color.len() >= vertex_count * 3 {
            if !has_any_colors && !colors.is_empty() {
                colors.resize(base_vertex as usize, [1.0, 1.0, 1.0, 1.0]);
            }
            has_any_colors = true;
            for i in 0..vertex_count {
                let r = m.vertex_color[i * 3].clamp(0.0, 1.0);
                let g = m.vertex_color[i * 3 + 1].clamp(0.0, 1.0);
                let b = m.vertex_color[i * 3 + 2].clamp(0.0, 1.0);
                colors.push([r, g, b, 1.0]);
            }
        } else if has_any_colors {
            colors.resize(positions.len(), [1.0, 1.0, 1.0, 1.0]);
        }

        for idx in m.indices {
            if (idx as usize) < vertex_count {
                indices.push(base_vertex.saturating_add(idx));
            }
        }
    }

    if positions.is_empty() || indices.len() < 3 {
        return Err("OBJ contains no renderable triangles".to_owned());
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    if has_any_normals {
        mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    }
    if has_any_colors {
        mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, colors);
    }
    mesh.insert_indices(Indices::U32(indices));
    if !has_any_normals {
        let _ = mesh.try_compute_normals();
    }

    Ok(DecodedMeshAsset {
        mesh,
        has_vertex_colors: has_any_colors,
        is_point_splat: false,
    })
}

fn read_f32_le(bytes: &[u8], offset: usize) -> Option<f32> {
    let slice: [u8; 4] = bytes.get(offset..offset + 4)?.try_into().ok()?;
    let v = f32::from_le_bytes(slice);
    Some(if v.is_finite() { v } else { 0.0 })
}

fn decode_stl(bytes: &[u8]) -> Result<DecodedMeshAsset, String> {
    if bytes.len() >= 84 {
        let count_bytes: [u8; 4] = bytes[80..84]
            .try_into()
            .map_err(|_| "invalid STL header".to_owned())?;
        let tri_count = u32::from_le_bytes(count_bytes) as usize;
        let expected_len = tri_count
            .checked_mul(50)
            .and_then(|body| body.checked_add(84));
        if expected_len == Some(bytes.len()) {
            return decode_stl_binary(bytes, tri_count);
        }
    }
    decode_stl_ascii(bytes)
}

fn decode_stl_binary(bytes: &[u8], tri_count: usize) -> Result<DecodedMeshAsset, String> {
    if tri_count == 0 || tri_count > MAX_STL_TRIANGLES {
        return Err(format!("STL triangle count out of range: {tri_count}"));
    }
    let vert_count = tri_count * 3;
    let mut positions = Vec::with_capacity(vert_count);
    let mut normals = Vec::with_capacity(vert_count);
    let mut uvs = Vec::with_capacity(vert_count);
    let mut indices = Vec::with_capacity(vert_count);

    for t in 0..tri_count {
        let base = 84 + t * 50;
        let nx = read_f32_le(bytes, base).unwrap_or(0.0);
        let ny = read_f32_le(bytes, base + 4).unwrap_or(0.0);
        let nz = read_f32_le(bytes, base + 8).unwrap_or(0.0);

        let v0 = Vec3::new(
            read_f32_le(bytes, base + 12).unwrap_or(0.0),
            read_f32_le(bytes, base + 16).unwrap_or(0.0),
            read_f32_le(bytes, base + 20).unwrap_or(0.0),
        );
        let v1 = Vec3::new(
            read_f32_le(bytes, base + 24).unwrap_or(0.0),
            read_f32_le(bytes, base + 28).unwrap_or(0.0),
            read_f32_le(bytes, base + 32).unwrap_or(0.0),
        );
        let v2 = Vec3::new(
            read_f32_le(bytes, base + 36).unwrap_or(0.0),
            read_f32_le(bytes, base + 40).unwrap_or(0.0),
            read_f32_le(bytes, base + 44).unwrap_or(0.0),
        );

        let raw_n = Vec3::new(nx, ny, nz);
        let n = if raw_n.length_squared() > 1e-8 {
            raw_n.normalize()
        } else {
            let computed = (v1 - v0).cross(v2 - v0);
            if computed.length_squared() > 1e-10 {
                computed.normalize()
            } else {
                Vec3::Y
            }
        };

        let base_idx = u32::try_from(positions.len())
            .map_err(|_| "STL vertex count exceeds u32".to_owned())?;
        positions.push(v0.to_array());
        positions.push(v1.to_array());
        positions.push(v2.to_array());
        normals.push(n.to_array());
        normals.push(n.to_array());
        normals.push(n.to_array());
        uvs.push([0.0, 0.0]);
        uvs.push([1.0, 0.0]);
        uvs.push([0.5, 1.0]);
        indices.push(base_idx);
        indices.push(base_idx + 1);
        indices.push(base_idx + 2);
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_indices(Indices::U32(indices));

    Ok(DecodedMeshAsset {
        mesh,
        has_vertex_colors: false,
        is_point_splat: false,
    })
}

fn decode_stl_ascii(bytes: &[u8]) -> Result<DecodedMeshAsset, String> {
    let text = std::str::from_utf8(bytes).map_err(|_| "ASCII STL is not valid UTF-8".to_owned())?;
    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut normals: Vec<[f32; 3]> = Vec::new();
    let mut uvs: Vec<[f32; 2]> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();

    let mut current_normal = Vec3::Y;
    let mut facet_verts: Vec<Vec3> = Vec::with_capacity(3);

    for line in text.lines() {
        let mut tokens = line.split_whitespace();
        let Some(head) = tokens.next() else {
            continue;
        };
        if head.eq_ignore_ascii_case("facet") {
            facet_verts.clear();
            if tokens
                .next()
                .is_some_and(|w| w.eq_ignore_ascii_case("normal"))
            {
                let nx = tokens
                    .next()
                    .and_then(|s| s.parse::<f32>().ok())
                    .unwrap_or(0.0);
                let ny = tokens
                    .next()
                    .and_then(|s| s.parse::<f32>().ok())
                    .unwrap_or(0.0);
                let nz = tokens
                    .next()
                    .and_then(|s| s.parse::<f32>().ok())
                    .unwrap_or(0.0);
                let n = Vec3::new(nx, ny, nz);
                current_normal = if n.is_finite() && n.length_squared() > 1e-8 {
                    n.normalize()
                } else {
                    Vec3::ZERO
                };
            }
        } else if head.eq_ignore_ascii_case("vertex") {
            let x = tokens.next().and_then(|s| s.parse::<f32>().ok());
            let y = tokens.next().and_then(|s| s.parse::<f32>().ok());
            let z = tokens.next().and_then(|s| s.parse::<f32>().ok());
            if let (Some(x), Some(y), Some(z)) = (x, y, z)
                && x.is_finite()
                && y.is_finite()
                && z.is_finite()
            {
                facet_verts.push(Vec3::new(x, y, z));
            }
        } else if head.eq_ignore_ascii_case("endfacet") && facet_verts.len() >= 3 {
            let v0 = facet_verts[0];
            for k in 1..(facet_verts.len() - 1) {
                let v1 = facet_verts[k];
                let v2 = facet_verts[k + 1];
                let n = if current_normal.length_squared() > 1e-8 {
                    current_normal
                } else {
                    let c = (v1 - v0).cross(v2 - v0);
                    if c.length_squared() > 1e-10 {
                        c.normalize()
                    } else {
                        Vec3::Y
                    }
                };
                let base_idx = u32::try_from(positions.len())
                    .map_err(|_| "ASCII STL vertex count exceeds u32".to_owned())?;
                positions.push(v0.to_array());
                positions.push(v1.to_array());
                positions.push(v2.to_array());
                normals.push(n.to_array());
                normals.push(n.to_array());
                normals.push(n.to_array());
                uvs.push([0.0, 0.0]);
                uvs.push([1.0, 0.0]);
                uvs.push([0.5, 1.0]);
                indices.push(base_idx);
                indices.push(base_idx + 1);
                indices.push(base_idx + 2);
            }
            facet_verts.clear();
        }
    }

    if positions.is_empty() {
        return Err("STL contains no valid facets".to_owned());
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_indices(Indices::U32(indices));

    Ok(DecodedMeshAsset {
        mesh,
        has_vertex_colors: false,
        is_point_splat: false,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PlyFormat {
    Ascii,
    BinaryLe,
    BinaryBe,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PlyScalar {
    I8,
    U8,
    I16,
    U16,
    I32,
    U32,
    F32,
    F64,
}

impl PlyScalar {
    fn from_name(name: &str) -> Option<Self> {
        match name {
            "char" | "int8" => Some(Self::I8),
            "uchar" | "uint8" => Some(Self::U8),
            "short" | "int16" => Some(Self::I16),
            "ushort" | "uint16" => Some(Self::U16),
            "int" | "int32" => Some(Self::I32),
            "uint" | "uint32" => Some(Self::U32),
            "float" | "float32" => Some(Self::F32),
            "double" | "float64" => Some(Self::F64),
            _ => None,
        }
    }

    const fn byte_len(self) -> usize {
        match self {
            Self::I8 | Self::U8 => 1,
            Self::I16 | Self::U16 => 2,
            Self::I32 | Self::U32 | Self::F32 => 4,
            Self::F64 => 8,
        }
    }

    fn read_bin(self, data: &[u8], offset: usize, le: bool) -> Option<(f64, usize)> {
        let len = self.byte_len();
        let end = offset.checked_add(len)?;
        let slice = data.get(offset..end)?;
        let val = match self {
            Self::I8 => f64::from(slice[0] as i8),
            Self::U8 => f64::from(slice[0]),
            Self::I16 => {
                let arr: [u8; 2] = slice.try_into().ok()?;
                f64::from(if le {
                    i16::from_le_bytes(arr)
                } else {
                    i16::from_be_bytes(arr)
                })
            }
            Self::U16 => {
                let arr: [u8; 2] = slice.try_into().ok()?;
                f64::from(if le {
                    u16::from_le_bytes(arr)
                } else {
                    u16::from_be_bytes(arr)
                })
            }
            Self::I32 => {
                let arr: [u8; 4] = slice.try_into().ok()?;
                f64::from(if le {
                    i32::from_le_bytes(arr)
                } else {
                    i32::from_be_bytes(arr)
                })
            }
            Self::U32 => {
                let arr: [u8; 4] = slice.try_into().ok()?;
                f64::from(if le {
                    u32::from_le_bytes(arr)
                } else {
                    u32::from_be_bytes(arr)
                })
            }
            Self::F32 => {
                let arr: [u8; 4] = slice.try_into().ok()?;
                let f = if le {
                    f32::from_le_bytes(arr)
                } else {
                    f32::from_be_bytes(arr)
                };
                if f.is_finite() { f64::from(f) } else { 0.0 }
            }
            Self::F64 => {
                let arr: [u8; 8] = slice.try_into().ok()?;
                let f = if le {
                    f64::from_le_bytes(arr)
                } else {
                    f64::from_be_bytes(arr)
                };
                if f.is_finite() { f } else { 0.0 }
            }
        };
        Some((val, end))
    }
}

fn parse_ply_list_count(
    cnt_f: f64,
    remaining_bytes: usize,
    item_len: usize,
) -> Result<usize, String> {
    if !cnt_f.is_finite() || cnt_f < 0.0 {
        return Err("invalid binary PLY list count".to_owned());
    }
    let max_items = remaining_bytes / item_len.max(1);
    if cnt_f > max_items as f64 {
        return Err("binary PLY list count exceeds payload bounds".to_owned());
    }
    let cnt = cnt_f as usize;
    if cnt > max_items {
        return Err("binary PLY list count exceeds payload bounds".to_owned());
    }
    Ok(cnt)
}

fn advance_ply_list_offset(
    next_off: usize,
    cnt_f: f64,
    item_len: usize,
    body_len: usize,
) -> Result<usize, String> {
    let remaining = body_len
        .checked_sub(next_off)
        .ok_or_else(|| "truncated binary PLY list".to_owned())?;
    let cnt = parse_ply_list_count(cnt_f, remaining, item_len)?;
    let byte_span = cnt
        .checked_mul(item_len)
        .ok_or_else(|| "binary PLY list byte length overflow".to_owned())?;
    let end = next_off
        .checked_add(byte_span)
        .ok_or_else(|| "binary PLY list offset overflow".to_owned())?;
    if end > body_len {
        return Err("truncated binary PLY list".to_owned());
    }
    Ok(end)
}

#[derive(Debug, Clone)]
enum PlyPropKind {
    Scalar(PlyScalar),
    List { count: PlyScalar, item: PlyScalar },
}

#[derive(Debug, Clone)]
struct PlyProperty {
    name: String,
    kind: PlyPropKind,
}

#[derive(Debug, Clone)]
struct PlyElement {
    name: String,
    count: usize,
    properties: Vec<PlyProperty>,
}

fn find_ply_header_end(bytes: &[u8]) -> Option<usize> {
    let limit = bytes.len().min(64 * 1024);
    let header_slice = &bytes[..limit];
    let mut offset = 0usize;
    for line_bytes in header_slice.split_inclusive(|&b| b == b'\n') {
        offset += line_bytes.len();
        let line = std::str::from_utf8(line_bytes).ok()?.trim();
        if line == "end_header" {
            return Some(offset);
        }
    }
    None
}

fn decode_ply(bytes: &[u8]) -> Result<DecodedMeshAsset, String> {
    let body_start =
        find_ply_header_end(bytes).ok_or_else(|| "missing PLY end_header".to_owned())?;
    let header_str = std::str::from_utf8(&bytes[..body_start])
        .map_err(|_| "invalid UTF-8 in PLY header".to_owned())?;

    let mut format: Option<PlyFormat> = None;
    let mut elements: Vec<PlyElement> = Vec::new();

    for line in header_str.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed == "ply" || trimmed == "end_header" {
            continue;
        }
        let parts: Vec<&str> = trimmed.split_whitespace().collect();
        match parts.first().copied() {
            Some("comment" | "obj_info") => {}
            Some("format") if parts.len() >= 2 => {
                format = match parts[1] {
                    "ascii" => Some(PlyFormat::Ascii),
                    "binary_little_endian" => Some(PlyFormat::BinaryLe),
                    "binary_big_endian" => Some(PlyFormat::BinaryBe),
                    other => return Err(format!("unsupported PLY format: {other}")),
                };
            }
            Some("element") if parts.len() >= 3 => {
                let count = parts[2]
                    .parse::<usize>()
                    .map_err(|_| "invalid PLY element count".to_owned())?;
                elements.push(PlyElement {
                    name: parts[1].to_owned(),
                    count,
                    properties: Vec::new(),
                });
            }
            Some("property") if parts.len() >= 3 => {
                let Some(elem) = elements.last_mut() else {
                    continue;
                };
                if parts[1] == "list" && parts.len() >= 5 {
                    let count = PlyScalar::from_name(parts[2])
                        .ok_or_else(|| format!("unknown PLY list count type: {}", parts[2]))?;
                    let item = PlyScalar::from_name(parts[3])
                        .ok_or_else(|| format!("unknown PLY list item type: {}", parts[3]))?;
                    elem.properties.push(PlyProperty {
                        name: parts[4].to_owned(),
                        kind: PlyPropKind::List { count, item },
                    });
                } else {
                    let scalar = PlyScalar::from_name(parts[1])
                        .ok_or_else(|| format!("unknown PLY scalar type: {}", parts[1]))?;
                    elem.properties.push(PlyProperty {
                        name: parts[2].to_owned(),
                        kind: PlyPropKind::Scalar(scalar),
                    });
                }
            }
            _ => {}
        }
    }

    let format = format.ok_or_else(|| "missing PLY format declaration".to_owned())?;
    let vertex_elem = elements
        .iter()
        .find(|e| e.name == "vertex")
        .ok_or_else(|| "PLY missing vertex element".to_owned())?;
    if vertex_elem.count == 0 || vertex_elem.count > MAX_PLY_VERTICES {
        return Err(format!(
            "PLY vertex count out of range: {}",
            vertex_elem.count
        ));
    }
    let face_count = elements
        .iter()
        .find(|e| e.name == "face")
        .map_or(0, |e| e.count);
    if face_count > MAX_PLY_FACES {
        return Err(format!("PLY face count out of range: {face_count}"));
    }

    let mut positions: Vec<[f32; 3]> = Vec::with_capacity(vertex_elem.count);
    let mut normals: Vec<[f32; 3]> = Vec::new();
    let mut uvs: Vec<[f32; 2]> = Vec::new();
    let mut colors: Vec<[f32; 4]> = Vec::new();
    let mut splat_scales: Vec<[f32; 3]> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();

    let mut has_normals = false;
    let mut has_uvs = false;
    let mut has_rgb = false;
    let mut has_sh_dc = false;
    let mut has_scale = false;

    for prop in &vertex_elem.properties {
        match prop.name.as_str() {
            "nx" | "ny" | "nz" => has_normals = true,
            "s" | "t" | "u" | "v" | "texture_u" | "texture_v" => has_uvs = true,
            "red" | "green" | "blue" | "r" | "g" | "b" | "diffuse_red" | "diffuse_green"
            | "diffuse_blue" => has_rgb = true,
            "f_dc_0" | "f_dc_1" | "f_dc_2" => has_sh_dc = true,
            "scale_0" | "scale_1" | "scale_2" => has_scale = true,
            _ => {}
        }
    }

    let has_colors = has_rgb || has_sh_dc;
    let body = &bytes[body_start..];

    match format {
        PlyFormat::Ascii => {
            let text =
                std::str::from_utf8(body).map_err(|_| "ASCII PLY body is not UTF-8".to_owned())?;
            let mut lines = text.lines().map(str::trim).filter(|l| !l.is_empty());

            for elem in &elements {
                for _ in 0..elem.count {
                    let line = lines
                        .next()
                        .ok_or_else(|| "unexpected EOF in ASCII PLY".to_owned())?;
                    let tokens: Vec<&str> = line.split_whitespace().collect();
                    if elem.name == "vertex" {
                        let mut vx = 0.0_f32;
                        let mut vy = 0.0_f32;
                        let mut vz = 0.0_f32;
                        let mut nx = 0.0_f32;
                        let mut ny = 1.0_f32;
                        let mut nz = 0.0_f32;
                        let mut u = 0.0_f32;
                        let mut v = 0.0_f32;
                        let mut cr = 1.0_f32;
                        let mut cg = 1.0_f32;
                        let mut cb = 1.0_f32;
                        let mut ca = 1.0_f32;
                        let mut sx = 0.025_f32;
                        let mut sy = 0.025_f32;
                        let mut sz = 0.025_f32;

                        for (p_idx, prop) in elem.properties.iter().enumerate() {
                            let val = tokens
                                .get(p_idx)
                                .and_then(|t| t.parse::<f64>().ok())
                                .unwrap_or(0.0);
                            let scalar = match prop.kind {
                                PlyPropKind::Scalar(s) => s,
                                PlyPropKind::List { .. } => PlyScalar::F32,
                            };
                            apply_ply_vertex_prop(
                                &prop.name, scalar, val, &mut vx, &mut vy, &mut vz, &mut nx,
                                &mut ny, &mut nz, &mut u, &mut v, &mut cr, &mut cg, &mut cb,
                                &mut ca, &mut sx, &mut sy, &mut sz,
                            );
                        }
                        positions.push([vx, vy, vz]);
                        if has_normals {
                            normals.push(Vec3::new(nx, ny, nz).normalize_or_zero().to_array());
                        }
                        if has_uvs {
                            uvs.push([u, v]);
                        }
                        if has_colors {
                            colors.push([cr, cg, cb, ca]);
                        }
                        if has_scale {
                            splat_scales.push([sx, sy, sz]);
                        }
                    } else if elem.name == "face" && !tokens.is_empty() {
                        let n_verts = tokens[0].parse::<usize>().unwrap_or(0);
                        if n_verts >= 3 && tokens.len() > n_verts {
                            let i0 = tokens[1].parse::<u32>().unwrap_or(0);
                            for k in 1..(n_verts - 1) {
                                let i1 = tokens[k + 1].parse::<u32>().unwrap_or(0);
                                let i2 = tokens[k + 2].parse::<u32>().unwrap_or(0);
                                if (i0 as usize) < positions.len()
                                    && (i1 as usize) < positions.len()
                                    && (i2 as usize) < positions.len()
                                {
                                    indices.extend_from_slice(&[i0, i1, i2]);
                                }
                            }
                        }
                    }
                }
            }
        }
        PlyFormat::BinaryLe | PlyFormat::BinaryBe => {
            let le = format == PlyFormat::BinaryLe;
            let mut offset = 0usize;
            for elem in &elements {
                for _ in 0..elem.count {
                    if elem.name == "vertex" {
                        let mut vx = 0.0_f32;
                        let mut vy = 0.0_f32;
                        let mut vz = 0.0_f32;
                        let mut nx = 0.0_f32;
                        let mut ny = 1.0_f32;
                        let mut nz = 0.0_f32;
                        let mut u = 0.0_f32;
                        let mut v = 0.0_f32;
                        let mut cr = 1.0_f32;
                        let mut cg = 1.0_f32;
                        let mut cb = 1.0_f32;
                        let mut ca = 1.0_f32;
                        let mut sx = 0.025_f32;
                        let mut sy = 0.025_f32;
                        let mut sz = 0.025_f32;

                        for prop in &elem.properties {
                            match prop.kind {
                                PlyPropKind::Scalar(scalar) => {
                                    let (val, next_off) = scalar
                                        .read_bin(body, offset, le)
                                        .ok_or_else(|| "truncated binary PLY vertex".to_owned())?;
                                    offset = next_off;
                                    apply_ply_vertex_prop(
                                        &prop.name, scalar, val, &mut vx, &mut vy, &mut vz,
                                        &mut nx, &mut ny, &mut nz, &mut u, &mut v, &mut cr,
                                        &mut cg, &mut cb, &mut ca, &mut sx, &mut sy, &mut sz,
                                    );
                                }
                                PlyPropKind::List { count, item } => {
                                    let (cnt_f, next_off) = count
                                        .read_bin(body, offset, le)
                                        .ok_or_else(|| "truncated binary PLY list".to_owned())?;
                                    offset = advance_ply_list_offset(
                                        next_off,
                                        cnt_f,
                                        item.byte_len(),
                                        body.len(),
                                    )?;
                                }
                            }
                        }
                        positions.push([vx, vy, vz]);
                        if has_normals {
                            normals.push(Vec3::new(nx, ny, nz).normalize_or_zero().to_array());
                        }
                        if has_uvs {
                            uvs.push([u, v]);
                        }
                        if has_colors {
                            colors.push([cr, cg, cb, ca]);
                        }
                        if has_scale {
                            splat_scales.push([sx, sy, sz]);
                        }
                    } else if elem.name == "face" {
                        for prop in &elem.properties {
                            match prop.kind {
                                PlyPropKind::List { count, item } => {
                                    let (cnt_f, mut cur) = count
                                        .read_bin(body, offset, le)
                                        .ok_or_else(|| "truncated binary PLY face".to_owned())?;
                                    let end_offset = advance_ply_list_offset(
                                        cur,
                                        cnt_f,
                                        item.byte_len(),
                                        body.len(),
                                    )?;
                                    let is_vertex_indices = prop.name == "vertex_indices"
                                        || prop.name == "vertex_index";
                                    if is_vertex_indices {
                                        let remaining = body.len().saturating_sub(cur);
                                        let cnt = parse_ply_list_count(
                                            cnt_f,
                                            remaining,
                                            item.byte_len(),
                                        )?;
                                        let mut face_idx = Vec::with_capacity(cnt.min(256));
                                        for _ in 0..cnt {
                                            let (idx_f, next_off) =
                                                item.read_bin(body, cur, le).ok_or_else(|| {
                                                    "truncated binary PLY face index".to_owned()
                                                })?;
                                            cur = next_off;
                                            if idx_f.is_finite()
                                                && idx_f >= 0.0
                                                && idx_f <= u32::MAX as f64
                                            {
                                                face_idx.push(idx_f as u32);
                                            }
                                        }
                                        if face_idx.len() == cnt && face_idx.len() >= 3 {
                                            let i0 = face_idx[0];
                                            for k in 1..(face_idx.len() - 1) {
                                                let i1 = face_idx[k];
                                                let i2 = face_idx[k + 1];
                                                if (i0 as usize) < positions.len()
                                                    && (i1 as usize) < positions.len()
                                                    && (i2 as usize) < positions.len()
                                                {
                                                    indices.extend_from_slice(&[i0, i1, i2]);
                                                }
                                            }
                                        }
                                    }
                                    offset = end_offset;
                                }
                                PlyPropKind::Scalar(scalar) => {
                                    let (_, next_off) =
                                        scalar.read_bin(body, offset, le).ok_or_else(|| {
                                            "truncated binary PLY face scalar".to_owned()
                                        })?;
                                    offset = next_off;
                                }
                            }
                        }
                    } else {
                        for prop in &elem.properties {
                            match prop.kind {
                                PlyPropKind::Scalar(scalar) => {
                                    let (_, next_off) = scalar
                                        .read_bin(body, offset, le)
                                        .ok_or_else(|| "truncated binary PLY elem".to_owned())?;
                                    offset = next_off;
                                }
                                PlyPropKind::List { count, item } => {
                                    let (cnt_f, next_off) = count
                                        .read_bin(body, offset, le)
                                        .ok_or_else(|| "truncated binary PLY list".to_owned())?;
                                    offset = advance_ply_list_offset(
                                        next_off,
                                        cnt_f,
                                        item.byte_len(),
                                        body.len(),
                                    )?;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if !indices.is_empty() {
        let mut mesh = Mesh::new(
            PrimitiveTopology::TriangleList,
            RenderAssetUsages::default(),
        );
        if !has_uvs {
            uvs.resize(positions.len(), [0.0, 0.0]);
        }
        mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
        mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
        if has_normals {
            mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
        }
        if has_colors {
            mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, colors);
        }
        mesh.insert_indices(Indices::U32(indices));
        if !has_normals {
            let _ = mesh.try_compute_normals();
        }
        return Ok(DecodedMeshAsset {
            mesh,
            has_vertex_colors: has_colors,
            is_point_splat: false,
        });
    }

    // Point-cloud / 3DGS PLY: expand vertices into oriented splat quads.
    let total = positions.len();
    let stride = (total / MAX_SPLAT_COUNT).max(1);
    let sampled_count = total.div_ceil(stride).min(MAX_SPLAT_COUNT);

    let mut q_pos = Vec::with_capacity(sampled_count * 4);
    let mut q_norm = Vec::with_capacity(sampled_count * 4);
    let mut q_uv = Vec::with_capacity(sampled_count * 4);
    let mut q_col = Vec::with_capacity(sampled_count * 4);
    let mut q_idx = Vec::with_capacity(sampled_count * 6);

    for idx in (0..total).step_by(stride).take(MAX_SPLAT_COUNT) {
        let center = Vec3::from_array(positions[idx]);
        let col = colors.get(idx).copied().unwrap_or([0.82, 0.88, 0.96, 1.0]);
        let scale = splat_scales.get(idx).copied().unwrap_or([0.03, 0.03, 0.03]);
        let n = normals
            .get(idx)
            .copied()
            .map(Vec3::from_array)
            .filter(|v| v.length_squared() > 1e-6)
            .unwrap_or(Vec3::Y)
            .normalize();
        let tangent = if n.y.abs() > 0.95 {
            Vec3::X
        } else {
            let t = n.cross(Vec3::Y);
            if t.length_squared() > f32::EPSILON {
                t.normalize()
            } else {
                Vec3::X
            }
        };
        let bitangent = n.cross(tangent).normalize_or_zero();
        let rx = tangent * scale[0].clamp(0.005, 2.0);
        let ry = bitangent * scale[1].clamp(0.005, 2.0);

        let base = u32::try_from(q_pos.len())
            .map_err(|_| "PLY point cloud exceeds u32 index limit".to_owned())?;
        q_pos.push((center - rx - ry).to_array());
        q_pos.push((center + rx - ry).to_array());
        q_pos.push((center + rx + ry).to_array());
        q_pos.push((center - rx + ry).to_array());
        for _ in 0..4 {
            q_norm.push(n.to_array());
            q_col.push(col);
        }
        q_uv.extend_from_slice(&[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]);
        q_idx.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::RENDER_WORLD,
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, q_pos);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, q_norm);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, q_uv);
    mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, q_col);
    mesh.insert_indices(Indices::U32(q_idx));

    Ok(DecodedMeshAsset {
        mesh,
        has_vertex_colors: true,
        is_point_splat: true,
    })
}

#[allow(clippy::too_many_arguments)]
fn apply_ply_vertex_prop(
    name: &str,
    scalar: PlyScalar,
    val: f64,
    vx: &mut f32,
    vy: &mut f32,
    vz: &mut f32,
    nx: &mut f32,
    ny: &mut f32,
    nz: &mut f32,
    u: &mut f32,
    v: &mut f32,
    cr: &mut f32,
    cg: &mut f32,
    cb: &mut f32,
    ca: &mut f32,
    sx: &mut f32,
    sy: &mut f32,
    sz: &mut f32,
) {
    let f = if val.is_finite() { val as f32 } else { 0.0 };
    let color_unit = match scalar {
        PlyScalar::U8 => (f / 255.0).clamp(0.0, 1.0),
        PlyScalar::U16 => (f / 65535.0).clamp(0.0, 1.0),
        _ => {
            if f > 1.0 {
                (f / 255.0).clamp(0.0, 1.0)
            } else {
                f.clamp(0.0, 1.0)
            }
        }
    };
    const SH_C0: f32 = 0.282_094_8;
    match name {
        "x" => *vx = f,
        "y" => *vy = f,
        "z" => *vz = f,
        "nx" => *nx = f,
        "ny" => *ny = f,
        "nz" => *nz = f,
        "s" | "u" | "texture_u" => *u = f,
        "t" | "v" | "texture_v" => *v = f,
        "red" | "r" | "diffuse_red" => *cr = color_unit,
        "green" | "g" | "diffuse_green" => *cg = color_unit,
        "blue" | "b" | "diffuse_blue" => *cb = color_unit,
        "alpha" | "a" => *ca = color_unit,
        "f_dc_0" => *cr = (0.5 + SH_C0 * f).clamp(0.0, 1.0),
        "f_dc_1" => *cg = (0.5 + SH_C0 * f).clamp(0.0, 1.0),
        "f_dc_2" => *cb = (0.5 + SH_C0 * f).clamp(0.0, 1.0),
        "opacity" => *ca = (1.0 / (1.0 + (-f).exp())).clamp(0.0, 1.0),
        "scale_0" => *sx = f.clamp(-10.0, 4.0).exp().clamp(0.004, 2.0),
        "scale_1" => *sy = f.clamp(-10.0, 4.0).exp().clamp(0.004, 2.0),
        "scale_2" => *sz = f.clamp(-10.0, 4.0).exp().clamp(0.004, 2.0),
        _ => {}
    }
}

fn decode_splat(bytes: &[u8]) -> Result<DecodedMeshAsset, String> {
    let trimmed = bytes.trim_ascii_start();
    if (trimmed.starts_with(b"ply\n")
        || trimmed.starts_with(b"ply\r\n")
        || trimmed.starts_with(b"ply "))
        && find_ply_header_end(bytes).is_some()
    {
        return decode_ply(bytes);
    }
    const RECORD_BYTES: usize = 32;
    let total_records = bytes.len() / RECORD_BYTES;
    if total_records == 0 {
        return Err("SPLAT payload contains fewer than 32 bytes".to_owned());
    }

    let stride = (total_records / MAX_SPLAT_COUNT).max(1);
    let sampled_count = total_records.div_ceil(stride).min(MAX_SPLAT_COUNT);

    let mut positions = Vec::with_capacity(sampled_count * 4);
    let mut normals = Vec::with_capacity(sampled_count * 4);
    let mut uvs = Vec::with_capacity(sampled_count * 4);
    let mut colors = Vec::with_capacity(sampled_count * 4);
    let mut indices = Vec::with_capacity(sampled_count * 6);

    for rec_idx in (0..total_records).step_by(stride).take(MAX_SPLAT_COUNT) {
        let base = rec_idx * RECORD_BYTES;
        let px = read_f32_le(bytes, base).unwrap_or(0.0);
        let py = read_f32_le(bytes, base + 4).unwrap_or(0.0);
        let pz = read_f32_le(bytes, base + 8).unwrap_or(0.0);
        let center = Vec3::new(px, py, pz);

        let sx = read_f32_le(bytes, base + 12)
            .unwrap_or(0.02)
            .abs()
            .clamp(0.003, 10.0);
        let sy = read_f32_le(bytes, base + 16)
            .unwrap_or(0.02)
            .abs()
            .clamp(0.003, 10.0);
        let _sz = read_f32_le(bytes, base + 20)
            .unwrap_or(0.02)
            .abs()
            .clamp(0.003, 10.0);

        let r = bytes[base + 24];
        let g = bytes[base + 25];
        let b = bytes[base + 26];
        let a = bytes[base + 27];
        let linear = Color::srgba_u8(r, g, b, a).to_linear().to_f32_array();

        let rw = (f32::from(bytes[base + 28]) - 128.0) / 128.0;
        let rx = (f32::from(bytes[base + 29]) - 128.0) / 128.0;
        let ry = (f32::from(bytes[base + 30]) - 128.0) / 128.0;
        let rz = (f32::from(bytes[base + 31]) - 128.0) / 128.0;
        let raw_q = Vec4::new(rx, ry, rz, rw);
        let rot = if raw_q.length_squared() > 1e-6 {
            Quat::from_vec4(raw_q.normalize())
        } else {
            Quat::IDENTITY
        };

        let axis_x = rot * Vec3::X * sx;
        let axis_y = rot * Vec3::Y * sy;
        let normal = (rot * Vec3::Z).normalize_or_zero();
        let n_arr = if normal.length_squared() > 0.0 {
            normal.to_array()
        } else {
            [0.0, 0.0, 1.0]
        };

        let v_base = u32::try_from(positions.len())
            .map_err(|_| "SPLAT vertex count exceeds u32 index limit".to_owned())?;
        positions.push((center - axis_x - axis_y).to_array());
        positions.push((center + axis_x - axis_y).to_array());
        positions.push((center + axis_x + axis_y).to_array());
        positions.push((center - axis_x + axis_y).to_array());

        for _ in 0..4 {
            normals.push(n_arr);
            colors.push(linear);
        }
        uvs.extend_from_slice(&[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]);
        indices.extend_from_slice(&[
            v_base,
            v_base + 1,
            v_base + 2,
            v_base,
            v_base + 2,
            v_base + 3,
        ]);
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::RENDER_WORLD,
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, colors);
    mesh.insert_indices(Indices::U32(indices));

    Ok(DecodedMeshAsset {
        mesh,
        has_vertex_colors: true,
        is_point_splat: true,
    })
}

#[cfg(test)]
mod tests {
    use super::{
        MAX_SPLAT_COUNT, ModelsMeshCache, is_extended_geometry_url, parse_mesh_from_bytes,
    };
    use bevy::{asset::RenderAssetUsages, prelude::*};

    #[test]
    fn decodes_obj_triangle_with_uv_and_normals() {
        let obj = b"v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nf 1/1 2/2 3/3\n";
        let decoded = parse_mesh_from_bytes("/api/project-assets/tri.obj", obj).expect("valid OBJ");
        assert!(!decoded.is_point_splat);
        assert_eq!(decoded.mesh.count_vertices(), 3);
        assert!(decoded.mesh.attribute(Mesh::ATTRIBUTE_NORMAL).is_some());
        assert!(decoded.mesh.attribute(Mesh::ATTRIBUTE_UV_0).is_some());
    }

    #[test]
    fn decodes_stl_binary_and_ascii_robustly() {
        let ascii_stl = b"solid tri\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid tri\n";
        let ascii = parse_mesh_from_bytes("part.stl", ascii_stl).expect("ASCII STL");
        assert_eq!(ascii.mesh.count_vertices(), 3);

        let mut bin = vec![0u8; 84 + 50];
        bin[80..84].copy_from_slice(&1u32.to_le_bytes());
        bin[84 + 12..84 + 16].copy_from_slice(&0.0f32.to_le_bytes());
        bin[84 + 24..84 + 28].copy_from_slice(&2.0f32.to_le_bytes());
        bin[84 + 40..84 + 44].copy_from_slice(&3.0f32.to_le_bytes());
        let binary = parse_mesh_from_bytes("part.stl", &bin).expect("binary STL");
        assert_eq!(binary.mesh.count_vertices(), 3);
    }

    #[test]
    fn decodes_ply_ascii_mesh_and_binary_point_clouds_le_be() {
        let ascii_ply = b"ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0 255 0 0\n1 0 0 0 255 0\n0 1 0 0 0 255\n3 0 1 2\n";
        let mesh = parse_mesh_from_bytes("mesh.ply", ascii_ply).expect("ASCII PLY mesh");
        assert!(mesh.has_vertex_colors);
        assert!(!mesh.is_point_splat);
        assert_eq!(mesh.mesh.count_vertices(), 3);

        let mut be_ply = Vec::new();
        be_ply.extend_from_slice(b"ply\nformat binary_big_endian 1.0\nelement vertex 2\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n");
        for x in [0.0f32, 1.5f32] {
            be_ply.extend_from_slice(&x.to_be_bytes());
            be_ply.extend_from_slice(&0.0f32.to_be_bytes());
            be_ply.extend_from_slice(&0.0f32.to_be_bytes());
            be_ply.extend_from_slice(&[200, 100, 50]);
        }
        let pc = parse_mesh_from_bytes("cloud.ply", &be_ply).expect("BE PLY point cloud");
        assert!(pc.is_point_splat);
        assert!(pc.has_vertex_colors);
        assert_eq!(pc.mesh.count_vertices(), 8);
    }

    #[test]
    fn decodes_splat_32byte_records_and_caches_handles() {
        let mut splat = Vec::with_capacity(64);
        for px in [1.0f32, -2.0f32] {
            splat.extend_from_slice(&px.to_le_bytes());
            splat.extend_from_slice(&0.5f32.to_le_bytes());
            splat.extend_from_slice(&0.0f32.to_le_bytes());
            splat.extend_from_slice(&0.1f32.to_le_bytes());
            splat.extend_from_slice(&0.2f32.to_le_bytes());
            splat.extend_from_slice(&0.1f32.to_le_bytes());
            splat.extend_from_slice(&[255, 128, 64, 255]);
            splat.extend_from_slice(&[255, 128, 128, 128]);
        }
        let decoded = parse_mesh_from_bytes("/api/project-assets/scan.splat", &splat)
            .expect("valid 32-byte SPLAT");
        assert!(decoded.is_point_splat);
        assert!(decoded.has_vertex_colors);
        assert_eq!(decoded.mesh.count_vertices(), 8);

        let mut cache = ModelsMeshCache::default();
        let mut meshes = Assets::<Mesh>::default();
        let first = cache
            .get_or_decode("/api/project-assets/scan.splat", &splat, &mut meshes)
            .expect("cache insert");
        let second = cache
            .get_or_decode("/api/project-assets/scan.splat", &splat, &mut meshes)
            .expect("cache hit");
        assert_eq!(first.mesh, second.mesh);
        assert!(is_extended_geometry_url("/kits/assets/a.obj?v=1"));
        assert!(!is_extended_geometry_url("/kits/assets/a.glb"));
        const {
            assert!(MAX_SPLAT_COUNT * 4 <= 1_000_000);
        }
    }

    #[test]
    fn rejects_malformed_or_empty_geometry_without_panicking() {
        assert!(parse_mesh_from_bytes("a.obj", b"").is_err());
        assert!(parse_mesh_from_bytes("a.splat", &[1, 2, 3]).is_err());
        assert!(parse_mesh_from_bytes("a.ply", b"not a ply").is_err());
        assert!(parse_mesh_from_bytes("a.stl", b"corrupt").is_err());
    }

    #[test]
    fn recognizes_and_decodes_extensionless_api_project_assets_urls_and_octet_stream() {
        let obj_url = "/api/project-assets/deadbeef0001/model/obj";
        let stl_url = "/api/project-assets/deadbeef0002/model/stl";
        let ply_url = "/api/project-assets/deadbeef0003/model/ply";
        let splat_url = "/api/project-assets/deadbeef0004/application/octet-stream";

        assert!(is_extended_geometry_url(obj_url));
        assert!(is_extended_geometry_url(stl_url));
        assert!(is_extended_geometry_url(ply_url));
        assert!(is_extended_geometry_url(splat_url));
        assert!(!is_extended_geometry_url(
            "/api/project-assets/deadbeef0005/model/gltf-binary"
        ));

        let obj = b"v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";
        assert_eq!(
            parse_mesh_from_bytes(obj_url, obj)
                .expect("extensionless model/obj")
                .mesh
                .count_vertices(),
            3
        );

        let ascii_stl = b"solid tri\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid tri\n";
        assert_eq!(
            parse_mesh_from_bytes(stl_url, ascii_stl)
                .expect("extensionless model/stl")
                .mesh
                .count_vertices(),
            3
        );

        let ascii_ply = b"ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n1 0 0\n0 1 0\n3 0 1 2\n";
        assert_eq!(
            parse_mesh_from_bytes(ply_url, ascii_ply)
                .expect("extensionless model/ply")
                .mesh
                .count_vertices(),
            3
        );

        let mut splat = Vec::with_capacity(32);
        splat.extend_from_slice(&0.5f32.to_le_bytes());
        splat.extend_from_slice(&1.0f32.to_le_bytes());
        splat.extend_from_slice(&2.0f32.to_le_bytes());
        splat.extend_from_slice(&0.2f32.to_le_bytes());
        splat.extend_from_slice(&0.2f32.to_le_bytes());
        splat.extend_from_slice(&0.2f32.to_le_bytes());
        splat.extend_from_slice(&[255, 255, 255, 255]);
        splat.extend_from_slice(&[255, 128, 128, 128]);
        let decoded_splat = parse_mesh_from_bytes(splat_url, &splat)
            .expect("sniffed application/octet-stream splat");
        assert!(decoded_splat.is_point_splat);
        assert_eq!(decoded_splat.mesh.count_vertices(), 4);

        // Extensionless octet-stream magic sniffing also handles PLY, binary STL, and OBJ
        assert_eq!(
            parse_mesh_from_bytes(splat_url, ascii_ply)
                .expect("sniffed PLY")
                .mesh
                .count_vertices(),
            3
        );
        assert_eq!(
            parse_mesh_from_bytes(splat_url, obj)
                .expect("sniffed OBJ")
                .mesh
                .count_vertices(),
            3
        );
        assert!(parse_mesh_from_bytes(splat_url, &[1, 2, 3]).is_err());
    }

    #[test]
    fn rejects_binary_ply_overflow_list_counts_without_panicking() {
        // 1) Vertex list property with 1e300 count
        let mut vertex_overflow = Vec::new();
        vertex_overflow.extend_from_slice(
            b"ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nproperty list double uchar extra\nend_header\n",
        );
        vertex_overflow.extend_from_slice(&0.0f32.to_le_bytes());
        vertex_overflow.extend_from_slice(&0.0f32.to_le_bytes());
        vertex_overflow.extend_from_slice(&0.0f32.to_le_bytes());
        vertex_overflow.extend_from_slice(&1e300_f64.to_le_bytes());
        assert!(parse_mesh_from_bytes("bad_v.ply", &vertex_overflow).is_err());

        // 2) Non-vertex element list property with 1e300 count
        let mut elem_overflow = Vec::new();
        elem_overflow.extend_from_slice(
            b"ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nelement custom 1\nproperty list double uchar ids\nend_header\n",
        );
        elem_overflow.extend_from_slice(&0.0f32.to_le_bytes());
        elem_overflow.extend_from_slice(&0.0f32.to_le_bytes());
        elem_overflow.extend_from_slice(&0.0f32.to_le_bytes());
        elem_overflow.extend_from_slice(&1e300_f64.to_le_bytes());
        assert!(parse_mesh_from_bytes("bad_e.ply", &elem_overflow).is_err());

        // 3) Face list property with 1e300 count
        let mut face_overflow = Vec::new();
        face_overflow.extend_from_slice(
            b"ply\nformat binary_little_endian 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list double uchar vertex_indices\nend_header\n",
        );
        for _ in 0..9 {
            face_overflow.extend_from_slice(&0.0f32.to_le_bytes());
        }
        face_overflow.extend_from_slice(&1e300_f64.to_le_bytes());
        assert!(parse_mesh_from_bytes("bad_f.ply", &face_overflow).is_err());
    }

    #[test]
    fn decodes_binary_ply_face_with_more_than_64_vertices_without_desync() {
        let mut ply = Vec::new();
        ply.extend_from_slice(
            b"ply\nformat binary_little_endian 1.0\nelement vertex 70\nproperty float x\nproperty float y\nproperty float z\nelement face 2\nproperty list uchar uint vertex_indices\nend_header\n",
        );
        for i in 0..70 {
            let angle = (i as f32 / 70.0) * std::f32::consts::TAU;
            ply.extend_from_slice(&angle.cos().to_le_bytes());
            ply.extend_from_slice(&0.0f32.to_le_bytes());
            ply.extend_from_slice(&angle.sin().to_le_bytes());
        }
        // Face 1: 70 vertices (> 64)
        ply.push(70u8);
        for i in 0..70u32 {
            ply.extend_from_slice(&i.to_le_bytes());
        }
        // Face 2: 3 vertices (must stay synchronized after 70-gon)
        ply.push(3u8);
        for i in [0u32, 1, 2] {
            ply.extend_from_slice(&i.to_le_bytes());
        }

        let decoded = parse_mesh_from_bytes("ngon70.ply", &ply).expect("70-gon + triangle PLY");
        let indices = decoded.mesh.indices().expect("indices");
        // 70-gon -> 68 triangles (204 indices), plus 1 triangle (3 indices) = 207 indices
        assert_eq!(indices.len(), 207);
    }

    #[test]
    fn ply_point_cloud_neg_y_normal_produces_nonzero_quad_area() {
        let ply = b"ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nproperty float nx\nproperty float ny\nproperty float nz\nend_header\n0 0 0 0 -1 0\n";
        let decoded = parse_mesh_from_bytes("neg_y.ply", ply).expect("NEG_Y PLY point cloud");
        assert!(decoded.is_point_splat);
        let pos_attr = decoded
            .mesh
            .attribute(Mesh::ATTRIBUTE_POSITION)
            .and_then(|a| a.as_float3())
            .expect("positions");
        assert_eq!(pos_attr.len(), 4);
        let p0 = Vec3::from_array(pos_attr[0]);
        let p1 = Vec3::from_array(pos_attr[1]);
        let p2 = Vec3::from_array(pos_attr[2]);
        let area = (p1 - p0).cross(p2 - p0).length();
        assert!(
            area > 0.0,
            "expected nonzero quad area for NEG_Y, got {area}"
        );
    }

    #[test]
    fn splat_project_asset_url_and_ply_wrapped_splat_decode_without_panic() {
        assert!(is_extended_geometry_url(
            "/api/project-assets/test-id/model/splat"
        ));
        assert!(is_extended_geometry_url("model/splat"));

        let mut raw_splat = vec![0u8; 32];
        // pos [0, 0, 0], scale [0.2, 0.2, 0.2], rgba [255, 128, 64, 255], rot [255, 128, 128, 128]
        raw_splat[12..16].copy_from_slice(&0.2_f32.to_le_bytes());
        raw_splat[16..20].copy_from_slice(&0.2_f32.to_le_bytes());
        raw_splat[20..24].copy_from_slice(&0.2_f32.to_le_bytes());
        raw_splat[24..28].copy_from_slice(&[255, 128, 64, 255]);
        raw_splat[28..32].copy_from_slice(&[255, 128, 128, 128]);

        let decoded_raw =
            parse_mesh_from_bytes("/api/project-assets/test-id/model/splat", &raw_splat)
                .expect("project-assets model/splat raw splat decodes cleanly");
        assert!(decoded_raw.is_point_splat);

        let decoded_mime =
            parse_mesh_from_bytes("model/splat", &raw_splat).expect("model/splat decodes");
        assert!(decoded_mime.is_point_splat);

        let ply_wrapped = b"ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n1.0 2.0 3.0\n";
        let decoded_ply =
            parse_mesh_from_bytes("/api/project-assets/test-id/model/splat", ply_wrapped)
                .expect("PLY-wrapped model/splat decodes via decode_ply");
        assert!(decoded_ply.is_point_splat);
    }

    #[test]
    fn tier5_adversarial_mesh_formats_nan_obj_overflow_stl_and_negative_ply() {
        // 1. Zero-byte & .obj3 magic rejected cleanly
        assert!(parse_mesh_from_bytes("empty.obj3", b"").is_err());
        assert!(
            parse_mesh_from_bytes("model.obj3", b"obj3\x02\x00\x00\x00{\"asset\":{}}").is_err()
        );

        // 2. OBJ with NaN / Inf vertex coordinates sanitizes to finite positions without panicking
        let nan_obj = b"v nan 1.0 inf\nv 1.0 -inf 0.0\nv 0.0 1.0 0.0\nf 1 2 3\n";
        let obj_res = parse_mesh_from_bytes("nan_inf.obj", nan_obj).expect("nan obj sanitizes");
        let pos = obj_res
            .mesh
            .attribute(Mesh::ATTRIBUTE_POSITION)
            .and_then(|a| a.as_float3())
            .expect("positions");
        assert!(pos.iter().flatten().all(|c| c.is_finite()));

        // 3. Binary STL with 0xFFFF_FFFF declared triangle count on 100-byte buffer
        let mut overflow_stl = vec![0_u8; 100];
        overflow_stl[80..84].copy_from_slice(&0xFFFF_FFFF_u32.to_le_bytes());
        assert!(parse_mesh_from_bytes("overflow.stl", &overflow_stl).is_err());

        // 4. PLY with negative vertex count
        let neg_ply = b"ply\nformat ascii 1.0\nelement vertex -5\nproperty float x\nproperty float y\nproperty float z\nend_header\n";
        assert!(parse_mesh_from_bytes("neg.ply", neg_ply).is_err());
    }

    #[test]
    fn point_clouds_use_render_world_usage_and_cache_populates_aabb_and_telemetry() {
        let mut raw_splat = vec![0_u8; 32];
        raw_splat[0..4].copy_from_slice(&1.0_f32.to_le_bytes());
        raw_splat[12..16].copy_from_slice(&0.2_f32.to_le_bytes());
        raw_splat[16..20].copy_from_slice(&0.2_f32.to_le_bytes());
        raw_splat[20..24].copy_from_slice(&0.2_f32.to_le_bytes());
        raw_splat[24..28].copy_from_slice(&[255, 128, 64, 255]);
        raw_splat[28..32].copy_from_slice(&[255, 128, 128, 128]);

        let ply_pc = b"ply\nformat ascii 1.0\nelement vertex 2\nproperty float x\nproperty float y\nproperty float z\nend_header\n0.0 0.0 0.0\n2.0 1.0 0.5\n";
        let obj = b"v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";

        let mut cache = ModelsMeshCache::default();
        let mut meshes = Assets::<Mesh>::default();

        let splat_entry = cache
            .get_or_decode(
                "/api/project-assets/test/model/splat",
                &raw_splat,
                &mut meshes,
            )
            .expect("splat cached");
        assert!(splat_entry.is_point_splat);
        assert!(splat_entry.aabb.is_some());
        assert_eq!(splat_entry.telemetry.map(|t| t.vertex_count), Some(4));
        assert_eq!(splat_entry.telemetry.map(|t| t.approx_bytes), Some(48));
        assert_eq!(
            meshes
                .get(&splat_entry.mesh)
                .expect("splat mesh")
                .asset_usage,
            RenderAssetUsages::RENDER_WORLD
        );

        let ply_entry = cache
            .get_or_decode("cloud.ply", ply_pc, &mut meshes)
            .expect("ply cloud cached");
        assert!(ply_entry.is_point_splat);
        assert!(ply_entry.aabb.is_some());
        assert_eq!(ply_entry.telemetry.map(|t| t.vertex_count), Some(8));
        assert_eq!(
            meshes
                .get(&ply_entry.mesh)
                .expect("ply cloud mesh")
                .asset_usage,
            RenderAssetUsages::RENDER_WORLD
        );

        let obj_entry = cache
            .get_or_decode("tri.obj", obj, &mut meshes)
            .expect("obj cached");
        assert!(!obj_entry.is_point_splat);
        assert_eq!(
            meshes.get(&obj_entry.mesh).expect("obj mesh").asset_usage,
            RenderAssetUsages::default()
        );
    }

    fn build_fbx_bin_node(
        name: &str,
        props: &[u8],
        num_props: u32,
        children: &[u8],
        start_offset: usize,
        is_64: bool,
    ) -> Vec<u8> {
        let header_len = if is_64 { 25 } else { 13 };
        let name_bytes = name.as_bytes();
        let has_children = !children.is_empty();
        let null_len = if has_children {
            if is_64 { 25 } else { 13 }
        } else {
            0
        };
        let end_offset =
            start_offset + header_len + name_bytes.len() + props.len() + children.len() + null_len;
        let mut out = Vec::new();
        if is_64 {
            out.extend_from_slice(&(end_offset as u64).to_le_bytes());
            out.extend_from_slice(&(num_props as u64).to_le_bytes());
            out.extend_from_slice(&(props.len() as u64).to_le_bytes());
        } else {
            out.extend_from_slice(&(end_offset as u32).to_le_bytes());
            out.extend_from_slice(&num_props.to_le_bytes());
            out.extend_from_slice(&(props.len() as u32).to_le_bytes());
        }
        out.push(name_bytes.len() as u8);
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(props);
        if has_children {
            out.extend_from_slice(children);
            out.resize(out.len() + null_len, 0);
        }
        out
    }

    fn build_fbx_f64_prop(vals: &[f64], compress: bool) -> Vec<u8> {
        let mut raw = Vec::with_capacity(vals.len() * 8);
        for v in vals {
            raw.extend_from_slice(&v.to_le_bytes());
        }
        let mut p = vec![b'd'];
        p.extend_from_slice(&(vals.len() as u32).to_le_bytes());
        if compress {
            use std::io::Write;
            let mut enc =
                flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
            enc.write_all(&raw).expect("zlib write");
            let compressed = enc.finish().expect("zlib finish");
            p.extend_from_slice(&1u32.to_le_bytes());
            p.extend_from_slice(&(compressed.len() as u32).to_le_bytes());
            p.extend_from_slice(&compressed);
        } else {
            p.extend_from_slice(&0u32.to_le_bytes());
            p.extend_from_slice(&(raw.len() as u32).to_le_bytes());
            p.extend_from_slice(&raw);
        }
        p
    }

    fn build_fbx_i32_prop(vals: &[i32]) -> Vec<u8> {
        let mut raw = Vec::with_capacity(vals.len() * 4);
        for v in vals {
            raw.extend_from_slice(&v.to_le_bytes());
        }
        let mut p = vec![b'i'];
        p.extend_from_slice(&(vals.len() as u32).to_le_bytes());
        p.extend_from_slice(&0u32.to_le_bytes());
        p.extend_from_slice(&(raw.len() as u32).to_le_bytes());
        p.extend_from_slice(&raw);
        p
    }

    #[test]
    fn decodes_ascii_and_binary_fbx_7400_and_7500_zlib() {
        let ascii = br#"; FBX 7.4.0 project file
Objects:  {
    Geometry: 1001, "Geometry::Quad", "Mesh" {
        Vertices: *12 {
            a: 0,0,0, 1,0,0, 1,1,0, 0,1,0
        }
        PolygonVertexIndex: *4 {
            a: 0,1,2,-4
        }
    }
}
"#;
        let decoded = parse_mesh_from_bytes("quad.fbx", ascii).expect("ascii fbx");
        assert_eq!(decoded.mesh.count_vertices(), 4);
        assert_eq!(decoded.mesh.indices().expect("indices").len(), 6);
        assert!(!decoded.is_point_splat);
        assert!(is_extended_geometry_url("model.fbx"));
        assert!(is_extended_geometry_url("/api/project-assets/a/model/fbx"));

        for (version, compress) in [(7400u32, false), (7500u32, true)] {
            let is_64 = version >= 7500;
            let header_len = if is_64 { 25 } else { 13 };
            let mut bin = Vec::from(&b"Kaydara FBX Binary  \0\x1a\0"[..]);
            bin.extend_from_slice(&version.to_le_bytes());
            let objects_start = bin.len();
            let geom_start = objects_start + header_len + "Objects".len();
            let v_start = geom_start + header_len + "Geometry".len();
            let v_prop = build_fbx_f64_prop(
                &[0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 2.0, 2.0, 0.0, 0.0, 2.0, 0.0],
                compress,
            );
            let v_node = build_fbx_bin_node("Vertices", &v_prop, 1, &[], v_start, is_64);
            let p_start = v_start + v_node.len();
            let p_prop = build_fbx_i32_prop(&[0, 1, 2, -4]);
            let p_node = build_fbx_bin_node("PolygonVertexIndex", &p_prop, 1, &[], p_start, is_64);
            let mut geom_children = v_node;
            geom_children.extend_from_slice(&p_node);
            let geom_node =
                build_fbx_bin_node("Geometry", &[], 0, &geom_children, geom_start, is_64);
            let objects_node =
                build_fbx_bin_node("Objects", &[], 0, &geom_node, objects_start, is_64);
            bin.extend_from_slice(&objects_node);
            bin.resize(bin.len() + header_len, 0);

            let parsed =
                parse_mesh_from_bytes("/api/project-assets/x/application/octet-stream", &bin)
                    .expect("binary fbx");
            assert_eq!(parsed.mesh.count_vertices(), 4);
            assert_eq!(parsed.mesh.indices().expect("idx").len(), 6);
        }

        assert!(parse_mesh_from_bytes("broken.fbx", b"not-an-fbx").is_err());
    }

    #[test]
    fn def_twin_01_fbx_loader_applies_hierarchy_transforms_and_material_vertex_colors() {
        let ascii = br#"; FBX 7.4.0 project file
Objects: {
    Geometry: 100, "Geometry::Panel", "Mesh" {
        Vertices: *9 {
            a: 0,0,0, 1,0,0, 0,1,0
        }
        PolygonVertexIndex: *3 {
            a: 0,1,-3
        }
    }
    Model: 200, "Model::Parent", "Null" {
        Properties70: {
            P: "Lcl Translation", "Lcl Translation", "", "A", 10, 2, 0
        }
    }
    Model: 201, "Model::Child", "Mesh" {
        Properties70: {
            P: "Lcl Translation", "Lcl Translation", "", "A", 5, 0, 0
            P: "Lcl Scaling", "Lcl Scaling", "", "A", 2, 2, 2
        }
    }
    Material: 300, "Material::RedGlass", "" {
        Properties70: {
            P: "DiffuseColor", "Color", "", "A", 0.9, 0.2, 0.1
            P: "Opacity", "Number", "", "A", 0.6
        }
    }
}
Connections: {
    C: "OO",100,201
    C: "OO",300,201
    C: "OO",201,200
}
"#;
        let decoded =
            parse_mesh_from_bytes("panel.fbx", ascii).expect("fbx with transform & material");
        let positions = match decoded.mesh.attribute(Mesh::ATTRIBUTE_POSITION) {
            Some(bevy::mesh::VertexAttributeValues::Float32x3(v)) => v,
            other => panic!("expected Float32x3 positions, got {other:?}"),
        };
        // Vertex 0: local (0,0,0) -> child (+5,0,0) -> parent (+10,2,0) => (15, 2, 0)
        // Vertex 1: local (1,0,0) * scale 2 + (15,2,0) => (17, 2, 0)
        assert!((positions[0][0] - 15.0).abs() < 1e-3 && (positions[0][1] - 2.0).abs() < 1e-3);
        assert!((positions[1][0] - 17.0).abs() < 1e-3);

        let colors = match decoded.mesh.attribute(Mesh::ATTRIBUTE_COLOR) {
            Some(bevy::mesh::VertexAttributeValues::Float32x4(c)) => c,
            other => panic!("expected Float32x4 vertex colors from FBX Material, got {other:?}"),
        };
        assert!((colors[0][0] - 0.9).abs() < 1e-3);
        assert!((colors[0][1] - 0.2).abs() < 1e-3);
        assert!((colors[0][3] - 0.6).abs() < 1e-3);
    }

    #[test]
    fn fbx_loader_matches_eeuler_xyz_rotation_order_and_by_polygon_vertex_uvs() {
        let ascii = br#"; FBX 7.4.0 project file
Objects: {
    Geometry: 100, "Geometry::Quad", "Mesh" {
        Vertices: *12 {
            a: 0,0,0, 1,0,0, 1,1,0, 0,1,0
        }
        PolygonVertexIndex: *4 {
            a: 0,1,2,-4
        }
        LayerElementNormal: 0 {
            MappingInformationType: "ByPolygonVertex"
            ReferenceInformationType: "Direct"
            Normals: *12 {
                a: 0,0,1, 0,0,1, 0,0,1, 0,0,1
            }
        }
        LayerElementUV: 0 {
            MappingInformationType: "ByPolygonVertex"
            ReferenceInformationType: "IndexToDirect"
            UV: *8 {
                a: 0.0,0.0, 1.0,0.0, 1.0,1.0, 0.0,1.0
            }
            UVIndex: *4 {
                a: 0,1,2,3
            }
        }
        LayerElementMaterial: 0 {
            MappingInformationType: "AllSame"
        }
    }
    Model: 200, "Model::Rotated", "Mesh" {
        Properties70: {
            P: "Lcl Rotation", "Lcl Rotation", "", "A", 90, 90, 0
        }
    }
}
Connections: {
    C: "OO",100,200
}
"#;
        let decoded = parse_mesh_from_bytes("rot_quad.fbx", ascii).expect("rotated ascii fbx");
        let positions = match decoded.mesh.attribute(Mesh::ATTRIBUTE_POSITION) {
            Some(bevy::mesh::VertexAttributeValues::Float32x3(v)) => v,
            other => panic!("expected Float32x3 positions, got {other:?}"),
        };
        // FBX eEulerXYZ(90, 90, 0) = R_z(0) * R_y(90) * R_x(90):
        // Vertex (0,1,0): R_x(90)*(0,1,0) = (0,0,1); R_y(90)*(0,0,1) = (1,0,0).
        // (Wrong glam EulerRot::XYZ would compute R_x(90)*R_y(90)*(0,1,0) = (0,0,1)!)
        assert!(
            (positions[3][0] - 1.0).abs() < 1e-3
                && positions[3][1].abs() < 1e-3
                && positions[3][2].abs() < 1e-3,
            "FBX eEulerXYZ(90,90,0) must map (0,1,0) -> (1,0,0), got {:?}",
            positions[3]
        );
        let uvs = match decoded.mesh.attribute(Mesh::ATTRIBUTE_UV_0) {
            Some(bevy::mesh::VertexAttributeValues::Float32x2(u)) => u,
            other => panic!("expected Float32x2 UVs, got {other:?}"),
        };
        assert_eq!(uvs.len(), 4);
        assert!((uvs[0][0] - 0.0).abs() < 1e-4 && (uvs[0][1] - 1.0).abs() < 1e-4);
        assert!((uvs[2][0] - 1.0).abs() < 1e-4 && (uvs[2][1] - 0.0).abs() < 1e-4);
    }
}
