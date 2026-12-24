//! Pure-Rust GLB 2.0 binary serializer and in-place animated-GLB image repacker.

use rustc_hash::{FxBuildHasher, FxHashMap, FxHashSet};

use serde_json::{Map, Value, json};

use crate::types::{ImportError, RawImage, RawScene};

const GLB_MAGIC: &[u8; 4] = b"glTF";
const GLB_VERSION: u32 = 2;
const CHUNK_JSON: u32 = 0x4e4f_534a;
const CHUNK_BIN: u32 = 0x004e_4942;

const COMPONENT_U16: u32 = 5123;
const COMPONENT_U32: u32 = 5125;
const COMPONENT_F32: u32 = 5126;
const TARGET_ARRAY_BUFFER: u32 = 34962;
const TARGET_ELEMENT_ARRAY_BUFFER: u32 = 34963;

fn pad4(buf: &mut Vec<u8>, pad_byte: u8) {
    let rem = buf.len() % 4;
    if rem != 0 {
        let pad = 4 - rem;
        buf.extend_from_slice(&[pad_byte; 3][..pad]);
    }
}

const fn padded_len4(len: usize) -> Option<usize> {
    match len % 4 {
        0 => Some(len),
        rem => len.checked_add(4 - rem),
    }
}

fn push_view_record(
    views: &mut Vec<Value>,
    offset: usize,
    byte_length: usize,
    target: Option<u32>,
) -> usize {
    let idx = views.len();
    let mut obj = Map::new();
    obj.insert("buffer".to_owned(), json!(0));
    obj.insert("byteOffset".to_owned(), json!(offset));
    obj.insert("byteLength".to_owned(), json!(byte_length));
    if let Some(t) = target {
        obj.insert("target".to_owned(), json!(t));
    }
    views.push(Value::Object(obj));
    idx
}

fn push_view(bin: &mut Vec<u8>, views: &mut Vec<Value>, data: &[u8], target: Option<u32>) -> usize {
    pad4(bin, 0);
    let offset = bin.len();
    bin.extend_from_slice(data);
    push_view_record(views, offset, data.len(), target)
}

fn push_view_with(
    bin: &mut Vec<u8>,
    views: &mut Vec<Value>,
    target: Option<u32>,
    write: impl FnOnce(&mut Vec<u8>),
) -> usize {
    pad4(bin, 0);
    let offset = bin.len();
    write(bin);
    let byte_length = bin.len().saturating_sub(offset);
    push_view_record(views, offset, byte_length, target)
}

fn estimate_scene_bin_capacity(scene: &RawScene) -> usize {
    let mut cap = 0_usize;
    for img in &scene.images {
        cap = cap.saturating_add(padded_len4(img.bytes.len()).unwrap_or(img.bytes.len()));
    }
    for mesh in &scene.meshes {
        for prim in &mesh.primitives {
            let v = prim.positions.len();
            if v == 0 {
                continue;
            }
            cap = cap.saturating_add(v.saturating_mul(12));
            if prim.normals.len() == v {
                cap = cap.saturating_add(v.saturating_mul(12));
            }
            if prim.uvs.len() == v {
                cap = cap.saturating_add(v.saturating_mul(8));
            }
            if prim.colors.len() == v {
                cap = cap.saturating_add(v.saturating_mul(16));
            }
            if !prim.indices.is_empty() {
                let stride = if v <= usize::from(u16::MAX) { 2 } else { 4 };
                let idx_bytes = prim.indices.len().saturating_mul(stride);
                cap = cap.saturating_add(padded_len4(idx_bytes).unwrap_or(idx_bytes));
            }
        }
    }
    cap
}

fn push_accessor(
    accessors: &mut Vec<Value>,
    buffer_view: usize,
    component_type: u32,
    count: usize,
    accessor_type: &str,
    min_max: Option<([f32; 3], [f32; 3])>,
) -> usize {
    let idx = accessors.len();
    let mut obj = Map::new();
    obj.insert("bufferView".to_owned(), json!(buffer_view));
    obj.insert("componentType".to_owned(), json!(component_type));
    obj.insert("count".to_owned(), json!(count));
    obj.insert("type".to_owned(), json!(accessor_type));
    if let Some((bmin, bmax)) = min_max {
        obj.insert("min".to_owned(), json!([bmin[0], bmin[1], bmin[2]]));
        obj.insert("max".to_owned(), json!([bmax[0], bmax[1], bmax[2]]));
    }
    accessors.push(Value::Object(obj));
    idx
}

pub(crate) fn pack_glb_container(
    json_bytes: &[u8],
    bin_bytes: &[u8],
) -> Result<Vec<u8>, ImportError> {
    let json_padded_len = padded_len4(json_bytes.len())
        .ok_or_else(|| ImportError::EncodeFailed("GLB JSON 块体积超出上限".to_owned()))?;
    let json_pad = json_padded_len - json_bytes.len();
    let json_chunk_u32 = u32::try_from(json_padded_len)
        .map_err(|_| ImportError::EncodeFailed("GLB JSON 块体积超出 4GB 上限".to_owned()))?;

    let has_bin = !bin_bytes.is_empty();
    let bin_padded_len = if has_bin {
        padded_len4(bin_bytes.len())
            .ok_or_else(|| ImportError::EncodeFailed("GLB BIN 块体积超出上限".to_owned()))?
    } else {
        0
    };
    let bin_pad = bin_padded_len - bin_bytes.len();
    let bin_chunk_u32 = u32::try_from(bin_padded_len)
        .map_err(|_| ImportError::EncodeFailed("GLB BIN 块体积超出 4GB 上限".to_owned()))?;

    let total_len = 12_usize
        .checked_add(8)
        .and_then(|n| n.checked_add(json_padded_len))
        .and_then(|n| {
            if has_bin {
                n.checked_add(8).and_then(|m| m.checked_add(bin_padded_len))
            } else {
                Some(n)
            }
        })
        .ok_or_else(|| ImportError::EncodeFailed("GLB 文件体积超出 32 位长度上限".to_owned()))?;
    let total_u32 = u32::try_from(total_len)
        .map_err(|_| ImportError::EncodeFailed("GLB 文件体积超出 4GB 上限".to_owned()))?;

    let mut out = Vec::with_capacity(total_len);
    out.extend_from_slice(GLB_MAGIC);
    out.extend_from_slice(&GLB_VERSION.to_le_bytes());
    out.extend_from_slice(&total_u32.to_le_bytes());

    out.extend_from_slice(&json_chunk_u32.to_le_bytes());
    out.extend_from_slice(&CHUNK_JSON.to_le_bytes());
    out.extend_from_slice(json_bytes);
    if json_pad > 0 {
        out.extend_from_slice(&[b' '; 3][..json_pad]);
    }

    if has_bin {
        out.extend_from_slice(&bin_chunk_u32.to_le_bytes());
        out.extend_from_slice(&CHUNK_BIN.to_le_bytes());
        out.extend_from_slice(bin_bytes);
        if bin_pad > 0 {
            out.extend_from_slice(&[0_u8; 3][..bin_pad]);
        }
    }

    Ok(out)
}

/// Serializes an optimized [`RawScene`] into a standards-compliant self-contained `.glb` v2 binary.
///
/// # Errors
/// Returns [`ImportError::EncodeFailed`] if JSON serialization or length framing fails.
pub fn write_glb(scene: &RawScene) -> Result<Vec<u8>, ImportError> {
    let mut bin: Vec<u8> = Vec::with_capacity(estimate_scene_bin_capacity(scene));
    let mut buffer_views: Vec<Value> = Vec::new();
    let mut accessors: Vec<Value> = Vec::new();
    let mut gltf_meshes: Vec<Value> = Vec::new();
    let mut gltf_images: Vec<Value> = Vec::new();
    let mut gltf_textures: Vec<Value> = Vec::new();
    let mut gltf_materials: Vec<Value> = Vec::new();

    for img in &scene.images {
        let bv = push_view(&mut bin, &mut buffer_views, &img.bytes, None);
        let mut obj = Map::new();
        obj.insert("bufferView".to_owned(), json!(bv));
        obj.insert("mimeType".to_owned(), json!(img.mime_type));
        if let Some(name) = &img.name
            && !name.is_empty()
        {
            obj.insert("name".to_owned(), json!(name));
        }
        let img_idx = gltf_images.len();
        gltf_images.push(Value::Object(obj));
        gltf_textures.push(json!({ "source": img_idx }));
    }

    for mat in &scene.materials {
        let mut pbr = Map::new();
        pbr.insert("baseColorFactor".to_owned(), json!(mat.base_color));
        pbr.insert("metallicFactor".to_owned(), json!(mat.metallic));
        pbr.insert("roughnessFactor".to_owned(), json!(mat.roughness));
        if let Some(ti) = mat.base_color_image.filter(|&i| i < gltf_textures.len()) {
            pbr.insert("baseColorTexture".to_owned(), json!({ "index": ti }));
        }
        if let Some(ti) = mat
            .metallic_roughness_image
            .filter(|&i| i < gltf_textures.len())
        {
            pbr.insert(
                "metallicRoughnessTexture".to_owned(),
                json!({ "index": ti }),
            );
        }

        let mut obj = Map::new();
        if !mat.name.is_empty() {
            obj.insert("name".to_owned(), json!(mat.name));
        }
        obj.insert("pbrMetallicRoughness".to_owned(), Value::Object(pbr));
        if let Some(ti) = mat.normal_image.filter(|&i| i < gltf_textures.len()) {
            obj.insert("normalTexture".to_owned(), json!({ "index": ti }));
        }
        if let Some(ti) = mat.occlusion_image.filter(|&i| i < gltf_textures.len()) {
            obj.insert("occlusionTexture".to_owned(), json!({ "index": ti }));
        }
        if let Some(ti) = mat.emissive_image.filter(|&i| i < gltf_textures.len()) {
            obj.insert("emissiveTexture".to_owned(), json!({ "index": ti }));
        }
        if mat.emissive.iter().any(|&c| c > 0.0) {
            obj.insert("emissiveFactor".to_owned(), json!(mat.emissive));
        }
        if mat.alpha_mode != "OPAQUE" {
            obj.insert("alphaMode".to_owned(), json!(mat.alpha_mode));
            if mat.alpha_mode == "MASK"
                && let Some(cutoff) = mat.alpha_cutoff
            {
                obj.insert("alphaCutoff".to_owned(), json!(cutoff));
            }
        }
        if mat.double_sided {
            obj.insert("doubleSided".to_owned(), json!(true));
        }
        gltf_materials.push(Value::Object(obj));
    }

    for mesh in &scene.meshes {
        let mut prim_values = Vec::with_capacity(mesh.primitives.len());
        for prim in &mesh.primitives {
            if prim.positions.is_empty() {
                continue;
            }
            let mut bmin = [f32::INFINITY; 3];
            let mut bmax = [f32::NEG_INFINITY; 3];
            let pos_bv = push_view_with(
                &mut bin,
                &mut buffer_views,
                Some(TARGET_ARRAY_BUFFER),
                |buf| {
                    buf.reserve(prim.positions.len().saturating_mul(12));
                    for &p in &prim.positions {
                        for axis in 0..3 {
                            let v = if p[axis].is_finite() { p[axis] } else { 0.0 };
                            bmin[axis] = bmin[axis].min(v);
                            bmax[axis] = bmax[axis].max(v);
                            buf.extend_from_slice(&v.to_le_bytes());
                        }
                    }
                },
            );
            let pos_acc = push_accessor(
                &mut accessors,
                pos_bv,
                COMPONENT_F32,
                prim.positions.len(),
                "VEC3",
                Some((bmin, bmax)),
            );

            let mut attrs = Map::new();
            attrs.insert("POSITION".to_owned(), json!(pos_acc));

            if prim.normals.len() == prim.positions.len() {
                let bv = push_view_with(
                    &mut bin,
                    &mut buffer_views,
                    Some(TARGET_ARRAY_BUFFER),
                    |buf| {
                        buf.reserve(prim.normals.len().saturating_mul(12));
                        for &n in &prim.normals {
                            for comp in n {
                                let v = if comp.is_finite() { comp } else { 0.0 };
                                buf.extend_from_slice(&v.to_le_bytes());
                            }
                        }
                    },
                );
                let acc = push_accessor(
                    &mut accessors,
                    bv,
                    COMPONENT_F32,
                    prim.normals.len(),
                    "VEC3",
                    None,
                );
                attrs.insert("NORMAL".to_owned(), json!(acc));
            }

            if prim.uvs.len() == prim.positions.len() {
                let bv = push_view_with(
                    &mut bin,
                    &mut buffer_views,
                    Some(TARGET_ARRAY_BUFFER),
                    |buf| {
                        buf.reserve(prim.uvs.len().saturating_mul(8));
                        for &uv in &prim.uvs {
                            let u = if uv[0].is_finite() { uv[0] } else { 0.0 };
                            let v = if uv[1].is_finite() { uv[1] } else { 0.0 };
                            buf.extend_from_slice(&u.to_le_bytes());
                            buf.extend_from_slice(&v.to_le_bytes());
                        }
                    },
                );
                let acc = push_accessor(
                    &mut accessors,
                    bv,
                    COMPONENT_F32,
                    prim.uvs.len(),
                    "VEC2",
                    None,
                );
                attrs.insert("TEXCOORD_0".to_owned(), json!(acc));
            }

            if prim.colors.len() == prim.positions.len() {
                let bv = push_view_with(
                    &mut bin,
                    &mut buffer_views,
                    Some(TARGET_ARRAY_BUFFER),
                    |buf| {
                        buf.reserve(prim.colors.len().saturating_mul(16));
                        for &c in &prim.colors {
                            for comp in c {
                                let v = if comp.is_finite() {
                                    comp.clamp(0.0, 1.0)
                                } else {
                                    1.0
                                };
                                buf.extend_from_slice(&v.to_le_bytes());
                            }
                        }
                    },
                );
                let acc = push_accessor(
                    &mut accessors,
                    bv,
                    COMPONENT_F32,
                    prim.colors.len(),
                    "VEC4",
                    None,
                );
                attrs.insert("COLOR_0".to_owned(), json!(acc));
            }

            let mut prim_obj = Map::new();
            prim_obj.insert("attributes".to_owned(), Value::Object(attrs));

            if !prim.indices.is_empty() {
                let use_u16 = prim.positions.len() <= usize::from(u16::MAX);
                let comp_type = if use_u16 {
                    COMPONENT_U16
                } else {
                    COMPONENT_U32
                };
                let idx_bv = push_view_with(
                    &mut bin,
                    &mut buffer_views,
                    Some(TARGET_ELEMENT_ARRAY_BUFFER),
                    |buf| {
                        if use_u16 {
                            buf.reserve(prim.indices.len().saturating_mul(2));
                            for &i in &prim.indices {
                                buf.extend_from_slice(&(i as u16).to_le_bytes());
                            }
                        } else {
                            buf.reserve(prim.indices.len().saturating_mul(4));
                            for &i in &prim.indices {
                                buf.extend_from_slice(&i.to_le_bytes());
                            }
                        }
                    },
                );
                let idx_acc = push_accessor(
                    &mut accessors,
                    idx_bv,
                    comp_type,
                    prim.indices.len(),
                    "SCALAR",
                    None,
                );
                prim_obj.insert("indices".to_owned(), json!(idx_acc));
            }

            if let Some(mi) = prim.material_index.filter(|&i| i < gltf_materials.len()) {
                prim_obj.insert("material".to_owned(), json!(mi));
            }
            prim_values.push(Value::Object(prim_obj));
        }

        let mut mesh_obj = Map::new();
        if !mesh.name.is_empty() {
            mesh_obj.insert("name".to_owned(), json!(mesh.name));
        }
        mesh_obj.insert("primitives".to_owned(), Value::Array(prim_values));
        gltf_meshes.push(Value::Object(mesh_obj));
    }

    let mut children_map: Vec<Vec<usize>> = vec![Vec::new(); scene.nodes.len()];
    let mut root_nodes: Vec<usize> = Vec::new();
    for (idx, node) in scene.nodes.iter().enumerate() {
        if let Some(parent) = node.parent_index
            && parent < scene.nodes.len()
        {
            children_map[parent].push(idx);
        } else {
            root_nodes.push(idx);
        }
    }

    let mut gltf_nodes: Vec<Value> = Vec::with_capacity(scene.nodes.len());
    for (idx, node) in scene.nodes.iter().enumerate() {
        let mut obj = Map::new();
        if !node.name.is_empty() {
            obj.insert("name".to_owned(), json!(node.name));
        }
        if let Some(mi) = node.mesh_index.filter(|&i| i < gltf_meshes.len()) {
            obj.insert("mesh".to_owned(), json!(mi));
        }
        if !children_map[idx].is_empty() {
            obj.insert("children".to_owned(), json!(children_map[idx]));
        }
        if node.translation.iter().any(|&v| v.abs() > 1e-7) {
            obj.insert("translation".to_owned(), json!(node.translation));
        }
        if (node.rotation[0].abs() > 1e-7)
            || (node.rotation[1].abs() > 1e-7)
            || (node.rotation[2].abs() > 1e-7)
            || ((node.rotation[3] - 1.0).abs() > 1e-7)
        {
            obj.insert("rotation".to_owned(), json!(node.rotation));
        }
        if node.scale.iter().any(|&v| (v - 1.0).abs() > 1e-7) {
            obj.insert("scale".to_owned(), json!(node.scale));
        }
        gltf_nodes.push(Value::Object(obj));
    }

    let mut root = Map::new();
    root.insert(
        "asset".to_owned(),
        json!({ "version": "2.0", "generator": "digitaltwin-model-import-wasm" }),
    );
    root.insert("scene".to_owned(), json!(0));
    root.insert("scenes".to_owned(), json!([{ "nodes": root_nodes }]));
    if !gltf_nodes.is_empty() {
        root.insert("nodes".to_owned(), Value::Array(gltf_nodes));
    }
    if !gltf_meshes.is_empty() {
        root.insert("meshes".to_owned(), Value::Array(gltf_meshes));
    }
    if !gltf_materials.is_empty() {
        root.insert("materials".to_owned(), Value::Array(gltf_materials));
    }
    if !gltf_textures.is_empty() {
        root.insert("textures".to_owned(), Value::Array(gltf_textures));
    }
    if !gltf_images.is_empty() {
        root.insert("images".to_owned(), Value::Array(gltf_images));
    }
    if !accessors.is_empty() {
        root.insert("accessors".to_owned(), Value::Array(accessors));
    }
    if !buffer_views.is_empty() {
        root.insert("bufferViews".to_owned(), Value::Array(buffer_views));
    }
    if !bin.is_empty() {
        root.insert("buffers".to_owned(), json!([{ "byteLength": bin.len() }]));
    }

    let json_bytes = serde_json::to_vec(&Value::Object(root))
        .map_err(|e| ImportError::EncodeFailed(format!("序列化 GLB JSON 失败: {e}")))?;
    pack_glb_container(&json_bytes, &bin)
}

fn collect_buffer_view_indices_recursive(val: &Value, protected: &mut FxHashSet<usize>) {
    match val {
        Value::Object(map) => {
            if let Some(bv_u64) = map.get("bufferView").and_then(Value::as_u64)
                && let Ok(bv_idx) = usize::try_from(bv_u64)
            {
                protected.insert(bv_idx);
            }
            for child in map.values() {
                collect_buffer_view_indices_recursive(child, protected);
            }
        }
        Value::Array(items) => {
            for item in items {
                collect_buffer_view_indices_recursive(item, protected);
            }
        }
        _ => {}
    }
}

fn collect_external_buffer_views(doc_obj: &Map<String, Value>) -> FxHashSet<usize> {
    let mut protected = FxHashSet::default();
    for (key, val) in doc_obj {
        if key != "images" && key != "bufferViews" {
            collect_buffer_view_indices_recursive(val, &mut protected);
        }
    }
    protected
}

fn merge_disjoint_segments(mut intervals: Vec<(usize, usize)>) -> Vec<(usize, usize)> {
    if intervals.is_empty() {
        return intervals;
    }
    intervals.sort_unstable_by_key(|&(start, end)| (start, end));
    let mut merged: Vec<(usize, usize)> = Vec::with_capacity(intervals.len());
    for (start, end) in intervals {
        if let Some(last) = merged.last_mut()
            && start <= last.1
        {
            if end > last.1 {
                last.1 = end;
            }
        } else {
            merged.push((start, end));
        }
    }
    merged
}

fn pad_to_mod8(buf: &mut Vec<u8>, target_mod8: usize) {
    let rem = buf.len() % 8;
    let target = target_mod8 % 8;
    let pad = (target + 8 - rem) % 8;
    if pad > 0 {
        buf.extend_from_slice(&[0_u8; 7][..pad]);
    }
}

#[derive(Clone, Copy)]
struct RemappedView {
    idx: usize,
    old_offset: usize,
    byte_len: usize,
}

fn try_repack_animated_glb_inner(
    source_glb: &[u8],
    optimized_images: &[RawImage],
) -> Result<Option<Vec<u8>>, ImportError> {
    let glb = gltf::Glb::from_slice(source_glb)
        .map_err(|e| ImportError::EncodeFailed(format!("解析动画 GLB 失败: {e}")))?;
    let doc: Value = serde_json::from_slice(glb.json.as_ref())
        .map_err(|e| ImportError::EncodeFailed(format!("解析动画 GLB JSON 失败: {e}")))?;
    let src_bin = glb.bin.as_deref().unwrap_or(&[]);

    let Some(doc_obj) = doc.as_object() else {
        return Ok(None);
    };
    let Some(img_count) = doc_obj
        .get("images")
        .and_then(Value::as_array)
        .map(Vec::len)
    else {
        return Ok(None);
    };
    if img_count == 0 || img_count != optimized_images.len() {
        return Ok(None);
    }
    let Some(views_len) = doc_obj
        .get("bufferViews")
        .and_then(Value::as_array)
        .map(Vec::len)
    else {
        return Ok(None);
    };

    let mut orig_image_bvs: Vec<Option<usize>> = Vec::with_capacity(img_count);
    let mut excisable_image_bvs: FxHashSet<usize> = FxHashSet::default();
    {
        let views_arr = doc_obj
            .get("bufferViews")
            .and_then(Value::as_array)
            .ok_or_else(|| ImportError::EncodeFailed("缺少 bufferViews".to_owned()))?;
        let imgs_arr = doc_obj
            .get("images")
            .and_then(Value::as_array)
            .ok_or_else(|| ImportError::EncodeFailed("缺少 images".to_owned()))?;
        for img_val in imgs_arr {
            let Some(bv_u64) = img_val.get("bufferView").and_then(Value::as_u64) else {
                orig_image_bvs.push(None);
                continue;
            };
            let Ok(bv_idx) = usize::try_from(bv_u64) else {
                return Ok(None);
            };
            let Some(bv_val) = views_arr.get(bv_idx) else {
                return Ok(None);
            };
            if bv_val.get("buffer").and_then(Value::as_u64).unwrap_or(0) != 0 {
                orig_image_bvs.push(None);
                continue;
            }
            orig_image_bvs.push(Some(bv_idx));
            excisable_image_bvs.insert(bv_idx);
        }
    }

    for protected_idx in collect_external_buffer_views(doc_obj) {
        excisable_image_bvs.remove(&protected_idx);
    }

    let mut kept_views: Vec<RemappedView> = Vec::with_capacity(views_len);
    let mut kept_intervals: Vec<(usize, usize)> = Vec::new();
    {
        let views_arr = doc_obj
            .get("bufferViews")
            .and_then(Value::as_array)
            .ok_or_else(|| ImportError::EncodeFailed("缺少 bufferViews".to_owned()))?;
        for (idx, bv_val) in views_arr.iter().enumerate() {
            if excisable_image_bvs.contains(&idx)
                || bv_val.get("buffer").and_then(Value::as_u64).unwrap_or(0) != 0
            {
                continue;
            }
            let Some(offset_u64) = bv_val.get("byteOffset").map_or(Some(0), Value::as_u64) else {
                return Ok(None);
            };
            let Some(len_u64) = bv_val.get("byteLength").and_then(Value::as_u64) else {
                return Ok(None);
            };
            let (Ok(old_offset), Ok(byte_len)) =
                (usize::try_from(offset_u64), usize::try_from(len_u64))
            else {
                return Ok(None);
            };
            let Some(end) = old_offset.checked_add(byte_len) else {
                return Ok(None);
            };
            if end > src_bin.len() {
                return Ok(None);
            }
            kept_views.push(RemappedView {
                idx,
                old_offset,
                byte_len,
            });
            if byte_len > 0 {
                kept_intervals.push((old_offset, end));
            }
        }
    }

    let merged_segments = merge_disjoint_segments(kept_intervals);
    let kept_segment_bytes: usize = merged_segments
        .iter()
        .map(|&(start, end)| end.saturating_sub(start).saturating_add(7))
        .sum();
    let opt_img_bytes: usize = optimized_images
        .iter()
        .map(|img| img.bytes.len().saturating_add(3))
        .sum();
    let mut new_bin = Vec::with_capacity(kept_segment_bytes.saturating_add(opt_img_bytes));

    let mut copied_segments: Vec<(usize, usize, usize)> = Vec::with_capacity(merged_segments.len());
    for (seg_start, seg_end) in merged_segments {
        pad_to_mod8(&mut new_bin, seg_start);
        let new_seg_start = new_bin.len();
        new_bin.extend_from_slice(&src_bin[seg_start..seg_end]);
        copied_segments.push((seg_start, seg_end, new_seg_start));
    }

    let mut remapped_offsets: FxHashMap<usize, usize> =
        FxHashMap::with_capacity_and_hasher(kept_views.len(), FxBuildHasher);
    for kv in kept_views {
        if kv.byte_len == 0 {
            remapped_offsets.insert(kv.idx, 0);
            continue;
        }
        let end = kv.old_offset + kv.byte_len;
        let Some(&(seg_start, _, new_seg_start)) = copied_segments
            .iter()
            .find(|&&(s_start, s_end, _)| kv.old_offset >= s_start && end <= s_end)
        else {
            return Ok(None);
        };
        remapped_offsets.insert(kv.idx, new_seg_start + (kv.old_offset - seg_start));
    }

    let mut doc_mut = doc;
    let views_arr = doc_mut
        .get_mut("bufferViews")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| ImportError::EncodeFailed("缺少 bufferViews".to_owned()))?;
    for (bv_idx, new_offset) in remapped_offsets {
        if let Some(bv_obj) = views_arr.get_mut(bv_idx).and_then(Value::as_object_mut) {
            bv_obj.insert("byteOffset".to_owned(), json!(new_offset));
        }
    }

    let mut claimed_image_bvs: FxHashSet<usize> =
        FxHashSet::with_capacity_and_hasher(optimized_images.len(), FxBuildHasher);
    let mut image_view_indices: Vec<(usize, &str)> = Vec::with_capacity(optimized_images.len());
    for (opt_img, orig_bv_opt) in optimized_images.iter().zip(orig_image_bvs) {
        pad4(&mut new_bin, 0);
        let offset = new_bin.len();
        new_bin.extend_from_slice(&opt_img.bytes);
        let bv_val = json!({
            "buffer": 0,
            "byteOffset": offset,
            "byteLength": opt_img.bytes.len()
        });
        let bv_idx = if let Some(orig_bv) = orig_bv_opt
            && excisable_image_bvs.contains(&orig_bv)
            && claimed_image_bvs.insert(orig_bv)
        {
            views_arr[orig_bv] = bv_val;
            orig_bv
        } else {
            let new_idx = views_arr.len();
            views_arr.push(bv_val);
            new_idx
        };
        image_view_indices.push((bv_idx, opt_img.mime_type.as_str()));
    }

    if let Some(imgs) = doc_mut.get_mut("images").and_then(Value::as_array_mut) {
        for (img_val, (bv_idx, mime)) in imgs.iter_mut().zip(image_view_indices) {
            if let Some(obj) = img_val.as_object_mut() {
                obj.remove("uri");
                obj.insert("bufferView".to_owned(), json!(bv_idx));
                obj.insert("mimeType".to_owned(), json!(mime));
            }
        }
    }
    if let Some(buffers) = doc_mut.get_mut("buffers").and_then(Value::as_array_mut)
        && let Some(first_buf) = buffers.first_mut().and_then(Value::as_object_mut)
    {
        first_buf.remove("uri");
        first_buf.insert("byteLength".to_owned(), json!(new_bin.len()));
    }

    let json_bytes = serde_json::to_vec(&doc_mut)
        .map_err(|e| ImportError::EncodeFailed(format!("重新打包动画 GLB JSON 失败: {e}")))?;
    Ok(Some(pack_glb_container(&json_bytes, &new_bin)?))
}

/// Repacks an animated/skinned GLB while compacting replaced embedded image `bufferView` ranges
/// so animations, skins, morph targets, alignment, and custom extensions remain 100% intact.
///
/// Consumes `source_glb` by value so fallback paths return the original buffer without copying.
///
/// # Errors
/// Returns [`ImportError::EncodeFailed`] if the source GLB chunks cannot be repacked cleanly.
pub fn repack_animated_glb_images(
    source_glb: Vec<u8>,
    optimized_images: &[RawImage],
) -> Result<Vec<u8>, ImportError> {
    match try_repack_animated_glb_inner(&source_glb, optimized_images)? {
        Some(buf) if buf.len() < source_glb.len() => Ok(buf),
        _ => Ok(source_glb),
    }
}
