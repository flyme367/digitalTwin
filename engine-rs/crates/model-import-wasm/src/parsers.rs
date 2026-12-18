//! Pure-Rust multi-format 3D model parsers (`.glb`, `.gltf`, `.obj3`, `.obj`, `.stl`, `.ply`, `.splat`).

use std::{
    borrow::Cow,
    collections::HashMap,
    io::{BufReader, Cursor},
};

use gltf::{Document, Glb};

use crate::types::{
    ImportError, OutputFormat, RawImage, RawMaterial, RawMesh, RawNode, RawPrimitive, RawScene,
};

const MAX_STL_TRIANGLES: usize = 2_000_000;
const MAX_PLY_VERTICES: usize = 2_000_000;
const MAX_PLY_FACES: usize = 2_000_000;

/// Result of parsing a raw user upload before optimization.
#[derive(Debug, Clone)]
pub enum ParsedModel {
    /// Mesh/hierarchy scene to optimize and encode into `.glb`.
    Scene {
        /// Detected source format tag (`"glb"`, `"gltf"`, `"obj3"`, `"obj"`, `"stl"`, `"ply"`).
        source_format: String,
        /// Unified intermediate scene representation.
        scene: RawScene,
        /// Original GLB bytes retained when animations/skins require in-place preservation.
        original_glb: Option<Vec<u8>>,
    },
    /// Point-cloud / Gaussian splat asset passed through as compact binary with manifest.
    PointCloudPassthrough {
        /// Detected source format tag (`"ply"` or `"splat"`).
        source_format: String,
        /// Passthrough output format.
        output_format: OutputFormat,
        /// Raw validated binary bytes.
        bytes: Vec<u8>,
        /// World-space AABB minimum.
        bounds_min: [f32; 3],
        /// World-space AABB maximum.
        bounds_max: [f32; 3],
        /// Total splat/point count.
        point_count: u32,
    },
}

fn is_executable_magic(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0x4d, 0x5a])
        || bytes.starts_with(&[0x7f, 0x45, 0x4c, 0x46])
        || bytes.starts_with(&[0xfe, 0xed, 0xfa, 0xce])
        || bytes.starts_with(&[0xfe, 0xed, 0xfa, 0xcf])
        || bytes.starts_with(&[0xce, 0xfa, 0xed, 0xfe])
        || bytes.starts_with(&[0xcf, 0xfa, 0xed, 0xfe])
        || bytes.starts_with(&[0xca, 0xfe, 0xba, 0xbe])
        || bytes.starts_with(b"#!")
}

fn extract_extension(filename: &str) -> String {
    filename
        .rsplit_once('.')
        .map(|(_, ext)| ext.trim().to_ascii_lowercase())
        .unwrap_or_default()
}

fn normalize_sidecar_key(path: &str) -> String {
    path.trim()
        .replace('\\', "/")
        .trim_start_matches("./")
        .to_ascii_lowercase()
}

fn lookup_sidecar<'a>(sidecars: &'a HashMap<String, Vec<u8>>, uri: &str) -> Option<&'a [u8]> {
    let decoded = percent_decode_simple(uri);
    let norm = normalize_sidecar_key(&decoded);
    if let Some(found) = sidecars.get(&norm) {
        return Some(found.as_slice());
    }
    let basename = norm.rsplit('/').next().unwrap_or(&norm);
    sidecars
        .iter()
        .find(|(k, _)| k.rsplit('/').next().unwrap_or(k.as_str()) == basename)
        .map(|(_, v)| v.as_slice())
}

fn percent_decode_simple(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2]))
        {
            out.push((hi << 4) | lo);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_owned())
}

const fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn decode_data_uri(uri: &str) -> Option<(Option<String>, Vec<u8>)> {
    let rest = uri.strip_prefix("data:")?;
    let (meta, payload) = rest.split_once(',')?;
    let is_base64 = meta.ends_with(";base64");
    let mime = meta
        .strip_suffix(";base64")
        .unwrap_or(meta)
        .split(';')
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    if is_base64 {
        decode_base64(payload).map(|b| (mime, b))
    } else {
        Some((mime, percent_decode_simple(payload).into_bytes()))
    }
}

fn decode_base64(input: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity((input.len() / 4) * 3);
    let mut buf = 0_u32;
    let mut bits = 0_u8;
    for b in input.bytes() {
        if b.is_ascii_whitespace() || b == b'=' {
            continue;
        }
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        buf = (buf << 6) | u32::from(val);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Some(out)
}

fn guess_image_mime(uri: &str, bytes: &[u8]) -> String {
    if bytes.starts_with(&[0x89, 0x50, 0x4e, 0x47]) {
        return "image/png".to_owned();
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return "image/jpeg".to_owned();
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return "image/webp".to_owned();
    }
    match extract_extension(uri).as_str() {
        "jpg" | "jpeg" => "image/jpeg".to_owned(),
        "webp" => "image/webp".to_owned(),
        _ => "image/png".to_owned(),
    }
}

/// Parses an uploaded model file (plus optional sidecar files for `.gltf`/`.obj`) into [`ParsedModel`].
///
/// Consumes `bytes` by ownership so `.obj3` header normalization, animated `.glb` preservation,
/// and `.ply`/`.splat` passthrough avoid whole-file copies.
///
/// # Errors
/// Returns [`ImportError`] when the input is empty, unsupported, or structurally invalid.
pub fn parse_model_input(
    filename: &str,
    mut bytes: Vec<u8>,
    sidecars: &HashMap<String, Vec<u8>>,
) -> Result<ParsedModel, ImportError> {
    if bytes.is_empty() {
        return Err(ImportError::EmptyInput);
    }
    if is_executable_magic(&bytes) {
        return Err(ImportError::UnsupportedFormat(
            "安全策略拒绝可执行程序或脚本文件上传。".to_owned(),
        ));
    }
    if bytes.starts_with(b"Kaydara FBX Binary") {
        return Err(ImportError::UnsupportedFormat(
            "FBX 格式需先通过 Blender / Maya / 3ds Max 导出为 .glb 或 .gltf 后再导入。".to_owned(),
        ));
    }
    if bytes.starts_with(b"OSGB") {
        return Err(ImportError::UnsupportedFormat(
            "原始 .osgb 倾斜摄影格式暂不支持直接导入，请先使用 GISBox 转换为 3D Tiles (tileset.json)。".to_owned(),
        ));
    }

    let ext = extract_extension(filename);
    match ext.as_str() {
        "fbx" => Err(ImportError::UnsupportedFormat(
            "FBX 格式需先通过 Blender / Maya / 3ds Max 导出为 .glb 或 .gltf 后再导入。".to_owned(),
        )),
        "rvt" | "dta" | "udatasmith" => Err(ImportError::UnsupportedFormat(format!(
            ".{ext} 专有格式暂不支持在浏览器端直接解析，请先导出为 .glb 或 .gltf 后再导入。"
        ))),
        "osgb" => Err(ImportError::UnsupportedFormat(
            "原始 .osgb 倾斜摄影格式暂不支持直接导入，请先使用 GISBox 转换为 3D Tiles (tileset.json)。".to_owned(),
        )),
        "glbx" | "gltfx" => Err(ImportError::UnsupportedFormat(
            "加密模型格式 (.glbx/.gltfx) 暂不支持直接解析，请导出标准未加密 .glb 或 .gltf 后再导入。".to_owned(),
        )),
        "glb" => parse_glb_bytes("glb", bytes, sidecars),
        "obj3" => {
            if bytes.len() < 20 || !bytes.starts_with(b"obj3\x02\x00\x00\x00") {
                return Err(ImportError::ParseFailed(
                    "无效的 .obj3 文件：缺少 obj3 v2 文件头。".to_owned(),
                ));
            }
            bytes[0..4].copy_from_slice(b"glTF");
            parse_glb_bytes("obj3", bytes, sidecars)
        }
        "gltf" => parse_gltf_json(&bytes, sidecars),
        "obj" => parse_obj_bytes(filename, &bytes, sidecars),
        "stl" => parse_stl_bytes(filename, &bytes),
        "ply" => parse_ply_bytes(filename, bytes),
        "splat" => parse_splat_bytes(bytes),
        other => Err(ImportError::UnsupportedFormat(format!(
            "不支持的模型格式 .{other}，支持 .glb/.gltf/.obj/.obj3/.stl/.ply/.splat。"
        ))),
    }
}

fn is_encrypted_shanhaibi_glb(bytes: &[u8]) -> bool {
    bytes.len() >= 46 && &bytes[0..4] == b"glTF" && &bytes[20..46] == b"7368616e68616962692e636f6d"
}

struct BorrowedGltf<'a> {
    document: Document,
    bin: Option<Cow<'a, [u8]>>,
}

fn parse_gltf_document_borrowed<'a>(
    bytes: &'a [u8],
    format_label: &str,
) -> Result<BorrowedGltf<'a>, ImportError> {
    if bytes.starts_with(b"glTF") {
        let glb = Glb::from_slice(bytes)
            .map_err(|e| ImportError::ParseFailed(format!("无效的 {format_label} 文件：{e}")))?;
        let root = gltf::json::deserialize::from_slice(glb.json.as_ref())
            .map_err(|e| ImportError::ParseFailed(format!("无效的 {format_label} 文件：{e}")))?;
        let document = Document::from_json(root)
            .map_err(|e| ImportError::ParseFailed(format!("无效的 {format_label} 文件：{e}")))?;
        Ok(BorrowedGltf {
            document,
            bin: glb.bin,
        })
    } else {
        let root = gltf::json::deserialize::from_slice(bytes)
            .map_err(|e| ImportError::ParseFailed(format!("无效的 {format_label} 文件：{e}")))?;
        let document = Document::from_json(root)
            .map_err(|e| ImportError::ParseFailed(format!("无效的 {format_label} 文件：{e}")))?;
        Ok(BorrowedGltf {
            document,
            bin: None,
        })
    }
}

fn parse_glb_bytes(
    source_format: &str,
    bytes: Vec<u8>,
    sidecars: &HashMap<String, Vec<u8>>,
) -> Result<ParsedModel, ImportError> {
    if is_encrypted_shanhaibi_glb(&bytes) {
        return Err(ImportError::ParseFailed(
            "该 GLB 为官方加密保护资源（B8），不支持解包展开子网格，请使用标准未加密 .glb。"
                .to_owned(),
        ));
    }
    let scene = {
        let parsed = parse_gltf_document_borrowed(&bytes, "GLB")?;
        extract_gltf_scene(&parsed.document, parsed.bin.as_deref(), sidecars)?
    };
    // Retain owned binary GLB bytes at zero copy cost so animated/skinned assets and
    // `preserve_original_glb` imports can bypass lossy `write_glb` reconstruction.
    let original_glb = bytes.starts_with(b"glTF").then_some(bytes);
    Ok(ParsedModel::Scene {
        source_format: source_format.to_owned(),
        scene,
        original_glb,
    })
}

fn parse_gltf_json(
    bytes: &[u8],
    sidecars: &HashMap<String, Vec<u8>>,
) -> Result<ParsedModel, ImportError> {
    let parsed = parse_gltf_document_borrowed(bytes, "GLTF")?;
    let scene = extract_gltf_scene(&parsed.document, parsed.bin.as_deref(), sidecars)?;
    Ok(ParsedModel::Scene {
        source_format: "gltf".to_owned(),
        scene,
        original_glb: None,
    })
}

fn extract_gltf_scene(
    gltf_doc: &Document,
    glb_blob: Option<&[u8]>,
    sidecars: &HashMap<String, Vec<u8>>,
) -> Result<RawScene, ImportError> {
    let mut buffers: Vec<Cow<'_, [u8]>> = Vec::with_capacity(gltf_doc.buffers().len());
    for buffer in gltf_doc.buffers() {
        match buffer.source() {
            gltf::buffer::Source::Bin => {
                buffers.push(Cow::Borrowed(glb_blob.unwrap_or(&[])));
            }
            gltf::buffer::Source::Uri(uri) => {
                if let Some((_, data)) = decode_data_uri(uri) {
                    buffers.push(Cow::Owned(data));
                } else if let Some(found) = lookup_sidecar(sidecars, uri) {
                    buffers.push(Cow::Borrowed(found));
                } else {
                    return Err(ImportError::ParseFailed(format!(
                        "分离式 .gltf 缺少关联二进制文件「{uri}」，请在导入时一并选择 .bin 与贴图文件。"
                    )));
                }
            }
        }
    }

    let mut images: Vec<RawImage> = Vec::with_capacity(gltf_doc.images().len());
    for img in gltf_doc.images() {
        match img.source() {
            gltf::image::Source::View { view, mime_type } => {
                let start = view.offset();
                let end = start.saturating_add(view.length());
                let slice = buffers
                    .get(view.buffer().index())
                    .and_then(|b| b.get(start..end))
                    .unwrap_or(&[]);
                images.push(RawImage {
                    name: img.name().map(str::to_owned),
                    mime_type: mime_type.to_owned(),
                    bytes: slice.to_vec(),
                });
            }
            gltf::image::Source::Uri { uri, mime_type } => {
                let (detected_mime, data) = if let Some((m, d)) = decode_data_uri(uri) {
                    (m, d)
                } else if let Some(found) = lookup_sidecar(sidecars, uri) {
                    (None, found.to_vec())
                } else {
                    (None, Vec::new())
                };
                let resolved_mime = mime_type
                    .map(str::to_owned)
                    .or(detected_mime)
                    .unwrap_or_else(|| guess_image_mime(uri, &data));
                images.push(RawImage {
                    name: img.name().map(str::to_owned),
                    mime_type: resolved_mime,
                    bytes: data,
                });
            }
        }
    }

    let mut materials: Vec<RawMaterial> = Vec::with_capacity(gltf_doc.materials().len());
    for (idx, mat) in gltf_doc.materials().enumerate() {
        let pbr = mat.pbr_metallic_roughness();
        let alpha_mode = match mat.alpha_mode() {
            gltf::material::AlphaMode::Opaque => "OPAQUE",
            gltf::material::AlphaMode::Mask => "MASK",
            gltf::material::AlphaMode::Blend => "BLEND",
        };
        materials.push(RawMaterial {
            name: mat
                .name()
                .map(str::to_owned)
                .unwrap_or_else(|| format!("材质_{idx}")),
            base_color: pbr.base_color_factor(),
            metallic: pbr.metallic_factor(),
            roughness: pbr.roughness_factor(),
            emissive: mat.emissive_factor(),
            alpha_mode: alpha_mode.to_owned(),
            alpha_cutoff: mat.alpha_cutoff(),
            double_sided: mat.double_sided(),
            base_color_image: pbr
                .base_color_texture()
                .map(|t| t.texture().source().index()),
            metallic_roughness_image: pbr
                .metallic_roughness_texture()
                .map(|t| t.texture().source().index()),
            normal_image: mat.normal_texture().map(|t| t.texture().source().index()),
            occlusion_image: mat
                .occlusion_texture()
                .map(|t| t.texture().source().index()),
            emissive_image: mat.emissive_texture().map(|t| t.texture().source().index()),
        });
    }

    let mut meshes: Vec<RawMesh> = Vec::with_capacity(gltf_doc.meshes().len());
    for (m_idx, mesh) in gltf_doc.meshes().enumerate() {
        let mut primitives = Vec::with_capacity(mesh.primitives().len());
        for prim in mesh.primitives() {
            if prim.mode() != gltf::mesh::Mode::Triangles {
                continue;
            }
            let reader = prim.reader(|buf| buffers.get(buf.index()).map(Cow::as_ref));
            let positions: Vec<[f32; 3]> = match reader.read_positions() {
                Some(iter) => iter.collect(),
                None => continue,
            };
            if positions.is_empty() {
                continue;
            }
            let normals: Vec<[f32; 3]> = reader
                .read_normals()
                .map(|iter| iter.collect())
                .unwrap_or_default();
            let uvs: Vec<[f32; 2]> = reader
                .read_tex_coords(0)
                .map(|tc| tc.into_f32().collect())
                .unwrap_or_default();
            let colors: Vec<[f32; 4]> = reader
                .read_colors(0)
                .map(|c| c.into_rgba_f32().collect())
                .unwrap_or_default();
            let indices: Vec<u32> = match reader.read_indices() {
                Some(idx) => idx.into_u32().collect(),
                None => (0..positions.len() as u32).collect(),
            };
            primitives.push(RawPrimitive {
                positions,
                normals,
                uvs,
                colors,
                indices,
                material_index: prim.material().index(),
            });
        }
        meshes.push(RawMesh {
            name: mesh
                .name()
                .map(str::to_owned)
                .unwrap_or_else(|| format!("网格_{m_idx}")),
            primitives,
        });
    }

    let node_count = gltf_doc.nodes().len();
    let mut parent_map: Vec<Option<usize>> = vec![None; node_count];
    for node in gltf_doc.nodes() {
        let pid = node.index();
        for child in node.children() {
            if child.index() < node_count {
                parent_map[child.index()] = Some(pid);
            }
        }
    }

    let mut nodes: Vec<RawNode> = Vec::with_capacity(node_count);
    for node in gltf_doc.nodes() {
        let idx = node.index();
        let (translation, rotation, scale) = node.transform().decomposed();
        let mesh_index = node.mesh().map(|m| m.index());
        let name = node
            .name()
            .map(str::to_owned)
            .or_else(|| {
                mesh_index
                    .and_then(|mi| meshes.get(mi))
                    .map(|m| m.name.clone())
            })
            .unwrap_or_else(|| {
                if mesh_index.is_some() {
                    format!("网格_{idx}")
                } else {
                    format!("模型组_{idx}")
                }
            });
        nodes.push(RawNode {
            name,
            parent_index: parent_map[idx],
            translation,
            rotation,
            scale,
            mesh_index,
        });
    }

    let animation_clips: Vec<String> = gltf_doc
        .animations()
        .enumerate()
        .map(|(i, anim)| {
            anim.name()
                .map(str::to_owned)
                .unwrap_or_else(|| format!("动画_{i}"))
        })
        .collect();
    let has_skins_or_animations = gltf_doc.animations().len() > 0 || gltf_doc.skins().len() > 0;

    Ok(RawScene {
        nodes,
        meshes,
        materials,
        images,
        animation_clips,
        has_skins_or_animations,
    })
}

fn parse_obj_bytes(
    filename: &str,
    bytes: &[u8],
    sidecars: &HashMap<String, Vec<u8>>,
) -> Result<ParsedModel, ImportError> {
    if bytes.contains(&0) {
        return Err(ImportError::ParseFailed(
            "无效的 .obj 文件：包含非法二进制字节。".to_owned(),
        ));
    }
    let mut reader = BufReader::new(Cursor::new(bytes));
    let load_opts = tobj::LoadOptions {
        triangulate: true,
        single_index: true,
        ..tobj::LoadOptions::default()
    };
    let (models, mtls_res) = tobj::load_obj_buf(&mut reader, &load_opts, |mtl_path| {
        let key = mtl_path.to_string_lossy();
        if let Some(mtl_bytes) = lookup_sidecar(sidecars, &key) {
            let mut mtl_reader = BufReader::new(Cursor::new(mtl_bytes));
            tobj::load_mtl_buf(&mut mtl_reader)
        } else {
            Ok((Vec::new(), HashMap::new()))
        }
    })
    .map_err(|e| ImportError::ParseFailed(format!("解析 .obj 失败：{e}")))?;

    if models.is_empty() {
        return Err(ImportError::ParseFailed(
            "无效的 .obj 文件：未检测到有效网格数据。".to_owned(),
        ));
    }

    let mut scene = RawScene::default();
    let mut texture_cache: HashMap<String, usize> = HashMap::new();
    let mut register_texture = |uri: &str, images: &mut Vec<RawImage>| -> Option<usize> {
        let norm = normalize_sidecar_key(uri);
        if norm.is_empty() {
            return None;
        }
        if let Some(&existing) = texture_cache.get(&norm) {
            return Some(existing);
        }
        let img_bytes = lookup_sidecar(sidecars, uri)?;
        let mime = guess_image_mime(uri, img_bytes);
        let idx = images.len();
        images.push(RawImage {
            name: Some(uri.to_owned()),
            mime_type: mime,
            bytes: img_bytes.to_vec(),
        });
        texture_cache.insert(norm, idx);
        Some(idx)
    };

    if let Ok(mtls) = mtls_res {
        for mtl in mtls {
            let diffuse = mtl.diffuse.unwrap_or([0.85, 0.85, 0.85]);
            let dissolve = mtl.dissolve.unwrap_or(1.0).clamp(0.0, 1.0);
            let shininess = mtl.shininess.unwrap_or(32.0);
            let roughness = (1.0 - (shininess / 128.0).clamp(0.0, 1.0)).clamp(0.15, 0.95);
            let base_color_image = mtl
                .diffuse_texture
                .as_deref()
                .and_then(|u| register_texture(u, &mut scene.images));
            let normal_image = mtl
                .normal_texture
                .as_deref()
                .and_then(|u| register_texture(u, &mut scene.images));
            scene.materials.push(RawMaterial {
                name: mtl.name,
                base_color: [diffuse[0], diffuse[1], diffuse[2], dissolve],
                metallic: 0.05,
                roughness,
                emissive: [0.0, 0.0, 0.0],
                alpha_mode: if dissolve < 0.99 {
                    "BLEND".to_owned()
                } else {
                    "OPAQUE".to_owned()
                },
                alpha_cutoff: None,
                double_sided: false,
                base_color_image,
                metallic_roughness_image: None,
                normal_image,
                occlusion_image: None,
                emissive_image: None,
            });
        }
    }
    if scene.materials.is_empty() {
        scene.materials.push(RawMaterial::default());
    }

    let base_stem = filename
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(filename)
        .to_owned();
    for (idx, model) in models.into_iter().enumerate() {
        let m = model.mesh;
        let vcount = m.positions.len() / 3;
        if vcount == 0 || m.indices.is_empty() {
            continue;
        }
        let positions: Vec<[f32; 3]> = m.positions.as_chunks::<3>().0.to_vec();
        let normals: Vec<[f32; 3]> = if m.normals.len() == m.positions.len() {
            m.normals.as_chunks::<3>().0.to_vec()
        } else {
            Vec::new()
        };
        let uvs: Vec<[f32; 2]> = if m.texcoords.len() == vcount * 2 {
            m.texcoords
                .as_chunks::<2>()
                .0
                .iter()
                .map(|c| [c[0], 1.0 - c[1]])
                .collect()
        } else {
            Vec::new()
        };
        let material_index = m
            .material_id
            .filter(|&id| id < scene.materials.len())
            .or(Some(0));
        let mesh_name = if model.name.trim().is_empty() {
            format!("{base_stem}_{idx}")
        } else {
            model.name
        };
        let mesh_idx = scene.meshes.len();
        scene.meshes.push(RawMesh {
            name: mesh_name.clone(),
            primitives: vec![RawPrimitive {
                positions,
                normals,
                uvs,
                colors: Vec::new(),
                indices: m.indices,
                material_index,
            }],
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

    if scene.meshes.is_empty() {
        return Err(ImportError::ParseFailed(
            "无效的 .obj 文件：网格不包含有效三角面。".to_owned(),
        ));
    }

    Ok(ParsedModel::Scene {
        source_format: "obj".to_owned(),
        scene,
        original_glb: None,
    })
}

fn read_f32_le(bytes: &[u8], offset: usize) -> Option<f32> {
    let slice: [u8; 4] = bytes.get(offset..offset + 4)?.try_into().ok()?;
    Some(f32::from_le_bytes(slice))
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(offset..offset + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(slice))
}

fn parse_stl_bytes(filename: &str, bytes: &[u8]) -> Result<ParsedModel, ImportError> {
    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut normals: Vec<[f32; 3]> = Vec::new();

    // Check binary STL first by exact byte length (`84 + 50 * tri_count`).
    let is_binary = bytes.len() >= 84
        && read_u32_le(bytes, 80).is_some_and(|tris| {
            let t = tris as usize;
            t > 0
                && t <= MAX_STL_TRIANGLES
                && t.checked_mul(50).and_then(|b| b.checked_add(84)) == Some(bytes.len())
        });

    if is_binary {
        let tri_count = read_u32_le(bytes, 80).unwrap_or(0) as usize;
        positions.reserve(tri_count * 3);
        normals.reserve(tri_count * 3);
        for t in 0..tri_count {
            let base = 84 + t * 50;
            let n = [
                read_f32_le(bytes, base).unwrap_or(0.0),
                read_f32_le(bytes, base + 4).unwrap_or(1.0),
                read_f32_le(bytes, base + 8).unwrap_or(0.0),
            ];
            for v in 0..3 {
                let voff = base + 12 + v * 12;
                let p = [
                    read_f32_le(bytes, voff).unwrap_or(0.0),
                    read_f32_le(bytes, voff + 4).unwrap_or(0.0),
                    read_f32_le(bytes, voff + 8).unwrap_or(0.0),
                ];
                positions.push(p);
                normals.push(n);
            }
        }
    } else {
        let text = std::str::from_utf8(bytes).map_err(|_| {
            ImportError::ParseFailed("无效的 .stl 文件：ASCII 编码错误。".to_owned())
        })?;
        let mut current_normal = [0.0_f32, 1.0, 0.0];
        let mut facet_verts: Vec<[f32; 3]> = Vec::with_capacity(4);
        for line in text.lines() {
            let trimmed = line.trim();
            let lower = trimmed.to_ascii_lowercase();
            if lower.starts_with("facet normal") {
                let parts: Vec<&str> = trimmed.split_whitespace().collect();
                if parts.len() >= 5 {
                    current_normal = [
                        parts[2].parse().unwrap_or(0.0),
                        parts[3].parse().unwrap_or(1.0),
                        parts[4].parse().unwrap_or(0.0),
                    ];
                }
                facet_verts.clear();
            } else if lower.starts_with("vertex") {
                let parts: Vec<&str> = trimmed.split_whitespace().collect();
                if parts.len() >= 4
                    && let (Ok(x), Ok(y), Ok(z)) = (
                        parts[1].parse::<f32>(),
                        parts[2].parse::<f32>(),
                        parts[3].parse::<f32>(),
                    )
                {
                    facet_verts.push([x, y, z]);
                }
            } else if lower.starts_with("endfacet") && facet_verts.len() >= 3 {
                for i in 1..(facet_verts.len() - 1) {
                    positions.push(facet_verts[0]);
                    positions.push(facet_verts[i]);
                    positions.push(facet_verts[i + 1]);
                    normals.push(current_normal);
                    normals.push(current_normal);
                    normals.push(current_normal);
                }
                facet_verts.clear();
            }
        }
    }

    if positions.len() < 3 {
        return Err(ImportError::ParseFailed(
            "无效的 .stl 文件：未解析出有效三角面。".to_owned(),
        ));
    }

    let indices: Vec<u32> = (0..positions.len() as u32).collect();
    let name = filename
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(filename)
        .to_owned();
    let scene = RawScene {
        nodes: vec![RawNode {
            name: name.clone(),
            parent_index: None,
            translation: [0.0, 0.0, 0.0],
            rotation: [0.0, 0.0, 0.0, 1.0],
            scale: [1.0, 1.0, 1.0],
            mesh_index: Some(0),
        }],
        meshes: vec![RawMesh {
            name,
            primitives: vec![RawPrimitive {
                positions,
                normals,
                uvs: Vec::new(),
                colors: Vec::new(),
                indices,
                material_index: Some(0),
            }],
        }],
        materials: vec![RawMaterial::default()],
        images: Vec::new(),
        animation_clips: Vec::new(),
        has_skins_or_animations: false,
    };

    Ok(ParsedModel::Scene {
        source_format: "stl".to_owned(),
        scene,
        original_glb: None,
    })
}

fn find_ply_header_end(bytes: &[u8]) -> Option<usize> {
    let needle = b"end_header";
    let limit = bytes.len().min(32_768);
    for i in 0..limit.saturating_sub(needle.len()) {
        if &bytes[i..i + needle.len()] == needle {
            let after = i + needle.len();
            if bytes.get(after) == Some(&b'\r') && bytes.get(after + 1) == Some(&b'\n') {
                return Some(after + 2);
            }
            if bytes.get(after) == Some(&b'\n') {
                return Some(after + 1);
            }
        }
    }
    None
}

fn parse_ply_bytes(filename: &str, bytes: Vec<u8>) -> Result<ParsedModel, ImportError> {
    let Some(body_start) = find_ply_header_end(&bytes) else {
        return Err(ImportError::ParseFailed(
            "无效的 .ply 文件：缺少 ply / end_header 头。".to_owned(),
        ));
    };
    let header_text = std::str::from_utf8(&bytes[..body_start])
        .map_err(|_| ImportError::ParseFailed("无效的 .ply 文件：头部非 UTF-8。".to_owned()))?;
    if !header_text.trim_start().starts_with("ply") {
        return Err(ImportError::ParseFailed(
            "无效的 .ply 文件：缺少 ply 魔数头。".to_owned(),
        ));
    }

    let mut is_ascii = false;
    let mut vertex_count = 0_usize;
    let mut face_count = 0_usize;
    let mut in_vertex_elem = false;
    let mut vertex_props: Vec<String> = Vec::new();
    let mut has_gaussian_props = false;

    for line in header_text.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        match parts.as_slice() {
            ["format", fmt, ..] => {
                is_ascii = *fmt == "ascii";
            }
            ["element", "vertex", cnt] => {
                vertex_count = cnt.parse().unwrap_or(0);
                in_vertex_elem = true;
            }
            ["element", "face", cnt] => {
                face_count = cnt.parse().unwrap_or(0);
                in_vertex_elem = false;
            }
            ["element", ..] => {
                in_vertex_elem = false;
            }
            ["property", _, name] if in_vertex_elem => {
                if *name == "f_dc_0" || *name == "scale_0" || *name == "rot_0" {
                    has_gaussian_props = true;
                }
                vertex_props.push((*name).to_owned());
            }
            _ => {}
        }
    }

    if vertex_count == 0 || vertex_count > MAX_PLY_VERTICES || face_count > MAX_PLY_FACES {
        return Err(ImportError::ParseFailed(
            "无效的 .ply 文件：顶点或面数超出允许范围。".to_owned(),
        ));
    }

    // Point-cloud or 3DGS PLY (no faces or Gaussian Splat properties) passes through compactly.
    if face_count == 0 || has_gaussian_props || !is_ascii {
        let (bmin, bmax) = if is_ascii {
            estimate_ascii_ply_bounds(&bytes[body_start..], vertex_count, &vertex_props)
        } else {
            ([-1.0, 0.0, -1.0], [1.0, 2.0, 1.0])
        };
        return Ok(ParsedModel::PointCloudPassthrough {
            source_format: "ply".to_owned(),
            output_format: OutputFormat::Ply,
            bytes,
            bounds_min: bmin,
            bounds_max: bmax,
            point_count: vertex_count as u32,
        });
    }

    // ASCII triangle mesh PLY -> convert to optimized GLB.
    let body = std::str::from_utf8(&bytes[body_start..])
        .map_err(|_| ImportError::ParseFailed("无效的 ASCII .ply 内容。".to_owned()))?;
    let x_idx = vertex_props.iter().position(|p| p == "x").unwrap_or(0);
    let y_idx = vertex_props.iter().position(|p| p == "y").unwrap_or(1);
    let z_idx = vertex_props.iter().position(|p| p == "z").unwrap_or(2);
    let r_idx = vertex_props.iter().position(|p| p == "red" || p == "r");
    let g_idx = vertex_props.iter().position(|p| p == "green" || p == "g");
    let b_idx = vertex_props.iter().position(|p| p == "blue" || p == "b");

    let mut positions = Vec::with_capacity(vertex_count);
    let mut colors = if r_idx.is_some() && g_idx.is_some() && b_idx.is_some() {
        Vec::with_capacity(vertex_count)
    } else {
        Vec::new()
    };
    let mut indices = Vec::with_capacity(face_count * 3);

    let mut lines = body.lines().filter(|l| !l.trim().is_empty());
    for _ in 0..vertex_count {
        let Some(line) = lines.next() else {
            break;
        };
        let cols: Vec<&str> = line.split_whitespace().collect();
        let x = cols.get(x_idx).and_then(|s| s.parse().ok()).unwrap_or(0.0);
        let y = cols.get(y_idx).and_then(|s| s.parse().ok()).unwrap_or(0.0);
        let z = cols.get(z_idx).and_then(|s| s.parse().ok()).unwrap_or(0.0);
        positions.push([x, y, z]);
        if let (Some(ri), Some(gi), Some(bi)) = (r_idx, g_idx, b_idx) {
            let r = cols
                .get(ri)
                .and_then(|s| s.parse::<f32>().ok())
                .unwrap_or(255.0);
            let g = cols
                .get(gi)
                .and_then(|s| s.parse::<f32>().ok())
                .unwrap_or(255.0);
            let b = cols
                .get(bi)
                .and_then(|s| s.parse::<f32>().ok())
                .unwrap_or(255.0);
            let div = if r > 1.0 || g > 1.0 || b > 1.0 {
                255.0
            } else {
                1.0
            };
            colors.push([r / div, g / div, b / div, 1.0]);
        }
    }
    for _ in 0..face_count {
        let Some(line) = lines.next() else {
            break;
        };
        let cols: Vec<&str> = line.split_whitespace().collect();
        let n = cols
            .first()
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(0);
        if n >= 3 && cols.len() > n {
            let face: Vec<u32> = cols[1..=n]
                .iter()
                .filter_map(|s| s.parse::<u32>().ok())
                .collect();
            if face.len() >= 3 {
                for i in 1..(face.len() - 1) {
                    indices.push(face[0]);
                    indices.push(face[i]);
                    indices.push(face[i + 1]);
                }
            }
        }
    }

    if indices.len() < 3 {
        return Ok(ParsedModel::PointCloudPassthrough {
            source_format: "ply".to_owned(),
            output_format: OutputFormat::Ply,
            bytes,
            bounds_min: [-1.0, 0.0, -1.0],
            bounds_max: [1.0, 2.0, 1.0],
            point_count: positions.len() as u32,
        });
    }

    let name = filename
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(filename)
        .to_owned();
    let scene = RawScene {
        nodes: vec![RawNode {
            name: name.clone(),
            parent_index: None,
            translation: [0.0, 0.0, 0.0],
            rotation: [0.0, 0.0, 0.0, 1.0],
            scale: [1.0, 1.0, 1.0],
            mesh_index: Some(0),
        }],
        meshes: vec![RawMesh {
            name,
            primitives: vec![RawPrimitive {
                positions,
                normals: Vec::new(),
                uvs: Vec::new(),
                colors,
                indices,
                material_index: Some(0),
            }],
        }],
        materials: vec![RawMaterial::default()],
        images: Vec::new(),
        animation_clips: Vec::new(),
        has_skins_or_animations: false,
    };

    Ok(ParsedModel::Scene {
        source_format: "ply".to_owned(),
        scene,
        original_glb: None,
    })
}

fn estimate_ascii_ply_bounds(
    body: &[u8],
    vertex_count: usize,
    vertex_props: &[String],
) -> ([f32; 3], [f32; 3]) {
    let Ok(text) = std::str::from_utf8(body) else {
        return ([-1.0, 0.0, -1.0], [1.0, 2.0, 1.0]);
    };
    let x_idx = vertex_props.iter().position(|p| p == "x").unwrap_or(0);
    let y_idx = vertex_props.iter().position(|p| p == "y").unwrap_or(1);
    let z_idx = vertex_props.iter().position(|p| p == "z").unwrap_or(2);
    let mut bmin = [f32::INFINITY; 3];
    let mut bmax = [f32::NEG_INFINITY; 3];
    let mut any = false;
    for line in text
        .lines()
        .filter(|l| !l.trim().is_empty())
        .take(vertex_count)
    {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if let (Some(Ok(x)), Some(Ok(y)), Some(Ok(z))) = (
            cols.get(x_idx).map(|s| s.parse::<f32>()),
            cols.get(y_idx).map(|s| s.parse::<f32>()),
            cols.get(z_idx).map(|s| s.parse::<f32>()),
        ) && x.is_finite()
            && y.is_finite()
            && z.is_finite()
        {
            any = true;
            bmin[0] = bmin[0].min(x);
            bmin[1] = bmin[1].min(y);
            bmin[2] = bmin[2].min(z);
            bmax[0] = bmax[0].max(x);
            bmax[1] = bmax[1].max(y);
            bmax[2] = bmax[2].max(z);
        }
    }
    if any {
        (bmin, bmax)
    } else {
        ([-1.0, 0.0, -1.0], [1.0, 2.0, 1.0])
    }
}

fn parse_splat_bytes(bytes: Vec<u8>) -> Result<ParsedModel, ImportError> {
    if bytes.len() < 32 || !bytes.len().is_multiple_of(32) {
        return Err(ImportError::ParseFailed(
            "无效的 .splat 文件：字节长度须为 32 的整数倍。".to_owned(),
        ));
    }
    let count = bytes.len() / 32;
    let mut bmin = [f32::INFINITY; 3];
    let mut bmax = [f32::NEG_INFINITY; 3];
    for rec in bytes.as_chunks::<32>().0 {
        for i in 0..6 {
            let v = read_f32_le(rec, i * 4).unwrap_or(f32::NAN);
            if !v.is_finite() {
                return Err(ImportError::ParseFailed(
                    "无效的 .splat 文件：存在非有限坐标或缩放值。".to_owned(),
                ));
            }
            if i < 3 {
                bmin[i] = bmin[i].min(v);
                bmax[i] = bmax[i].max(v);
            }
        }
    }
    Ok(ParsedModel::PointCloudPassthrough {
        source_format: "splat".to_owned(),
        output_format: OutputFormat::Splat,
        bytes,
        bounds_min: bmin,
        bounds_max: bmax,
        point_count: count as u32,
    })
}
