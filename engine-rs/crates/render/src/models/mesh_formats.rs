//! Pure-Rust decoders and asset cache for `.obj`, `.stl`, `.ply`, and `.splat` 3D geometry.
//!
//! Zero `unsafe` and zero `bytemuck`: all binary formats are parsed via explicit endianness
//! byte-slice helpers and bounded to respect the `U8.2` 1M-vertex budget.

use std::{collections::HashMap, io::Cursor};

use bevy::{
    asset::RenderAssetUsages,
    camera::primitives::{Aabb, MeshAabb},
    mesh::{Indices, PrimitiveTopology},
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
        _ => None,
    }
}

fn sniff_geometry_format(bytes: &[u8]) -> Option<&'static str> {
    if bytes.is_empty() || bytes.starts_with(b"glTF") || bytes.starts_with(b"obj3") {
        return None;
    }
    let trimmed = bytes.trim_ascii_start();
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
        Some("obj" | "stl" | "ply" | "splat")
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
        "obj" | "stl" | "ply" | "splat" => decode_geometry_ext(&raw, bytes),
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
}
