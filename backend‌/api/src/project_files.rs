use axum::{
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use flatbuffers::FlatBufferBuilder;
use mime::Mime;

use crate::{
    error::ApiError,
    object_store::ObjectStore,
    project_catalog_generated::{
        AssetUploadMsg, AssetUploadMsgArgs, CatalogMessageKind, ProjectCatalogEnvelope,
        ProjectCatalogEnvelopeArgs, finish_project_catalog_envelope_buffer,
    },
    scene,
};

pub(crate) const MAX_FILE_BYTES: usize = 30 * 1024 * 1024;

pub(crate) async fn upload_asset(
    State(storage): State<ObjectStore>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    if bytes.is_empty() {
        return Err(ApiError::Invalid("素材文件为空"));
    }
    let filename = headers
        .get("x-asset-filename")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let declared_mime = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.split(';').next().unwrap_or("").trim())
        .filter(|s| !s.is_empty());

    let content_type = validate_and_classify_asset(filename, declared_mime, &bytes)?;
    let byte_len = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
    let id = storage
        .put_immutable("assets", "", bytes, content_type.as_ref())
        .await?;
    let url = format!("/api/project-assets/{id}/{content_type}");

    let mut fbb = FlatBufferBuilder::new();
    let url_off = fbb.create_string(&url);
    let key_off = fbb.create_string(&id);
    let sha_off = fbb.create_string(&id);
    let mime_off = fbb.create_string(content_type.as_ref());
    let msg = AssetUploadMsg::create(
        &mut fbb,
        &AssetUploadMsgArgs {
            url: Some(url_off),
            key: Some(key_off),
            sha256: Some(sha_off),
            byte_len,
            mime_type: Some(mime_off),
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::AssetUpload,
            asset_upload: Some(msg),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    Ok(scene::fb_response(fbb.finished_data().to_vec()))
}

pub(crate) async fn read_asset(
    State(storage): State<ObjectStore>,
    headers: HeaderMap,
    Path((id, kind, subtype)): Path<(String, String, String)>,
) -> Result<Response, ApiError> {
    let content_type = media_type(&format!("{kind}/{subtype}")).ok_or(ApiError::NotFound)?;
    let raw_bytes = storage
        .get_immutable("assets", "", &id)
        .await?
        .ok_or(ApiError::NotFound)?;

    let (bytes, content_type_header) =
        if raw_bytes.len() >= 20 && &raw_bytes[0..8] == b"obj3\x02\x00\x00\x00" {
            let mut normalized = raw_bytes.to_vec();
            normalized[0..4].copy_from_slice(b"glTF");
            (
                Bytes::from(normalized),
                HeaderValue::from_static("model/gltf-binary"),
            )
        } else {
            let header = HeaderValue::from_str(content_type.as_ref())
                .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"));
            (raw_bytes, header)
        };
    let total_len = bytes.len();

    if let Some(range_raw) = headers.get(header::RANGE).and_then(|v| v.to_str().ok())
        && let Some((start, end)) = parse_single_byte_range(range_raw, total_len)?
    {
        let slice = bytes.slice(start..=end);
        let content_range = HeaderValue::from_str(&format!("bytes {start}-{end}/{total_len}"))
            .unwrap_or_else(|_| HeaderValue::from_static("bytes */0"));
        let content_length = HeaderValue::from_str(&slice.len().to_string())
            .unwrap_or_else(|_| HeaderValue::from_static("0"));
        return Ok((
            StatusCode::PARTIAL_CONTENT,
            [
                (header::CONTENT_TYPE, content_type_header),
                (header::ACCEPT_RANGES, HeaderValue::from_static("bytes")),
                (header::CONTENT_RANGE, content_range),
                (header::CONTENT_LENGTH, content_length),
                (
                    header::X_CONTENT_TYPE_OPTIONS,
                    HeaderValue::from_static("nosniff"),
                ),
                (
                    header::CONTENT_SECURITY_POLICY,
                    HeaderValue::from_static("sandbox"),
                ),
                (
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("public, max-age=31536000, immutable"),
                ),
            ],
            slice,
        )
            .into_response());
    }

    let content_length = HeaderValue::from_str(&total_len.to_string())
        .unwrap_or_else(|_| HeaderValue::from_static("0"));
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, content_type_header),
            (header::ACCEPT_RANGES, HeaderValue::from_static("bytes")),
            (header::CONTENT_LENGTH, content_length),
            (
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            ),
            (
                header::CONTENT_SECURITY_POLICY,
                HeaderValue::from_static("sandbox"),
            ),
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=31536000, immutable"),
            ),
        ],
        bytes,
    )
        .into_response())
}

fn parse_single_byte_range(
    header_val: &str,
    total_len: usize,
) -> Result<Option<(usize, usize)>, ApiError> {
    let Some(spec) = header_val.trim().strip_prefix("bytes=") else {
        return Ok(None);
    };
    if total_len == 0 || spec.contains(',') {
        return Err(ApiError::RangeNotSatisfiable { total_len });
    }
    let Some((start_str, end_str)) = spec.split_once('-') else {
        return Err(ApiError::RangeNotSatisfiable { total_len });
    };
    let (start, end) = if start_str.is_empty() {
        let suffix: usize = end_str
            .trim()
            .parse()
            .map_err(|_| ApiError::RangeNotSatisfiable { total_len })?;
        if suffix == 0 {
            return Err(ApiError::RangeNotSatisfiable { total_len });
        }
        let s = total_len.saturating_sub(suffix);
        (s, total_len - 1)
    } else {
        let s: usize = start_str
            .trim()
            .parse()
            .map_err(|_| ApiError::RangeNotSatisfiable { total_len })?;
        if s >= total_len {
            return Err(ApiError::RangeNotSatisfiable { total_len });
        }
        let e = if end_str.trim().is_empty() {
            total_len - 1
        } else {
            let parsed_e: usize = end_str
                .trim()
                .parse()
                .map_err(|_| ApiError::RangeNotSatisfiable { total_len })?;
            parsed_e.min(total_len - 1)
        };
        if e < s {
            return Err(ApiError::RangeNotSatisfiable { total_len });
        }
        (s, e)
    };
    Ok(Some((start, end)))
}

pub(crate) fn validate_and_classify_asset(
    filename: Option<&str>,
    declared_mime: Option<&str>,
    bytes: &[u8],
) -> Result<Mime, ApiError> {
    if bytes.is_empty() {
        return Err(ApiError::Invalid("素材文件为空"));
    }
    if bytes.len() > MAX_FILE_BYTES {
        return Err(ApiError::Invalid(
            "上传文件超过 30 MB 限制；超大模型请放置于 /kits/assets/ 静态资源目录通过流式加载",
        ));
    }
    if let Some(name) = filename {
        let lower = name.to_ascii_lowercase();
        if name.chars().any(char::is_control)
            || name.contains('/')
            || name.contains('\\')
            || name.contains("..")
            || lower.contains("%2f")
            || lower.contains("%5c")
            || lower.contains("%00")
        {
            return Err(ApiError::Invalid("文件名包含非法路径或控制字符"));
        }
    }

    reject_dangerous_or_proprietary_magic(bytes)?;

    let ext = filename
        .and_then(|name| name.rsplit('.').next())
        .filter(|_| filename.is_some_and(|n| n.contains('.')))
        .map(str::to_ascii_lowercase);

    if let Some(ref ext_str) = ext {
        return validate_by_extension(ext_str, bytes);
    }

    if let Some(mime_str) = declared_mime {
        let lower_mime = mime_str.to_ascii_lowercase();
        if lower_mime != "application/octet-stream" {
            if let Some(parsed) = media_type(&lower_mime) {
                if validate_bytes_for_mime(&parsed, bytes) {
                    return Ok(parsed);
                }
                return Err(ApiError::Invalid(
                    "文件内容与声明的 Content-Type 不匹配或已损坏",
                ));
            }
            return Err(ApiError::Invalid("不支持的上传资源 Content-Type"));
        }
    }

    sniff_asset_bytes(bytes).ok_or(ApiError::Invalid(
        "无法识别或不受支持的文件格式，请上传有效的 .glb/.gltf/.obj/.obj3/.stl/.ply/.splat/.hdr/.ktx2/.dds/.geojson/.json 或图片/音视频资源",
    ))
}

fn reject_dangerous_or_proprietary_magic(bytes: &[u8]) -> Result<(), ApiError> {
    if bytes.starts_with(b"MZ")
        || bytes.starts_with(b"\x7FELF")
        || bytes.starts_with(&[0xFE, 0xED, 0xFA, 0xCE])
        || bytes.starts_with(&[0xFE, 0xED, 0xFA, 0xCF])
        || bytes.starts_with(&[0xCE, 0xFA, 0xED, 0xFE])
        || bytes.starts_with(&[0xCF, 0xFA, 0xED, 0xFE])
        || bytes.starts_with(&[0xCA, 0xFE, 0xBA, 0xBE])
        || bytes.starts_with(b"#!")
    {
        return Err(ApiError::Invalid(
            "安全策略拒绝可执行程序或脚本文件上传（支持 .glb/.gltf/.obj/.stl/.ply/.splat/.hdr/.ktx2/.dds/.geojson/.json 及常规媒体）",
        ));
    }
    if bytes.starts_with(b"Kaydara FBX Binary") {
        return Err(ApiError::Invalid(
            "FBX 格式暂不支持直接上传，请先使用 Blender / Maya / 3ds Max 导出为 .glb 或 .gltf 后再上传",
        ));
    }
    if bytes.starts_with(b"OSGB") {
        return Err(ApiError::Invalid(
            "原始 .osgb 倾斜摄影格式暂不支持直接上传，请先使用 GISBox 转换为 3D Tiles (tileset.json) 后再上传",
        ));
    }
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(512)]).to_ascii_lowercase();
    let trimmed_head = head.trim_start();
    if trimmed_head.starts_with("<!doctype html")
        || trimmed_head.starts_with("<html")
        || trimmed_head.starts_with("<script")
    {
        return Err(ApiError::Invalid("安全策略拒绝 HTML 或脚本内容上传"));
    }
    Ok(())
}

fn validate_by_extension(ext: &str, bytes: &[u8]) -> Result<Mime, ApiError> {
    match ext {
        "osgb" => Err(ApiError::Invalid(
            "原始 .osgb 倾斜摄影格式暂不支持直接上传，请先使用 GISBox 转换为 3D Tiles (tileset.json) 后再上传",
        )),
        "fbx" => Err(ApiError::Invalid(
            "FBX 格式暂不支持直接上传，请先使用 Blender / Maya / 3ds Max 导出为 .glb 或 .gltf 后再上传",
        )),
        "rvt" | "dta" => Err(ApiError::Invalid(
            "Revit (.rvt) / 造形家 (.dta) 专有格式暂不支持直接上传，请先导出为 .glb 或 .gltf 后再上传",
        )),
        "glbx" | "gltfx" => Err(ApiError::Invalid(
            "加密模型格式 (.glbx/.gltfx) 不受支持，请导出标准未加密 .glb 或 .gltf 后再上传",
        )),
        "glb" => {
            if is_valid_glb(bytes) {
                Ok("model/gltf-binary".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .glb 文件：魔数必须为 glTF v2 且长度合法",
                ))
            }
        }
        "obj3" => {
            if is_valid_obj3(bytes) {
                Ok("model/gltf-binary".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid("无效的 .obj3 文件：缺少 obj3 v2 文件头"))
            }
        }
        "gltf" => {
            if is_valid_gltf(bytes) {
                Ok("model/gltf+json".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .gltf 文件：必须包含合法 JSON 与 asset.version",
                ))
            }
        }
        "obj" => {
            if is_valid_obj(bytes) {
                Ok("model/obj".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .obj 文件：未检测到有效的 Wavefront OBJ 几何指令",
                ))
            }
        }
        "stl" => {
            if is_valid_stl(bytes) {
                Ok("model/stl".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .stl 文件：二进制三角面长度或 ASCII solid 头校验失败",
                ))
            }
        }
        "ply" => {
            if is_valid_ply(bytes) {
                Ok("model/ply".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .ply 文件：缺少 ply / format / end_header 头",
                ))
            }
        }
        "splat" => {
            if is_valid_splat(bytes) {
                Ok("model/splat".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .splat 高斯泼溅文件：大小须为 32 字节整数倍且含有限坐标",
                ))
            }
        }
        "hdr" => {
            if is_valid_hdr(bytes) {
                Ok("image/vnd.radiance".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .hdr 环境贴图：缺少 #?RADIANCE 或 #?RGBE 文件头",
                ))
            }
        }
        "ktx2" => {
            if is_valid_ktx2(bytes) {
                Ok("image/ktx2".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid("无效的 .ktx2 纹理：缺少 KTX 20 魔数头"))
            }
        }
        "dds" => {
            if is_valid_dds(bytes) {
                Ok(mime::APPLICATION_OCTET_STREAM)
            } else {
                Err(ApiError::Invalid("无效的 .dds 纹理：缺少 DDS 文件头"))
            }
        }
        "geojson" => {
            if is_valid_geojson(bytes) {
                Ok("application/geo+json".parse().expect("valid mime"))
            } else {
                Err(ApiError::Invalid(
                    "无效的 .geojson 文件：必须为包含有效 GeoJSON type 的 JSON 对象",
                ))
            }
        }
        "json" => {
            if is_valid_json_object(bytes) {
                Ok(mime::APPLICATION_JSON)
            } else {
                Err(ApiError::Invalid(
                    "无效的 .json / tileset.json 文件：必须为合法 UTF-8 JSON 对象",
                ))
            }
        }
        "3dl" | "cube" => {
            if is_valid_lut_text(bytes) {
                Ok(mime::TEXT_PLAIN)
            } else {
                Err(ApiError::Invalid("无效的 .3dl/.cube 色彩查找表文件"))
            }
        }
        "png" if is_valid_png(bytes) => Ok(mime::IMAGE_PNG),
        "jpg" | "jpeg" if is_valid_jpeg(bytes) => Ok(mime::IMAGE_JPEG),
        "webp" if is_valid_webp(bytes) => Ok("image/webp".parse().expect("valid mime")),
        "gif" if is_valid_gif(bytes) => Ok(mime::IMAGE_GIF),
        "bmp" if is_valid_bmp(bytes) => Ok(mime::IMAGE_BMP),
        "avif" if is_valid_avif(bytes) => Ok("image/avif".parse().expect("valid mime")),
        "svg" if is_valid_svg(bytes) => Ok(mime::IMAGE_SVG),
        "mp4" if is_valid_mp4(bytes) => Ok("video/mp4".parse().expect("valid mime")),
        "webm" if is_valid_webm(bytes) => Ok("video/webm".parse().expect("valid mime")),
        "mov" if is_valid_mp4(bytes) => Ok("video/quicktime".parse().expect("valid mime")),
        "mp3" if is_valid_mp3(bytes) => Ok("audio/mpeg".parse().expect("valid mime")),
        "wav" if is_valid_wav(bytes) => Ok("audio/wav".parse().expect("valid mime")),
        "ogg" if is_valid_ogg(bytes) => Ok("audio/ogg".parse().expect("valid mime")),
        "flac" if is_valid_flac(bytes) => Ok("audio/flac".parse().expect("valid mime")),
        "pdf" if bytes.starts_with(b"%PDF-") => Ok(mime::APPLICATION_PDF),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "avif" | "svg" | "mp4" | "webm"
        | "mov" | "mp3" | "wav" | "ogg" | "flac" | "pdf" => {
            Err(ApiError::Invalid("文件内容与扩展名不匹配或已损坏"))
        }
        _ => Err(ApiError::Invalid(
            "不支持的文件扩展名，请上传 .glb/.gltf/.obj/.obj3/.stl/.ply/.splat/.hdr/.ktx2/.dds/.geojson/.json/.3dl/.cube 或图片/音视频资源",
        )),
    }
}

fn validate_bytes_for_mime(mime: &Mime, bytes: &[u8]) -> bool {
    match mime.as_ref() {
        "model/gltf-binary" => is_valid_glb(bytes) || is_valid_obj3(bytes),
        "model/gltf+json" => is_valid_gltf(bytes),
        "model/obj" => is_valid_obj(bytes),
        "model/stl" => is_valid_stl(bytes),
        "model/ply" => is_valid_ply(bytes),
        "model/splat" => is_valid_splat(bytes),
        "image/ktx2" => is_valid_ktx2(bytes),
        "image/vnd.radiance" => is_valid_hdr(bytes),
        "image/png" => is_valid_png(bytes),
        "image/jpeg" => is_valid_jpeg(bytes),
        "image/webp" => is_valid_webp(bytes),
        "image/gif" => is_valid_gif(bytes),
        "image/bmp" => is_valid_bmp(bytes),
        "image/avif" => is_valid_avif(bytes),
        "image/svg+xml" => is_valid_svg(bytes),
        "video/mp4" | "video/quicktime" => is_valid_mp4(bytes),
        "video/webm" => is_valid_webm(bytes),
        "audio/mpeg" => is_valid_mp3(bytes),
        "audio/wav" => is_valid_wav(bytes),
        "audio/ogg" | "video/ogg" => is_valid_ogg(bytes),
        "audio/flac" => is_valid_flac(bytes),
        "application/pdf" => bytes.starts_with(b"%PDF-"),
        "application/geo+json" => is_valid_geojson(bytes),
        "application/json" => is_valid_json_object(bytes),
        "text/plain" => !bytes.contains(&0) && std::str::from_utf8(bytes).is_ok(),
        _ => sniff_asset_bytes(bytes).is_some(),
    }
}

fn sniff_asset_bytes(bytes: &[u8]) -> Option<Mime> {
    if is_valid_glb(bytes) {
        return "model/gltf-binary".parse().ok();
    }
    if is_valid_ply(bytes) {
        return "model/ply".parse().ok();
    }
    if is_valid_obj3(bytes) || is_valid_dds(bytes) {
        return Some(mime::APPLICATION_OCTET_STREAM);
    }
    if is_valid_ktx2(bytes) {
        return "image/ktx2".parse().ok();
    }
    if is_valid_hdr(bytes) {
        return "image/vnd.radiance".parse().ok();
    }
    if is_valid_png(bytes) {
        return Some(mime::IMAGE_PNG);
    }
    if is_valid_jpeg(bytes) {
        return Some(mime::IMAGE_JPEG);
    }
    if is_valid_webp(bytes) {
        return "image/webp".parse().ok();
    }
    if is_valid_gif(bytes) {
        return Some(mime::IMAGE_GIF);
    }
    if is_valid_bmp(bytes) {
        return Some(mime::IMAGE_BMP);
    }
    if is_valid_avif(bytes) {
        return "image/avif".parse().ok();
    }
    if is_valid_mp4(bytes) {
        return "video/mp4".parse().ok();
    }
    if is_valid_webm(bytes) {
        return "video/webm".parse().ok();
    }
    if bytes.starts_with(b"%PDF-") {
        return Some(mime::APPLICATION_PDF);
    }
    if is_valid_gltf(bytes) {
        return "model/gltf+json".parse().ok();
    }
    if is_valid_geojson(bytes) {
        return "application/geo+json".parse().ok();
    }
    if is_valid_json_object(bytes) {
        return Some(mime::APPLICATION_JSON);
    }
    if is_valid_stl(bytes) {
        return "model/stl".parse().ok();
    }
    if is_valid_obj(bytes) {
        return "model/obj".parse().ok();
    }
    if is_valid_splat(bytes) {
        return "model/splat".parse().ok();
    }
    None
}

fn is_valid_glb(bytes: &[u8]) -> bool {
    if bytes.len() < 20 || &bytes[0..4] != b"glTF" {
        return false;
    }
    let version = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    let declared_len = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize;
    if version != 2 || declared_len < 20 || declared_len > bytes.len() {
        return false;
    }
    let mut offset = 12_usize;
    let mut chunk_index = 0_usize;
    while offset < declared_len {
        let Some(header_end) = offset.checked_add(8) else {
            return false;
        };
        if header_end > declared_len {
            return false;
        }
        let chunk_len = u32::from_le_bytes([
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ]) as usize;
        let chunk_type = u32::from_le_bytes([
            bytes[offset + 4],
            bytes[offset + 5],
            bytes[offset + 6],
            bytes[offset + 7],
        ]);
        if chunk_index == 0 && chunk_type != 0x4E4F_534A {
            return false;
        }
        let Some(next_offset) = header_end.checked_add(chunk_len) else {
            return false;
        };
        if next_offset > declared_len {
            return false;
        }
        offset = next_offset;
        chunk_index += 1;
    }
    chunk_index > 0 && offset == declared_len
}

fn is_valid_obj3(bytes: &[u8]) -> bool {
    bytes.len() >= 20 && &bytes[0..8] == b"obj3\x02\x00\x00\x00"
}

fn is_valid_gltf(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    let trimmed = text.trim_start_matches('\u{feff}').trim();
    let Ok(serde_json::Value::Object(root)) = serde_json::from_str::<serde_json::Value>(trimmed)
    else {
        return false;
    };
    let Some(serde_json::Value::Object(asset)) = root.get("asset") else {
        return false;
    };
    asset
        .get("version")
        .and_then(serde_json::Value::as_str)
        .is_some_and(|v| !v.trim().is_empty())
}

fn is_valid_obj(bytes: &[u8]) -> bool {
    if bytes.contains(&0) {
        return false;
    }
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    text.lines().any(|line| {
        let t = line.trim_start();
        t.starts_with("v ")
            || t.starts_with("vn ")
            || t.starts_with("vt ")
            || t.starts_with("f ")
            || t.starts_with("o ")
            || t.starts_with("g ")
            || t.starts_with("mtllib ")
            || t.starts_with("usemtl ")
    })
}

fn is_valid_stl(bytes: &[u8]) -> bool {
    if bytes.len() >= 5
        && bytes[..5].eq_ignore_ascii_case(b"solid")
        && let Ok(text) = std::str::from_utf8(bytes)
    {
        let lower = text.to_ascii_lowercase();
        if lower.contains("facet") && lower.contains("endsolid") {
            return true;
        }
    }
    if bytes.len() >= 84 {
        let tris = u32::from_le_bytes([bytes[80], bytes[81], bytes[82], bytes[83]]) as usize;
        if let Some(expected) = tris.checked_mul(50).and_then(|v| v.checked_add(84)) {
            return expected == bytes.len();
        }
    }
    false
}

fn is_valid_ply(bytes: &[u8]) -> bool {
    if !(bytes.starts_with(b"ply\n") || bytes.starts_with(b"ply\r\n")) {
        return false;
    }
    let header_len = bytes.len().min(4096);
    let header = String::from_utf8_lossy(&bytes[..header_len]);
    header.contains("format ") && header.contains("end_header")
}

fn is_valid_splat(bytes: &[u8]) -> bool {
    if bytes.len() < 32 {
        return false;
    }
    let (records, remainder) = bytes.as_chunks::<32>();
    if !remainder.is_empty() {
        return false;
    }
    for record in records {
        for i in 0..6 {
            let off = i * 4;
            let val = f32::from_le_bytes([
                record[off],
                record[off + 1],
                record[off + 2],
                record[off + 3],
            ]);
            if !val.is_finite() {
                return false;
            }
        }
    }
    true
}

fn is_valid_hdr(bytes: &[u8]) -> bool {
    bytes.starts_with(b"#?RADIANCE") || bytes.starts_with(b"#?RGBE")
}

fn is_valid_ktx2(bytes: &[u8]) -> bool {
    bytes.len() >= 80 && bytes.starts_with(b"\xABKTX 20\xBB\r\n\x1A\n")
}

fn is_valid_dds(bytes: &[u8]) -> bool {
    bytes.len() >= 128
        && &bytes[0..4] == b"DDS "
        && u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) == 124
}

fn is_valid_json_object(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    let trimmed = text.trim_start_matches('\u{feff}').trim();
    matches!(
        serde_json::from_str::<serde_json::Value>(trimmed),
        Ok(serde_json::Value::Object(_))
    )
}

fn is_valid_geojson(bytes: &[u8]) -> bool {
    const GEOJSON_TYPES: [&str; 9] = [
        "FeatureCollection",
        "Feature",
        "Point",
        "MultiPoint",
        "LineString",
        "MultiLineString",
        "Polygon",
        "MultiPolygon",
        "GeometryCollection",
    ];
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    let trimmed = text.trim_start_matches('\u{feff}').trim();
    let Ok(serde_json::Value::Object(root)) = serde_json::from_str::<serde_json::Value>(trimmed)
    else {
        return false;
    };
    root.get("type")
        .and_then(serde_json::Value::as_str)
        .is_some_and(|t| GEOJSON_TYPES.contains(&t))
}

fn is_valid_lut_text(bytes: &[u8]) -> bool {
    if bytes.contains(&0) {
        return false;
    }
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    text.lines().any(|line| {
        let t = line.trim();
        t.starts_with("LUT_3D_SIZE")
            || t.starts_with("LUT_1D_SIZE")
            || t.starts_with("3DMESH")
            || (t.split_whitespace().count() == 3
                && t.split_whitespace()
                    .all(|p| p.parse::<f64>().is_ok_and(f64::is_finite)))
    })
}

fn is_valid_png(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x89PNG\r\n\x1a\n")
}

fn is_valid_jpeg(bytes: &[u8]) -> bool {
    bytes.len() >= 3 && bytes[0..3] == [0xFF, 0xD8, 0xFF]
}

fn is_valid_webp(bytes: &[u8]) -> bool {
    bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP"
}

fn is_valid_gif(bytes: &[u8]) -> bool {
    bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")
}

fn is_valid_bmp(bytes: &[u8]) -> bool {
    bytes.starts_with(b"BM")
}

fn is_valid_avif(bytes: &[u8]) -> bool {
    bytes.len() >= 12
        && &bytes[4..8] == b"ftyp"
        && (&bytes[8..12] == b"avif" || &bytes[8..12] == b"avis")
}

fn is_valid_svg(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    let lower = text.to_ascii_lowercase();
    lower.contains("<svg") && !lower.contains("<script")
}

fn is_valid_mp4(bytes: &[u8]) -> bool {
    bytes.len() >= 12
        && (&bytes[4..8] == b"ftyp" || &bytes[4..8] == b"moov" || &bytes[4..8] == b"wide")
}

fn is_valid_webm(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3])
}

fn is_valid_mp3(bytes: &[u8]) -> bool {
    bytes.starts_with(b"ID3") || (bytes.len() >= 2 && bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0)
}

fn is_valid_wav(bytes: &[u8]) -> bool {
    bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE"
}

fn is_valid_ogg(bytes: &[u8]) -> bool {
    bytes.starts_with(b"OggS")
}

fn is_valid_flac(bytes: &[u8]) -> bool {
    bytes.starts_with(b"fLaC")
}

fn media_type(value: &str) -> Option<Mime> {
    let (kind, subtype) = value.split_once('/')?;
    if !(matches!(kind, "image" | "video" | "audio")
        || matches!(
            value,
            "model/gltf-binary"
                | "model/gltf+json"
                | "model/obj"
                | "model/stl"
                | "model/ply"
                | "model/splat"
                | "application/pdf"
                | "application/octet-stream"
                | "application/geo+json"
                | "application/json"
                | "text/plain"
        ))
        || subtype.is_empty()
        || subtype.len() > 64
        || !subtype
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"+.-_".contains(&byte))
    {
        return None;
    }
    value.parse().ok()
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use axum::{
        body::{Body, to_bytes},
        http::{Request, StatusCode, header},
    };
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tower::ServiceExt;

    use super::{MAX_FILE_BYTES, media_type, parse_single_byte_range, validate_and_classify_asset};
    use crate::{
        error::ApiError,
        object_store::ObjectStore,
        project_catalog_generated::{
            CatalogMessageKind, root_as_project_catalog_envelope_with_opts,
        },
        project_files,
        scene::dtpc_verifier_options,
    };

    fn minimal_glb() -> Vec<u8> {
        let json_chunk = br#"{"asset":{"version":"2.0"}} "#; // 28 bytes (4-byte aligned)
        let total_len = 12 + 8 + json_chunk.len();
        let mut out = Vec::with_capacity(total_len);
        out.extend_from_slice(b"glTF");
        out.extend_from_slice(&2_u32.to_le_bytes());
        out.extend_from_slice(&(total_len as u32).to_le_bytes());
        out.extend_from_slice(&(json_chunk.len() as u32).to_le_bytes());
        out.extend_from_slice(&0x4E4F_534A_u32.to_le_bytes());
        out.extend_from_slice(json_chunk);
        out
    }

    fn minimal_dds() -> Vec<u8> {
        let mut out = vec![0_u8; 128];
        out[0..4].copy_from_slice(b"DDS ");
        out[4..8].copy_from_slice(&124_u32.to_le_bytes());
        out
    }

    fn minimal_ktx2() -> Vec<u8> {
        let mut out = vec![0_u8; 80];
        out[0..12].copy_from_slice(b"\xABKTX 20\xBB\r\n\x1A\n");
        out
    }

    #[test]
    fn validates_supported_3d_and_media_formats() {
        assert_eq!(
            validate_and_classify_asset(Some("model.glb"), None, &minimal_glb())
                .expect("glb")
                .as_ref(),
            "model/gltf-binary"
        );
        // obj3 v2 normalized to glTF v2 (.glb) passes as model/gltf-binary
        let mut normalized_obj3 = minimal_glb();
        assert_eq!(&normalized_obj3[0..4], b"glTF");
        assert_eq!(
            validate_and_classify_asset(
                Some("building.glb"),
                Some("model/gltf-binary"),
                &normalized_obj3,
            )
            .expect("normalized obj3 as glb")
            .as_ref(),
            "model/gltf-binary"
        );
        normalized_obj3[0..4].copy_from_slice(b"obj3");
        assert!(validate_and_classify_asset(Some("building.obj3"), None, &normalized_obj3).is_ok());

        assert_eq!(
            validate_and_classify_asset(
                Some("scene.gltf"),
                None,
                br#"{"asset":{"version":"2.0"}}"#
            )
            .expect("gltf")
            .as_ref(),
            "model/gltf+json"
        );
        assert_eq!(
            validate_and_classify_asset(Some("mesh.obj"), None, b"v 0 0 0\nf 1 1 1\n")
                .expect("obj")
                .as_ref(),
            "model/obj"
        );
        let mut bin_stl = vec![0_u8; 84 + 50];
        bin_stl[80..84].copy_from_slice(&1_u32.to_le_bytes());
        assert_eq!(
            validate_and_classify_asset(Some("part.stl"), None, &bin_stl)
                .expect("stl")
                .as_ref(),
            "model/stl"
        );
        assert_eq!(
            validate_and_classify_asset(
                Some("cloud.ply"),
                None,
                b"ply\nformat ascii 1.0\nend_header\n"
            )
            .expect("ply")
            .as_ref(),
            "model/ply"
        );
        assert_eq!(
            validate_and_classify_asset(
                None,
                Some("model/ply"),
                b"ply\nformat ascii 1.0\nend_header\n"
            )
            .expect("filename-less ply")
            .as_ref(),
            "model/ply"
        );
        assert_eq!(
            validate_and_classify_asset(Some("gs.splat"), None, &[0_u8; 64])
                .expect("splat")
                .as_ref(),
            "model/splat"
        );
        assert_eq!(
            validate_and_classify_asset(None, Some("model/splat"), &[0_u8; 64])
                .expect("splat by mime")
                .as_ref(),
            "model/splat"
        );
        assert_eq!(
            validate_and_classify_asset(
                Some("sky.hdr"),
                None,
                b"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n"
            )
            .expect("hdr")
            .as_ref(),
            "image/vnd.radiance"
        );
        assert_eq!(
            validate_and_classify_asset(Some("env.ktx2"), None, &minimal_ktx2())
                .expect("ktx2")
                .as_ref(),
            "image/ktx2"
        );
        assert!(validate_and_classify_asset(Some("tex.dds"), None, &minimal_dds()).is_ok());
        assert_eq!(
            validate_and_classify_asset(
                Some("map.geojson"),
                None,
                br#"{"type":"FeatureCollection"}"#
            )
            .expect("geojson")
            .as_ref(),
            "application/geo+json"
        );
        assert!(
            validate_and_classify_asset(Some("grade.cube"), None, b"LUT_3D_SIZE 2\n0 0 0\n")
                .is_ok()
        );
        assert_eq!(
            validate_and_classify_asset(
                Some("asset.obj3"),
                None,
                b"obj3\x02\x00\x00\x00{\"asset\":{}}"
            )
            .expect("obj3")
            .as_ref(),
            "model/gltf-binary"
        );
        assert!(
            validate_and_classify_asset(None, Some("model/gltf-binary"), &minimal_glb()).is_ok()
        );
        let mut raw_obj3 = minimal_glb();
        raw_obj3[0..4].copy_from_slice(b"obj3");
        assert_eq!(
            validate_and_classify_asset(None, Some("model/gltf-binary"), &raw_obj3)
                .expect("filename-less obj3 with model/gltf-binary")
                .as_ref(),
            "model/gltf-binary"
        );
        assert!(super::validate_bytes_for_mime(
            &"model/gltf-binary".parse().expect("valid mime"),
            &raw_obj3
        ));
    }

    #[test]
    fn rejects_malformed_3d_chunks_headers_and_json_payloads() {
        // GLB with truncated/overflowing chunk0 length
        let mut bad_glb_chunk = minimal_glb();
        bad_glb_chunk[12..16].copy_from_slice(&999_999_u32.to_le_bytes());
        assert!(validate_and_classify_asset(Some("bad_chunk.glb"), None, &bad_glb_chunk).is_err());

        // GLB with chunk0 type != JSON
        let mut bad_glb_type = minimal_glb();
        bad_glb_type[16..20].copy_from_slice(b"BIN\x00");
        assert!(validate_and_classify_asset(Some("bad_type.glb"), None, &bad_glb_type).is_err());

        // KTX2 truncated below 80-byte header
        assert!(
            validate_and_classify_asset(Some("short.ktx2"), None, b"\xABKTX 20\xBB\r\n\x1A\nrest")
                .is_err()
        );

        // Splat with finite record 0 and Infinity/NaN in record 1
        let mut bad_splat = vec![0_u8; 64];
        bad_splat[32..36].copy_from_slice(&f32::INFINITY.to_le_bytes());
        assert!(validate_and_classify_asset(Some("bad.splat"), None, &bad_splat).is_err());

        // GLTF invalid JSON or missing asset.version
        assert!(
            validate_and_classify_asset(
                Some("bad.gltf"),
                None,
                br#"{invalid json, "asset": 1, "version": "2.0"}"#,
            )
            .is_err()
        );
        assert!(
            validate_and_classify_asset(Some("no_ver.gltf"), None, br#"{"asset":{}}"#).is_err()
        );

        // GeoJSON / JSON invalid syntax or array root
        assert!(
            validate_and_classify_asset(Some("bad.geojson"), None, br#"{not: valid json}"#)
                .is_err()
        );
        assert!(validate_and_classify_asset(Some("arr.geojson"), None, br#"[1, 2, 3]"#).is_err());
        assert!(
            validate_and_classify_asset(Some("no_type.geojson"), None, br#"{"foo":"bar"}"#)
                .is_err()
        );
        assert!(validate_and_classify_asset(Some("arr.json"), None, br#"[1, 2, 3]"#).is_err());

        // DDS with invalid dwSize != 124
        let mut bad_dds = minimal_dds();
        bad_dds[4..8].copy_from_slice(&0_u32.to_le_bytes());
        assert!(validate_and_classify_asset(Some("bad.dds"), None, &bad_dds).is_err());

        // LUT garbage text
        assert!(
            validate_and_classify_asset(Some("bad.cube"), None, b"hello world not a lut").is_err()
        );
    }

    #[test]
    fn rejects_dangerous_proprietary_and_oversized_files_with_hints() {
        let exe_err = validate_and_classify_asset(Some("bad.exe"), None, b"MZ\x90\x00")
            .expect_err("exe rejected");
        assert!(exe_err.to_string().contains("可执行"));

        let osgb_err =
            validate_and_classify_asset(Some("tile.osgb"), None, b"OSGB\x01\x00\x00\x00")
                .expect_err("osgb rejected");
        assert!(osgb_err.to_string().contains("GISBox"));

        let fbx_err =
            validate_and_classify_asset(Some("model.fbx"), None, b"Kaydara FBX Binary  \x00")
                .expect_err("fbx rejected");
        assert!(fbx_err.to_string().contains(".glb"));

        assert!(validate_and_classify_asset(Some("bad.glb"), None, b"not-glb").is_err());
        assert!(validate_and_classify_asset(Some("revit.rvt"), None, b"rvt").is_err());
        assert!(validate_and_classify_asset(Some("enc.glbx"), None, b"glbx").is_err());

        let too_big = vec![0_u8; MAX_FILE_BYTES + 1];
        let size_err = validate_and_classify_asset(Some("huge.splat"), None, &too_big)
            .expect_err("over 30 MiB rejected");
        assert!(size_err.to_string().contains("30 MB"));
    }

    #[test]
    fn media_type_and_byte_range_parsing_work() {
        assert!(media_type("model/gltf-binary").is_some());
        assert!(media_type("model/gltf+json").is_some());
        assert!(media_type("image/ktx2").is_some());
        assert!(media_type("application/geo+json").is_some());

        assert_eq!(
            parse_single_byte_range("bytes=0-3", 10).expect("range"),
            Some((0, 3))
        );
        assert_eq!(
            parse_single_byte_range("bytes=5-", 10).expect("open range"),
            Some((5, 9))
        );
        assert_eq!(
            parse_single_byte_range("bytes=-4", 10).expect("suffix range"),
            Some((6, 9))
        );
        assert!(matches!(
            parse_single_byte_range("bytes=20-30", 10),
            Err(ApiError::RangeNotSatisfiable { total_len: 10 })
        ));
    }

    #[tokio::test]
    async fn upload_asset_route_returns_dtpc_kits_assets_hint_for_over_30_mib() {
        let storage =
            ObjectStore::for_test("http://127.0.0.1:9", PathBuf::from(".")).expect("test storage");
        let app = crate::project_assets_router().with_state(storage);

        let payload = vec![0_u8; project_files::MAX_FILE_BYTES + 1];
        let req = Request::builder()
            .method("POST")
            .uri("/api/project-assets")
            .header("x-asset-filename", "huge.splat")
            .body(Body::from(payload))
            .expect("build request");

        let resp = app.oneshot(req).await.expect("oneshot response");
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body = to_bytes(resp.into_body(), 1024 * 64)
            .await
            .expect("read body");
        let env = root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &body)
            .expect("valid DTPC envelope");
        assert_eq!(env.kind(), CatalogMessageKind::Error);
        let msg = env.error_message().expect("error message");
        assert!(
            msg.contains("/kits/assets/"),
            "expected /kits/assets/ hint, got: {msg}"
        );
    }

    #[tokio::test]
    async fn read_asset_route_returns_416_with_content_range_on_unsatisfiable_range() {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock s3");
        let addr = listener.local_addr().expect("local addr");
        tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = [0_u8; 2048];
                let _ = stream.read(&mut buf).await;
                let resp =
                    b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\nConnection: close\r\n\r\n0123456789";
                let _ = stream.write_all(resp).await;
            }
        });

        let storage = ObjectStore::for_test(&format!("http://{addr}"), PathBuf::from("."))
            .expect("test storage");
        let app = crate::project_assets_router().with_state(storage);

        let valid_hash = "0".repeat(64);
        let req = Request::builder()
            .method("GET")
            .uri(format!(
                "/api/project-assets/{valid_hash}/application/octet-stream"
            ))
            .header(header::RANGE, "bytes=20-30")
            .body(Body::empty())
            .expect("build request");

        let resp = app.oneshot(req).await.expect("oneshot response");
        assert_eq!(resp.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok()),
            Some("bytes */10")
        );
        let body = to_bytes(resp.into_body(), 1024 * 64)
            .await
            .expect("read body");
        let env = root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &body)
            .expect("valid DTPC envelope");
        assert_eq!(env.kind(), CatalogMessageKind::Error);
    }

    #[tokio::test]
    async fn read_asset_normalizes_obj3_magic_and_serves_gltf_binary_mime() {
        let mut obj3_bytes = minimal_glb();
        obj3_bytes[0..4].copy_from_slice(b"obj3");
        let payload = obj3_bytes.clone();

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock s3");
        let addr = listener.local_addr().expect("local addr");
        tokio::spawn(async move {
            for _ in 0..2 {
                if let Ok((mut stream, _)) = listener.accept().await {
                    let mut buf = [0_u8; 2048];
                    let _ = stream.read(&mut buf).await;
                    let header = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        payload.len()
                    );
                    let _ = stream.write_all(header.as_bytes()).await;
                    let _ = stream.write_all(&payload).await;
                }
            }
        });

        let storage = ObjectStore::for_test(&format!("http://{addr}"), PathBuf::from("."))
            .expect("test storage");
        let app = crate::project_assets_router().with_state(storage);

        let valid_hash = "1".repeat(64);
        let full_req = Request::builder()
            .method("GET")
            .uri(format!(
                "/api/project-assets/{valid_hash}/application/octet-stream"
            ))
            .body(Body::empty())
            .expect("build full request");
        let full_resp = app.clone().oneshot(full_req).await.expect("full response");
        assert_eq!(full_resp.status(), StatusCode::OK);
        assert_eq!(
            full_resp
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("model/gltf-binary")
        );
        let full_body = to_bytes(full_resp.into_body(), 1024 * 64)
            .await
            .expect("read full body");
        assert_eq!(&full_body[0..8], b"glTF\x02\x00\x00\x00");
        assert_eq!(&full_body[8..], &obj3_bytes[8..]);

        let range_req = Request::builder()
            .method("GET")
            .uri(format!(
                "/api/project-assets/{valid_hash}/application/octet-stream"
            ))
            .header(header::RANGE, "bytes=0-3")
            .body(Body::empty())
            .expect("build range request");
        let range_resp = app.oneshot(range_req).await.expect("range response");
        assert_eq!(range_resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            range_resp
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("model/gltf-binary")
        );
        let range_body = to_bytes(range_resp.into_body(), 1024)
            .await
            .expect("read range body");
        assert_eq!(&range_body[..], b"glTF");
    }

    #[tokio::test]
    async fn tier5_adversarial_multipart_range_truncated_obj3_and_path_traversal_filename() {
        // 1. Path traversal ..%2f and null-byte filenames rejected cleanly
        assert!(
            validate_and_classify_asset(Some("..%2fetc/passwd.glb"), None, &minimal_glb()).is_err()
        );
        assert!(validate_and_classify_asset(Some("evil\0.glb"), None, &minimal_glb()).is_err());
        assert!(validate_and_classify_asset(Some("../secret.glb"), None, &minimal_glb()).is_err());

        // 2. Truncated 16-byte .obj3 rejected by validation and NOT rewritten to glTF in read_asset
        let truncated_obj3 = b"obj3\x02\x00\x00\x0012345678".to_vec();
        assert_eq!(truncated_obj3.len(), 16);
        assert!(validate_and_classify_asset(Some("short.obj3"), None, &truncated_obj3).is_err());

        // 3. Multipart HTTP Range: bytes=0-0, 2-3 rejected with 416 Range Not Satisfiable + DTPC Error
        assert!(matches!(
            parse_single_byte_range("bytes=0-0, 2-3", 10),
            Err(ApiError::RangeNotSatisfiable { total_len: 10 })
        ));

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock s3");
        let addr = listener.local_addr().expect("local addr");
        tokio::spawn(async move {
            for _ in 0..2 {
                if let Ok((mut stream, _)) = listener.accept().await {
                    let mut buf = [0_u8; 2048];
                    let _ = stream.read(&mut buf).await;
                    let header = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        truncated_obj3.len()
                    );
                    let _ = stream.write_all(header.as_bytes()).await;
                    let _ = stream.write_all(&truncated_obj3).await;
                }
            }
        });

        let storage = ObjectStore::for_test(&format!("http://{addr}"), PathBuf::from("."))
            .expect("test storage");
        let app = crate::project_assets_router().with_state(storage);
        let valid_hash = "2".repeat(64);

        let multipart_req = Request::builder()
            .method("GET")
            .uri(format!(
                "/api/project-assets/{valid_hash}/application/octet-stream"
            ))
            .header(header::RANGE, "bytes=0-0, 2-3")
            .body(Body::empty())
            .expect("multipart range req");
        let multipart_resp = app.clone().oneshot(multipart_req).await.expect("resp");
        assert_eq!(multipart_resp.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        let err_body = to_bytes(multipart_resp.into_body(), 1024 * 64)
            .await
            .expect("err body");
        let err_env =
            root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &err_body)
                .expect("valid DTPC error");
        assert_eq!(err_env.kind(), CatalogMessageKind::Error);

        // Truncated 16-byte obj3 falls back safely without out-of-bounds panic or glTF mime rewrite
        let short_req = Request::builder()
            .method("GET")
            .uri(format!(
                "/api/project-assets/{valid_hash}/application/octet-stream"
            ))
            .body(Body::empty())
            .expect("short obj3 req");
        let short_resp = app.oneshot(short_req).await.expect("short resp");
        assert_eq!(short_resp.status(), StatusCode::OK);
        assert_eq!(
            short_resp
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("application/octet-stream")
        );
    }
}
