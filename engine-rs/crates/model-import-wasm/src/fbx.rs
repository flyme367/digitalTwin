//! Pure-Rust FBX 7.x Binary (with zlib decompression) and ASCII FBX parser.
//!
//! Preserves multi-mesh geometry, per-node `Lcl Translation`/`Lcl Rotation`/`Lcl Scaling`,
//! parent-child `Model` hierarchy, normals, UVs, and PBR `Material` properties via `Connections`.
//! Zero `unsafe` code and strictly bounded memory/depth limits.

use std::{
    borrow::Cow,
    io::{Cursor, Read},
};

use rustc_hash::{FxHashMap, FxHashSet};

use crate::types::{ImportError, RawMaterial, RawMesh, RawNode, RawPrimitive, RawScene};

const MAX_FBX_VERTICES: usize = 1_000_000;
const MAX_FBX_DECOMPRESSED_BYTES: u64 = 64 * 1024 * 1024;
const MAX_FBX_NODE_DEPTH: usize = 32;
const MAX_FBX_OBJECTS: usize = 65_536;

#[derive(Debug, Default)]
struct FbxGeometry {
    id: i64,
    name: String,
    verts: Vec<f32>,
    poly_indices: Vec<i32>,
    normals: Option<Vec<f32>>,
    normal_indices: Option<Vec<i32>>,
    normal_mapping: String,
    uvs: Option<Vec<f32>>,
    uv_indices: Option<Vec<i32>>,
    uv_mapping: String,
}

#[derive(Debug)]
struct FbxModel {
    id: i64,
    name: String,
    translation: [f32; 3],
    rotation_deg: [f32; 3],
    scale: [f32; 3],
}

impl FbxModel {
    fn new(id: i64, name: String) -> Self {
        Self {
            id,
            name,
            translation: [0.0, 0.0, 0.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
        }
    }
}

#[derive(Debug)]
struct FbxMaterial {
    id: i64,
    name: String,
    diffuse: [f32; 3],
    emissive: [f32; 3],
    opacity: f32,
    metallic: f32,
    roughness: f32,
    has_opacity: bool,
}

impl FbxMaterial {
    fn new(id: i64, name: String) -> Self {
        Self {
            id,
            name,
            diffuse: [0.85, 0.85, 0.85],
            emissive: [0.0, 0.0, 0.0],
            opacity: 1.0,
            metallic: 0.0,
            roughness: 0.65,
            has_opacity: false,
        }
    }
}

#[derive(Debug, Default)]
struct FbxDocument {
    geometries: Vec<FbxGeometry>,
    models: Vec<FbxModel>,
    materials: Vec<FbxMaterial>,
    connections: Vec<(i64, i64)>,
}

fn clean_fbx_object_name(raw: &str, fallback: &str) -> String {
    let before_nul = raw.split('\0').next().unwrap_or(raw);
    let trimmed = before_nul
        .strip_prefix("Model::")
        .or_else(|| before_nul.strip_prefix("Geometry::"))
        .or_else(|| before_nul.strip_prefix("Material::"))
        .unwrap_or(before_nul)
        .trim();
    if trimmed.is_empty() {
        fallback.to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn euler_xyz_deg_to_quat(deg: [f32; 3]) -> [f32; 4] {
    let rx = if deg[0].is_finite() {
        deg[0].to_radians() * 0.5
    } else {
        0.0
    };
    let ry = if deg[1].is_finite() {
        deg[1].to_radians() * 0.5
    } else {
        0.0
    };
    let rz = if deg[2].is_finite() {
        deg[2].to_radians() * 0.5
    } else {
        0.0
    };
    let (sx, cx) = rx.sin_cos();
    let (sy, cy) = ry.sin_cos();
    let (sz, cz) = rz.sin_cos();
    // Intrinsic Z * Y * X (FBX default EulerOrder::XYZ)
    let x = sx * cy * cz - cx * sy * sz;
    let y = cx * sy * cz + sx * cy * sz;
    let z = cx * cy * sz - sx * sy * cz;
    let w = cx * cy * cz + sx * sy * sz;
    let len = (x * x + y * y + z * z + w * w).sqrt();
    if len > 1e-6 && len.is_finite() {
        [x / len, y / len, z / len, w / len]
    } else {
        [0.0, 0.0, 0.0, 1.0]
    }
}

fn sanitize_vec3(v: [f32; 3], fallback: [f32; 3]) -> [f32; 3] {
    [
        if v[0].is_finite() { v[0] } else { fallback[0] },
        if v[1].is_finite() { v[1] } else { fallback[1] },
        if v[2].is_finite() { v[2] } else { fallback[2] },
    ]
}

fn build_primitive_from_geometry(
    geom: &FbxGeometry,
    material_index: Option<usize>,
    total_verts: &mut usize,
) -> Result<Option<RawPrimitive>, ImportError> {
    if geom.verts.len() < 9 || !geom.verts.len().is_multiple_of(3) || geom.poly_indices.is_empty() {
        return Ok(None);
    }
    let ctrl_count = geom.verts.len() / 3;
    let mut ctrl_positions = Vec::with_capacity(ctrl_count);
    for &chunk in geom.verts.as_chunks::<3>().0 {
        if !chunk.iter().all(|v| v.is_finite()) {
            return Err(ImportError::ParseFailed(
                "FBX 文件包含非法非有限顶点坐标。".to_owned(),
            ));
        }
        ctrl_positions.push(chunk);
    }

    let normal_mapping = geom.normal_mapping.as_str();
    let uv_mapping = geom.uv_mapping.as_str();
    let normal_needs_split = normal_mapping.eq_ignore_ascii_case("ByPolygonVertex")
        || normal_mapping.eq_ignore_ascii_case("ByPolygon")
        || geom.normal_indices.is_some();
    let uv_needs_split = uv_mapping.eq_ignore_ascii_case("ByPolygonVertex")
        || uv_mapping.eq_ignore_ascii_case("ByPolygon")
        || geom.uv_indices.is_some();

    let lookup_normal =
        |ctrl_idx: usize, poly_vert_idx: usize, poly_idx: usize| -> Option<[f32; 3]> {
            let arr = geom.normals.as_deref()?;
            let base_idx = if normal_mapping.eq_ignore_ascii_case("ByPolygonVertex") {
                poly_vert_idx
            } else if normal_mapping.eq_ignore_ascii_case("ByPolygon") {
                poly_idx
            } else if normal_mapping.eq_ignore_ascii_case("AllSame") {
                0
            } else {
                ctrl_idx
            };
            let mapped = if let Some(idxs) = geom.normal_indices.as_deref() {
                let raw = *idxs.get(base_idx)?;
                usize::try_from(raw).ok()?
            } else {
                base_idx
            };
            let off = mapped.checked_mul(3)?;
            let nx = *arr.get(off)?;
            let ny = *arr.get(off + 1)?;
            let nz = *arr.get(off + 2)?;
            let len = (nx * nx + ny * ny + nz * nz).sqrt();
            if len > 1e-6 && len.is_finite() {
                Some([nx / len, ny / len, nz / len])
            } else {
                Some([0.0, 1.0, 0.0])
            }
        };

    let lookup_uv = |ctrl_idx: usize, poly_vert_idx: usize, poly_idx: usize| -> Option<[f32; 2]> {
        let arr = geom.uvs.as_deref()?;
        let base_idx = if uv_mapping.eq_ignore_ascii_case("ByPolygonVertex") {
            poly_vert_idx
        } else if uv_mapping.eq_ignore_ascii_case("ByPolygon") {
            poly_idx
        } else if uv_mapping.eq_ignore_ascii_case("AllSame") {
            0
        } else {
            ctrl_idx
        };
        let mapped = if let Some(idxs) = geom.uv_indices.as_deref() {
            let raw = *idxs.get(base_idx)?;
            usize::try_from(raw).ok()?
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

    let need_split =
        (geom.normals.is_some() && normal_needs_split) || (geom.uvs.is_some() && uv_needs_split);

    let mut positions: Vec<[f32; 3]>;
    let mut normals: Vec<[f32; 3]> = Vec::new();
    let mut uvs: Vec<[f32; 2]> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();

    if need_split {
        positions = Vec::new();
        let has_normals = geom.normals.is_some();
        let has_uvs = geom.uvs.is_some();
        let mut ring: Vec<u32> = Vec::with_capacity(8);
        let mut poly_idx = 0_usize;
        for (pv_idx, &raw_idx) in geom.poly_indices.iter().enumerate() {
            let is_end = raw_idx < 0;
            let actual = if is_end {
                raw_idx.checked_neg().and_then(|v| v.checked_sub(1))
            } else {
                Some(raw_idx)
            };
            if let Some(ci) = actual
                && ci >= 0
                && (ci as usize) < ctrl_count
            {
                let ci_u = ci as usize;
                let next_total = total_verts.saturating_add(1);
                if next_total > MAX_FBX_VERTICES {
                    return Err(ImportError::ParseFailed(format!(
                        "FBX 顶点数量超过 {MAX_FBX_VERTICES} 安全上限。"
                    )));
                }
                *total_verts = next_total;
                let v_idx = u32::try_from(positions.len()).map_err(|_| {
                    ImportError::ParseFailed("FBX 顶点索引溢出 u32 上限。".to_owned())
                })?;
                positions.push(ctrl_positions[ci_u]);
                if has_normals {
                    normals.push(lookup_normal(ci_u, pv_idx, poly_idx).unwrap_or([0.0, 1.0, 0.0]));
                }
                if has_uvs {
                    uvs.push(lookup_uv(ci_u, pv_idx, poly_idx).unwrap_or([0.0, 0.0]));
                }
                ring.push(v_idx);
            }
            if is_end {
                if ring.len() >= 3 {
                    let v0 = ring[0];
                    for pair in ring[1..].windows(2) {
                        indices.push(v0);
                        indices.push(pair[0]);
                        indices.push(pair[1]);
                    }
                }
                ring.clear();
                poly_idx += 1;
            }
        }
        if ring.len() >= 3 {
            let v0 = ring[0];
            for pair in ring[1..].windows(2) {
                indices.push(v0);
                indices.push(pair[0]);
                indices.push(pair[1]);
            }
        }
    } else {
        if total_verts.saturating_add(ctrl_count) > MAX_FBX_VERTICES {
            return Err(ImportError::ParseFailed(format!(
                "FBX 顶点数量超过 {MAX_FBX_VERTICES} 安全上限。"
            )));
        }
        *total_verts = total_verts.saturating_add(ctrl_count);
        positions = ctrl_positions;
        if geom.normals.is_some() {
            normals.reserve(ctrl_count);
            for i in 0..ctrl_count {
                normals.push(lookup_normal(i, i, 0).unwrap_or([0.0, 1.0, 0.0]));
            }
        }
        if geom.uvs.is_some() {
            uvs.reserve(ctrl_count);
            for i in 0..ctrl_count {
                uvs.push(lookup_uv(i, i, 0).unwrap_or([0.0, 0.0]));
            }
        }
        let mut ring: Vec<u32> = Vec::with_capacity(8);
        for &raw_idx in &geom.poly_indices {
            let is_end = raw_idx < 0;
            let actual = if is_end {
                raw_idx.checked_neg().and_then(|v| v.checked_sub(1))
            } else {
                Some(raw_idx)
            };
            if let Some(ci) = actual
                && ci >= 0
                && (ci as usize) < ctrl_count
            {
                ring.push(ci as u32);
            }
            if is_end {
                if ring.len() >= 3 {
                    let v0 = ring[0];
                    for pair in ring[1..].windows(2) {
                        indices.push(v0);
                        indices.push(pair[0]);
                        indices.push(pair[1]);
                    }
                }
                ring.clear();
            }
        }
        if ring.len() >= 3 {
            let v0 = ring[0];
            for pair in ring[1..].windows(2) {
                indices.push(v0);
                indices.push(pair[0]);
                indices.push(pair[1]);
            }
        }
    }

    if positions.is_empty() || indices.len() < 3 {
        return Ok(None);
    }

    Ok(Some(RawPrimitive {
        positions,
        normals,
        uvs,
        colors: Vec::new(),
        indices,
        material_index,
    }))
}

fn convert_fbx_doc_to_scene(filename: &str, doc: FbxDocument) -> Result<RawScene, ImportError> {
    let mut scene = RawScene::default();
    let stem = filename
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(filename);

    let mut mat_id_to_idx: FxHashMap<i64, usize> = FxHashMap::default();
    for (idx, m) in doc.materials.iter().enumerate() {
        let alpha = m.opacity.clamp(0.0, 1.0);
        let alpha_mode = if alpha < 0.99 { "BLEND" } else { "OPAQUE" };
        scene.materials.push(RawMaterial {
            name: m.name.clone(),
            base_color: [
                m.diffuse[0].clamp(0.0, 1.0),
                m.diffuse[1].clamp(0.0, 1.0),
                m.diffuse[2].clamp(0.0, 1.0),
                alpha,
            ],
            metallic: m.metallic.clamp(0.0, 1.0),
            roughness: m.roughness.clamp(0.04, 1.0),
            emissive: [
                m.emissive[0].clamp(0.0, 10.0),
                m.emissive[1].clamp(0.0, 10.0),
                m.emissive[2].clamp(0.0, 10.0),
            ],
            alpha_mode: alpha_mode.to_owned(),
            ..RawMaterial::default()
        });
        if m.id != 0 {
            mat_id_to_idx.insert(m.id, idx);
        }
    }

    let geom_by_id: FxHashMap<i64, usize> = doc
        .geometries
        .iter()
        .enumerate()
        .filter(|(_, g)| g.id != 0)
        .map(|(i, g)| (g.id, i))
        .collect();
    let model_by_id: FxHashMap<i64, usize> = doc
        .models
        .iter()
        .enumerate()
        .filter(|(_, m)| m.id != 0)
        .map(|(i, m)| (m.id, i))
        .collect();

    let mut model_geoms: FxHashMap<usize, Vec<usize>> = FxHashMap::default();
    let mut model_mat: FxHashMap<usize, usize> = FxHashMap::default();
    let mut model_parent: FxHashMap<usize, usize> = FxHashMap::default();
    let mut bound_geoms: FxHashSet<usize> = FxHashSet::default();

    for &(child_id, parent_id) in &doc.connections {
        if let (Some(&g_idx), Some(&m_idx)) =
            (geom_by_id.get(&child_id), model_by_id.get(&parent_id))
        {
            model_geoms.entry(m_idx).or_default().push(g_idx);
            bound_geoms.insert(g_idx);
        } else if let (Some(&mat_idx), Some(&m_idx)) =
            (mat_id_to_idx.get(&child_id), model_by_id.get(&parent_id))
        {
            model_mat.entry(m_idx).or_insert(mat_idx);
        } else if let (Some(&child_m), Some(&parent_m)) =
            (model_by_id.get(&child_id), model_by_id.get(&parent_id))
            && child_m != parent_m
        {
            model_parent.entry(child_m).or_insert(parent_m);
        }
    }

    // Break any parent cycles defensively.
    let mut safe_parent: FxHashMap<usize, usize> = FxHashMap::default();
    for (&child_m, &parent_m) in &model_parent {
        let mut cur = Some(parent_m);
        let mut hops = 0_usize;
        let mut cyclic = false;
        while let Some(node) = cur {
            if node == child_m || hops > doc.models.len() {
                cyclic = true;
                break;
            }
            cur = model_parent.get(&node).copied();
            hops += 1;
        }
        if !cyclic {
            safe_parent.insert(child_m, parent_m);
        }
    }

    let mut total_verts = 0_usize;
    let mut model_to_node_idx: FxHashMap<usize, usize> = FxHashMap::default();

    for (m_idx, model) in doc.models.iter().enumerate() {
        let mat_idx = model_mat.get(&m_idx).copied();
        let mesh_index = if let Some(g_list) = model_geoms.get(&m_idx) {
            let mut prims = Vec::new();
            for &g_idx in g_list {
                if let Some(prim) = build_primitive_from_geometry(
                    &doc.geometries[g_idx],
                    mat_idx,
                    &mut total_verts,
                )? {
                    prims.push(prim);
                }
            }
            if prims.is_empty() {
                None
            } else {
                let idx = scene.meshes.len();
                scene.meshes.push(RawMesh {
                    name: model.name.clone(),
                    primitives: prims,
                });
                Some(idx)
            }
        } else {
            None
        };

        let node_idx = scene.nodes.len();
        model_to_node_idx.insert(m_idx, node_idx);
        scene.nodes.push(RawNode {
            name: model.name.clone(),
            parent_index: None,
            translation: sanitize_vec3(model.translation, [0.0, 0.0, 0.0]),
            rotation: euler_xyz_deg_to_quat(model.rotation_deg),
            scale: sanitize_vec3(model.scale, [1.0, 1.0, 1.0]),
            mesh_index,
        });
    }

    for (&child_m, &parent_m) in &safe_parent {
        if let (Some(&child_n), Some(&parent_n)) = (
            model_to_node_idx.get(&child_m),
            model_to_node_idx.get(&parent_m),
        ) {
            scene.nodes[child_n].parent_index = Some(parent_n);
        }
    }

    // Fallback for standalone Geometry blocks not linked to any Model (e.g. minimal FBX files).
    let fallback_mat = if scene.materials.len() == 1 {
        Some(0)
    } else {
        None
    };
    for (g_idx, geom) in doc.geometries.iter().enumerate() {
        if bound_geoms.contains(&g_idx) {
            continue;
        }
        if let Some(prim) = build_primitive_from_geometry(geom, fallback_mat, &mut total_verts)? {
            let mesh_name = if geom.name.is_empty() {
                format!("{stem}_{g_idx}")
            } else {
                geom.name.clone()
            };
            let mesh_idx = scene.meshes.len();
            scene.meshes.push(RawMesh {
                name: mesh_name.clone(),
                primitives: vec![prim],
            });
            scene.nodes.push(RawNode {
                name: mesh_name,
                parent_index: None,
                translation: [0.0, 0.0, 0.0],
                rotation: [0.0, 0.0, 0.0, 1.0],
                scale: [1.0, 1.0, 1.0],
                mesh_index: Some(mesh_idx),
            });
        }
    }

    if scene.meshes.is_empty() {
        return Err(ImportError::ParseFailed(
            "无效或不包含有效几何网格的 FBX 文件，可在 Blender / 建模软件中导出为 .glb 后再导入。"
                .to_owned(),
        ));
    }

    Ok(scene)
}

// ============================================================================
// Binary FBX 7.x Parser
// ============================================================================

#[derive(Debug)]
enum BinProp {
    I64(i64),
    F64(f64),
    Str(String),
    F32Arr(Vec<f32>),
    I32Arr(Vec<i32>),
    Other,
}

impl BinProp {
    fn as_i64(&self) -> Option<i64> {
        match *self {
            Self::I64(v) => Some(v),
            Self::F64(v) if v.is_finite() => Some(v as i64),
            _ => None,
        }
    }

    fn as_f32(&self) -> Option<f32> {
        match *self {
            Self::F64(v) if v.is_finite() => Some(v as f32),
            Self::I64(v) => Some(v as f32),
            _ => None,
        }
    }

    fn as_str(&self) -> Option<&str> {
        match self {
            Self::Str(s) => Some(s.as_str()),
            _ => None,
        }
    }
}

fn read_u32(bytes: &[u8], off: usize) -> Result<u32, ImportError> {
    let slice: [u8; 4] = bytes
        .get(off..off + 4)
        .and_then(|s| s.try_into().ok())
        .ok_or_else(|| {
            ImportError::ParseFailed(
                "损坏的二进制 FBX 文件（数据截断），请在 Blender / 建模软件中重新导出为 .glb。"
                    .to_owned(),
            )
        })?;
    Ok(u32::from_le_bytes(slice))
}

fn read_u64(bytes: &[u8], off: usize) -> Result<u64, ImportError> {
    let slice: [u8; 8] = bytes
        .get(off..off + 8)
        .and_then(|s| s.try_into().ok())
        .ok_or_else(|| {
            ImportError::ParseFailed(
                "损坏的二进制 FBX 文件（数据截断），请在 Blender / 建模软件中重新导出为 .glb。"
                    .to_owned(),
            )
        })?;
    Ok(u64::from_le_bytes(slice))
}

fn decode_bin_array<'a>(
    bytes: &'a [u8],
    pos: usize,
    elem_size: usize,
) -> Result<(Cow<'a, [u8]>, usize), ImportError> {
    let arr_len = read_u32(bytes, pos)? as usize;
    let encoding = read_u32(bytes, pos + 4)?;
    let comp_len = read_u32(bytes, pos + 8)? as usize;
    let data_start = pos
        .checked_add(12)
        .ok_or_else(|| ImportError::ParseFailed("FBX 属性数组偏移溢出。".to_owned()))?;
    let data_end = data_start
        .checked_add(comp_len)
        .ok_or_else(|| ImportError::ParseFailed("FBX 属性数组长度溢出。".to_owned()))?;
    let payload = bytes
        .get(data_start..data_end)
        .ok_or_else(|| ImportError::ParseFailed("FBX 属性数组截断。".to_owned()))?;
    let expected = arr_len
        .checked_mul(elem_size)
        .ok_or_else(|| ImportError::ParseFailed("FBX 数组字节大小溢出。".to_owned()))?;
    if expected as u64 > MAX_FBX_DECOMPRESSED_BYTES {
        return Err(ImportError::ParseFailed(
            "FBX 属性数组超出最大内存限制。".to_owned(),
        ));
    }
    if encoding == 0 {
        return Ok((Cow::Borrowed(payload), data_end));
    }
    if encoding == 1 {
        let decoder = flate2::read::ZlibDecoder::new(Cursor::new(payload));
        let mut out = Vec::with_capacity(expected.min(1024 * 1024));
        decoder
            .take(MAX_FBX_DECOMPRESSED_BYTES + 1)
            .read_to_end(&mut out)
            .map_err(|e| ImportError::ParseFailed(format!("FBX zlib 解压失败：{e}")))?;
        if out.len() as u64 > MAX_FBX_DECOMPRESSED_BYTES {
            return Err(ImportError::ParseFailed(
                "FBX 解压数据超过安全上限。".to_owned(),
            ));
        }
        return Ok((Cow::Owned(out), data_end));
    }
    Err(ImportError::ParseFailed(format!(
        "不支持的 FBX 数组压缩编码：{encoding}"
    )))
}

fn parse_bin_props(
    bytes: &[u8],
    prop_start: usize,
    prop_end: usize,
    num_props: usize,
) -> Result<Vec<BinProp>, ImportError> {
    let mut props = Vec::with_capacity(num_props.min(16));
    let mut pos = prop_start;
    for _ in 0..num_props {
        let Some(&tag) = bytes.get(pos) else {
            return Err(ImportError::ParseFailed("FBX 属性列表截断。".to_owned()));
        };
        pos += 1;
        match tag {
            b'Y' => {
                let s: [u8; 2] = bytes
                    .get(pos..pos + 2)
                    .and_then(|b| b.try_into().ok())
                    .ok_or_else(|| ImportError::ParseFailed("FBX i16 属性截断。".to_owned()))?;
                props.push(BinProp::I64(i64::from(i16::from_le_bytes(s))));
                pos += 2;
            }
            b'C' => {
                let b = *bytes
                    .get(pos)
                    .ok_or_else(|| ImportError::ParseFailed("FBX bool 属性截断。".to_owned()))?;
                props.push(BinProp::I64(i64::from(b)));
                pos += 1;
            }
            b'I' => {
                let s: [u8; 4] = bytes
                    .get(pos..pos + 4)
                    .and_then(|b| b.try_into().ok())
                    .ok_or_else(|| ImportError::ParseFailed("FBX i32 属性截断。".to_owned()))?;
                props.push(BinProp::I64(i64::from(i32::from_le_bytes(s))));
                pos += 4;
            }
            b'F' => {
                let s: [u8; 4] = bytes
                    .get(pos..pos + 4)
                    .and_then(|b| b.try_into().ok())
                    .ok_or_else(|| ImportError::ParseFailed("FBX f32 属性截断。".to_owned()))?;
                props.push(BinProp::F64(f64::from(f32::from_le_bytes(s))));
                pos += 4;
            }
            b'D' => {
                let s: [u8; 8] = bytes
                    .get(pos..pos + 8)
                    .and_then(|b| b.try_into().ok())
                    .ok_or_else(|| ImportError::ParseFailed("FBX f64 属性截断。".to_owned()))?;
                props.push(BinProp::F64(f64::from_le_bytes(s)));
                pos += 8;
            }
            b'L' => {
                let s: [u8; 8] = bytes
                    .get(pos..pos + 8)
                    .and_then(|b| b.try_into().ok())
                    .ok_or_else(|| ImportError::ParseFailed("FBX i64 属性截断。".to_owned()))?;
                props.push(BinProp::I64(i64::from_le_bytes(s)));
                pos += 8;
            }
            b'S' | b'R' => {
                let len = read_u32(bytes, pos)? as usize;
                let str_start = pos + 4;
                let str_end = str_start
                    .checked_add(len)
                    .ok_or_else(|| ImportError::ParseFailed("FBX 字符串长度溢出。".to_owned()))?;
                let slice = bytes
                    .get(str_start..str_end)
                    .ok_or_else(|| ImportError::ParseFailed("FBX 字符串截断。".to_owned()))?;
                if tag == b'S' {
                    props.push(BinProp::Str(String::from_utf8_lossy(slice).into_owned()));
                } else {
                    props.push(BinProp::Other);
                }
                pos = str_end;
            }
            b'd' => {
                let (raw, next_pos) = decode_bin_array(bytes, pos, 8)?;
                let mut out = Vec::with_capacity(raw.len() / 8);
                for &chunk in raw.as_chunks::<8>().0 {
                    out.push(f64::from_le_bytes(chunk) as f32);
                }
                props.push(BinProp::F32Arr(out));
                pos = next_pos;
            }
            b'f' => {
                let (raw, next_pos) = decode_bin_array(bytes, pos, 4)?;
                let mut out = Vec::with_capacity(raw.len() / 4);
                for &chunk in raw.as_chunks::<4>().0 {
                    out.push(f32::from_le_bytes(chunk));
                }
                props.push(BinProp::F32Arr(out));
                pos = next_pos;
            }
            b'i' => {
                let (raw, next_pos) = decode_bin_array(bytes, pos, 4)?;
                let mut out = Vec::with_capacity(raw.len() / 4);
                for &chunk in raw.as_chunks::<4>().0 {
                    out.push(i32::from_le_bytes(chunk));
                }
                props.push(BinProp::I32Arr(out));
                pos = next_pos;
            }
            b'l' => {
                let (_, next_pos) = decode_bin_array(bytes, pos, 8)?;
                props.push(BinProp::Other);
                pos = next_pos;
            }
            b'b' => {
                let (_, next_pos) = decode_bin_array(bytes, pos, 1)?;
                props.push(BinProp::Other);
                pos = next_pos;
            }
            other => {
                return Err(ImportError::ParseFailed(format!(
                    "未知的 FBX 二进制属性类型标记：0x{other:02x}"
                )));
            }
        }
        if pos > prop_end {
            return Err(ImportError::ParseFailed("FBX 属性边界越界。".to_owned()));
        }
    }
    Ok(props)
}

fn parse_bin_node_header(
    bytes: &[u8],
    offset: usize,
    is_64: bool,
) -> Result<(usize, usize, usize, usize, String), ImportError> {
    let (end_offset, num_props, prop_len, name_len_off, hdr_end) = if is_64 {
        (
            usize::try_from(read_u64(bytes, offset)?)
                .map_err(|_| ImportError::ParseFailed("FBX 64-bit 节点偏移溢出。".to_owned()))?,
            usize::try_from(read_u64(bytes, offset + 8)?)
                .map_err(|_| ImportError::ParseFailed("FBX 64-bit 属性数量溢出。".to_owned()))?,
            usize::try_from(read_u64(bytes, offset + 16)?)
                .map_err(|_| ImportError::ParseFailed("FBX 64-bit 属性长度溢出。".to_owned()))?,
            offset + 24,
            offset + 25,
        )
    } else {
        (
            usize::try_from(read_u32(bytes, offset)?)
                .map_err(|_| ImportError::ParseFailed("FBX 节点偏移溢出。".to_owned()))?,
            usize::try_from(read_u32(bytes, offset + 4)?)
                .map_err(|_| ImportError::ParseFailed("FBX 属性数量溢出。".to_owned()))?,
            usize::try_from(read_u32(bytes, offset + 8)?)
                .map_err(|_| ImportError::ParseFailed("FBX 属性长度溢出。".to_owned()))?,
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
            .ok_or_else(|| ImportError::ParseFailed("FBX 节点名称长度截断。".to_owned()))?,
    );
    let name_end = hdr_end
        .checked_add(name_len)
        .ok_or_else(|| ImportError::ParseFailed("FBX 节点名称偏移溢出。".to_owned()))?;
    let name_bytes = bytes
        .get(hdr_end..name_end)
        .ok_or_else(|| ImportError::ParseFailed("FBX 节点名称截断。".to_owned()))?;
    let name = String::from_utf8_lossy(name_bytes).into_owned();
    let children_start = name_end
        .checked_add(prop_len)
        .ok_or_else(|| ImportError::ParseFailed("FBX 属性区偏移溢出。".to_owned()))?;
    if children_start > end_offset || end_offset > bytes.len() {
        return Err(ImportError::ParseFailed("FBX 节点边界损坏。".to_owned()));
    }
    Ok((end_offset, num_props, name_end, children_start, name))
}

fn walk_bin_geometry(
    bytes: &[u8],
    start: usize,
    end: usize,
    is_64: bool,
    depth: usize,
    in_layer: Option<&str>,
    geom: &mut FbxGeometry,
) -> Result<(), ImportError> {
    if depth > MAX_FBX_NODE_DEPTH {
        return Err(ImportError::ParseFailed(
            "FBX 嵌套深度超出限制。".to_owned(),
        ));
    }
    let mut off = start;
    while off < end {
        let (node_end, num_props, prop_start, children_start, name) =
            parse_bin_node_header(bytes, off, is_64)?;
        if node_end == 0 {
            break;
        }
        match name.as_str() {
            "Vertices" if geom.verts.is_empty() && num_props >= 1 => {
                if let Some(BinProp::F32Arr(v)) =
                    parse_bin_props(bytes, prop_start, children_start, num_props)?
                        .into_iter()
                        .next()
                {
                    geom.verts = v;
                }
            }
            "PolygonVertexIndex" if geom.poly_indices.is_empty() && num_props >= 1 => {
                if let Some(BinProp::I32Arr(v)) =
                    parse_bin_props(bytes, prop_start, children_start, num_props)?
                        .into_iter()
                        .next()
                {
                    geom.poly_indices = v;
                }
            }
            "Normals" if geom.normals.is_none() && num_props >= 1 => {
                if let Some(BinProp::F32Arr(v)) =
                    parse_bin_props(bytes, prop_start, children_start, num_props)?
                        .into_iter()
                        .next()
                {
                    geom.normals = Some(v);
                }
            }
            "NormalsIndex" if geom.normal_indices.is_none() && num_props >= 1 => {
                if let Some(BinProp::I32Arr(v)) =
                    parse_bin_props(bytes, prop_start, children_start, num_props)?
                        .into_iter()
                        .next()
                {
                    geom.normal_indices = Some(v);
                }
            }
            "UV" if geom.uvs.is_none() && num_props >= 1 => {
                if let Some(BinProp::F32Arr(v)) =
                    parse_bin_props(bytes, prop_start, children_start, num_props)?
                        .into_iter()
                        .next()
                {
                    geom.uvs = Some(v);
                }
            }
            "UVIndex" if geom.uv_indices.is_none() && num_props >= 1 => {
                if let Some(BinProp::I32Arr(v)) =
                    parse_bin_props(bytes, prop_start, children_start, num_props)?
                        .into_iter()
                        .next()
                {
                    geom.uv_indices = Some(v);
                }
            }
            "MappingInformationType" if num_props >= 1 => {
                if let Some(s) = parse_bin_props(bytes, prop_start, children_start, num_props)?
                    .first()
                    .and_then(BinProp::as_str)
                {
                    if in_layer == Some("normal") && geom.normal_mapping.is_empty() {
                        geom.normal_mapping = s.to_owned();
                    } else if in_layer == Some("uv") && geom.uv_mapping.is_empty() {
                        geom.uv_mapping = s.to_owned();
                    }
                }
            }
            "LayerElementNormal" if children_start < node_end && geom.normals.is_none() => {
                walk_bin_geometry(
                    bytes,
                    children_start,
                    node_end,
                    is_64,
                    depth + 1,
                    Some("normal"),
                    geom,
                )?;
            }
            "LayerElementUV" if children_start < node_end && geom.uvs.is_none() => {
                walk_bin_geometry(
                    bytes,
                    children_start,
                    node_end,
                    is_64,
                    depth + 1,
                    Some("uv"),
                    geom,
                )?;
            }
            _ => {}
        }
        off = node_end;
    }
    Ok(())
}

fn apply_model_property(model: &mut FbxModel, prop_name: &str, vals: &[f32]) {
    if vals.len() < 3 {
        return;
    }
    let v = [vals[0], vals[1], vals[2]];
    match prop_name {
        "Lcl Translation" => model.translation = v,
        "Lcl Rotation" => model.rotation_deg = v,
        "Lcl Scaling" => model.scale = v,
        _ => {}
    }
}

fn apply_material_property(mat: &mut FbxMaterial, prop_name: &str, vals: &[f32]) {
    match prop_name {
        "DiffuseColor" | "Diffuse" | "BaseColor" if vals.len() >= 3 => {
            mat.diffuse = [vals[0], vals[1], vals[2]];
        }
        "EmissiveColor" | "Emissive" if vals.len() >= 3 => {
            mat.emissive = [vals[0], vals[1], vals[2]];
        }
        "Opacity" if !vals.is_empty() => {
            mat.opacity = vals[0].clamp(0.0, 1.0);
            mat.has_opacity = true;
        }
        "TransparencyFactor" if !vals.is_empty() && !mat.has_opacity => {
            mat.opacity = (1.0 - vals[0]).clamp(0.0, 1.0);
        }
        "Roughness" if !vals.is_empty() => {
            mat.roughness = vals[0].clamp(0.04, 1.0);
        }
        "Shininess" | "ShininessExponent" if !vals.is_empty() => {
            let shininess = vals[0].clamp(0.0, 128.0);
            mat.roughness = (1.0 - (shininess / 128.0).sqrt()).clamp(0.08, 1.0);
        }
        "Metallic" | "ReflectionFactor" if !vals.is_empty() => {
            mat.metallic = vals[0].clamp(0.0, 1.0);
        }
        _ => {}
    }
}

fn walk_bin_properties70(
    bytes: &[u8],
    start: usize,
    end: usize,
    is_64: bool,
    mut on_prop: impl FnMut(&str, &[f32]),
) -> Result<(), ImportError> {
    let mut off = start;
    while off < end {
        let (node_end, num_props, prop_start, children_start, name) =
            parse_bin_node_header(bytes, off, is_64)?;
        if node_end == 0 {
            break;
        }
        if name == "P" && num_props >= 5 {
            let props = parse_bin_props(bytes, prop_start, children_start, num_props)?;
            if let Some(prop_name) = props.first().and_then(BinProp::as_str) {
                let nums: Vec<f32> = props[4..].iter().filter_map(BinProp::as_f32).collect();
                on_prop(prop_name, &nums);
            }
        }
        off = node_end;
    }
    Ok(())
}

fn walk_bin_root(
    bytes: &[u8],
    start: usize,
    end: usize,
    is_64: bool,
    depth: usize,
    doc: &mut FbxDocument,
) -> Result<(), ImportError> {
    if depth > MAX_FBX_NODE_DEPTH {
        return Err(ImportError::ParseFailed(
            "FBX 嵌套深度超出限制。".to_owned(),
        ));
    }
    let mut off = start;
    while off < end {
        let (node_end, num_props, prop_start, children_start, name) =
            parse_bin_node_header(bytes, off, is_64)?;
        if node_end == 0 {
            break;
        }
        match name.as_str() {
            "Objects" | "Connections" if children_start < node_end => {
                walk_bin_root(bytes, children_start, node_end, is_64, depth + 1, doc)?;
            }
            "Geometry" if doc.geometries.len() < MAX_FBX_OBJECTS => {
                let props = parse_bin_props(bytes, prop_start, children_start, num_props)?;
                let id = props.first().and_then(BinProp::as_i64).unwrap_or(0);
                let raw_name = props.get(1).and_then(BinProp::as_str).unwrap_or("");
                let mut geom = FbxGeometry {
                    id,
                    name: clean_fbx_object_name(raw_name, ""),
                    ..FbxGeometry::default()
                };
                if children_start < node_end {
                    walk_bin_geometry(
                        bytes,
                        children_start,
                        node_end,
                        is_64,
                        depth + 1,
                        None,
                        &mut geom,
                    )?;
                }
                doc.geometries.push(geom);
            }
            "Model" if doc.models.len() < MAX_FBX_OBJECTS => {
                let props = parse_bin_props(bytes, prop_start, children_start, num_props)?;
                let id = props.first().and_then(BinProp::as_i64).unwrap_or(0);
                let raw_name = props.get(1).and_then(BinProp::as_str).unwrap_or("");
                let fallback = format!("FBX_Node_{}", doc.models.len());
                let mut model = FbxModel::new(id, clean_fbx_object_name(raw_name, &fallback));
                if children_start < node_end {
                    let mut sub = children_start;
                    while sub < node_end {
                        let (sub_end, _, _, sub_children, sub_name) =
                            parse_bin_node_header(bytes, sub, is_64)?;
                        if sub_end == 0 {
                            break;
                        }
                        if sub_name == "Properties70" && sub_children < sub_end {
                            walk_bin_properties70(
                                bytes,
                                sub_children,
                                sub_end,
                                is_64,
                                |pname, vals| apply_model_property(&mut model, pname, vals),
                            )?;
                        }
                        sub = sub_end;
                    }
                }
                doc.models.push(model);
            }
            "Material" if doc.materials.len() < MAX_FBX_OBJECTS => {
                let props = parse_bin_props(bytes, prop_start, children_start, num_props)?;
                let id = props.first().and_then(BinProp::as_i64).unwrap_or(0);
                let raw_name = props.get(1).and_then(BinProp::as_str).unwrap_or("");
                let fallback = format!("FBX_Material_{}", doc.materials.len());
                let mut mat = FbxMaterial::new(id, clean_fbx_object_name(raw_name, &fallback));
                if children_start < node_end {
                    let mut sub = children_start;
                    while sub < node_end {
                        let (sub_end, _, _, sub_children, sub_name) =
                            parse_bin_node_header(bytes, sub, is_64)?;
                        if sub_end == 0 {
                            break;
                        }
                        if sub_name == "Properties70" && sub_children < sub_end {
                            walk_bin_properties70(
                                bytes,
                                sub_children,
                                sub_end,
                                is_64,
                                |pname, vals| apply_material_property(&mut mat, pname, vals),
                            )?;
                        }
                        sub = sub_end;
                    }
                }
                doc.materials.push(mat);
            }
            "C" if num_props >= 3 => {
                let props = parse_bin_props(bytes, prop_start, children_start, num_props)?;
                if let (Some(child_id), Some(parent_id)) = (
                    props.get(1).and_then(BinProp::as_i64),
                    props.get(2).and_then(BinProp::as_i64),
                ) {
                    doc.connections.push((child_id, parent_id));
                }
            }
            _ => {}
        }
        off = node_end;
    }
    Ok(())
}

fn parse_fbx_binary(filename: &str, bytes: &[u8]) -> Result<RawScene, ImportError> {
    if bytes.len() < 27 {
        return Err(ImportError::ParseFailed(
            "损坏或截断的二进制 FBX 文件：缺少完整文件头，可在 Blender / 建模软件中重新导出为 .glb 后再导入。"
                .to_owned(),
        ));
    }
    let version = read_u32(bytes, 23)?;
    let is_64 = version >= 7500;
    let mut doc = FbxDocument::default();
    walk_bin_root(bytes, 27, bytes.len(), is_64, 0, &mut doc)?;
    convert_fbx_doc_to_scene(filename, doc)
}

// ============================================================================
// ASCII FBX Parser
// ============================================================================

fn find_matching_brace(s: &str, open_idx: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut depth = 0_usize;
    let mut in_string = false;
    let mut i = open_idx;
    while i < bytes.len() {
        let b = bytes[i];
        if in_string {
            if b == b'"' {
                in_string = false;
            }
        } else {
            match b {
                b'"' => in_string = true,
                b';' => {
                    while i < bytes.len() && bytes[i] != b'\n' {
                        i += 1;
                    }
                    continue;
                }
                b'{' => depth += 1,
                b'}' => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        return Some(i);
                    }
                }
                _ => {}
            }
        }
        i += 1;
    }
    None
}

fn split_ascii_header_args(header: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut cur = String::new();
    let mut in_string = false;
    for ch in header.chars() {
        if in_string {
            if ch == '"' {
                in_string = false;
            } else {
                cur.push(ch);
            }
        } else if ch == '"' {
            in_string = true;
        } else if ch == ',' {
            args.push(cur.trim().to_owned());
            cur.clear();
        } else {
            cur.push(ch);
        }
    }
    if !cur.trim().is_empty() {
        args.push(cur.trim().to_owned());
    }
    args
}

fn find_ascii_key_colon(block: &str, key: &str) -> Option<usize> {
    let needle = format!("{key}:");
    let bytes = block.as_bytes();
    let mut search_from = 0_usize;
    while let Some(rel) = block[search_from..].find(&needle) {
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

fn extract_first_ascii_array<'a>(block: &'a str, key: &str) -> Option<&'a str> {
    let rel = find_ascii_key_colon(block, key)?;
    let after = rel + key.len() + 1;
    let open_rel = block[after..].find('{')?;
    let open_abs = after + open_rel;
    let close_abs = find_matching_brace(block, open_abs)?;
    let inner = &block[open_abs + 1..close_abs];
    let a_pos = find_ascii_key_colon(inner, "a")?;
    Some(inner[a_pos + 2..].trim())
}

fn parse_f32_list(raw: &str) -> Vec<f32> {
    raw.split(|c: char| c == ',' || c.is_ascii_whitespace())
        .filter(|tok| !tok.is_empty())
        .filter_map(|tok| tok.parse::<f32>().ok())
        .collect()
}

fn parse_i32_list(raw: &str) -> Vec<i32> {
    raw.split(|c: char| c == ',' || c.is_ascii_whitespace())
        .filter(|tok| !tok.is_empty())
        .filter_map(|tok| tok.parse::<i32>().ok())
        .collect()
}

fn extract_ascii_quoted_value(block: &str, key: &str) -> Option<String> {
    let rel = find_ascii_key_colon(block, key)?;
    let rest = &block[rel + key.len() + 1..];
    let q1 = rest.find('"')?;
    let after_q1 = &rest[q1 + 1..];
    let q2 = after_q1.find('"')?;
    Some(after_q1[..q2].to_owned())
}

fn parse_ascii_properties70(block: &str, mut on_prop: impl FnMut(&str, &[f32])) {
    for line in block.lines() {
        let trimmed = line.trim();
        let Some(rest) = trimmed.strip_prefix("P:") else {
            continue;
        };
        let args = split_ascii_header_args(rest);
        if args.len() >= 5 {
            let prop_name = args[0].as_str();
            let vals: Vec<f32> = args[4..]
                .iter()
                .filter_map(|s| s.parse::<f32>().ok())
                .collect();
            on_prop(prop_name, &vals);
        }
    }
}

fn parse_ascii_blocks(text: &str, mut on_block: impl FnMut(&str, &str, &str)) {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        // Skip whitespace and line comments.
        while i < bytes.len() {
            if bytes[i] == b';' {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
            } else if bytes[i].is_ascii_whitespace() {
                i += 1;
            } else {
                break;
            }
        }
        if i >= bytes.len() {
            break;
        }
        // Read identifier before ':'.
        let key_start = i;
        while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
            i += 1;
        }
        let key = &text[key_start..i];
        while i < bytes.len() && bytes[i] == b' ' {
            i += 1;
        }
        if key.is_empty() || i >= bytes.len() || bytes[i] != b':' {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        i += 1; // skip ':'
        let header_start = i;
        let mut in_str = false;
        while i < bytes.len() {
            let b = bytes[i];
            if in_str {
                if b == b'"' {
                    in_str = false;
                }
            } else if b == b'"' {
                in_str = true;
            } else if b == b'{' || b == b'\n' {
                break;
            }
            i += 1;
        }
        let header = text[header_start..i].trim();
        if i < bytes.len() && bytes[i] == b'{' {
            let open_idx = i;
            if let Some(close_idx) = find_matching_brace(text, open_idx) {
                let body = &text[open_idx + 1..close_idx];
                on_block(key, header, body);
                i = close_idx + 1;
                continue;
            }
            break;
        } else {
            on_block(key, header, "");
        }
    }
}

fn parse_fbx_ascii(filename: &str, bytes: &[u8]) -> Result<RawScene, ImportError> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| ImportError::ParseFailed("无效的 ASCII FBX：非 UTF-8 编码。".to_owned()))?;
    if !text.contains("Vertices:") || !text.contains("PolygonVertexIndex:") {
        return Err(ImportError::ParseFailed(
            "无效的 ASCII FBX 文件：缺少 Vertices 或 PolygonVertexIndex，可在 Blender 中导出为 .glb 后再导入。"
                .to_owned(),
        ));
    }

    let mut doc = FbxDocument::default();
    parse_ascii_blocks(text, |top_key, _top_header, top_body| {
        if top_key == "Objects" {
            parse_ascii_blocks(top_body, |obj_key, obj_header, obj_body| match obj_key {
                "Geometry" if doc.geometries.len() < MAX_FBX_OBJECTS => {
                    let args = split_ascii_header_args(obj_header);
                    let id = args
                        .first()
                        .and_then(|s| s.parse::<i64>().ok())
                        .unwrap_or(0);
                    let raw_name = args.get(1).map(String::as_str).unwrap_or("");
                    let mut geom = FbxGeometry {
                        id,
                        name: clean_fbx_object_name(raw_name, ""),
                        ..FbxGeometry::default()
                    };
                    parse_ascii_blocks(
                        obj_body,
                        |child_key, _child_hdr, child_body| match child_key {
                            "Vertices" if geom.verts.is_empty() => {
                                if let Some(a_pos) = find_ascii_key_colon(child_body, "a") {
                                    geom.verts = parse_f32_list(child_body[a_pos + 2..].trim());
                                }
                            }
                            "PolygonVertexIndex" if geom.poly_indices.is_empty() => {
                                if let Some(a_pos) = find_ascii_key_colon(child_body, "a") {
                                    geom.poly_indices =
                                        parse_i32_list(child_body[a_pos + 2..].trim());
                                }
                            }
                            "LayerElementNormal" if geom.normals.is_none() => {
                                if let Some(m) =
                                    extract_ascii_quoted_value(child_body, "MappingInformationType")
                                {
                                    geom.normal_mapping = m;
                                }
                                if let Some(n) = extract_first_ascii_array(child_body, "Normals") {
                                    geom.normals = Some(parse_f32_list(n));
                                }
                                if let Some(ni) =
                                    extract_first_ascii_array(child_body, "NormalsIndex")
                                {
                                    geom.normal_indices = Some(parse_i32_list(ni));
                                }
                            }
                            "LayerElementUV" if geom.uvs.is_none() => {
                                if let Some(m) =
                                    extract_ascii_quoted_value(child_body, "MappingInformationType")
                                {
                                    geom.uv_mapping = m;
                                }
                                if let Some(uv) = extract_first_ascii_array(child_body, "UV") {
                                    geom.uvs = Some(parse_f32_list(uv));
                                }
                                if let Some(uvi) = extract_first_ascii_array(child_body, "UVIndex")
                                {
                                    geom.uv_indices = Some(parse_i32_list(uvi));
                                }
                            }
                            "Normals" if geom.normals.is_none() => {
                                if let Some(a_pos) = find_ascii_key_colon(child_body, "a") {
                                    geom.normals =
                                        Some(parse_f32_list(child_body[a_pos + 2..].trim()));
                                }
                            }
                            "UV" if geom.uvs.is_none() => {
                                if let Some(a_pos) = find_ascii_key_colon(child_body, "a") {
                                    geom.uvs = Some(parse_f32_list(child_body[a_pos + 2..].trim()));
                                }
                            }
                            _ => {}
                        },
                    );
                    doc.geometries.push(geom);
                }
                "Model" if doc.models.len() < MAX_FBX_OBJECTS => {
                    let args = split_ascii_header_args(obj_header);
                    let id = args
                        .first()
                        .and_then(|s| s.parse::<i64>().ok())
                        .unwrap_or(0);
                    let raw_name = args.get(1).map(String::as_str).unwrap_or("");
                    let fallback = format!("FBX_Node_{}", doc.models.len());
                    let mut model = FbxModel::new(id, clean_fbx_object_name(raw_name, &fallback));
                    parse_ascii_properties70(obj_body, |pname, vals| {
                        apply_model_property(&mut model, pname, vals)
                    });
                    doc.models.push(model);
                }
                "Material" if doc.materials.len() < MAX_FBX_OBJECTS => {
                    let args = split_ascii_header_args(obj_header);
                    let id = args
                        .first()
                        .and_then(|s| s.parse::<i64>().ok())
                        .unwrap_or(0);
                    let raw_name = args.get(1).map(String::as_str).unwrap_or("");
                    let fallback = format!("FBX_Material_{}", doc.materials.len());
                    let mut mat = FbxMaterial::new(id, clean_fbx_object_name(raw_name, &fallback));
                    parse_ascii_properties70(obj_body, |pname, vals| {
                        apply_material_property(&mut mat, pname, vals)
                    });
                    doc.materials.push(mat);
                }
                _ => {}
            });
        } else if top_key == "Connections" {
            for line in top_body.lines() {
                let trimmed = line.trim();
                let Some(rest) = trimmed.strip_prefix("C:") else {
                    continue;
                };
                let args = split_ascii_header_args(rest);
                if args.len() >= 3
                    && let (Ok(child_id), Ok(parent_id)) =
                        (args[1].parse::<i64>(), args[2].parse::<i64>())
                {
                    doc.connections.push((child_id, parent_id));
                }
            }
        }
    });

    convert_fbx_doc_to_scene(filename, doc)
}

/// Parses either a Binary FBX 7.x or ASCII FBX byte buffer into a multi-mesh [`RawScene`].
///
/// # Errors
/// Returns [`ImportError::ParseFailed`] when the FBX header is truncated, malformed, or lacks mesh geometry.
pub fn parse_fbx_bytes(filename: &str, bytes: &[u8]) -> Result<RawScene, ImportError> {
    if bytes.starts_with(b"Kaydara FBX Binary") {
        parse_fbx_binary(filename, bytes)
    } else {
        parse_fbx_ascii(filename, bytes)
    }
}
