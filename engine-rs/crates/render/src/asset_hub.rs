//! In-memory Bevy `mem://` asset pipeline and binary asset registry for 3D scenes.

use std::{
    borrow::Cow,
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
};

use bevy::{
    asset::{
        AssetId, AssetServer, LoadState, RecursiveDependencyLoadState, RenderAssetUsages,
        io::memory::{Dir, Value},
    },
    gltf::{Gltf, GltfLoaderSettings},
    image::{
        ImageAddressMode, ImageFilterMode, ImageLoaderSettings, ImageSampler,
        ImageSamplerDescriptor,
    },
    platform::collections::{HashMap, HashSet},
    prelude::*,
    render::render_resource::{
        Extent3d, TextureDataOrder, TextureDimension, TextureFormat, TextureUsages,
    },
};

use digitaltwin_scene::{TwinNodePayload, TwinPropValue, TwinSceneDocument};

/// Canonical Shanhaibi built-in ground grid texture URI (`平面材质` default in `3D空场景`).
pub const BUILTIN_GROUND_GRID_URI: &str = "resources/Group 2.p_13.di";
/// Alias URI for the built-in Shanhaibi ground grid texture.
pub const BUILTIN_GROUND_GRID_ALIAS: &str = "builtin://shanhaibi-ground-grid";
/// Built-in repeatable lush grass albedo texture URI (`地形` / `材质笔刷`).
pub const BUILTIN_TERRAIN_GRASS_URI: &str = "builtin://terrain-grass";
/// Built-in repeatable grass tangent normal map URI.
pub const BUILTIN_TERRAIN_GRASS_NORMAL_URI: &str = "builtin://terrain-grass-normal";
/// Built-in repeatable earth/rock land albedo texture URI.
pub const BUILTIN_TERRAIN_LAND_URI: &str = "builtin://terrain-land";
/// Built-in repeatable earth/rock tangent normal map URI.
pub const BUILTIN_TERRAIN_LAND_NORMAL_URI: &str = "builtin://terrain-land-normal";
/// Built-in neutral luminance terrain micro-detail texture URI (multiplied by vertex biome colors).
pub const BUILTIN_TERRAIN_DETAIL_URI: &str = "builtin://terrain-detail";
/// Built-in seamless tileable water ripple tangent normal map URI (`材质笔刷 > 水体材质` default `water-bump.png`).
pub const BUILTIN_WATER_BUMP_URI: &str = "builtin://water-bump";
/// Built-in ShanHaiBi 1:1 `科技风` 3D map top grid + crosshair reticle texture URI (`表面纹理`).
pub const BUILTIN_MAP3D_TECH_SURFACE_URI: &str = "builtin://map3d-tech-surface";
/// Built-in ShanHaiBi 1:1 `科技风` 3D map extruded side vertical ice-slate gradient texture URI (`侧边纹理`).
pub const BUILTIN_MAP3D_TECH_SIDE_URI: &str = "builtin://map3d-tech-side";
/// Built-in ShanHaiBi `路径动画1` unpassed trail texture URI (vivid royal blue).
pub const BUILTIN_PATH_TRAIL_UNPASSED_URI: &str = "resources/Rectangle 1268.p_1.di";
/// Alias URI for the built-in unpassed path trail texture.
pub const BUILTIN_PATH_TRAIL_UNPASSED_ALIAS: &str = "builtin://path-trail-unpassed";
/// Built-in ShanHaiBi `路径动画1` passed trail texture URI (cool silver-periwinkle).
pub const BUILTIN_PATH_TRAIL_PASSED_URI: &str = "resources/Rectangle 1267 (2).p_1.di";
/// Alias URI for the built-in passed path trail texture.
pub const BUILTIN_PATH_TRAIL_PASSED_ALIAS: &str = "builtin://path-trail-passed";
/// Built-in ShanHaiBi `车辆信息弹窗` dark-navy glass background URI.
pub const BUILTIN_VEHICLE_POPUP_BG_URI: &str = "resources/图层 2.p_1699965077628.di";
/// Alias URI for the built-in vehicle popup background texture.
pub const BUILTIN_VEHICLE_POPUP_BG_ALIAS: &str = "builtin://vehicle-popup-bg";
/// Built-in ShanHaiBi `车辆信息弹窗` header icon URI (`设备.png`).
pub const BUILTIN_VEHICLE_POPUP_ICON_URI: &str = "resources/设备.png";
/// Alias URI for the built-in vehicle popup header icon texture.
pub const BUILTIN_VEHICLE_POPUP_ICON_ALIAS: &str = "builtin://vehicle-popup-icon";

/// Resource wrapping the shared in-memory [`Dir`] backing Bevy's `"mem"` asset source.
#[derive(Resource, Clone, Default)]
pub struct MemoryAssetDir(pub Dir);

/// Routing category for binary payloads pushed via `TwinSurfaceState::pending_binary_assets`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BinaryAssetCategory {
    /// `.3dl` / `.cube` color grading LUTs (consumed by `BinaryLutRegistry`).
    Lut,
    /// `.hdr` equirectangular sky/IBL maps (consumed by `HdrCubemapRegistry`).
    Hdr,
    /// `.glb` / `.gltf` / `.obj3` models and `.bin` glTF buffer sidecars (`mem://`).
    GltfOrObj3,
    /// `.png` / `.jpg` / `.jpeg` / `.webp` / `.ktx2` textures (`mem://`).
    TextureImage,
    /// `.obj` / `.stl` / `.ply` / `.splat` raw geometry & splat payloads.
    GeometryBlob,
    /// `.geojson` / `.json` GIS vector, 3D Tiles `tileset.json`, and vegetation payloads.
    JsonOrGeoJson,
    /// `.b3dm` / `.pnts` / `.i3dm` / `.cmpt` 3D Tiles tile payloads.
    Tiles3dPayload,
    /// Unrecognized extension/MIME left untouched for potential downstream consumers.
    Unsupported,
}

/// Strips `?query` and `#fragment` suffixes and extracts the lowercase file extension.
#[must_use]
pub fn extract_clean_extension(key: &str) -> Option<String> {
    let clean = key.split(['?', '#']).next().unwrap_or(key).trim();
    let last_segment = clean.rsplit(['/', '\\']).next().unwrap_or("");
    let (_, ext) = last_segment.rsplit_once('.')?;
    let trimmed = ext.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_ascii_lowercase())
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

fn effective_mime<'a>(key: &str, mime: &'a str) -> std::borrow::Cow<'a, str> {
    let clean_mime = mime.split(';').next().unwrap_or(mime).trim();
    if (clean_mime.is_empty() || clean_mime.eq_ignore_ascii_case("application/octet-stream"))
        && let Some(path_mime) = extract_api_project_asset_mime(key)
    {
        return std::borrow::Cow::Owned(path_mime);
    }
    std::borrow::Cow::Borrowed(clean_mime)
}

/// Maps a MIME type to the canonical lowercase file extension expected by Bevy asset loaders.
#[must_use]
pub fn canonical_extension_for_mime(mime: &str) -> Option<&'static str> {
    let mime_lc = mime
        .split(';')
        .next()
        .unwrap_or(mime)
        .trim()
        .to_ascii_lowercase();
    match mime_lc.as_str() {
        "model/gltf-binary" | "model/obj3" => Some("glb"),
        "model/gltf+json" => Some("gltf"),
        "image/png" => Some("png"),
        "image/jpeg" | "image/jpg" => Some("jpg"),
        "image/webp" => Some("webp"),
        "image/ktx2" => Some("ktx2"),
        "image/vnd.radiance" | "image/x-hdr" | "image/hdr" => Some("hdr"),
        "model/obj" => Some("obj"),
        "model/fbx" => Some("fbx"),
        "model/stl" | "application/sla" => Some("stl"),
        "model/ply" | "application/ply" => Some("ply"),
        "model/splat" => Some("splat"),
        "application/geo+json" => Some("geojson"),
        "application/json" | "text/json" => Some("json"),
        "application/x-esri-shape" | "application/vnd.shp" => Some("shp"),
        "application/vnd.mapbox-vector-tile" | "application/x-protobuf" => Some("mvt"),
        "application/gml+xml" => Some("gml"),
        "application/xml" | "text/xml" => Some("xml"),
        "application/x-3dtiles-b3dm" => Some("b3dm"),
        "application/x-3dtiles-pnts" => Some("pnts"),
        "application/x-3dtiles-i3dm" => Some("i3dm"),
        "application/x-3dtiles-cmpt" => Some("cmpt"),
        _ => None,
    }
}

fn canonical_extension_from_mime_or_path(key: &str, mime: &str) -> Option<&'static str> {
    let eff = effective_mime(key, mime);
    canonical_extension_for_mime(eff.as_ref()).or_else(|| {
        extract_api_project_asset_mime(key).and_then(|m| canonical_extension_for_mime(&m))
    })
}

/// Classifies a `(key, mime)` binary asset into its engine subsystem category.
#[must_use]
pub fn classify_binary_asset(key: &str, mime: &str) -> BinaryAssetCategory {
    if let Some(ext) = extract_clean_extension(key) {
        match ext.as_str() {
            "cube" | "3dl" => return BinaryAssetCategory::Lut,
            "hdr" | "dds" => return BinaryAssetCategory::Hdr,
            "glb" | "gltf" | "obj3" | "bin" => return BinaryAssetCategory::GltfOrObj3,
            "png" | "jpg" | "jpeg" | "webp" | "ktx2" => return BinaryAssetCategory::TextureImage,
            "obj" | "fbx" | "stl" | "ply" | "splat" => return BinaryAssetCategory::GeometryBlob,
            "geojson" | "json" | "shp" | "mvt" | "pbf" | "gml" | "xml" => {
                return BinaryAssetCategory::JsonOrGeoJson;
            }
            "b3dm" | "pnts" | "i3dm" | "cmpt" => return BinaryAssetCategory::Tiles3dPayload,
            _ => {}
        }
    }

    let mime_lc = effective_mime(key, mime).to_ascii_lowercase();
    if mime_lc.contains("cube") || mime_lc.contains("3dl") {
        return BinaryAssetCategory::Lut;
    }
    match mime_lc.as_str() {
        "image/vnd.radiance" | "image/x-hdr" | "image/hdr" => BinaryAssetCategory::Hdr,
        "model/gltf-binary" | "model/gltf+json" | "model/obj3" => BinaryAssetCategory::GltfOrObj3,
        "image/png" | "image/jpeg" | "image/jpg" | "image/webp" | "image/ktx2" => {
            BinaryAssetCategory::TextureImage
        }
        "model/obj" | "model/fbx" | "model/stl" | "application/sla" | "model/ply"
        | "application/ply" | "model/splat" => BinaryAssetCategory::GeometryBlob,
        "application/geo+json"
        | "application/json"
        | "text/json"
        | "application/x-esri-shape"
        | "application/vnd.shp"
        | "application/vnd.mapbox-vector-tile"
        | "application/x-protobuf"
        | "application/gml+xml"
        | "application/xml"
        | "text/xml" => BinaryAssetCategory::JsonOrGeoJson,
        "application/x-3dtiles-b3dm"
        | "application/x-3dtiles-pnts"
        | "application/x-3dtiles-i3dm"
        | "application/x-3dtiles-cmpt" => BinaryAssetCategory::Tiles3dPayload,
        _ => BinaryAssetCategory::Unsupported,
    }
}

fn looks_like_splat_blob(bytes: &[u8]) -> bool {
    bytes.len() >= 32
        && bytes.len().is_multiple_of(32)
        && bytes.as_chunks::<32>().0.iter().take(16).all(|rec| {
            (0..6).all(|i| {
                let off = i * 4;
                f32::from_le_bytes([rec[off], rec[off + 1], rec[off + 2], rec[off + 3]]).is_finite()
            })
        })
}

/// Defensively rewrites Shanhaibi `.obj3` GLB magic header (`obj3\x02` -> `glTF\x02`).
#[must_use]
pub fn normalize_obj3_bytes(mut bytes: Vec<u8>) -> Vec<u8> {
    if bytes.starts_with(b"obj3\x02") {
        bytes[..4].copy_from_slice(b"glTF");
    }
    bytes
}

fn sanitize_segment(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch == '\0' || ch == ':' {
            out.push('_');
        } else {
            out.push(ch);
        }
    }
    out
}

/// Sanitizes an asset URL/key into a non-empty relative path safe for `Dir::insert_asset`.
///
/// Preserves directory structure for relative glTF sidecars (`.bin`/textures), strips
/// `?query` and `#fragment`, filters `.` / `..` / empty segments, and guarantees `file_name().is_some()`.
#[must_use]
pub fn sanitize_mem_rel_path(key: &str, canonical_ext: Option<&str>) -> PathBuf {
    let without_query = key.split(['?', '#']).next().unwrap_or(key).trim();
    let without_mem = without_query
        .strip_prefix("mem://")
        .unwrap_or(without_query);

    let mut segments: Vec<String> = Vec::new();
    let remainder = if let Some(rest) = without_mem
        .strip_prefix("https://")
        .or_else(|| without_mem.strip_prefix("http://"))
    {
        let mut parts = rest.splitn(2, '/');
        let host = parts.next().unwrap_or("remote");
        let path_part = parts.next().unwrap_or("");
        segments.push("remote".to_owned());
        let safe_host = sanitize_segment(host.trim());
        if !safe_host.is_empty() && safe_host != "." && safe_host != ".." {
            segments.push(safe_host);
        }
        path_part
    } else {
        without_mem.trim_start_matches(['/', '\\'])
    };

    for seg in remainder.split(['/', '\\']) {
        let trimmed = seg.trim();
        if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
            continue;
        }
        let cleaned = sanitize_segment(trimmed);
        if !cleaned.is_empty() && cleaned != "." && cleaned != ".." {
            segments.push(cleaned);
        }
    }

    if segments.is_empty() {
        segments.push("asset".to_owned());
    }

    let mut path = PathBuf::new();
    for seg in &segments {
        path.push(seg);
    }

    if let Some(ext) = canonical_ext {
        let ext_clean = ext.trim_start_matches('.');
        if !ext_clean.is_empty() {
            path.set_extension(ext_clean);
        }
    }

    if path.file_name().is_none() {
        path.push("asset");
        if let Some(ext) = canonical_ext {
            let ext_clean = ext.trim_start_matches('.');
            if !ext_clean.is_empty() {
                path.set_extension(ext_clean);
            }
        }
    }

    path
}

fn rel_path_to_slash_string(path: &Path) -> String {
    path.components()
        .filter_map(|c| match c {
            std::path::Component::Normal(s) => s.to_str(),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn srgb_to_linear_lut() -> &'static [f32; 256] {
    static LUT: OnceLock<[f32; 256]> = OnceLock::new();
    LUT.get_or_init(|| {
        let mut table = [0.0_f32; 256];
        for (i, slot) in table.iter_mut().enumerate() {
            let x = i as f32 / 255.0;
            *slot = if x <= 0.04045 {
                x / 12.92
            } else {
                ((x + 0.055) / 1.055).powf(2.4)
            };
        }
        table
    })
}

fn linear_to_srgb_lut() -> &'static [u8; 4096] {
    static LUT: OnceLock<[u8; 4096]> = OnceLock::new();
    LUT.get_or_init(|| {
        let mut table = [0_u8; 4096];
        for (i, slot) in table.iter_mut().enumerate() {
            let x = i as f32 / 4095.0;
            let s = if x <= 0.003_130_8 {
                x * 12.92
            } else {
                1.055 * x.powf(1.0 / 2.4) - 0.055
            };
            *slot = (s * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
        }
        table
    })
}

fn srgb_u8_to_linear_f32(v: u8) -> f32 {
    srgb_to_linear_lut()[usize::from(v)]
}

fn linear_f32_to_srgb_u8(v: f32) -> u8 {
    linear_to_srgb_lut()[(v.clamp(0.0, 1.0) * 4095.0 + 0.5) as usize]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RgbaTextureHint {
    Generic,
    LinearData,
    HeightmapDem,
    PanoramaCpu,
    StreamingVideo,
    Map3dAlbedo,
    Map3dNormal,
    TileableNormal,
    Map3dDem,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct RgbaUploadFingerprint {
    width: u32,
    height: u32,
    byte_len: usize,
    format: TextureFormat,
    mip_level_count: u32,
    address_mode: ImageAddressMode,
    anisotropy_clamp: u16,
    asset_usage: RenderAssetUsages,
    hash_lo: u64,
    hash_hi: u64,
}

fn compute_rgba_content_hash(rgba: &[u8]) -> (u64, u64) {
    let mut h1: u64 = 0xcbf2_9ce4_8422_2325 ^ (rgba.len() as u64);
    let mut h2: u64 = 0x9e37_79b9_7f4a_7c15 ^ (rgba.len() as u64).rotate_left(17);
    let (chunks, rem) = rgba.as_chunks::<8>();
    for chunk in chunks {
        let v = u64::from_le_bytes(*chunk);
        h1 = (h1 ^ v).wrapping_mul(0x0000_0100_0000_01b3);
        h2 = (h2 ^ v.rotate_left(13)).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
    for &b in rem {
        h1 = (h1 ^ u64::from(b)).wrapping_mul(0x0000_0100_0000_01b3);
        h2 = (h2 ^ u64::from(b)).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
    h1 ^= h1 >> 33;
    h2 ^= h2 >> 29;
    (h1, h2)
}

#[allow(clippy::too_many_arguments)]
fn build_rgba_fingerprint(
    width: u32,
    height: u32,
    rgba: &[u8],
    format: TextureFormat,
    mip_level_count: u32,
    address_mode: ImageAddressMode,
    anisotropy_clamp: u16,
    asset_usage: RenderAssetUsages,
) -> RgbaUploadFingerprint {
    let (hash_lo, hash_hi) = compute_rgba_content_hash(rgba);
    RgbaUploadFingerprint {
        width,
        height,
        byte_len: rgba.len(),
        format,
        mip_level_count,
        address_mode,
        anisotropy_clamp,
        asset_usage,
        hash_lo,
        hash_hi,
    }
}

fn is_streaming_video_rgba_key(key: &str) -> bool {
    let trimmed = key.trim();
    if trimmed.starts_with("video://") {
        return true;
    }
    let clean = trimmed.split(['?', '#']).next().unwrap_or(trimmed);
    matches!(
        extract_clean_extension(clean).as_deref(),
        Some("webm" | "mp4" | "mov" | "m4v" | "m3u8")
    )
}

fn is_heightmap_or_dem_key(clean: &str) -> bool {
    let lower = clean.to_ascii_lowercase();
    let mut segments = lower.split(['/', '\\']).filter(|s| !s.is_empty());
    let Some(last) = segments.next_back() else {
        return false;
    };
    if segments.any(|seg| seg == "dem" || seg == "heightmap" || seg == "heightmaps") {
        return true;
    }
    let stem = last.rsplit_once('.').map_or(last, |(s, _)| s);
    stem == "dem" || stem.ends_with("_dem") || stem.ends_with("-dem") || stem.contains("heightmap")
}

fn is_linear_material_key(clean: &str) -> bool {
    let lower = clean.to_ascii_lowercase();
    let last = lower.rsplit(['/', '\\']).next().unwrap_or("");
    let stem = last.rsplit_once('.').map_or(last, |(s, _)| s);
    if stem.ends_with("_normal")
        || stem.ends_with("-normal")
        || stem.ends_with("_bump")
        || stem.ends_with("-bump")
        || stem.ends_with("_metallic")
        || stem.ends_with("-metallic")
        || stem.ends_with("_roughness")
        || stem.ends_with("-roughness")
        || stem.ends_with("_flow")
        || stem.ends_with("-flow")
        || stem == "normal"
        || stem == "bump"
        || stem == "metallic"
        || stem == "roughness"
        || stem == "flow"
        || stem.contains("water_ripple")
        || stem.contains("water-bump")
        || stem.contains("water_bump")
    {
        return true;
    }
    let in_material_dir = lower.contains("/materials/") || lower.contains("/textures/");
    in_material_dir
        && (stem.ends_with("_n")
            || stem.ends_with("-n")
            || stem.ends_with("_rm")
            || stem.ends_with("-rm")
            || stem.ends_with("_ao")
            || stem.ends_with("-ao")
            || stem.ends_with("_alpha")
            || stem.ends_with("-alpha"))
}

fn classify_rgba_texture_hint(key: &str) -> RgbaTextureHint {
    if is_streaming_video_rgba_key(key) {
        return RgbaTextureHint::StreamingVideo;
    }
    let clean = key.split(['?', '#']).next().unwrap_or(key).trim();
    if clean.contains("/kits/map3d/textures/") {
        if clean.ends_with("/albedo.webp") || clean.ends_with("/albedo.png") {
            return RgbaTextureHint::Map3dAlbedo;
        }
        if clean.ends_with("/normal.webp") || clean.ends_with("/normal.png") {
            return RgbaTextureHint::Map3dNormal;
        }
        if clean.ends_with("/dem.png") {
            return RgbaTextureHint::Map3dDem;
        }
    }
    if clean.contains("/kits/whaletwin/assets/map-realistic-")
        || clean.contains("/kits/whaletwin/assets/map-tech-rings")
        || clean.contains("/kits/whaletwin/assets/map-tech-surface")
        || clean.contains("/kits/whaletwin/assets/map-tech-hud")
    {
        return RgbaTextureHint::Map3dAlbedo;
    }
    if clean.contains("/kits/whaletwin/assets/map-tech-normal") {
        return RgbaTextureHint::TileableNormal;
    }
    if clean.contains("/kits/panorama/") {
        return RgbaTextureHint::PanoramaCpu;
    }
    if is_heightmap_or_dem_key(clean) {
        return RgbaTextureHint::HeightmapDem;
    }
    if is_linear_material_key(clean) {
        return RgbaTextureHint::LinearData;
    }
    RgbaTextureHint::Generic
}

fn matches_url_template_pattern(url: &str, template: &str) -> bool {
    let mut cursor = url;
    let mut rest = template;
    let mut matched_any_literal = false;
    while let Some(open) = rest.find('{') {
        let literal = &rest[..open];
        if !literal.is_empty() {
            let Some(pos) = cursor.find(literal) else {
                return false;
            };
            cursor = &cursor[pos + literal.len()..];
            matched_any_literal = true;
        }
        let Some(close_rel) = rest[open..].find('}') else {
            break;
        };
        rest = &rest[open + close_rel + 1..];
    }
    if !rest.is_empty() {
        return cursor.ends_with(rest) && (matched_any_literal || url.len() >= rest.len());
    }
    matched_any_literal
}

fn linear_sampler_descriptor(
    address_mode: ImageAddressMode,
    anisotropy_clamp: u16,
) -> ImageSamplerDescriptor {
    ImageSamplerDescriptor {
        address_mode_u: address_mode,
        address_mode_v: address_mode,
        address_mode_w: address_mode,
        mag_filter: ImageFilterMode::Linear,
        min_filter: ImageFilterMode::Linear,
        mipmap_filter: ImageFilterMode::Linear,
        anisotropy_clamp,
        ..ImageSamplerDescriptor::linear()
    }
}

fn repeat_linear_sampler_descriptor(anisotropy_clamp: u16) -> ImageSamplerDescriptor {
    linear_sampler_descriptor(ImageAddressMode::Repeat, anisotropy_clamp)
}

fn downsample_rgba_2x2(prev: &[u8], prev_w: usize, prev_h: usize, is_srgb: bool) -> Vec<u8> {
    let next_w = (prev_w / 2).max(1);
    let next_h = (prev_h / 2).max(1);
    let mut next = Vec::with_capacity(next_w * next_h * 4);
    if is_srgb {
        let to_lin = srgb_to_linear_lut();
        let to_srgb = linear_to_srgb_lut();
        for ny in 0..next_h {
            let y0 = (ny * 2).min(prev_h - 1);
            let y1 = (ny * 2 + 1).min(prev_h - 1);
            let row0 = y0 * prev_w;
            let row1 = y1 * prev_w;
            for nx in 0..next_w {
                let x0 = (nx * 2).min(prev_w - 1);
                let x1 = (nx * 2 + 1).min(prev_w - 1);
                let i00 = (row0 + x0) * 4;
                let i10 = (row0 + x1) * 4;
                let i01 = (row1 + x0) * 4;
                let i11 = (row1 + x1) * 4;
                let r = (to_lin[usize::from(prev[i00])]
                    + to_lin[usize::from(prev[i10])]
                    + to_lin[usize::from(prev[i01])]
                    + to_lin[usize::from(prev[i11])])
                    * 0.25;
                let g = (to_lin[usize::from(prev[i00 + 1])]
                    + to_lin[usize::from(prev[i10 + 1])]
                    + to_lin[usize::from(prev[i01 + 1])]
                    + to_lin[usize::from(prev[i11 + 1])])
                    * 0.25;
                let b = (to_lin[usize::from(prev[i00 + 2])]
                    + to_lin[usize::from(prev[i10 + 2])]
                    + to_lin[usize::from(prev[i01 + 2])]
                    + to_lin[usize::from(prev[i11 + 2])])
                    * 0.25;
                let a = (u16::from(prev[i00 + 3])
                    + u16::from(prev[i10 + 3])
                    + u16::from(prev[i01 + 3])
                    + u16::from(prev[i11 + 3])
                    + 2)
                    / 4;
                next.push(to_srgb[(r.clamp(0.0, 1.0) * 4095.0 + 0.5) as usize]);
                next.push(to_srgb[(g.clamp(0.0, 1.0) * 4095.0 + 0.5) as usize]);
                next.push(to_srgb[(b.clamp(0.0, 1.0) * 4095.0 + 0.5) as usize]);
                next.push(a as u8);
            }
        }
    } else {
        for ny in 0..next_h {
            let y0 = (ny * 2).min(prev_h - 1);
            let y1 = (ny * 2 + 1).min(prev_h - 1);
            let row0 = y0 * prev_w;
            let row1 = y1 * prev_w;
            for nx in 0..next_w {
                let x0 = (nx * 2).min(prev_w - 1);
                let x1 = (nx * 2 + 1).min(prev_w - 1);
                let i00 = (row0 + x0) * 4;
                let i10 = (row0 + x1) * 4;
                let i01 = (row1 + x0) * 4;
                let i11 = (row1 + x1) * 4;
                for c in 0..4 {
                    let sum = u16::from(prev[i00 + c])
                        + u16::from(prev[i10 + c])
                        + u16::from(prev[i01 + c])
                        + u16::from(prev[i11 + c]);
                    next.push(((sum + 2) / 4) as u8);
                }
            }
        }
    }
    next
}

fn build_rgba_mip_chain(width: u32, height: u32, is_srgb: bool, rgba: &[u8]) -> (Vec<u8>, u32) {
    let mip_count = width.max(height).ilog2() + 1;
    let total_capacity = (rgba.len() * 4) / 3 + 16;
    let mut all_mips = Vec::with_capacity(total_capacity);
    all_mips.extend_from_slice(rgba);
    let mut prev: Cow<'_, [u8]> = Cow::Borrowed(rgba);
    let mut prev_w = width as usize;
    let mut prev_h = height as usize;

    for _ in 1..mip_count {
        let next = downsample_rgba_2x2(&prev, prev_w, prev_h, is_srgb);
        all_mips.extend_from_slice(&next);
        prev_w = (prev_w / 2).max(1);
        prev_h = (prev_h / 2).max(1);
        prev = Cow::Owned(next);
    }
    (all_mips, mip_count)
}

/// Returns `true` when `img` is a single-mip, power-of-two (`>= 64`), 2D RGBA8 texture whose
/// CPU pixel buffer is still resident and sized cleanly for mip-chain generation.
///
/// Checking this with `Assets::get` before `Assets::get_mut` avoids emitting spurious
/// `AssetEvent::Modified` events on already-extracted `RenderAssetUsages::RENDER_WORLD` images.
pub(crate) fn is_image_eligible_for_mip_chain(img: &Image) -> bool {
    let desc = &img.texture_descriptor;
    if desc.mip_level_count != 1
        || desc.dimension != TextureDimension::D2
        || desc.size.depth_or_array_layers != 1
    {
        return false;
    }
    if !matches!(
        desc.format,
        TextureFormat::Rgba8UnormSrgb | TextureFormat::Rgba8Unorm
    ) {
        return false;
    }
    let width = desc.size.width;
    let height = desc.size.height;
    if width < 64 || height < 64 || !width.is_power_of_two() || !height.is_power_of_two() {
        return false;
    }
    let Some(expected_len) = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
    else {
        return false;
    };
    img.data
        .as_deref()
        .is_some_and(|raw| raw.len() == expected_len)
}

/// Upgrades a single-mip power-of-two 2D RGBA8 image (such as an embedded glTF texture) in place
/// with a full linear-filtered mip chain and anisotropic sampling while preserving its wrap modes.
pub(crate) fn ensure_image_mip_chain_and_anisotropy(
    img: &mut Image,
    anisotropy_clamp: u16,
) -> bool {
    if !is_image_eligible_for_mip_chain(img) {
        return false;
    }
    let desc = &img.texture_descriptor;
    let is_srgb = matches!(desc.format, TextureFormat::Rgba8UnormSrgb);
    let width = desc.size.width;
    let height = desc.size.height;
    let Some(raw) = img.data.as_deref() else {
        return false;
    };
    let (payload, mip_count) = build_rgba_mip_chain(width, height, is_srgb, raw);
    img.data = Some(payload);
    img.texture_descriptor.mip_level_count = mip_count;
    img.data_order = TextureDataOrder::MipMajor;
    let mut sampler = match &img.sampler {
        ImageSampler::Descriptor(existing) => existing.clone(),
        ImageSampler::Default => ImageSamplerDescriptor::linear(),
    };
    sampler.mag_filter = ImageFilterMode::Linear;
    sampler.min_filter = ImageFilterMode::Linear;
    sampler.mipmap_filter = ImageFilterMode::Linear;
    sampler.anisotropy_clamp = sampler.anisotropy_clamp.max(anisotropy_clamp.max(1));
    img.sampler = ImageSampler::Descriptor(sampler);
    true
}

#[allow(clippy::too_many_arguments)]
fn upsert_rgba_variant(
    map: &mut HashMap<String, Handle<Image>>,
    fingerprints: &mut HashMap<AssetId<Image>, RgbaUploadFingerprint>,
    key: &str,
    width: u32,
    height: u32,
    rgba: Cow<'_, [u8]>,
    format: TextureFormat,
    hint: RgbaTextureHint,
    needs_cpu_readback: bool,
    images: &mut Assets<Image>,
) -> bool {
    let generate_mips = !matches!(
        hint,
        RgbaTextureHint::Map3dDem | RgbaTextureHint::HeightmapDem | RgbaTextureHint::StreamingVideo
    ) && !is_streaming_video_rgba_key(key)
        && width >= 64
        && height >= 64
        && width.is_power_of_two()
        && height.is_power_of_two();
    let expected_mips = if generate_mips {
        width.max(height).ilog2() + 1
    } else {
        1
    };
    let address_mode = match hint {
        RgbaTextureHint::StreamingVideo
        | RgbaTextureHint::Map3dAlbedo
        | RgbaTextureHint::Map3dNormal
        | RgbaTextureHint::Map3dDem
        | RgbaTextureHint::HeightmapDem => ImageAddressMode::ClampToEdge,
        RgbaTextureHint::Generic
        | RgbaTextureHint::LinearData
        | RgbaTextureHint::PanoramaCpu
        | RgbaTextureHint::TileableNormal => ImageAddressMode::Repeat,
    };
    let anisotropy_clamp = if generate_mips {
        8
    } else {
        ImageSamplerDescriptor::linear().anisotropy_clamp
    };
    let sampler_desc = linear_sampler_descriptor(address_mode, anisotropy_clamp);
    let asset_usage = match hint {
        RgbaTextureHint::Map3dDem => RenderAssetUsages::MAIN_WORLD,
        RgbaTextureHint::HeightmapDem if format == TextureFormat::Rgba8Unorm => {
            RenderAssetUsages::MAIN_WORLD
        }
        RgbaTextureHint::StreamingVideo | RgbaTextureHint::PanoramaCpu => {
            RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD
        }
        _ if needs_cpu_readback => RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD,
        _ => RenderAssetUsages::RENDER_WORLD,
    };
    let next_fp = if hint == RgbaTextureHint::StreamingVideo {
        None
    } else {
        Some(build_rgba_fingerprint(
            width,
            height,
            &rgba,
            format,
            expected_mips,
            address_mode,
            anisotropy_clamp,
            asset_usage,
        ))
    };

    if let Some(existing) = map.get(key).cloned()
        && let Some(img_ref) = images.get(&existing)
    {
        let same_dims = img_ref.texture_descriptor.size.width == width
            && img_ref.texture_descriptor.size.height == height;
        let same_format = img_ref.texture_descriptor.format == format;
        let same_mips = img_ref.texture_descriptor.mip_level_count == expected_mips;
        let same_usage = img_ref.asset_usage == asset_usage;
        let same_sampler =
            matches!(&img_ref.sampler, ImageSampler::Descriptor(desc) if *desc == sampler_desc);
        let same_content = if let Some(fp) = next_fp {
            fingerprints.get(&existing.id()) == Some(&fp)
        } else {
            img_ref.data.as_deref() == Some(rgba.as_ref())
        };
        if same_dims
            && same_format
            && same_mips
            && same_usage
            && same_sampler
            && same_content
            && (!needs_cpu_readback || hint == RgbaTextureHint::Map3dDem || img_ref.data.is_some())
        {
            return false;
        }
        if let Some(mut img) = images.get_mut(&existing) {
            img.texture_descriptor.size = Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            };
            img.texture_descriptor.mip_level_count = expected_mips;
            img.texture_descriptor.format = format;
            img.texture_descriptor.usage =
                TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST | TextureUsages::COPY_SRC;
            img.asset_usage = asset_usage;
            img.data_order = if generate_mips {
                TextureDataOrder::MipMajor
            } else {
                TextureDataOrder::LayerMajor
            };
            img.sampler = ImageSampler::Descriptor(sampler_desc);
            if hint == RgbaTextureHint::Map3dDem {
                img.data = None;
            } else if generate_mips {
                let (payload, mip_count) = build_rgba_mip_chain(
                    width,
                    height,
                    format == TextureFormat::Rgba8UnormSrgb,
                    &rgba,
                );
                img.texture_descriptor.mip_level_count = mip_count;
                img.data = Some(payload);
            } else if let Some(buf) = img.data.as_mut() {
                // Reuse existing pixel buffer capacity to avoid per-frame allocations for video streams.
                buf.clear();
                buf.extend_from_slice(&rgba);
            } else {
                img.data = Some(rgba.into_owned());
            }
            if let Some(fp) = next_fp {
                fingerprints.insert(existing.id(), fp);
            } else {
                fingerprints.remove(&existing.id());
            }
            return true;
        }
    }

    let (payload, mip_count) = if hint == RgbaTextureHint::Map3dDem {
        (None, 1)
    } else if generate_mips {
        let (mips, count) = build_rgba_mip_chain(
            width,
            height,
            format == TextureFormat::Rgba8UnormSrgb,
            &rgba,
        );
        (Some(mips), count)
    } else {
        (Some(rgba.into_owned()), 1)
    };
    let mut img = Image::new_uninit(
        Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        format,
        asset_usage,
    );
    img.data = payload;
    img.data_order = if generate_mips {
        TextureDataOrder::MipMajor
    } else {
        TextureDataOrder::LayerMajor
    };
    img.texture_descriptor.mip_level_count = mip_count;
    img.sampler = ImageSampler::Descriptor(sampler_desc);
    let handle = images.add(img);
    if let Some(fp) = next_fp {
        fingerprints.insert(handle.id(), fp);
    }
    if let Some(prev) = map.insert(key.to_owned(), handle) {
        fingerprints.remove(&prev.id());
    }
    true
}

fn build_tileable_mip_image(base_size: u32, is_srgb: bool, mip0: Vec<u8>) -> Image {
    let mip_count = (base_size.max(1).ilog2() + 1).min(9);
    let total_capacity = ((base_size * base_size * 4) as usize * 4) / 3 + 16;
    let mut all_mips = Vec::with_capacity(total_capacity);
    all_mips.extend_from_slice(&mip0);
    let mut prev = mip0;
    let mut prev_dim = base_size as usize;

    for _ in 1..mip_count {
        let next_dim = (prev_dim / 2).max(1);
        let mut next = Vec::with_capacity(next_dim * next_dim * 4);
        for ny in 0..next_dim {
            for nx in 0..next_dim {
                if is_srgb {
                    let mut acc = [0.0_f32; 4];
                    for dy in 0..2 {
                        for dx in 0..2 {
                            let sx = (nx * 2 + dx).min(prev_dim - 1);
                            let sy = (ny * 2 + dy).min(prev_dim - 1);
                            let idx = (sy * prev_dim + sx) * 4;
                            acc[0] += srgb_u8_to_linear_f32(prev[idx]);
                            acc[1] += srgb_u8_to_linear_f32(prev[idx + 1]);
                            acc[2] += srgb_u8_to_linear_f32(prev[idx + 2]);
                            acc[3] += f32::from(prev[idx + 3]) / 255.0;
                        }
                    }
                    next.push(linear_f32_to_srgb_u8(acc[0] * 0.25));
                    next.push(linear_f32_to_srgb_u8(acc[1] * 0.25));
                    next.push(linear_f32_to_srgb_u8(acc[2] * 0.25));
                    next.push((acc[3] * 0.25 * 255.0 + 0.5).clamp(0.0, 255.0) as u8);
                } else {
                    let mut acc = Vec3::ZERO;
                    for dy in 0..2 {
                        for dx in 0..2 {
                            let sx = (nx * 2 + dx).min(prev_dim - 1);
                            let sy = (ny * 2 + dy).min(prev_dim - 1);
                            let idx = (sy * prev_dim + sx) * 4;
                            acc += Vec3::new(
                                f32::from(prev[idx]) / 255.0 * 2.0 - 1.0,
                                f32::from(prev[idx + 1]) / 255.0 * 2.0 - 1.0,
                                f32::from(prev[idx + 2]) / 255.0 * 2.0 - 1.0,
                            );
                        }
                    }
                    let n = acc.normalize_or(Vec3::Z);
                    next.push(((n.x * 0.5 + 0.5) * 255.0 + 0.5).clamp(0.0, 255.0) as u8);
                    next.push(((n.y * 0.5 + 0.5) * 255.0 + 0.5).clamp(0.0, 255.0) as u8);
                    next.push(((n.z * 0.5 + 0.5) * 255.0 + 0.5).clamp(0.0, 255.0) as u8);
                    next.push(255);
                }
            }
        }
        all_mips.extend_from_slice(&next);
        prev = next;
        prev_dim = next_dim;
    }

    let format = if is_srgb {
        TextureFormat::Rgba8UnormSrgb
    } else {
        TextureFormat::Rgba8Unorm
    };
    let mut img = Image::new_uninit(
        Extent3d {
            width: base_size,
            height: base_size,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        format,
        RenderAssetUsages::RENDER_WORLD,
    );
    img.data = Some(all_mips);
    img.data_order = TextureDataOrder::MipMajor;
    img.texture_descriptor.mip_level_count = mip_count;
    img.sampler = ImageSampler::Descriptor(repeat_linear_sampler_descriptor(8));
    img
}

/// Builds a 9-mip (`256×256` -> `1×1`) repeatable sRGB tile texture replicating Shanhaibi's
/// `resources/Group 2.p_13.di` warm-grey ground grid (`UV缩放 100×100` on `1000×1000` `平面`).
#[must_use]
pub fn build_shanhaibi_ground_grid_image() -> Image {
    const BASE_SIZE: u32 = 256;
    let fill = [188_u8, 182, 177, 255];
    let major_line = [126_u8, 121, 117, 255];
    let major_shoulder = [164_u8, 158, 154, 255];
    let minor_line = [150_u8, 145, 140, 255];
    let minor_shoulder = [174_u8, 168, 164, 255];

    let mut mip0 = Vec::with_capacity((BASE_SIZE * BASE_SIZE * 4) as usize);
    for y in 0..BASE_SIZE {
        for x in 0..BASE_SIZE {
            let on_major = x == 0 || x == BASE_SIZE - 1 || y == 0 || y == BASE_SIZE - 1;
            let near_major = x == 1 || x == BASE_SIZE - 2 || y == 1 || y == BASE_SIZE - 2;
            let mid = BASE_SIZE / 2;
            let on_minor = x == mid || y == mid;
            let near_minor = x == mid - 1 || x == mid + 1 || y == mid - 1 || y == mid + 1;
            let px = if on_major {
                major_line
            } else if near_major {
                major_shoulder
            } else if on_minor {
                minor_line
            } else if near_minor {
                minor_shoulder
            } else {
                fill
            };
            mip0.extend_from_slice(&px);
        }
    }

    build_tileable_mip_image(BASE_SIZE, true, mip0)
}

fn tileable_hash(ix: i32, iy: i32, period: i32, seed: u32) -> f32 {
    let p = period.max(1);
    let x = ix.rem_euclid(p) as u32;
    let y = iy.rem_euclid(p) as u32;
    let mut h = x
        .wrapping_mul(374_761_393)
        .wrapping_add(y.wrapping_mul(668_265_263))
        .wrapping_add(seed.wrapping_mul(2_246_822_519));
    h = (h ^ (h >> 13)).wrapping_mul(1_274_126_177);
    h ^= h >> 16;
    (h & 0x00ff_ffff) as f32 / 16_777_216.0
}

fn tileable_noise(u: f32, v: f32, period: i32, seed: u32) -> f32 {
    let p = period.max(1);
    let fx = u * p as f32;
    let fy = v * p as f32;
    let ix = fx.floor() as i32;
    let iy = fy.floor() as i32;
    let tx = fx - ix as f32;
    let ty = fy - iy as f32;
    let sx = tx * tx * tx * (tx * (tx * 6.0 - 15.0) + 10.0);
    let sy = ty * ty * ty * (ty * (ty * 6.0 - 15.0) + 10.0);

    let a = tileable_hash(ix, iy, p, seed);
    let b = tileable_hash(ix + 1, iy, p, seed);
    let c = tileable_hash(ix, iy + 1, p, seed);
    let d = tileable_hash(ix + 1, iy + 1, p, seed);
    let ab = a + (b - a) * sx;
    let cd = c + (d - c) * sx;
    ab + (cd - ab) * sy
}

fn tileable_fbm(u: f32, v: f32, base_period: i32, octaves: u32, seed: u32) -> f32 {
    let mut amp = 0.5_f32;
    let mut norm = 0.0_f32;
    let mut sum = 0.0_f32;
    let mut period = base_period.max(2);
    for oct in 0..octaves {
        sum += amp * tileable_noise(u, v, period, seed.wrapping_add(oct * 97));
        norm += amp;
        amp *= 0.5;
        period = period.saturating_mul(2).min(256);
    }
    if norm > 0.0 { sum / norm } else { 0.5 }
}

fn heightfield_to_normal_image(size: usize, heights: &[f32], strength: f32) -> Image {
    let mut mip0 = Vec::with_capacity(size * size * 4);
    for y in 0..size {
        let ym = (y + size - 1) % size;
        let yp = (y + 1) % size;
        for x in 0..size {
            let xm = (x + size - 1) % size;
            let xp = (x + 1) % size;
            let dx = (heights[y * size + xp] - heights[y * size + xm]) * strength;
            let dy = (heights[yp * size + x] - heights[ym * size + x]) * strength;
            let n = Vec3::new(-dx, -dy, 1.0).normalize_or(Vec3::Z);
            mip0.push(((n.x * 0.5 + 0.5) * 255.0 + 0.5).clamp(0.0, 255.0) as u8);
            mip0.push(((n.y * 0.5 + 0.5) * 255.0 + 0.5).clamp(0.0, 255.0) as u8);
            mip0.push(((n.z * 0.5 + 0.5) * 255.0 + 0.5).clamp(0.0, 255.0) as u8);
            mip0.push(255);
        }
    }
    build_tileable_mip_image(size as u32, false, mip0)
}

fn lerp_rgb(a: [f32; 3], b: [f32; 3], t: f32) -> [f32; 3] {
    let k = t.clamp(0.0, 1.0);
    [
        a[0] + (b[0] - a[0]) * k,
        a[1] + (b[1] - a[1]) * k,
        a[2] + (b[2] - a[2]) * k,
    ]
}

fn build_builtin_terrain_grass_pair() -> (Image, Image) {
    const SIZE: usize = 256;
    let mut mip0 = Vec::with_capacity(SIZE * SIZE * 4);
    let mut heights = Vec::with_capacity(SIZE * SIZE);

    let shade = [0.095_f32, 0.22, 0.075];
    let lush = [0.185_f32, 0.38, 0.125];
    let sunlit = [0.31_f32, 0.49, 0.165];
    let loam = [0.25_f32, 0.24, 0.13];

    for y in 0..SIZE {
        let v = y as f32 / SIZE as f32;
        for x in 0..SIZE {
            let u = x as f32 / SIZE as f32;
            let macro_patch = tileable_fbm(u, v, 4, 4, 101);
            let clover = tileable_fbm(u, v, 12, 4, 211);
            let blades = tileable_noise(u * 1.0, v * 1.0, 64, 307) * 0.55
                + tileable_noise(u, v, 128, 419) * 0.45;
            let tuft_h = 0.52 * clover + 0.33 * blades + 0.15 * macro_patch;
            heights.push(tuft_h);

            let base = lerp_rgb(shade, lush, (macro_patch * 1.25 - 0.1).clamp(0.0, 1.0));
            let highlight_t = ((blades - 0.35) * 1.7 + (clover - 0.5) * 0.6).clamp(0.0, 1.0);
            let grass = lerp_rgb(base, sunlit, highlight_t);
            let soil_t = ((0.38 - macro_patch) * 2.2).clamp(0.0, 0.42);
            let col = lerp_rgb(grass, loam, soil_t);

            mip0.push(linear_f32_to_srgb_u8(col[0]));
            mip0.push(linear_f32_to_srgb_u8(col[1]));
            mip0.push(linear_f32_to_srgb_u8(col[2]));
            mip0.push(255);
        }
    }

    (
        build_tileable_mip_image(SIZE as u32, true, mip0),
        heightfield_to_normal_image(SIZE, &heights, 2.4),
    )
}

fn build_builtin_terrain_land_pair() -> (Image, Image) {
    const SIZE: usize = 256;
    let mut mip0 = Vec::with_capacity(SIZE * SIZE * 4);
    let mut heights = Vec::with_capacity(SIZE * SIZE);

    let crevice = [0.21_f32, 0.17, 0.13];
    let earth = [0.36_f32, 0.29, 0.215];
    let stone = [0.49_f32, 0.435, 0.36];

    for y in 0..SIZE {
        let v = y as f32 / SIZE as f32;
        for x in 0..SIZE {
            let u = x as f32 / SIZE as f32;
            let strata = tileable_fbm(u, v, 4, 4, 503);
            let ridge_raw = tileable_fbm(u + 0.13, v + 0.29, 8, 4, 607);
            let ridge = (1.0 - (ridge_raw * 2.0 - 1.0).abs()).powi(2);
            let pebble = tileable_noise(u, v, 64, 709) * 0.6 + tileable_noise(u, v, 128, 811) * 0.4;
            let h = 0.45 * strata + 0.32 * ridge + 0.23 * pebble;
            heights.push(h);

            let base = lerp_rgb(crevice, earth, (h * 1.35 - 0.12).clamp(0.0, 1.0));
            let grit_t = ((pebble - 0.45) * 1.9 + ridge * 0.35).clamp(0.0, 0.85);
            let col = lerp_rgb(base, stone, grit_t);

            mip0.push(linear_f32_to_srgb_u8(col[0]));
            mip0.push(linear_f32_to_srgb_u8(col[1]));
            mip0.push(linear_f32_to_srgb_u8(col[2]));
            mip0.push(255);
        }
    }

    (
        build_tileable_mip_image(SIZE as u32, true, mip0),
        heightfield_to_normal_image(SIZE, &heights, 3.2),
    )
}

fn build_builtin_terrain_detail_image() -> Image {
    const SIZE: usize = 256;
    let mut mip0 = Vec::with_capacity(SIZE * SIZE * 4);
    for y in 0..SIZE {
        let v = y as f32 / SIZE as f32;
        for x in 0..SIZE {
            let u = x as f32 / SIZE as f32;
            let macro_f = tileable_fbm(u, v, 6, 4, 907);
            let grain =
                tileable_noise(u, v, 64, 1009) * 0.55 + tileable_noise(u, v, 128, 1103) * 0.45;
            // Bright near-unity luminance modulation so daylight grass/land vertex splat colors stay vivid.
            let lum = (0.86 + 0.08 * macro_f + 0.06 * grain).clamp(0.84, 1.0);
            let warm = (grain - 0.5) * 0.03;
            mip0.push(linear_f32_to_srgb_u8((lum + warm).clamp(0.82, 1.0)));
            mip0.push(linear_f32_to_srgb_u8((lum + warm * 0.25).clamp(0.82, 1.0)));
            mip0.push(linear_f32_to_srgb_u8((lum - warm * 0.5).clamp(0.82, 1.0)));
            mip0.push(255);
        }
    }
    build_tileable_mip_image(SIZE as u32, true, mip0)
}

/// Builds a seamless `256×256` tileable water ripple tangent-space normal map (`Rgba8Unorm`)
/// matching ShanHaiBi's built-in `water-bump.png` default for `材质笔刷 > 水体材质`.
fn build_builtin_water_bump_image() -> Image {
    const SIZE: usize = 256;
    let mut heights = Vec::with_capacity(SIZE * SIZE);
    for y in 0..SIZE {
        let v = y as f32 / SIZE as f32;
        for x in 0..SIZE {
            let u = x as f32 / SIZE as f32;
            let swell_a = ((u * 2.0 + v * 1.0) * std::f32::consts::TAU).sin();
            let swell_b = ((u * 3.0 - v * 2.0) * std::f32::consts::TAU + 1.1).sin();
            let swell_c = ((u * 5.0 + v * 4.0) * std::f32::consts::TAU + 2.3).sin();
            let fbm_mid = tileable_fbm(u, v, 8, 4, 1301);
            let fbm_fine = tileable_noise(u, v, 32, 1409) * 0.6
                + tileable_noise(u + 0.17, v + 0.31, 64, 1511) * 0.4;
            let wave = 0.22 * (0.5 + 0.5 * swell_a)
                + 0.16 * (0.5 + 0.5 * swell_b)
                + 0.10 * (0.5 + 0.5 * swell_c)
                + 0.34 * fbm_mid
                + 0.18 * fbm_fine;
            heights.push(wave);
        }
    }
    heightfield_to_normal_image(SIZE, &heights, 2.8)
}

/// Builds ShanHaiBi's 1:1 `科技风` 3D map `表面纹理` (`512×512` slate-indigo `#414f68` matte tile
/// with `2px` `#858e9e` grid lines and crisp `12px`-arm `#ffffff` `+` intersection reticles).
fn build_builtin_map3d_tech_surface_image() -> Image {
    const SIZE: usize = 512;
    const CX0: usize = 81;
    const CY0: usize = 62;
    let mut mip0 = Vec::with_capacity(SIZE * SIZE * 4);
    for y in 0..SIZE {
        let on_h = y == CY0 || y == CY0 + 1;
        let dy_arm = {
            let d0 = y.abs_diff(CY0);
            let d1 = y.abs_diff(CY0 + 1);
            d0.min(d1) <= 12
        };
        for x in 0..SIZE {
            let on_v = x == CX0 || x == CX0 + 1;
            let dx_arm = {
                let d0 = x.abs_diff(CX0);
                let d1 = x.abs_diff(CX0 + 1);
                d0.min(d1) <= 12
            };
            let rgba = if (on_h && dx_arm) || (on_v && dy_arm) {
                [255_u8, 255, 255, 255]
            } else if on_h || on_v {
                [133_u8, 142, 158, 255]
            } else {
                [65_u8, 79, 104, 255]
            };
            mip0.extend_from_slice(&rgba);
        }
    }
    build_tileable_mip_image(SIZE as u32, true, mip0)
}

/// Builds ShanHaiBi's 1:1 `科技风` 3D map `侧边` vertical gradient texture (`128×128`,
/// interpolating from `#b9cbf2` `[185, 203, 242]` at top `v = 0` to `#50637b` `[80, 99, 123]` at bottom `v = 1`).
fn build_builtin_map3d_tech_side_image() -> Image {
    const SIZE: usize = 128;
    let mut mip0 = Vec::with_capacity(SIZE * SIZE * 4);
    for y in 0..SIZE {
        let t = y as f32 / (SIZE - 1) as f32;
        let r = (185.0 - 105.0 * t).round().clamp(0.0, 255.0) as u8;
        let g = (203.0 - 104.0 * t).round().clamp(0.0, 255.0) as u8;
        let b = (242.0 - 119.0 * t).round().clamp(0.0, 255.0) as u8;
        for _ in 0..SIZE {
            mip0.extend_from_slice(&[r, g, b, 255]);
        }
    }
    build_tileable_mip_image(SIZE as u32, true, mip0)
}

/// Builds ShanHaiBi's 1:1 `车辆信息弹窗` dark-navy glass card (`350×208` RGBA) with
/// steel-cyan outer border and glowing cyan header underline beam.
#[must_use]
pub fn build_builtin_vehicle_popup_bg_rgba() -> (u32, u32, Vec<u8>) {
    const W: usize = 350;
    const H: usize = 208;
    let bar_y = 47.0_f32;
    let mut out = vec![0_u8; W * H * 4];
    for y in 0..H {
        let ny = y as f32 / (H - 1) as f32;
        for x in 0..W {
            let nx = x as f32 / (W - 1) as f32;
            let mut r = 10.0 + 7.0 * ny;
            let mut g = 34.0 + 13.0 * ny;
            let mut b = 58.0 + 18.0 * ny;
            let mut a = 216.0 + 10.0 * ny;

            if (y as f32) < bar_y {
                r += 3.0;
                g += 9.0;
                b += 15.0;
            }
            let dy = (y as f32 - bar_y).abs();
            if dy < 15.0 {
                let horiz = (-((nx - 0.30) / 0.42).powi(2)).exp();
                let mut halo = (-(dy / 5.5).powi(2)).exp() * (0.28 + 0.52 * horiz);
                let mut core = (-(dy / 0.85).powi(2)).exp() * (0.32 + 0.68 * horiz);
                if !(9..=W - 9).contains(&x) {
                    let edge_fade = (x.min(W - 1 - x) as f32 / 9.0).clamp(0.0, 1.0);
                    halo *= edge_fade;
                    core *= edge_fade;
                }
                r += 65.0 * halo + 165.0 * core;
                g += 155.0 * halo + 225.0 * core;
                b += 215.0 * halo + 255.0 * core;
                a = (a + 32.0 * halo + 39.0 * core).min(255.0);
            }
            if x == 0 || x + 1 == W || y == 0 || y + 1 == H {
                r = 56.0;
                g = 112.0;
                b = 158.0;
                a = 205.0;
            } else if (y <= 1 && (x < 14 || x + 14 >= W)) || (x <= 1 && (y < 12 || y + 12 >= H)) {
                r = (r + 35.0).min(255.0);
                g = (g + 85.0).min(255.0);
                b = (b + 125.0).min(255.0);
            }
            let idx = (y * W + x) * 4;
            out[idx] = r.round().clamp(0.0, 255.0) as u8;
            out[idx + 1] = g.round().clamp(0.0, 255.0) as u8;
            out[idx + 2] = b.round().clamp(0.0, 255.0) as u8;
            out[idx + 3] = a.round().clamp(0.0, 255.0) as u8;
        }
    }
    (W as u32, H as u32, out)
}

/// Builds ShanHaiBi's 1:1 `设备.png` cyan-white mini device badge icon (`33×30` RGBA).
#[must_use]
pub fn build_builtin_vehicle_popup_icon_rgba() -> (u32, u32, Vec<u8>) {
    const W: usize = 33;
    const H: usize = 30;
    let mut out = vec![0_u8; W * H * 4];
    for y in 0..H {
        for x in 0..W {
            let dx = (x as f32 - W as f32 * 0.5) / 12.0;
            let dy = (y as f32 - H as f32 * 0.5) / 10.0;
            let d2 = dx * dx + dy * dy;
            if d2 < 1.3 {
                let ga = (140.0 * (-d2 * 1.9).exp()).round().clamp(0.0, 140.0) as u8;
                let idx = (y * W + x) * 4;
                out[idx..idx + 4].copy_from_slice(&[72, 185, 255, ga]);
            }
        }
    }
    let mut put = |x0: usize, y0: usize, x1: usize, y1: usize, col: [u8; 4]| {
        for yy in y0..y1.min(H) {
            for xx in x0..x1.min(W) {
                let idx = (yy * W + xx) * 4;
                out[idx..idx + 4].copy_from_slice(&col);
            }
        }
    };
    put(6, 7, 27, 14, [186, 232, 255, 245]);
    put(8, 9, 25, 13, [30, 86, 138, 240]);
    put(9, 10, 12, 12, [235, 248, 255, 255]);
    put(14, 10, 24, 12, [132, 212, 255, 255]);

    put(6, 17, 27, 24, [152, 216, 255, 240]);
    put(8, 18, 25, 22, [24, 74, 122, 240]);
    put(9, 19, 12, 21, [235, 248, 255, 255]);
    put(14, 19, 22, 21, [118, 198, 252, 255]);
    (W as u32, H as u32, out)
}

#[derive(Default)]
struct SlotTextureIntents {
    srgb_keys: HashSet<String>,
    linear_keys: HashSet<String>,
    cpu_readback_keys: HashSet<String>,
    cpu_readback_templates: Vec<String>,
}

fn insert_trimmed_key(set: &mut HashSet<String>, raw: Option<&str>) {
    if let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) {
        set.insert(trimmed.to_owned());
    }
}

fn collect_scene_texture_intents(doc: &TwinSceneDocument) -> SlotTextureIntents {
    let mut intents = SlotTextureIntents::default();

    insert_trimmed_key(
        &mut intents.srgb_keys,
        doc.sky.clouds.density_map_url.as_deref(),
    );
    for url in [doc.sky.hdri_url.as_deref(), doc.sky.ibl.url.as_deref()]
        .into_iter()
        .chain(
            doc.sky
                .sky_textures_cluster
                .iter()
                .map(String::as_str)
                .map(Some),
        )
    {
        insert_trimmed_key(&mut intents.srgb_keys, url);
        insert_trimmed_key(&mut intents.cpu_readback_keys, url);
    }

    for mat in &doc.materials {
        if let Some(pbr) = &mat.pbr {
            insert_trimmed_key(&mut intents.srgb_keys, pbr.albedo_texture_url.as_deref());
            insert_trimmed_key(&mut intents.srgb_keys, pbr.emissive_texture_url.as_deref());
            insert_trimmed_key(&mut intents.srgb_keys, pbr.lightmap_texture_url.as_deref());
            insert_trimmed_key(&mut intents.linear_keys, pbr.normal_texture_url.as_deref());
            insert_trimmed_key(
                &mut intents.linear_keys,
                pbr.roughness_metallic_texture_url.as_deref(),
            );
            insert_trimmed_key(&mut intents.linear_keys, pbr.ao_texture_url.as_deref());
            insert_trimmed_key(&mut intents.linear_keys, pbr.alpha_texture_url.as_deref());
        }
        if let Some(water) = &mat.water {
            insert_trimmed_key(&mut intents.linear_keys, water.flow_map_url.as_deref());
        }
    }

    let gis_layer_cfg = crate::gis::GisLayerConfig::from_twin_doc(doc);
    let gis_layer_needs_cpu = !gis_layer_cfg.filter.is_identity();

    for node in &doc.nodes {
        if let Some(payload) = &node.payload {
            match payload {
                TwinNodePayload::Terrain { heightmap_url, .. } => {
                    insert_trimmed_key(&mut intents.linear_keys, heightmap_url.as_deref());
                    insert_trimmed_key(&mut intents.cpu_readback_keys, heightmap_url.as_deref());
                }
                TwinNodePayload::GisTerrain { url, .. } => {
                    insert_trimmed_key(&mut intents.linear_keys, url.as_deref());
                    insert_trimmed_key(&mut intents.cpu_readback_keys, url.as_deref());
                }
                TwinNodePayload::Panorama {
                    texture_url,
                    video_url,
                    cube_faces,
                    ..
                } => {
                    insert_trimmed_key(&mut intents.srgb_keys, texture_url.as_deref());
                    insert_trimmed_key(&mut intents.cpu_readback_keys, texture_url.as_deref());
                    insert_trimmed_key(&mut intents.srgb_keys, video_url.as_deref());
                    insert_trimmed_key(&mut intents.cpu_readback_keys, video_url.as_deref());
                    for face in cube_faces {
                        insert_trimmed_key(&mut intents.srgb_keys, face.as_deref());
                        insert_trimmed_key(&mut intents.cpu_readback_keys, face.as_deref());
                    }
                }
                TwinNodePayload::GisImagery {
                    url_template,
                    opacity,
                    brightness,
                    contrast,
                    hue,
                    saturation,
                    is_test_imagery,
                    ..
                } => {
                    let b = if brightness.is_finite() {
                        brightness.clamp(0.0, 4.0)
                    } else {
                        1.0
                    };
                    let c = if contrast.is_finite() {
                        contrast.clamp(0.0, 4.0)
                    } else {
                        1.0
                    };
                    let h = if hue.is_finite() {
                        hue.clamp(-360.0, 360.0)
                    } else {
                        0.0
                    };
                    let s = if saturation.is_finite() {
                        saturation.clamp(0.0, 4.0)
                    } else {
                        1.0
                    };
                    let op = if opacity.is_finite() {
                        (*opacity * node.opacity).clamp(0.0, 1.0)
                    } else {
                        1.0
                    };
                    let non_identity = gis_layer_needs_cpu
                        || *is_test_imagery
                        || op < 0.99
                        || (b - 1.0).abs() >= 1e-3
                        || (c - 1.0).abs() >= 1e-3
                        || h.abs() >= 1e-2
                        || (s - 1.0).abs() >= 1e-3;
                    if non_identity {
                        let extra_addr = node.extra_props.iter().find_map(|(k, v)| {
                            if matches!(
                                k.as_str(),
                                "imageAddress" | "image-address" | "url" | "baseMapUrl"
                            ) && let TwinPropValue::Str(s) = v
                            {
                                Some(s.as_str())
                            } else {
                                None
                            }
                        });
                        for raw in [url_template.as_deref(), extra_addr].into_iter().flatten() {
                            let trimmed = raw.trim();
                            if trimmed.is_empty() {
                                continue;
                            }
                            if trimmed.contains('{') {
                                intents.cpu_readback_templates.push(trimmed.to_owned());
                            } else {
                                intents.cpu_readback_keys.insert(trimmed.to_owned());
                            }
                        }
                    }
                }
                TwinNodePayload::Pipeline {
                    base_texture_url,
                    alpha_texture_url,
                    emissive_texture_url,
                    rough_metal_texture_url,
                    ..
                } => {
                    insert_trimmed_key(&mut intents.srgb_keys, base_texture_url.as_deref());
                    insert_trimmed_key(&mut intents.srgb_keys, emissive_texture_url.as_deref());
                    insert_trimmed_key(&mut intents.linear_keys, alpha_texture_url.as_deref());
                    insert_trimmed_key(
                        &mut intents.linear_keys,
                        rough_metal_texture_url.as_deref(),
                    );
                    // CPU readback is required for `composite_alpha_mask_image` when `alpha_texture_url`
                    // is baked into the pipeline base texture (`DEF-TWIN-11`).
                    insert_trimmed_key(&mut intents.cpu_readback_keys, base_texture_url.as_deref());
                    insert_trimmed_key(
                        &mut intents.cpu_readback_keys,
                        alpha_texture_url.as_deref(),
                    );
                }
                TwinNodePayload::Flyline {
                    base_texture_url,
                    emissive_texture_url,
                    ..
                }
                | TwinNodePayload::Fence {
                    base_texture_url,
                    emissive_texture_url,
                    ..
                } => {
                    insert_trimmed_key(&mut intents.srgb_keys, base_texture_url.as_deref());
                    insert_trimmed_key(&mut intents.srgb_keys, emissive_texture_url.as_deref());
                }
                TwinNodePayload::Streamer { texture_url, .. }
                | TwinNodePayload::Polygon { texture_url, .. }
                | TwinNodePayload::ParticleSystem { texture_url, .. } => {
                    insert_trimmed_key(&mut intents.srgb_keys, texture_url.as_deref());
                }
                TwinNodePayload::PathAnimation {
                    passed_texture_url,
                    unpassed_texture_url,
                    ..
                } => {
                    insert_trimmed_key(&mut intents.srgb_keys, passed_texture_url.as_deref());
                    insert_trimmed_key(&mut intents.srgb_keys, unpassed_texture_url.as_deref());
                }
                TwinNodePayload::Heatmap {
                    bump_texture_url,
                    opacity_texture_url,
                    ..
                } => {
                    insert_trimmed_key(&mut intents.linear_keys, bump_texture_url.as_deref());
                    insert_trimmed_key(&mut intents.linear_keys, opacity_texture_url.as_deref());
                    insert_trimmed_key(
                        &mut intents.cpu_readback_keys,
                        opacity_texture_url.as_deref(),
                    );
                }
                TwinNodePayload::Marker { states, .. } => {
                    for state in states {
                        insert_trimmed_key(&mut intents.srgb_keys, state.body_url.as_deref());
                    }
                }
                TwinNodePayload::VideoFusion {
                    video_url,
                    hls_url,
                    rtsp_url,
                    alpha_map_url,
                    ..
                } => {
                    insert_trimmed_key(&mut intents.srgb_keys, Some(video_url.as_str()));
                    insert_trimmed_key(&mut intents.srgb_keys, hls_url.as_deref());
                    insert_trimmed_key(&mut intents.srgb_keys, rtsp_url.as_deref());
                    insert_trimmed_key(&mut intents.linear_keys, alpha_map_url.as_deref());
                    // Retain CPU pixel buffers for `alpha_map_url` compositing and 2×2 multi-projector
                    // atlas packing (`DEF-TWIN-10`, `DEF-TWIN-22`).
                    insert_trimmed_key(&mut intents.cpu_readback_keys, Some(video_url.as_str()));
                    insert_trimmed_key(&mut intents.cpu_readback_keys, hls_url.as_deref());
                    insert_trimmed_key(&mut intents.cpu_readback_keys, rtsp_url.as_deref());
                    insert_trimmed_key(&mut intents.cpu_readback_keys, alpha_map_url.as_deref());
                }
                _ => {}
            }
        }

        for (k, v) in &node.extra_props {
            let TwinPropValue::Str(s) = v else {
                continue;
            };
            let trimmed = s.trim();
            if trimmed.is_empty() {
                continue;
            }
            match k.as_str() {
                "heightmapUrl" | "mapDemUrl" => {
                    intents.linear_keys.insert(trimmed.to_owned());
                    intents.cpu_readback_keys.insert(trimmed.to_owned());
                }
                "normalTextureUrl"
                | "bumpTextureUrl"
                | "bump-texture"
                | "decalNormalTextureUrl"
                | "roughMetalTextureUrl"
                | "metallic-texture" => {
                    intents.linear_keys.insert(trimmed.to_owned());
                }
                "alphaTextureUrl"
                | "alpha-map"
                | "alphaMapUrl"
                | "alpha-map-url"
                | "opacityTextureUrl"
                | "opacity-texture" => {
                    intents.linear_keys.insert(trimmed.to_owned());
                    intents.cpu_readback_keys.insert(trimmed.to_owned());
                }
                "videoUrl"
                | "video-url"
                | "hlsUrl"
                | "video-hls-address"
                | "rtspUrl"
                | "video-rtsp-address" => {
                    intents.srgb_keys.insert(trimmed.to_owned());
                    intents.cpu_readback_keys.insert(trimmed.to_owned());
                }
                "panorama-texture" | "cubePx" | "cubePy" | "cubePz" | "cubeNx" | "cubeNy"
                | "cubeNz" => {
                    intents.srgb_keys.insert(trimmed.to_owned());
                    intents.cpu_readback_keys.insert(trimmed.to_owned());
                }
                "albedo-texture" | "baseTextureUrl" => {
                    intents.srgb_keys.insert(trimmed.to_owned());
                    if matches!(node.kind, digitaltwin_scene::TwinNodeKind::Pipeline) {
                        intents.cpu_readback_keys.insert(trimmed.to_owned());
                    }
                }
                "emissive-texture"
                | "emissiveTextureUrl"
                | "decalTextureUrl"
                | "mark-texture"
                | "particle-texture"
                | "passed-texture"
                | "unpassed-texture"
                | "tube-emissive-texture" => {
                    intents.srgb_keys.insert(trimmed.to_owned());
                }
                _ => {}
            }
        }
    }

    intents
}

#[derive(Debug, Clone, Copy)]
enum PendingMemEviction {
    Gltf(AssetId<Gltf>),
    Image(AssetId<Image>),
}

/// Asynchronous decode lifecycle state for a key registered in [`BinaryAssetHub`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AssetDecodeState {
    Loading,
    Loaded,
    Failed,
}

/// Snapshot summary of key decode progress tracked by [`BinaryAssetHub`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AssetDecodeSummary {
    pub loading: u32,
    pub loaded: u32,
    pub failed: u32,
    pub total: u32,
    pub revision: u64,
}

#[derive(Debug, Clone)]
enum AsyncDecodeHandles {
    Gltf(AssetId<Gltf>),
    Images(Vec<AssetId<Image>>),
}

/// Central resource coordinating in-memory `mem://` assets, Bevy asset handles, and raw subsystem blobs.
#[derive(Resource, Default)]
pub struct BinaryAssetHub {
    mem_dir: Dir,
    builtins_initialized: bool,
    key_to_mem_uri: HashMap<String, String>,
    mem_asset_lens: HashMap<String, usize>,
    pending_mem_evictions: HashMap<PathBuf, PendingMemEviction>,
    gltf_handles: HashMap<String, Handle<Gltf>>,
    image_handles_srgb: HashMap<String, Handle<Image>>,
    image_handles_linear: HashMap<String, Handle<Image>>,
    rgba_images: HashMap<String, Handle<Image>>,
    rgba_images_linear: HashMap<String, Handle<Image>>,
    rgba_fingerprints: HashMap<AssetId<Image>, RgbaUploadFingerprint>,
    rgba_revisions: HashMap<String, u64>,
    rgba_id_revisions: HashMap<AssetId<Image>, u64>,
    map3d_dem_buffers: HashMap<String, (u32, u32, Arc<Vec<u8>>)>,
    slot_texture_intents: HashMap<usize, SlotTextureIntents>,
    explicit_srgb_keys: HashSet<String>,
    explicit_linear_keys: HashSet<String>,
    builtin_image_ids: HashSet<AssetId<Image>>,
    asset_generation: u64,
    geometry_blobs: HashMap<String, Arc<Vec<u8>>>,
    geometry_blob_lens: HashMap<String, usize>,
    json_blobs: HashMap<String, Arc<Vec<u8>>>,
    tiles3d_blobs: HashMap<String, Arc<Vec<u8>>>,
    failed_keys: HashSet<String>,
    key_decode_states: HashMap<String, AssetDecodeState>,
    decode_loading_count: u32,
    decode_loaded_count: u32,
    decode_failed_count: u32,
    active_async_keys: HashMap<String, AsyncDecodeHandles>,
    decode_revision: u64,
    light3d_cache_budget_bytes: usize,
}

impl BinaryAssetHub {
    /// Creates a [`BinaryAssetHub`] backed by the provided [`Dir`] (shared with `MemoryAssetReader`).
    #[must_use]
    pub fn with_dir(mem_dir: Dir) -> Self {
        Self {
            mem_dir,
            ..Self::default()
        }
    }

    /// Updates the Light-3D cache budget in bytes and evicts excess unpinned blobs if needed (`DEF-TWIN-17`).
    pub fn set_light3d_cache_budget(&mut self, bytes: usize) {
        let clamped = bytes.clamp(64 * 1024 * 1024, 2 * 1024 * 1024 * 1024);
        if self.light3d_cache_budget_bytes == clamped {
            return;
        }
        self.light3d_cache_budget_bytes = clamped;
        self.enforce_light3d_cache_budget();
    }

    /// Returns the active Light-3D cache budget in bytes (`512 MiB` when unset).
    #[must_use]
    pub fn light3d_cache_budget(&self) -> usize {
        if self.light3d_cache_budget_bytes == 0 {
            crate::postfx::DEFAULT_LIGHT3D_CACHE_BUDGET_BYTES
        } else {
            self.light3d_cache_budget_bytes
        }
    }

    /// Returns total bytes currently tracked across geometry, JSON/GIS, and 3D Tiles blob caches.
    #[must_use]
    pub fn cached_blob_bytes(&self) -> usize {
        let geom: usize = self.geometry_blobs.values().map(|v| v.len()).sum();
        let json: usize = self.json_blobs.values().map(|v| v.len()).sum();
        let tiles: usize = self.tiles3d_blobs.values().map(|v| v.len()).sum();
        geom.saturating_add(json).saturating_add(tiles)
    }

    fn enforce_light3d_cache_budget(&mut self) {
        let budget = self.light3d_cache_budget();
        let mut used = self.cached_blob_bytes();
        if used <= budget {
            return;
        }
        let mut tiles_keys: Vec<String> = self.tiles3d_blobs.keys().cloned().collect();
        tiles_keys.sort();
        for key in tiles_keys {
            if used <= budget {
                break;
            }
            if let Some(removed) = self.tiles3d_blobs.remove(&key) {
                used = used.saturating_sub(removed.len());
            }
        }
        if used > budget {
            let mut geom_keys: Vec<String> = self.geometry_blobs.keys().cloned().collect();
            geom_keys.sort();
            for key in geom_keys {
                if used <= budget {
                    break;
                }
                if let Some(removed) = self.geometry_blobs.remove(&key) {
                    self.geometry_blob_lens.remove(&key);
                    used = used.saturating_sub(removed.len());
                }
            }
        }
    }

    /// Returns a reference to the backing in-memory [`Dir`].
    #[must_use]
    pub fn mem_dir(&self) -> &Dir {
        &self.mem_dir
    }

    /// Monotonic counter incremented whenever any image, DEM, GLTF, or blob asset is registered or updated.
    #[must_use]
    pub const fn asset_generation(&self) -> u64 {
        self.asset_generation
    }

    /// Resolves a cached raw RGBA 16-bit RG-encoded 3D map DEM buffer `(width, height, rgba)`.
    #[must_use]
    pub fn resolve_map3d_dem(&self, key: &str) -> Option<(u32, u32, &[u8])> {
        self.map3d_dem_buffers
            .get(key)
            .map(|(w, h, data)| (*w, *h, data.as_slice()))
    }

    /// Lazily registers built-in procedural textures (grid and terrain PBR maps) once per hub.
    pub fn ensure_builtin_textures(&mut self, images: &mut Assets<Image>) {
        if self.builtins_initialized
            && self
                .rgba_images
                .get(BUILTIN_GROUND_GRID_URI)
                .is_some_and(|h| images.get(h).is_some())
            && self
                .rgba_images_linear
                .get(BUILTIN_TERRAIN_GRASS_NORMAL_URI)
                .is_some_and(|h| images.get(h).is_some())
            && self
                .rgba_images
                .get(BUILTIN_TERRAIN_DETAIL_URI)
                .is_some_and(|h| images.get(h).is_some())
            && self
                .rgba_images_linear
                .get(BUILTIN_WATER_BUMP_URI)
                .is_some_and(|h| images.get(h).is_some())
            && self
                .rgba_images
                .get(BUILTIN_MAP3D_TECH_SURFACE_URI)
                .is_some_and(|h| images.get(h).is_some())
            && self
                .rgba_images
                .get(BUILTIN_MAP3D_TECH_SIDE_URI)
                .is_some_and(|h| images.get(h).is_some())
        {
            return;
        }
        self.builtin_image_ids.clear();
        let handle = images.add(build_shanhaibi_ground_grid_image());
        self.builtin_image_ids.insert(handle.id());
        self.rgba_images
            .insert(BUILTIN_GROUND_GRID_URI.to_owned(), handle.clone());
        self.rgba_images
            .insert(BUILTIN_GROUND_GRID_ALIAS.to_owned(), handle);

        let (grass_albedo, grass_normal) = build_builtin_terrain_grass_pair();
        let grass_albedo_handle = images.add(grass_albedo);
        let grass_normal_handle = images.add(grass_normal);
        self.builtin_image_ids.insert(grass_albedo_handle.id());
        self.builtin_image_ids.insert(grass_normal_handle.id());
        self.rgba_images
            .insert(BUILTIN_TERRAIN_GRASS_URI.to_owned(), grass_albedo_handle);
        self.rgba_images_linear.insert(
            BUILTIN_TERRAIN_GRASS_NORMAL_URI.to_owned(),
            grass_normal_handle,
        );

        let (land_albedo, land_normal) = build_builtin_terrain_land_pair();
        let land_albedo_handle = images.add(land_albedo);
        let land_normal_handle = images.add(land_normal);
        self.builtin_image_ids.insert(land_albedo_handle.id());
        self.builtin_image_ids.insert(land_normal_handle.id());
        self.rgba_images
            .insert(BUILTIN_TERRAIN_LAND_URI.to_owned(), land_albedo_handle);
        self.rgba_images_linear.insert(
            BUILTIN_TERRAIN_LAND_NORMAL_URI.to_owned(),
            land_normal_handle,
        );

        let detail_handle = images.add(build_builtin_terrain_detail_image());
        let water_bump_handle = images.add(build_builtin_water_bump_image());
        let tech_surf_handle = images.add(build_builtin_map3d_tech_surface_image());
        let tech_side_handle = images.add(build_builtin_map3d_tech_side_image());
        self.builtin_image_ids.insert(detail_handle.id());
        self.builtin_image_ids.insert(water_bump_handle.id());
        self.builtin_image_ids.insert(tech_surf_handle.id());
        self.builtin_image_ids.insert(tech_side_handle.id());
        self.rgba_images
            .insert(BUILTIN_TERRAIN_DETAIL_URI.to_owned(), detail_handle);
        self.rgba_images_linear
            .insert(BUILTIN_WATER_BUMP_URI.to_owned(), water_bump_handle);
        self.rgba_images
            .insert(BUILTIN_MAP3D_TECH_SURFACE_URI.to_owned(), tech_surf_handle);
        self.rgba_images
            .insert(BUILTIN_MAP3D_TECH_SIDE_URI.to_owned(), tech_side_handle);
        self.builtins_initialized = true;
        self.asset_generation = self.asset_generation.wrapping_add(1);
    }

    /// Returns whether `id` belongs to an engine-generated built-in procedural texture.
    #[must_use]
    pub fn is_builtin_image_id(&self, id: AssetId<Image>) -> bool {
        self.builtin_image_ids.contains(&id)
    }

    /// Synchronizes per-slot texture color-space and CPU-readback intents from an active 3D scene
    /// so `Generic` RGBA uploads allocate only the color space(s) and `RenderAssetUsages` actually
    /// required by the scene.
    pub fn sync_scene_texture_intents(&mut self, slot: usize, doc: &TwinSceneDocument) {
        self.slot_texture_intents
            .insert(slot, collect_scene_texture_intents(doc));
    }

    /// Clears recorded texture intents for a closed canvas `slot`.
    pub fn clear_slot_texture_intents(&mut self, slot: usize) {
        self.slot_texture_intents.remove(&slot);
    }

    /// Explicitly marks whether `key` requires an sRGB and/or linear RGBA image variant.
    pub fn request_rgba_spaces(&mut self, key: &str, srgb: bool, linear: bool) {
        let trimmed = key.trim();
        if trimmed.is_empty() {
            return;
        }
        if srgb {
            self.explicit_srgb_keys.insert(trimmed.to_owned());
        } else {
            self.explicit_srgb_keys.remove(trimmed);
        }
        if linear {
            self.explicit_linear_keys.insert(trimmed.to_owned());
        } else {
            self.explicit_linear_keys.remove(trimmed);
        }
    }

    fn resolve_rgba_spaces(&self, key: &str, hint: RgbaTextureHint) -> (bool, bool, bool) {
        let intent_srgb = self.explicit_srgb_keys.contains(key)
            || self
                .slot_texture_intents
                .values()
                .any(|s| s.srgb_keys.contains(key));
        let intent_linear = self.explicit_linear_keys.contains(key)
            || self
                .slot_texture_intents
                .values()
                .any(|s| s.linear_keys.contains(key));
        let intent_cpu = self.slot_texture_intents.values().any(|s| {
            s.cpu_readback_keys.contains(key)
                || s.cpu_readback_templates
                    .iter()
                    .any(|tmpl| matches_url_template_pattern(key, tmpl))
        });

        match hint {
            RgbaTextureHint::StreamingVideo => (true, false, true),
            RgbaTextureHint::Map3dAlbedo => (true, false, false),
            RgbaTextureHint::Map3dNormal | RgbaTextureHint::TileableNormal => (false, true, false),
            RgbaTextureHint::Map3dDem => (false, true, true),
            RgbaTextureHint::HeightmapDem => (intent_srgb, true, true),
            RgbaTextureHint::PanoramaCpu => (true, intent_linear, true),
            RgbaTextureHint::LinearData => (intent_srgb, true, intent_cpu),
            RgbaTextureHint::Generic => {
                let needs_linear = intent_linear;
                let needs_srgb = intent_srgb || !intent_linear;
                (needs_srgb, needs_linear, intent_cpu)
            }
        }
    }

    /// Returns whether ingesting `key` as RGBA will create or update an sRGB `Handle<Image>`.
    #[must_use]
    pub fn will_store_srgb_rgba(&self, key: &str) -> bool {
        let hint = classify_rgba_texture_hint(key);
        self.resolve_rgba_spaces(key, hint).0
    }

    /// Ingests a single owned RGBA buffer directly (consuming `rgba` without cloning for
    /// `Map3dDem` and single-variant non-mipmap textures).
    pub fn ingest_rgba_owned(
        &mut self,
        key: String,
        width: u32,
        height: u32,
        rgba: Vec<u8>,
        images: &mut Assets<Image>,
    ) {
        self.ensure_builtin_textures(images);
        self.ingest_single_rgba(key, width, height, Cow::Owned(rgba), images);
    }

    fn ingest_single_rgba(
        &mut self,
        key: String,
        width: u32,
        height: u32,
        rgba: Cow<'_, [u8]>,
        images: &mut Assets<Image>,
    ) {
        if width == 0 || height == 0 {
            return;
        }
        let expected_len = (width as usize)
            .saturating_mul(height as usize)
            .saturating_mul(4);
        if rgba.len() != expected_len {
            return;
        }
        let hint = classify_rgba_texture_hint(&key);
        let (needs_srgb, needs_linear, needs_cpu_readback) = self.resolve_rgba_spaces(&key, hint);
        let is_new_key = !self.rgba_revisions.contains_key(&key);
        let mut changed = false;

        if hint == RgbaTextureHint::Map3dDem {
            changed |= upsert_rgba_variant(
                &mut self.rgba_images_linear,
                &mut self.rgba_fingerprints,
                &key,
                width,
                height,
                Cow::Borrowed(&rgba),
                TextureFormat::Rgba8Unorm,
                hint,
                true,
                images,
            );
            if changed || !self.map3d_dem_buffers.contains_key(&key) {
                self.map3d_dem_buffers
                    .insert(key.clone(), (width, height, Arc::new(rgba.into_owned())));
                if !changed {
                    self.asset_generation = self.asset_generation.wrapping_add(1);
                }
            }
        } else if needs_srgb && needs_linear {
            changed |= upsert_rgba_variant(
                &mut self.rgba_images,
                &mut self.rgba_fingerprints,
                &key,
                width,
                height,
                Cow::Borrowed(&rgba),
                TextureFormat::Rgba8UnormSrgb,
                hint,
                needs_cpu_readback,
                images,
            );
            changed |= upsert_rgba_variant(
                &mut self.rgba_images_linear,
                &mut self.rgba_fingerprints,
                &key,
                width,
                height,
                rgba,
                TextureFormat::Rgba8Unorm,
                hint,
                needs_cpu_readback,
                images,
            );
        } else if needs_srgb {
            changed |= upsert_rgba_variant(
                &mut self.rgba_images,
                &mut self.rgba_fingerprints,
                &key,
                width,
                height,
                rgba,
                TextureFormat::Rgba8UnormSrgb,
                hint,
                needs_cpu_readback,
                images,
            );
        } else if needs_linear {
            changed |= upsert_rgba_variant(
                &mut self.rgba_images_linear,
                &mut self.rgba_fingerprints,
                &key,
                width,
                height,
                rgba,
                TextureFormat::Rgba8Unorm,
                hint,
                needs_cpu_readback,
                images,
            );
        }

        if changed {
            let next_rev = *self
                .rgba_revisions
                .entry(key.clone())
                .and_modify(|rev| *rev = rev.wrapping_add(1).max(1))
                .or_insert(1);
            if let Some(h) = self.rgba_images.get(&key) {
                self.rgba_id_revisions.insert(h.id(), next_rev);
            }
            if let Some(h) = self.rgba_images_linear.get(&key) {
                self.rgba_id_revisions.insert(h.id(), next_rev);
            }
            // Only skip `asset_generation` bumps for subsequent in-place streaming video frames;
            // static texture updates (new handle, GPU-only -> CPU-backed upgrade, newly added
            // linear/sRGB color space, or genuine content replacement — already deduplicated via
            // `RgbaUploadFingerprint`) must bump `asset_generation` so 3D scenes rebind cleanly.
            if is_new_key || hint != RgbaTextureHint::StreamingVideo {
                self.asset_generation = self.asset_generation.wrapping_add(1);
            }
        }
    }

    /// Ingests newly arrived binary assets and non-destructively mirrors decoded RGBA textures.
    ///
    /// - Leaves `.3dl`, `.cube`, and `.hdr` keys untouched (owned by `BinaryLutRegistry` / `HdrCubemapRegistry`).
    /// - Leaves `pending_rgba` (`state.pending_images`) untouched so `overlay2d` can drain it for `egui`.
    pub fn ingest_pending_assets(
        &mut self,
        pending: &mut HashMap<String, (String, Vec<u8>)>,
        pending_rgba: &HashMap<String, (u32, u32, Vec<u8>)>,
        asset_server: Option<&AssetServer>,
        images: &mut Assets<Image>,
    ) {
        self.ensure_builtin_textures(images);
        for (key, (width, height, rgba)) in pending_rgba {
            self.ingest_single_rgba(key.clone(), *width, *height, Cow::Borrowed(rgba), images);
        }
        self.ingest_pending_binary_assets(pending, |k| pending_rgba.contains_key(k), asset_server);
    }

    /// Ingests newly arrived binary assets while consuming 3D-only map RGBA entries (such as
    /// `Map3dDem`) by ownership to move buffers into `Arc<Vec<u8>>` / `Image` without cloning.
    pub fn ingest_pending_assets_owned(
        &mut self,
        pending: &mut HashMap<String, (String, Vec<u8>)>,
        pending_rgba: &mut HashMap<String, (u32, u32, Vec<u8>)>,
        asset_server: Option<&AssetServer>,
        images: &mut Assets<Image>,
    ) {
        self.ensure_builtin_textures(images);
        let owned_3d_keys: Vec<String> = pending_rgba
            .keys()
            .filter(|key| crate::overlay2d::is_3d_only_map_rgba_key(key))
            .cloned()
            .collect();
        let mut consumed_keys = HashSet::with_capacity(owned_3d_keys.len());
        for key in owned_3d_keys {
            if let Some((width, height, rgba)) = pending_rgba.remove(&key) {
                consumed_keys.insert(key.clone());
                self.ingest_single_rgba(key, width, height, Cow::Owned(rgba), images);
            }
        }
        for (key, (width, height, rgba)) in pending_rgba.iter() {
            self.ingest_single_rgba(key.clone(), *width, *height, Cow::Borrowed(rgba), images);
        }
        self.ingest_pending_binary_assets(
            pending,
            |k| pending_rgba.contains_key(k) || consumed_keys.contains(k),
            asset_server,
        );
    }

    fn ingest_pending_binary_assets(
        &mut self,
        pending: &mut HashMap<String, (String, Vec<u8>)>,
        has_pending_rgba: impl Fn(&str) -> bool,
        asset_server: Option<&AssetServer>,
    ) {
        if pending.is_empty() {
            return;
        }

        let mut matched_keys: Vec<(String, BinaryAssetCategory)> = Vec::new();
        let mut unsupported_keys: Vec<String> = Vec::new();
        for (key, (mime, bytes)) in pending.iter() {
            let mut category = classify_binary_asset(key, mime);
            if category == BinaryAssetCategory::Unsupported
                && (mime.eq_ignore_ascii_case("application/octet-stream") || mime.is_empty())
                && looks_like_splat_blob(bytes)
            {
                category = BinaryAssetCategory::GeometryBlob;
            }
            match category {
                BinaryAssetCategory::GltfOrObj3
                | BinaryAssetCategory::TextureImage
                | BinaryAssetCategory::GeometryBlob
                | BinaryAssetCategory::JsonOrGeoJson
                | BinaryAssetCategory::Tiles3dPayload => {
                    matched_keys.push((key.clone(), category));
                }
                BinaryAssetCategory::Lut | BinaryAssetCategory::Hdr => {}
                BinaryAssetCategory::Unsupported => {
                    unsupported_keys.push(key.clone());
                }
            }
        }
        for key in unsupported_keys {
            pending.remove(&key);
            self.failed_keys.insert(key.clone());
            self.active_async_keys.remove(&key);
            self.set_key_decode_state(key, AssetDecodeState::Failed);
        }

        // Stage external `.bin` sidecars and textures into `mem_dir` before dispatching
        // `.gltf`/`.glb`/`.obj3` loads so arbitrary `HashMap` iteration order cannot start
        // an async `GltfLoader` task before its same-batch dependencies exist.
        matched_keys.sort_by(|(ka, ca), (kb, cb)| {
            let rank = |k: &str, c: BinaryAssetCategory| match c {
                BinaryAssetCategory::TextureImage => 0_u8,
                BinaryAssetCategory::GltfOrObj3
                    if extract_clean_extension(k).as_deref() == Some("bin") =>
                {
                    0_u8
                }
                BinaryAssetCategory::GltfOrObj3 => 1_u8,
                _ => 2_u8,
            };
            rank(ka, *ca).cmp(&rank(kb, *cb)).then_with(|| ka.cmp(kb))
        });

        for (key, category) in matched_keys {
            let Some((mime, bytes)) = pending.remove(&key) else {
                continue;
            };
            self.failed_keys.remove(&key);
            self.asset_generation = self.asset_generation.wrapping_add(1);

            match category {
                BinaryAssetCategory::GltfOrObj3 => {
                    let ext = extract_clean_extension(&key);
                    let is_bin = ext.as_deref() == Some("bin");
                    let normalized = if is_bin {
                        bytes
                    } else {
                        normalize_obj3_bytes(bytes)
                    };
                    let canonical_ext = match ext.as_deref() {
                        Some("obj3") => Some("glb"),
                        Some("glb" | "gltf" | "bin") => None,
                        _ => canonical_extension_from_mime_or_path(&key, &mime).or(Some("glb")),
                    };
                    let rel_path = sanitize_mem_rel_path(&key, canonical_ext);
                    let rel_str = rel_path_to_slash_string(&rel_path);
                    self.mem_asset_lens.insert(key.clone(), normalized.len());
                    self.mem_dir.insert_asset(&rel_path, normalized);

                    let mem_uri = format!("mem://{rel_str}");
                    self.key_to_mem_uri.insert(key.clone(), mem_uri.clone());

                    if !is_bin && let Some(server) = asset_server {
                        let handle = load_gltf_with_gpu_textures(
                            server,
                            mem_uri,
                            RenderAssetUsages::MAIN_WORLD | RenderAssetUsages::RENDER_WORLD,
                        );
                        self.pending_mem_evictions
                            .insert(rel_path, PendingMemEviction::Gltf(handle.id()));
                        self.active_async_keys
                            .insert(key.clone(), AsyncDecodeHandles::Gltf(handle.id()));
                        self.set_key_decode_state(key.clone(), AssetDecodeState::Loading);
                        self.gltf_handles.insert(key, handle);
                    } else {
                        self.active_async_keys.remove(&key);
                        self.set_key_decode_state(key, AssetDecodeState::Loaded);
                    }
                }
                BinaryAssetCategory::TextureImage => {
                    let ext = extract_clean_extension(&key);
                    let canonical_ext = match ext.as_deref() {
                        Some("png" | "jpg" | "jpeg" | "webp" | "ktx2") => None,
                        _ => canonical_extension_from_mime_or_path(&key, &mime),
                    };
                    let base_rel_path = sanitize_mem_rel_path(&key, canonical_ext);
                    let gpu_srgb_path = base_rel_path.clone();
                    let gpu_linear_path = PathBuf::from("__linear__").join(&base_rel_path);
                    let cpu_srgb_path = PathBuf::from("__cpu__").join(&base_rel_path);
                    let cpu_linear_path = PathBuf::from("__cpu_linear__").join(&base_rel_path);

                    let hint = classify_rgba_texture_hint(&key);
                    let (needs_srgb, needs_linear, needs_cpu_readback) =
                        self.resolve_rgba_spaces(&key, hint);
                    let asset_usage = if needs_cpu_readback {
                        RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD
                    } else {
                        RenderAssetUsages::RENDER_WORLD
                    };
                    let (rel_path, linear_rel_path, stale_srgb_path, stale_linear_path) =
                        if needs_cpu_readback {
                            (
                                cpu_srgb_path,
                                cpu_linear_path,
                                gpu_srgb_path,
                                gpu_linear_path,
                            )
                        } else {
                            (
                                gpu_srgb_path,
                                gpu_linear_path,
                                cpu_srgb_path,
                                cpu_linear_path,
                            )
                        };
                    let rel_str = rel_path_to_slash_string(&rel_path);
                    let linear_rel_str = rel_path_to_slash_string(&linear_rel_path);

                    self.mem_dir.remove_asset(&stale_srgb_path);
                    self.pending_mem_evictions.remove(&stale_srgb_path);
                    self.mem_dir.remove_asset(&stale_linear_path);
                    self.pending_mem_evictions.remove(&stale_linear_path);

                    self.mem_asset_lens.insert(key.clone(), bytes.len());
                    if needs_srgb && needs_linear {
                        let shared_bytes = Arc::new(bytes);
                        self.mem_dir
                            .insert_asset(&rel_path, Value::Vec(Arc::clone(&shared_bytes)));
                        self.mem_dir
                            .insert_asset(&linear_rel_path, Value::Vec(shared_bytes));
                    } else if needs_srgb {
                        self.mem_dir.insert_asset(&rel_path, bytes);
                        self.mem_dir.remove_asset(&linear_rel_path);
                        self.pending_mem_evictions.remove(&linear_rel_path);
                        self.image_handles_linear.remove(&key);
                    } else if needs_linear {
                        self.mem_dir.insert_asset(&linear_rel_path, bytes);
                        self.mem_dir.remove_asset(&rel_path);
                        self.pending_mem_evictions.remove(&rel_path);
                        self.image_handles_srgb.remove(&key);
                    }

                    let mem_uri = format!("mem://{rel_str}");
                    let linear_mem_uri = format!("mem://{linear_rel_str}");
                    if needs_srgb {
                        self.key_to_mem_uri.insert(key.clone(), mem_uri.clone());
                    } else if needs_linear {
                        self.key_to_mem_uri
                            .insert(key.clone(), linear_mem_uri.clone());
                    }

                    if !has_pending_rgba(&key) {
                        if let Some(h) = self.rgba_images.remove(&key) {
                            self.rgba_id_revisions.remove(&h.id());
                            self.rgba_fingerprints.remove(&h.id());
                        }
                        if let Some(h) = self.rgba_images_linear.remove(&key) {
                            self.rgba_id_revisions.remove(&h.id());
                            self.rgba_fingerprints.remove(&h.id());
                        }
                        self.rgba_revisions.remove(&key);
                    }
                    if let Some(server) = asset_server {
                        let mut spawned_ids = Vec::with_capacity(2);
                        if needs_srgb {
                            let srgb: Handle<Image> = server
                                .load_builder()
                                .with_settings(move |settings: &mut ImageLoaderSettings| {
                                    settings.is_srgb = true;
                                    settings.asset_usage = asset_usage;
                                    settings.sampler =
                                        ImageSampler::Descriptor(repeat_linear_sampler_descriptor(
                                            ImageSamplerDescriptor::linear().anisotropy_clamp,
                                        ));
                                })
                                .load(mem_uri);
                            spawned_ids.push(srgb.id());
                            self.pending_mem_evictions
                                .insert(rel_path, PendingMemEviction::Image(srgb.id()));
                            self.image_handles_srgb.insert(key.clone(), srgb);
                        }
                        if needs_linear {
                            let linear: Handle<Image> = server
                                .load_builder()
                                .with_settings(move |settings: &mut ImageLoaderSettings| {
                                    settings.is_srgb = false;
                                    settings.asset_usage = asset_usage;
                                    settings.sampler =
                                        ImageSampler::Descriptor(repeat_linear_sampler_descriptor(
                                            ImageSamplerDescriptor::linear().anisotropy_clamp,
                                        ));
                                })
                                .load(linear_mem_uri);
                            spawned_ids.push(linear.id());
                            self.pending_mem_evictions
                                .insert(linear_rel_path, PendingMemEviction::Image(linear.id()));
                            self.image_handles_linear.insert(key.clone(), linear);
                        }
                        if spawned_ids.is_empty() {
                            self.active_async_keys.remove(&key);
                            self.set_key_decode_state(key, AssetDecodeState::Loaded);
                        } else {
                            self.active_async_keys
                                .insert(key.clone(), AsyncDecodeHandles::Images(spawned_ids));
                            self.set_key_decode_state(key, AssetDecodeState::Loading);
                        }
                    } else {
                        self.active_async_keys.remove(&key);
                        self.set_key_decode_state(key, AssetDecodeState::Loaded);
                    }
                }
                BinaryAssetCategory::GeometryBlob => {
                    self.geometry_blob_lens.insert(key.clone(), bytes.len());
                    self.geometry_blobs.insert(key.clone(), Arc::new(bytes));
                    self.active_async_keys.remove(&key);
                    self.set_key_decode_state(key, AssetDecodeState::Loaded);
                }
                BinaryAssetCategory::JsonOrGeoJson => {
                    self.json_blobs.insert(key.clone(), Arc::new(bytes));
                    self.active_async_keys.remove(&key);
                    self.set_key_decode_state(key, AssetDecodeState::Loaded);
                }
                BinaryAssetCategory::Tiles3dPayload => {
                    self.tiles3d_blobs.insert(key.clone(), Arc::new(bytes));
                    self.active_async_keys.remove(&key);
                    self.set_key_decode_state(key, AssetDecodeState::Loaded);
                }
                BinaryAssetCategory::Lut
                | BinaryAssetCategory::Hdr
                | BinaryAssetCategory::Unsupported => {}
            }
        }
    }

    /// Resolves a cached `Handle<Gltf>` for `key`, if ingested and loaded via `AssetServer`.
    #[must_use]
    pub fn resolve_gltf(&self, key: &str) -> Option<&Handle<Gltf>> {
        self.gltf_handles.get(key)
    }

    /// Resolves a cached `Handle<Image>` for `key` (checking RGBA mirrors then sRGB/linear handles).
    #[must_use]
    pub fn resolve_image(&self, key: &str, linear: bool) -> Option<Handle<Image>> {
        if linear {
            if let Some(handle) = self.rgba_images_linear.get(key) {
                return Some(handle.clone());
            }
            return self.image_handles_linear.get(key).cloned();
        }
        if let Some(handle) = self.rgba_images.get(key) {
            return Some(handle.clone());
        }
        self.image_handles_srgb.get(key).cloned()
    }

    /// Resolves a browser-decoded sRGB RGBA `Handle<Image>` for `key`, if registered.
    #[must_use]
    pub fn resolve_srgb_rgba_handle(&self, key: &str) -> Option<&Handle<Image>> {
        self.rgba_images.get(key)
    }

    /// Ensures a GPU-only `Rgba8UnormSrgb` image shell (`data: None`, `COPY_DST | RENDER_ATTACHMENT`)
    /// exists under `key` for zero-copy `wgpu::Queue::copy_external_image_to_texture` uploads.
    ///
    /// Reuses the existing `Handle<Image>` untouched when dimensions and format match so Bevy does
    /// not recreate the underlying GPU texture on every video frame.
    pub fn upsert_external_gpu_image(
        &mut self,
        key: &str,
        width: u32,
        height: u32,
        images: &mut Assets<Image>,
    ) -> Handle<Image> {
        let width = width.max(1);
        let height = height.max(1);
        let format = TextureFormat::Rgba8UnormSrgb;
        let usage = TextureUsages::TEXTURE_BINDING
            | TextureUsages::COPY_DST
            | TextureUsages::RENDER_ATTACHMENT;
        let sampler_desc = linear_sampler_descriptor(ImageAddressMode::ClampToEdge, 1);
        let asset_usage = RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD;
        let size = Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        };

        let is_new_key = !self.rgba_revisions.contains_key(key);
        let handle = if let Some(existing) = self.rgba_images.get(key).cloned()
            && let Some(img) = images.get(&existing)
        {
            let matches_existing = img.texture_descriptor.size == size
                && img.texture_descriptor.format == format
                && img.texture_descriptor.dimension == TextureDimension::D2
                && img.texture_descriptor.mip_level_count == 1
                && img.texture_descriptor.sample_count == 1
                && img.texture_descriptor.usage == usage
                && img.asset_usage == asset_usage
                && img.data.is_none()
                && matches!(&img.sampler, ImageSampler::Descriptor(desc) if *desc == sampler_desc);
            if !matches_existing && let Some(mut img_mut) = images.get_mut(&existing) {
                img_mut.texture_descriptor.size = size;
                img_mut.texture_descriptor.format = format;
                img_mut.texture_descriptor.dimension = TextureDimension::D2;
                img_mut.texture_descriptor.mip_level_count = 1;
                img_mut.texture_descriptor.sample_count = 1;
                img_mut.texture_descriptor.usage = usage;
                img_mut.data_order = TextureDataOrder::LayerMajor;
                img_mut.sampler = ImageSampler::Descriptor(sampler_desc);
                img_mut.asset_usage = asset_usage;
                img_mut.data = None;
            }
            existing
        } else {
            let mut img = Image::new_uninit(size, TextureDimension::D2, format, asset_usage);
            img.texture_descriptor.usage = usage;
            img.sampler = ImageSampler::Descriptor(sampler_desc);
            let handle = images.add(img);
            self.rgba_images.insert(key.to_owned(), handle.clone());
            self.asset_generation = self.asset_generation.wrapping_add(1);
            handle
        };

        self.rgba_fingerprints.remove(&handle.id());
        if is_new_key {
            self.asset_generation = self.asset_generation.wrapping_add(1);
        }
        let next_rev = *self
            .rgba_revisions
            .entry(key.to_owned())
            .and_modify(|rev| *rev = rev.wrapping_add(1).max(1))
            .or_insert(1);
        self.rgba_id_revisions.insert(handle.id(), next_rev);
        handle
    }

    /// Resolves a browser-decoded RGBA `Handle<Image>` together with its monotonic frame revision.
    #[must_use]
    pub fn resolve_rgba_with_revision(&self, key: &str) -> Option<(&Handle<Image>, u64)> {
        let handle = self
            .rgba_images
            .get(key)
            .or_else(|| self.rgba_images_linear.get(key))?;
        let rev = self.rgba_revisions.get(key).copied().unwrap_or(1);
        Some((handle, rev))
    }

    /// Returns the monotonic upload revision for a browser-decoded RGBA [`AssetId<Image>`], if tracked.
    #[must_use]
    pub fn rgba_revision_for_id(&self, id: AssetId<Image>) -> Option<u64> {
        self.rgba_id_revisions.get(&id).copied()
    }

    /// Returns `true` when at least one browser-decoded dynamic RGBA texture is currently tracked.
    #[must_use]
    pub fn has_dynamic_rgba_textures(&self) -> bool {
        !self.rgba_id_revisions.is_empty()
    }

    /// Resolves the canonical `mem://...` URI for `key`.
    #[must_use]
    pub fn resolve_mem_uri(&self, key: &str) -> Option<&str> {
        self.key_to_mem_uri.get(key).map(String::as_str)
    }

    /// Returns the original byte length recorded when `key` was staged in `mem_dir`
    /// (retained even after raw bytes are evicted once loaded into `AssetServer`).
    #[must_use]
    pub fn mem_asset_byte_len(&self, key: &str) -> Option<usize> {
        self.mem_asset_lens.get(key).copied()
    }

    /// Evicts raw bytes from `mem_dir` for `Gltf` and `Image` assets that have finished loading
    /// (or failed) in `asset_server`, and updates tracked async decode states in O(1) when idle.
    pub fn evict_loaded_mem_assets(&mut self, asset_server: &AssetServer) -> usize {
        if !self.active_async_keys.is_empty() {
            let mut settled: Vec<(String, AssetDecodeState)> = Vec::new();
            for (key, handles) in &self.active_async_keys {
                let next_state = match handles {
                    AsyncDecodeHandles::Gltf(id) => {
                        if matches!(asset_server.get_load_state(*id), Some(LoadState::Failed(_)))
                            || matches!(
                                asset_server.get_recursive_dependency_load_state(*id),
                                Some(RecursiveDependencyLoadState::Failed(_))
                            )
                        {
                            Some(AssetDecodeState::Failed)
                        } else if matches!(
                            asset_server.get_recursive_dependency_load_state(*id),
                            Some(RecursiveDependencyLoadState::Loaded)
                        ) {
                            Some(AssetDecodeState::Loaded)
                        } else {
                            None
                        }
                    }
                    AsyncDecodeHandles::Images(ids) => {
                        if ids.iter().any(|id| {
                            matches!(asset_server.get_load_state(*id), Some(LoadState::Failed(_)))
                        }) {
                            Some(AssetDecodeState::Failed)
                        } else if ids.iter().all(|id| {
                            matches!(asset_server.get_load_state(*id), Some(LoadState::Loaded))
                        }) {
                            Some(AssetDecodeState::Loaded)
                        } else {
                            None
                        }
                    }
                };
                if let Some(state) = next_state {
                    settled.push((key.clone(), state));
                }
            }
            for (key, state) in settled {
                self.active_async_keys.remove(&key);
                if state == AssetDecodeState::Failed {
                    self.failed_keys.insert(key.clone());
                } else {
                    self.failed_keys.remove(&key);
                }
                self.set_key_decode_state(key, state);
            }
        }

        if self.pending_mem_evictions.is_empty() {
            return 0;
        }
        let mut evicted = 0_usize;
        self.pending_mem_evictions.retain(|rel_path, target| {
            let ready = match *target {
                PendingMemEviction::Gltf(id) => {
                    matches!(asset_server.get_load_state(id), Some(LoadState::Failed(_)))
                        || matches!(
                            asset_server.get_recursive_dependency_load_state(id),
                            Some(
                                RecursiveDependencyLoadState::Loaded
                                    | RecursiveDependencyLoadState::Failed(_)
                            )
                        )
                }
                PendingMemEviction::Image(id) => matches!(
                    asset_server.get_load_state(id),
                    Some(LoadState::Loaded | LoadState::Failed(_))
                ),
            };
            if ready {
                self.mem_dir.remove_asset(rel_path);
                evicted += 1;
                false
            } else {
                true
            }
        });
        evicted
    }

    /// Returns cached `.obj`/`.stl`/`.ply`/`.splat` bytes for `key`.
    #[must_use]
    pub fn get_geometry_blob(&self, key: &str) -> Option<&[u8]> {
        self.geometry_blobs.get(key).map(|v| v.as_slice())
    }

    /// Returns the byte length of a geometry blob (retained after raw bytes are evicted
    /// once decoded into `ModelsMeshCache` so fingerprinting and telemetry remain stable).
    #[must_use]
    pub fn geometry_blob_len(&self, key: &str) -> Option<usize> {
        self.geometry_blob_lens
            .get(key)
            .copied()
            .or_else(|| self.geometry_blobs.get(key).map(|v| v.len()))
    }

    /// Evicts raw geometry bytes for `key` after decoding into `ModelsMeshCache`,
    /// preserving its recorded byte length for fingerprinting and telemetry.
    pub fn evict_geometry_blob(&mut self, key: &str) -> bool {
        if let Some(bytes) = self.geometry_blobs.remove(key) {
            self.geometry_blob_lens
                .entry(key.to_owned())
                .or_insert(bytes.len());
            true
        } else {
            false
        }
    }

    /// Returns cached `.json`/`.geojson` bytes for `key`.
    #[must_use]
    pub fn get_json_blob(&self, key: &str) -> Option<&[u8]> {
        self.json_blobs.get(key).map(|v| v.as_slice())
    }

    /// Returns cached `.b3dm`/`.pnts`/`.i3dm`/`.cmpt` bytes for `key`.
    #[must_use]
    pub fn get_tiles3d_blob(&self, key: &str) -> Option<&[u8]> {
        self.tiles3d_blobs.get(key).map(|v| v.as_slice())
    }

    /// Removes and takes ownership of a cached 3D Tiles blob without cloning when uniquely owned.
    pub fn take_tiles3d_blob(&mut self, key: &str) -> Option<Vec<u8>> {
        self.tiles3d_blobs
            .remove(key)
            .map(|arc| Arc::try_unwrap(arc).unwrap_or_else(|shared| (*shared).clone()))
    }

    /// Returns `true` if `key` was classified as unsupported or failed downstream decoding.
    #[must_use]
    pub fn is_failed(&self, key: &str) -> bool {
        self.failed_keys.contains(key)
    }

    fn adjust_decode_count(&mut self, state: AssetDecodeState, delta: i32) {
        let counter = match state {
            AssetDecodeState::Loading => &mut self.decode_loading_count,
            AssetDecodeState::Loaded => &mut self.decode_loaded_count,
            AssetDecodeState::Failed => &mut self.decode_failed_count,
        };
        if delta >= 0 {
            *counter = counter.saturating_add(delta as u32);
        } else {
            *counter = counter.saturating_sub(delta.unsigned_abs());
        }
    }

    fn set_key_decode_state(&mut self, key: String, state: AssetDecodeState) {
        let prev = self.key_decode_states.get(&key).copied();
        if prev != Some(state) {
            if let Some(old) = prev {
                self.adjust_decode_count(old, -1);
            }
            self.adjust_decode_count(state, 1);
            self.key_decode_states.insert(key, state);
            self.decode_revision = self.decode_revision.wrapping_add(1);
        }
    }

    /// Marks `key` as loaded (used for synchronous external registries such as LUT / HDR loaders).
    pub fn mark_loaded(&mut self, key: &str) {
        self.active_async_keys.remove(key);
        self.failed_keys.remove(key);
        self.set_key_decode_state(key.to_owned(), AssetDecodeState::Loaded);
    }

    /// Marks `key` as failed so sibling consumers fail fast after a corrupt raw blob is evicted.
    pub fn mark_failed(&mut self, key: &str) {
        self.active_async_keys.remove(key);
        self.failed_keys.insert(key.to_owned());
        self.set_key_decode_state(key.to_owned(), AssetDecodeState::Failed);
    }

    /// Returns the tracked decode lifecycle state for `key`, if known.
    #[must_use]
    pub fn key_decode_state(&self, key: &str) -> Option<AssetDecodeState> {
        self.key_decode_states.get(key).copied()
    }

    /// Returns the map of tracked key decode states.
    #[must_use]
    pub fn key_decode_states(&self) -> &HashMap<String, AssetDecodeState> {
        &self.key_decode_states
    }

    /// Summarizes tracked decode counts and revision in O(1) for host progress reporting.
    #[must_use]
    pub fn decode_summary(&self) -> AssetDecodeSummary {
        let loading = self.decode_loading_count;
        let loaded = self.decode_loaded_count;
        let failed = self.decode_failed_count;
        AssetDecodeSummary {
            loading,
            loaded,
            failed,
            total: loading.saturating_add(loaded).saturating_add(failed),
            revision: self.decode_revision,
        }
    }
}

/// Loads a `mem://` glTF/GLB asset with embedded and referenced textures retained only in
/// `RenderWorld` (`GltfLoaderSettings::load_materials = RenderAssetUsages::RENDER_WORLD`) so Bevy
/// drops decoded CPU pixel buffers after GPU upload, while leaving mesh retention to the caller.
pub(crate) fn load_gltf_with_gpu_textures(
    asset_server: &AssetServer,
    uri: String,
    load_meshes: RenderAssetUsages,
) -> Handle<Gltf> {
    asset_server
        .load_builder()
        .with_settings(move |settings: &mut GltfLoaderSettings| {
            settings.load_materials = RenderAssetUsages::RENDER_WORLD;
            settings.load_meshes = load_meshes;
        })
        .load(uri)
}

/// Bevy system evicting raw `mem://` asset bytes once `AssetServer` finishes loading them.
pub fn evict_loaded_mem_assets_system(
    asset_server: Option<Res<AssetServer>>,
    mut binary_hub: ResMut<BinaryAssetHub>,
) {
    if let Some(server) = asset_server.as_deref() {
        binary_hub.evict_loaded_mem_assets(server);
    }
}

/// Estimates tightly packed GPU texture bytes for a single-layer 2D [`Image`] from its
/// `texture_descriptor` (`size`, `format`, `mip_level_count`, `sample_count`).
///
/// Returns `0` for zero-sized descriptors, `mip_level_count == 0`, or multi-aspect formats without
/// a single [`TextureFormat::block_copy_size`]. Uses saturating arithmetic so degenerate
/// descriptors cannot overflow (including on `wasm32`).
#[must_use]
fn estimate_2d_image_gpu_bytes(image: &Image) -> usize {
    let desc = &image.texture_descriptor;
    let width = desc.size.width;
    let height = desc.size.height;
    if width == 0 || height == 0 || desc.mip_level_count == 0 {
        return 0;
    }
    let Some(block_bytes) = desc.format.block_copy_size(None) else {
        return 0;
    };
    let (block_w, block_h) = desc.format.block_dimensions();
    let block_w = block_w.max(1);
    let block_h = block_h.max(1);
    let block_bytes = usize::try_from(block_bytes).unwrap_or(usize::MAX);
    let max_mips = width.max(height).ilog2().saturating_add(1);
    let mip_count = desc.mip_level_count.min(max_mips);

    let mut total: usize = 0;
    for level in 0..mip_count {
        let mip_w = (width >> level).max(1);
        let mip_h = (height >> level).max(1);
        let blocks_x = usize::try_from(mip_w.div_ceil(block_w)).unwrap_or(usize::MAX);
        let blocks_y = usize::try_from(mip_h.div_ceil(block_h)).unwrap_or(usize::MAX);
        let level_bytes = blocks_x
            .saturating_mul(blocks_y)
            .saturating_mul(block_bytes);
        total = total.saturating_add(level_bytes);
    }

    let samples = usize::try_from(desc.sample_count.max(1)).unwrap_or(usize::MAX);
    total.saturating_mul(samples)
}

/// Computes user-scene 2D texture dimensions and byte footprint for telemetry,
/// excluding engine built-in procedural textures, `egui` managed atlases, GPU render targets,
/// and non-2D/cubemap textures (3D LUTs, skyboxes).
///
/// For `RenderAssetUsages::RENDER_WORLD` images whose CPU `data` has already been moved out by
/// Bevy's `GpuImage::take_gpu_data` (leaving the `Image` shell and `texture_descriptor` alive in
/// `Assets<Image>` until the last handle drops), GPU bytes are estimated from `texture_descriptor`
/// without retaining CPU pixels. `MAIN_WORLD`-only metadata shells (such as `Map3dDem`) with
/// `data: None` remain `0` bytes.
#[must_use]
pub fn compute_scene_image_telemetry_stats(
    images: &Assets<Image>,
    egui_managed: Option<&bevy_egui::EguiManagedTextures>,
    binary_hub: Option<&BinaryAssetHub>,
) -> (u32, usize) {
    let egui_ids: HashSet<AssetId<Image>> = egui_managed
        .map(|m| m.0.values().map(|t| t.handle.id()).collect())
        .unwrap_or_default();
    let default_id = AssetId::<Image>::default();
    let mut max_px: u32 = 0;
    let mut img_bytes: usize = 0;
    for (asset_id, image) in images.iter() {
        if asset_id == default_id
            || egui_ids.contains(&asset_id)
            || binary_hub.is_some_and(|hub| hub.is_builtin_image_id(asset_id))
            || image
                .texture_descriptor
                .usage
                .contains(TextureUsages::RENDER_ATTACHMENT)
            || image.texture_descriptor.dimension != TextureDimension::D2
            || image.texture_descriptor.size.depth_or_array_layers != 1
        {
            continue;
        }
        let size = image.size();
        max_px = max_px.max(size.x).max(size.y);
        if let Some(data) = &image.data {
            img_bytes = img_bytes.saturating_add(data.len());
        } else if image.asset_usage == RenderAssetUsages::RENDER_WORLD {
            img_bytes = img_bytes.saturating_add(estimate_2d_image_gpu_bytes(image));
        }
    }
    (max_px, img_bytes)
}

#[cfg(test)]
pub(crate) fn build_test_gltf_and_glb_fixtures() -> (Vec<u8>, Vec<u8>, Vec<u8>, Vec<u8>) {
    const PNG_1X1: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
        0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8,
        0xcf, 0xc0, 0xf0, 0x1f, 0x00, 0x05, 0x00, 0x01, 0xff, 0x89, 0x99, 0x3d, 0x1d, 0x00, 0x00,
        0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];
    let positions: [f32; 9] = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    let mut pos_bytes = Vec::with_capacity(36);
    for v in positions {
        pos_bytes.extend_from_slice(&v.to_le_bytes());
    }

    let png_len = PNG_1X1.len();
    let total_bin_len = pos_bytes.len() + png_len;
    let glb_json = format!(
        r#"{{"asset":{{"version":"2.0"}},"scene":0,"scenes":[{{"nodes":[0]}}],"nodes":[{{"mesh":0}}],"meshes":[{{"primitives":[{{"attributes":{{"POSITION":0}},"material":0}}]}}],"materials":[{{"pbrMetallicRoughness":{{"baseColorTexture":{{"index":0}}}}}}],"textures":[{{"source":0}}],"images":[{{"bufferView":1,"mimeType":"image/png"}}],"accessors":[{{"bufferView":0,"componentType":5126,"count":3,"type":"VEC3","min":[0,0,0],"max":[1,1,0]}}],"bufferViews":[{{"buffer":0,"byteOffset":0,"byteLength":36,"target":34962}},{{"buffer":0,"byteOffset":36,"byteLength":{png_len}}}],"buffers":[{{"byteLength":{total_bin_len}}}]}}"#
    );
    let mut json_chunk = glb_json.into_bytes();
    while !json_chunk.len().is_multiple_of(4) {
        json_chunk.push(b' ');
    }
    let mut bin_chunk = Vec::with_capacity(total_bin_len + 4);
    bin_chunk.extend_from_slice(&pos_bytes);
    bin_chunk.extend_from_slice(PNG_1X1);
    while !bin_chunk.len().is_multiple_of(4) {
        bin_chunk.push(0);
    }

    let glb_total = 12 + 8 + json_chunk.len() + 8 + bin_chunk.len();
    let mut glb = Vec::with_capacity(glb_total);
    glb.extend_from_slice(b"glTF");
    glb.extend_from_slice(&2_u32.to_le_bytes());
    glb.extend_from_slice(&(glb_total as u32).to_le_bytes());
    glb.extend_from_slice(&(json_chunk.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x4E4F_534A_u32.to_le_bytes());
    glb.extend_from_slice(&json_chunk);
    glb.extend_from_slice(&(bin_chunk.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x004E_4942_u32.to_le_bytes());
    glb.extend_from_slice(&bin_chunk);

    let gltf_json = br#"{"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],"meshes":[{"primitives":[{"attributes":{"POSITION":0},"material":0}]}],"materials":[{"pbrMetallicRoughness":{"baseColorTexture":{"index":0}}}],"textures":[{"source":0}],"images":[{"uri":"albedo.png"}],"accessors":[{"bufferView":0,"componentType":5126,"count":3,"type":"VEC3","min":[0,0,0],"max":[1,1,0]}],"bufferViews":[{"buffer":0,"byteOffset":0,"byteLength":36,"target":34962}],"buffers":[{"uri":"model.bin","byteLength":36}]}"#.to_vec();

    (glb, gltf_json, pos_bytes, PNG_1X1.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_mem_rel_path_handles_edge_cases_without_panicking() {
        assert_eq!(sanitize_mem_rel_path("", None), PathBuf::from("asset"));
        assert_eq!(sanitize_mem_rel_path("/", None), PathBuf::from("asset"));
        assert_eq!(
            sanitize_mem_rel_path("///", Some("glb")),
            PathBuf::from("asset.glb")
        );
        assert_eq!(
            sanitize_mem_rel_path("/kits/assets/tree.obj3?v=2#frag", Some("glb")),
            PathBuf::from("kits/assets/tree.glb")
        );
        assert_eq!(
            sanitize_mem_rel_path("https://example.com:8443/models/car.gltf?t=1", None),
            PathBuf::from("remote/example.com_8443/models/car.gltf")
        );
        assert_eq!(
            sanitize_mem_rel_path("/a/../b/./tex.png", None),
            PathBuf::from("a/b/tex.png")
        );
    }

    #[test]
    fn normalize_obj3_bytes_rewrites_obj3_magic_header_only() {
        let obj3 = b"obj3\x02\x00\x00\x00rest".to_vec();
        let fixed = normalize_obj3_bytes(obj3);
        assert!(fixed.starts_with(b"glTF\x02\x00\x00\x00rest"));

        let glb = b"glTF\x02\x00\x00\x00rest".to_vec();
        assert_eq!(normalize_obj3_bytes(glb.clone()), glb);
    }

    #[test]
    fn ingest_pending_assets_routes_categories_and_preserves_luts_hdrs_and_rgba() {
        let dir = Dir::default();
        let mut hub = BinaryAssetHub::with_dir(dir.clone());
        let mut images = Assets::<Image>::default();

        let mut pending = HashMap::new();
        pending.insert(
            "/kits/assets/box.obj3?raw=1".to_owned(),
            (
                "application/octet-stream".to_owned(),
                b"obj3\x02\x00\x00\x00payload".to_vec(),
            ),
        );
        pending.insert(
            "/api/project-assets/albedo.png".to_owned(),
            ("image/png".to_owned(), vec![1, 2, 3, 4]),
        );
        pending.insert(
            "/api/project-assets/mesh.obj".to_owned(),
            ("model/obj".to_owned(), b"v 0 0 0\n".to_vec()),
        );
        pending.insert(
            "/api/project-assets/buildings.geojson".to_owned(),
            (
                "application/geo+json".to_owned(),
                b"{\"type\":\"FeatureCollection\"}".to_vec(),
            ),
        );
        pending.insert(
            "/api/project-assets/tile.b3dm".to_owned(),
            (
                "application/octet-stream".to_owned(),
                b"b3dm\x01\x00\x00\x00".to_vec(),
            ),
        );
        pending.insert(
            "/kits/assets/grade.cube".to_owned(),
            ("text/plain".to_owned(), b"LUT_3D_SIZE 2".to_vec()),
        );
        pending.insert(
            "/kits/assets/sky.hdr".to_owned(),
            ("image/vnd.radiance".to_owned(), b"#?RADIANCE".to_vec()),
        );

        let mut pending_rgba = HashMap::new();
        pending_rgba.insert("ui-tex".to_owned(), (2, 2, vec![255; 16]));

        hub.ingest_pending_assets(&mut pending, &pending_rgba, None, &mut images);

        // .cube and .hdr must remain untouched in pending_binary_assets
        assert!(pending.contains_key("/kits/assets/grade.cube"));
        assert!(pending.contains_key("/kits/assets/sky.hdr"));
        assert_eq!(pending.len(), 2);

        // pending_rgba must NOT be drained
        assert!(pending_rgba.contains_key("ui-tex"));
        assert!(hub.resolve_image("ui-tex", false).is_some());

        // .obj3 normalized to glTF\x02 and mapped to .glb mem URI
        assert_eq!(
            hub.resolve_mem_uri("/kits/assets/box.obj3?raw=1"),
            Some("mem://kits/assets/box.glb")
        );
        let stored_obj3 = dir
            .get_asset(Path::new("kits/assets/box.glb"))
            .expect("obj3 written to mem dir as glb");
        assert!(
            stored_obj3
                .value()
                .starts_with(b"glTF\x02\x00\x00\x00payload")
        );

        // .png written to mem dir
        assert_eq!(
            hub.resolve_mem_uri("/api/project-assets/albedo.png"),
            Some("mem://api/project-assets/albedo.png")
        );
        assert!(
            dir.get_asset(Path::new("api/project-assets/albedo.png"))
                .is_some()
        );

        // raw blob caches populated
        assert_eq!(
            hub.get_geometry_blob("/api/project-assets/mesh.obj"),
            Some(b"v 0 0 0\n".as_slice())
        );
        assert!(
            hub.get_json_blob("/api/project-assets/buildings.geojson")
                .is_some()
        );
        assert!(
            hub.get_tiles3d_blob("/api/project-assets/tile.b3dm")
                .is_some()
        );
    }

    #[test]
    fn memory_asset_reader_source_registers_before_asset_plugin_and_loads_mem_uris() {
        use bevy::asset::{
            AssetApp, AssetMetaCheck, AssetPlugin,
            io::{AssetSourceBuilder, memory::MemoryAssetReader},
        };

        let mem_dir = Dir::default();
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
        app.insert_resource(MemoryAssetDir(mem_dir));
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin {
                meta_check: AssetMetaCheck::Never,
                ..default()
            },
            crate::TwinScene3dPlugin,
        ));
        app.init_asset::<Gltf>();
        app.init_asset::<Image>();

        let mut pending = HashMap::new();
        pending.insert(
            "/kits/assets/plant.obj3".to_owned(),
            (
                "model/gltf-binary".to_owned(),
                b"obj3\x02\x00\x00\x00".to_vec(),
            ),
        );
        pending.insert(
            "/kits/assets/albedo.png".to_owned(),
            ("image/png".to_owned(), vec![137, 80, 78, 71]),
        );

        let asset_server = app.world().resource::<AssetServer>().clone();
        let mut images = app.world_mut().resource_mut::<Assets<Image>>();
        let mut images_tmp = std::mem::take(&mut *images);
        let pending_rgba = HashMap::new();
        {
            let mut hub = app.world_mut().resource_mut::<BinaryAssetHub>();
            hub.request_rgba_spaces("/kits/assets/albedo.png", true, true);
            hub.ingest_pending_assets(
                &mut pending,
                &pending_rgba,
                Some(&asset_server),
                &mut images_tmp,
            );
        }
        *app.world_mut().resource_mut::<Assets<Image>>() = images_tmp;

        let hub = app.world().resource::<BinaryAssetHub>();
        let gltf_handle = hub
            .resolve_gltf("/kits/assets/plant.obj3")
            .expect("mem:// gltf handle queued");
        assert_eq!(
            gltf_handle.path().map(|p| p.to_string()),
            Some("mem://kits/assets/plant.glb".to_owned())
        );

        let srgb = hub
            .resolve_image("/kits/assets/albedo.png", false)
            .expect("sRGB mem:// image handle queued");
        let linear = hub
            .resolve_image("/kits/assets/albedo.png", true)
            .expect("linear mem:// image handle queued");
        assert_ne!(srgb.id(), linear.id());
        assert_eq!(
            srgb.path().map(|p| p.to_string()),
            Some("mem://kits/assets/albedo.png".to_owned())
        );
    }

    #[test]
    fn extensionless_api_project_assets_obj3_rewrites_to_glb_and_normalizes_header() {
        let dir = Dir::default();
        let mut hub = BinaryAssetHub::with_dir(dir.clone());
        let mut images = Assets::<Image>::default();
        let key = "/api/project-assets/deadbeef0001/model/gltf-binary".to_owned();

        let mut pending = HashMap::new();
        pending.insert(
            key.clone(),
            (
                "model/gltf-binary".to_owned(),
                b"obj3\x02\x00\x00\x00payload".to_vec(),
            ),
        );

        hub.ingest_pending_assets(&mut pending, &HashMap::new(), None, &mut images);

        assert!(pending.is_empty());
        assert_eq!(
            hub.resolve_mem_uri(&key),
            Some("mem://api/project-assets/deadbeef0001/model/gltf-binary.glb")
        );
        let stored = dir
            .get_asset(Path::new(
                "api/project-assets/deadbeef0001/model/gltf-binary.glb",
            ))
            .expect("extensionless model/gltf-binary written with .glb extension");
        assert!(stored.value().starts_with(b"glTF\x02\x00\x00\x00payload"));
    }

    #[test]
    fn extensionless_api_project_assets_png_loads_with_image_plugin_without_panic() {
        use bevy::{
            asset::{
                AssetApp, AssetMetaCheck, AssetPlugin, LoadState,
                io::{AssetSourceBuilder, memory::MemoryAssetReader},
            },
            image::{CompressedImageFormats, ImageLoader, ImagePlugin},
        };

        // Valid 1x1 RGBA PNG fixture.
        const PNG_1X1: &[u8] = &[
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78,
            0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0, 0x1f, 0x00, 0x05, 0x00, 0x01, 0xff, 0x89, 0x99,
            0x3d, 0x1d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
        ];

        let mem_dir = Dir::default();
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
        app.insert_resource(MemoryAssetDir(mem_dir));
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin {
                meta_check: AssetMetaCheck::Never,
                ..default()
            },
            ImagePlugin::default(),
            crate::TwinScene3dPlugin,
        ));
        app.register_asset_loader(ImageLoader::new(CompressedImageFormats::NONE));
        app.init_asset::<Gltf>();
        app.finish();
        app.cleanup();

        let key = "/api/project-assets/deadbeef0004/image/png".to_owned();
        let mut pending = HashMap::new();
        pending.insert(key.clone(), ("image/png".to_owned(), PNG_1X1.to_vec()));

        let asset_server = app.world().resource::<AssetServer>().clone();
        let mut images = app.world_mut().resource_mut::<Assets<Image>>();
        let mut images_tmp = std::mem::take(&mut *images);
        {
            let mut hub = app.world_mut().resource_mut::<BinaryAssetHub>();
            hub.request_rgba_spaces(&key, true, true);
            hub.ingest_pending_assets(
                &mut pending,
                &HashMap::new(),
                Some(&asset_server),
                &mut images_tmp,
            );
        }
        *app.world_mut().resource_mut::<Assets<Image>>() = images_tmp;

        let srgb_handle = app
            .world()
            .resource::<BinaryAssetHub>()
            .resolve_image(&key, false)
            .expect("extensionless PNG handle queued");
        assert_eq!(
            srgb_handle.path().map(|p| p.to_string()),
            Some("mem://api/project-assets/deadbeef0004/image/png.png".to_owned())
        );

        let linear_handle = app
            .world()
            .resource::<BinaryAssetHub>()
            .resolve_image(&key, true)
            .expect("extensionless linear PNG handle queued");
        assert_eq!(
            linear_handle.path().map(|p| p.to_string()),
            Some("mem://__linear__/api/project-assets/deadbeef0004/image/png.png".to_owned())
        );

        let mut load_state = None;
        let mut linear_state = None;
        for _ in 0..200 {
            app.update();
            load_state = asset_server.get_load_state(&srgb_handle);
            linear_state = asset_server.get_load_state(&linear_handle);
            if matches!(load_state, Some(LoadState::Loaded | LoadState::Failed(_)))
                && matches!(linear_state, Some(LoadState::Loaded | LoadState::Failed(_)))
            {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert!(
            matches!(load_state, Some(LoadState::Loaded)),
            "expected extensionless PNG to reach LoadState::Loaded, got {load_state:?}"
        );
        assert!(
            matches!(linear_state, Some(LoadState::Loaded)),
            "expected extensionless linear PNG to reach LoadState::Loaded, got {linear_state:?}"
        );
    }

    #[test]
    fn unsupported_binary_key_is_drained_from_pending_and_recorded_as_failed() {
        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        let bad_key = "/api/project-assets/deadbeef9999/application/octet-stream".to_owned();

        let mut pending = HashMap::new();
        pending.insert(
            bad_key.clone(),
            ("application/octet-stream".to_owned(), vec![1, 2, 3]),
        );

        hub.ingest_pending_assets(&mut pending, &HashMap::new(), None, &mut images);

        assert!(!pending.contains_key(&bad_key));
        assert!(pending.is_empty());
        assert!(hub.is_failed(&bad_key));
    }

    #[test]
    fn canonical_extension_for_mime_covers_extensionless_project_assets() {
        assert_eq!(
            canonical_extension_for_mime("model/gltf-binary"),
            Some("glb")
        );
        assert_eq!(
            canonical_extension_for_mime("model/gltf+json"),
            Some("gltf")
        );
        assert_eq!(canonical_extension_for_mime("image/png"), Some("png"));
        assert_eq!(canonical_extension_for_mime("image/jpeg"), Some("jpg"));
        assert_eq!(canonical_extension_for_mime("image/webp"), Some("webp"));
        assert_eq!(canonical_extension_for_mime("image/ktx2"), Some("ktx2"));
        assert_eq!(canonical_extension_for_mime("model/obj"), Some("obj"));
        assert_eq!(canonical_extension_for_mime("model/stl"), Some("stl"));
        assert_eq!(canonical_extension_for_mime("model/ply"), Some("ply"));
        assert_eq!(
            canonical_extension_for_mime("application/geo+json"),
            Some("geojson")
        );
        assert_eq!(
            canonical_extension_for_mime("application/json"),
            Some("json")
        );
        assert_eq!(
            classify_binary_asset(
                "/api/project-assets/abc/model/ply",
                "application/octet-stream"
            ),
            BinaryAssetCategory::GeometryBlob
        );
        assert_eq!(
            classify_binary_asset("/api/project-assets/abc/application/geo+json", ""),
            BinaryAssetCategory::JsonOrGeoJson
        );
        assert_eq!(canonical_extension_for_mime("model/splat"), Some("splat"));
        assert_eq!(
            classify_binary_asset(
                "/api/project-assets/abc/model/splat",
                "application/octet-stream"
            ),
            BinaryAssetCategory::GeometryBlob
        );
    }

    #[test]
    fn splat_octet_stream_sniff_and_rgba_video_frame_inplace_resize_work() {
        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        let splat_key = "/api/project-assets/splat01/application/octet-stream".to_owned();
        let mut pending = HashMap::new();
        pending.insert(
            splat_key.clone(),
            ("application/octet-stream".to_owned(), vec![0_u8; 64]),
        );

        let mut pending_rgba = HashMap::new();
        pending_rgba.insert("video://cam1".to_owned(), (2, 2, vec![10_u8; 16]));
        hub.ingest_pending_assets(&mut pending, &pending_rgba, None, &mut images);
        assert!(hub.get_geometry_blob(&splat_key).is_some());
        assert!(!hub.is_failed(&splat_key));

        let handle_before = hub
            .resolve_image("video://cam1", false)
            .expect("initial video frame handle");

        // Second video frame with changed dimensions updates the SAME Handle<Image> in place!
        let mut next_rgba = HashMap::new();
        next_rgba.insert("video://cam1".to_owned(), (4, 2, vec![220_u8; 32]));
        hub.ingest_pending_assets(&mut pending, &next_rgba, None, &mut images);

        let handle_after = hub
            .resolve_image("video://cam1", false)
            .expect("updated video frame handle");
        assert_eq!(handle_before, handle_after);
        let img = images.get(&handle_after).expect("image asset");
        assert_eq!(img.texture_descriptor.size.width, 4);
        assert_eq!(img.texture_descriptor.size.height, 2);
        assert_eq!(img.data.as_ref().map(Vec::len), Some(32));
    }

    #[test]
    fn builtin_shanhaibi_ground_grid_builds_full_mip_chain_and_resolves_alias() {
        use bevy::image::{ImageAddressMode, ImageSampler};

        let img = build_shanhaibi_ground_grid_image();
        assert_eq!(img.texture_descriptor.size.width, 256);
        assert_eq!(img.texture_descriptor.size.height, 256);
        assert_eq!(img.texture_descriptor.mip_level_count, 9);
        // Sum_{k=0..8} (256 >> k)^2 * 4 = 349_524 bytes
        assert_eq!(img.data.as_ref().map(Vec::len), Some(349_524));
        match &img.sampler {
            ImageSampler::Descriptor(desc) => {
                assert_eq!(desc.address_mode_u, ImageAddressMode::Repeat);
                assert_eq!(desc.address_mode_v, ImageAddressMode::Repeat);
                assert_eq!(desc.anisotropy_clamp, 8);
            }
            ImageSampler::Default => panic!("expected explicit Repeat ImageSamplerDescriptor"),
        }

        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        hub.ensure_builtin_textures(&mut images);
        let h1 = hub
            .resolve_image(BUILTIN_GROUND_GRID_URI, false)
            .expect("resources/Group 2.p_13.di registered");
        let h2 = hub
            .resolve_image(BUILTIN_GROUND_GRID_ALIAS, false)
            .expect("builtin://shanhaibi-ground-grid alias registered");
        assert_eq!(h1, h2);
        assert!(
            hub.resolve_image(BUILTIN_TERRAIN_GRASS_URI, false)
                .is_some()
        );
        assert!(
            hub.resolve_image(BUILTIN_TERRAIN_GRASS_NORMAL_URI, true)
                .is_some()
        );
        assert!(hub.resolve_image(BUILTIN_TERRAIN_LAND_URI, false).is_some());
        assert!(
            hub.resolve_image(BUILTIN_TERRAIN_LAND_NORMAL_URI, true)
                .is_some()
        );
        assert!(
            hub.resolve_image(BUILTIN_TERRAIN_DETAIL_URI, false)
                .is_some()
        );
        assert!(
            hub.resolve_image(BUILTIN_WATER_BUMP_URI, true).is_some(),
            "builtin://water-bump linear normal map must be registered"
        );
        assert!(
            hub.resolve_image(BUILTIN_MAP3D_TECH_SURFACE_URI, false)
                .is_some()
        );
        assert!(
            hub.resolve_image(BUILTIN_MAP3D_TECH_SIDE_URI, false)
                .is_some()
        );

        // Idempotent across subsequent frames even with empty pending map
        let initial_count = images.len();
        assert_eq!(initial_count, 9);
        for (_, builtin_img) in images.iter() {
            let max_dim = builtin_img
                .texture_descriptor
                .size
                .width
                .max(builtin_img.texture_descriptor.size.height);
            let max_allowed_mips = max_dim.max(1).ilog2() + 1;
            assert!(
                builtin_img.texture_descriptor.mip_level_count <= max_allowed_mips,
                "invalid mip_level_count {} for {}x{} texture (max {})",
                builtin_img.texture_descriptor.mip_level_count,
                builtin_img.texture_descriptor.size.width,
                builtin_img.texture_descriptor.size.height,
                max_allowed_mips
            );
        }
        hub.ensure_builtin_textures(&mut images);
        assert_eq!(images.len(), initial_count);
    }

    #[test]
    fn builtin_water_bump_builds_tileable_linear_normal_map_and_resolves() {
        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        hub.ensure_builtin_textures(&mut images);

        let handle = hub
            .resolve_image(BUILTIN_WATER_BUMP_URI, true)
            .expect("builtin://water-bump linear handle registered");
        assert!(
            hub.resolve_image(BUILTIN_WATER_BUMP_URI, false).is_none(),
            "water-bump normal map must only register in linear space, not sRGB"
        );
        let img = images
            .get(&handle)
            .expect("builtin://water-bump image present in Assets<Image>");
        assert_eq!(img.texture_descriptor.size.width, 256);
        assert_eq!(img.texture_descriptor.size.height, 256);
        assert_eq!(img.texture_descriptor.format, TextureFormat::Rgba8Unorm);
        assert_eq!(img.texture_descriptor.mip_level_count, 9);
        match &img.sampler {
            ImageSampler::Descriptor(desc) => {
                assert_eq!(desc.address_mode_u, ImageAddressMode::Repeat);
                assert_eq!(desc.address_mode_v, ImageAddressMode::Repeat);
            }
            ImageSampler::Default => panic!("expected explicit Repeat ImageSamplerDescriptor"),
        }
        let data = img.data.as_deref().expect("mip0 pixel payload present");
        let mip0_bytes = &data[..256 * 256 * 4];
        let (mut min_r, mut max_r) = (u8::MAX, 0_u8);
        let mut min_b = u8::MAX;
        for px in mip0_bytes.as_chunks::<4>().0 {
            min_r = min_r.min(px[0]);
            max_r = max_r.max(px[0]);
            min_b = min_b.min(px[2]);
            assert_eq!(px[3], 255, "normal map alpha channel must be opaque");
        }
        assert!(
            max_r > min_r + 10,
            "water-bump normal map must encode non-flat ripple variation (r range {min_r}..={max_r})"
        );
        assert!(
            min_b >= 160,
            "tangent-space water normals must point predominantly +Z (min b = {min_b})"
        );
    }

    #[test]
    fn pending_rgba_configures_repeat_linear_sampler_separates_srgb_and_linear_and_recovers_eviction()
     {
        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        let key = "/kits/materials/textures/brick_n.webp".to_owned();
        hub.request_rgba_spaces(&key, true, true);

        let mut pending_rgba = HashMap::new();
        pending_rgba.insert(
            key.clone(),
            (2, 1, vec![128, 128, 255, 255, 200, 140, 255, 255]),
        );
        hub.ingest_pending_assets(&mut HashMap::new(), &pending_rgba, None, &mut images);

        let srgb_h = hub
            .resolve_image(&key, false)
            .expect("sRGB RGBA handle resolved");
        let linear_h = hub
            .resolve_image(&key, true)
            .expect("linear RGBA handle resolved");
        assert_ne!(srgb_h.id(), linear_h.id());
        assert_eq!(
            hub.resolve_rgba_with_revision(&key).map(|(_, r)| r),
            Some(1)
        );

        for (handle, expected_fmt) in [
            (&srgb_h, TextureFormat::Rgba8UnormSrgb),
            (&linear_h, TextureFormat::Rgba8Unorm),
        ] {
            let img = images.get(handle).expect("image present in Assets<Image>");
            assert_eq!(img.texture_descriptor.format, expected_fmt);
            match &img.sampler {
                ImageSampler::Descriptor(desc) => {
                    assert_eq!(desc.address_mode_u, ImageAddressMode::Repeat);
                    assert_eq!(desc.address_mode_v, ImageAddressMode::Repeat);
                    assert_eq!(desc.address_mode_w, ImageAddressMode::Repeat);
                    assert_eq!(desc.mag_filter, ImageFilterMode::Linear);
                    assert_eq!(desc.min_filter, ImageFilterMode::Linear);
                    assert_eq!(desc.mipmap_filter, ImageFilterMode::Linear);
                }
                ImageSampler::Default => panic!("expected Repeat Linear sampler descriptor"),
            }
        }

        // Identical re-ingest does not allocate new assets or bump revision.
        let count_before_noop = images.len();
        hub.ingest_pending_assets(&mut HashMap::new(), &pending_rgba, None, &mut images);
        assert_eq!(images.len(), count_before_noop);
        assert_eq!(
            hub.resolve_rgba_with_revision(&key).map(|(_, r)| r),
            Some(1)
        );

        // Overwrite updates both sRGB and linear handles in-place without leaking assets.
        let mut updated = HashMap::new();
        updated.insert(key.clone(), (1, 1, vec![90, 120, 255, 255]));
        hub.ingest_pending_assets(&mut HashMap::new(), &updated, None, &mut images);
        assert_eq!(images.len(), count_before_noop);
        assert_eq!(
            hub.resolve_image(&key, false).expect("updated sRGB").id(),
            srgb_h.id()
        );
        assert_eq!(
            hub.resolve_image(&key, true).expect("updated linear").id(),
            linear_h.id()
        );
        assert_eq!(
            images
                .get(&linear_h)
                .expect("linear updated")
                .texture_descriptor
                .format,
            TextureFormat::Rgba8Unorm
        );
        assert_eq!(
            hub.resolve_rgba_with_revision(&key).map(|(_, r)| r),
            Some(2)
        );

        // Evicting the linear image and re-ingesting recovers cleanly with a fresh handle.
        assert!(images.remove(&linear_h).is_some());
        hub.ingest_pending_assets(&mut HashMap::new(), &updated, None, &mut images);
        let recovered_linear = hub
            .resolve_image(&key, true)
            .expect("recovered linear handle");
        assert_ne!(recovered_linear.id(), linear_h.id());
        assert_eq!(
            images
                .get(&recovered_linear)
                .expect("recovered image")
                .texture_descriptor
                .format,
            TextureFormat::Rgba8Unorm
        );
        assert_eq!(
            hub.resolve_rgba_with_revision(&key).map(|(_, r)| r),
            Some(3)
        );
    }

    #[test]
    fn power_of_two_rgba_builds_mip_chain_with_anisotropy_and_idempotent_reingest() {
        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        let key = "/kits/materials/textures/water_ripple_64.webp".to_owned();
        let rgba = [128_u8, 132, 255, 255].repeat(64 * 64);

        let mut pending = HashMap::new();
        pending.insert(key.clone(), (64, 64, rgba));
        hub.ingest_pending_assets(&mut HashMap::new(), &pending, None, &mut images);

        let linear_h = hub
            .resolve_image(&key, true)
            .expect("64x64 linear image handle");
        let img = images.get(&linear_h).expect("image stored");
        assert_eq!(img.texture_descriptor.mip_level_count, 7);
        assert_eq!(img.data_order, TextureDataOrder::MipMajor);
        // Full 64x64 mip chain sum: (64^2 + 32^2 + 16^2 + 8^2 + 4^2 + 2^2 + 1^2) * 4 = 21_844 bytes.
        assert_eq!(img.data.as_ref().map(Vec::len), Some(21_844));
        match &img.sampler {
            ImageSampler::Descriptor(desc) => {
                assert_eq!(desc.anisotropy_clamp, 8);
                assert_eq!(desc.address_mode_u, ImageAddressMode::Repeat);
                assert_eq!(desc.address_mode_v, ImageAddressMode::Repeat);
            }
            ImageSampler::Default => panic!("expected Repeat Linear 8x anisotropic sampler"),
        }

        // Re-ingesting identical 64x64 payload must not bump revision.
        assert_eq!(
            hub.resolve_rgba_with_revision(&key).map(|(_, r)| r),
            Some(1)
        );
        hub.ingest_pending_assets(&mut HashMap::new(), &pending, None, &mut images);
        assert_eq!(
            hub.resolve_rgba_with_revision(&key).map(|(_, r)| r),
            Some(1)
        );
    }

    #[test]
    fn map3d_textures_use_clamp_to_edge_and_skip_unused_color_space_duplicates() {
        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        let rgba = [128_u8, 128, 255, 255].repeat(64 * 64);

        let albedo_key = "/kits/map3d/textures/650000/albedo.webp".to_owned();
        let normal_key = "/kits/map3d/textures/650000/normal.webp".to_owned();
        let dem_key = "/kits/map3d/textures/650000/dem.png".to_owned();

        let mut pending = HashMap::new();
        pending.insert(albedo_key.clone(), (64, 64, rgba.clone()));
        pending.insert(normal_key.clone(), (64, 64, rgba.clone()));
        pending.insert(dem_key.clone(), (64, 64, rgba));
        hub.ingest_pending_assets(&mut HashMap::new(), &pending, None, &mut images);

        let albedo_h = hub.resolve_image(&albedo_key, false).expect("albedo srgb");
        assert!(hub.resolve_image(&albedo_key, true).is_none());
        let albedo_img = images.get(&albedo_h).expect("albedo img");
        assert_eq!(albedo_img.texture_descriptor.mip_level_count, 7);
        assert!(matches!(
            &albedo_img.sampler,
            ImageSampler::Descriptor(d) if d.address_mode_u == ImageAddressMode::ClampToEdge && d.anisotropy_clamp == 8
        ));

        let normal_h = hub.resolve_image(&normal_key, true).expect("normal linear");
        assert!(hub.resolve_image(&normal_key, false).is_none());
        let normal_img = images.get(&normal_h).expect("normal img");
        assert_eq!(normal_img.texture_descriptor.mip_level_count, 7);

        let dem_h = hub.resolve_image(&dem_key, true).expect("dem linear");
        assert!(hub.resolve_image(&dem_key, false).is_none());
        let dem_img = images.get(&dem_h).expect("dem img");
        assert_eq!(dem_img.texture_descriptor.mip_level_count, 1);
        assert_eq!(dem_img.asset_usage, RenderAssetUsages::MAIN_WORLD);

        let wt_ground_key = "/kits/whaletwin/assets/map-realistic-ground.webp".to_owned();
        let wt_hud_key = "/kits/whaletwin/assets/map-realistic-hud.webm".to_owned();
        let wt_tech_surf_key = "/kits/whaletwin/assets/map-tech-surface.webp".to_owned();
        let wt_tech_hud_key = "/kits/whaletwin/assets/map-tech-hud.webm".to_owned();
        let wt_tech_norm_key = "/kits/whaletwin/assets/map-tech-normal.webp".to_owned();
        let mut wt_pending = HashMap::new();
        wt_pending.insert(
            wt_ground_key.clone(),
            (64, 64, [64_u8; 64 * 64 * 4].to_vec()),
        );
        wt_pending.insert(wt_hud_key.clone(), (64, 64, [128_u8; 64 * 64 * 4].to_vec()));
        wt_pending.insert(
            wt_tech_surf_key.clone(),
            (64, 64, [96_u8; 64 * 64 * 4].to_vec()),
        );
        wt_pending.insert(
            wt_tech_hud_key.clone(),
            (64, 64, [112_u8; 64 * 64 * 4].to_vec()),
        );
        wt_pending.insert(
            wt_tech_norm_key.clone(),
            (64, 64, [128_u8; 64 * 64 * 4].to_vec()),
        );
        hub.ingest_pending_assets(&mut HashMap::new(), &wt_pending, None, &mut images);
        for key in [&wt_ground_key, &wt_tech_surf_key] {
            let h = hub.resolve_image(key, false).expect("whaletwin decal srgb");
            assert!(hub.resolve_image(key, true).is_none());
            let img = images.get(&h).expect("whaletwin decal img");
            assert!(img.texture_descriptor.mip_level_count > 1);
            assert!(matches!(
                &img.sampler,
                ImageSampler::Descriptor(d) if d.address_mode_u == ImageAddressMode::ClampToEdge && d.anisotropy_clamp == 8
            ));
        }
        for key in [&wt_hud_key, &wt_tech_hud_key] {
            let h = hub
                .resolve_image(key, false)
                .expect("whaletwin streaming video srgb");
            assert!(hub.resolve_image(key, true).is_none());
            let img = images.get(&h).expect("whaletwin streaming video img");
            assert_eq!(
                img.texture_descriptor.mip_level_count, 1,
                "streaming video RGBA updates must skip per-frame CPU mipmap generation",
            );
            assert!(matches!(
                &img.sampler,
                ImageSampler::Descriptor(d) if d.address_mode_u == ImageAddressMode::ClampToEdge
            ));
        }
        let tech_nh = hub
            .resolve_image(&wt_tech_norm_key, true)
            .expect("tech normal linear");
        assert!(hub.resolve_image(&wt_tech_norm_key, false).is_none());
        let tech_nimg = images.get(&tech_nh).expect("tech normal img");
        assert!(matches!(
            &tech_nimg.sampler,
            ImageSampler::Descriptor(d) if d.address_mode_u == ImageAddressMode::Repeat && d.anisotropy_clamp == 8
        ));
    }

    #[test]
    fn compute_scene_image_telemetry_stats_excludes_egui_builtins_render_targets_and_non_d2() {
        use bevy_egui::{EguiManagedTexture, EguiManagedTextures, egui};

        let mut images = Assets::<Image>::default();
        let mut hub = BinaryAssetHub::default();
        hub.ensure_builtin_textures(&mut images);

        let grass_builtin = hub
            .resolve_image(BUILTIN_TERRAIN_GRASS_URI, false)
            .expect("builtin grass");
        assert!(hub.is_builtin_image_id(grass_builtin.id()));

        let mut egui_tex = Image::new_fill(
            Extent3d {
                width: 2048,
                height: 2048,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            &[255, 255, 255, 255],
            TextureFormat::Rgba8UnormSrgb,
            RenderAssetUsages::default(),
        );
        egui_tex.data = Some(vec![0_u8; 64]);
        let egui_handle = images.add(egui_tex);
        let mut egui_managed = EguiManagedTextures::default();
        egui_managed.0.insert(
            (Entity::PLACEHOLDER, 0),
            EguiManagedTexture {
                handle: egui_handle,
                color_image: egui::ColorImage::filled([1, 1], egui::Color32::TRANSPARENT),
            },
        );

        let mut render_target = Image::new_fill(
            Extent3d {
                width: 2048,
                height: 2048,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            &[0, 0, 0, 255],
            TextureFormat::Rgba8Unorm,
            RenderAssetUsages::default(),
        );
        render_target.texture_descriptor.usage =
            TextureUsages::RENDER_ATTACHMENT | TextureUsages::TEXTURE_BINDING;
        render_target.data = Some(vec![0_u8; 32]);
        let _rt_handle = images.add(render_target);

        let mut lut_3d = Image::new_fill(
            Extent3d {
                width: 2048,
                height: 32,
                depth_or_array_layers: 32,
            },
            TextureDimension::D3,
            &[0, 0, 0, 255],
            TextureFormat::Rgba8Unorm,
            RenderAssetUsages::default(),
        );
        lut_3d.data = Some(vec![0_u8; 32]);
        let _lut_handle = images.add(lut_3d);

        let (max_px_empty, bytes_empty) =
            super::compute_scene_image_telemetry_stats(&images, Some(&egui_managed), Some(&hub));
        assert_eq!(max_px_empty, 0);
        assert_eq!(bytes_empty, 0);

        let user_bytes = vec![128_u8; 64];
        let mut pending_rgba = HashMap::new();
        pending_rgba.insert("mem://user-albedo.png".to_owned(), (2, 2, vec![128_u8; 16]));
        hub.ingest_pending_assets(&mut HashMap::new(), &pending_rgba, None, &mut images);
        let ingested_h = hub
            .resolve_image("mem://user-albedo.png", false)
            .expect("ingested user texture");
        assert!(!hub.is_builtin_image_id(ingested_h.id()));

        let mut user_2048 = Image::new_fill(
            Extent3d {
                width: 2048,
                height: 1024,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            &[255, 255, 255, 255],
            TextureFormat::Rgba8UnormSrgb,
            RenderAssetUsages::default(),
        );
        user_2048.data = Some(user_bytes);
        let _user_handle = images.add(user_2048);

        let (max_px_user, bytes_user) =
            super::compute_scene_image_telemetry_stats(&images, Some(&egui_managed), Some(&hub));
        assert_eq!(max_px_user, 2048);
        assert!(bytes_user >= 64);
    }

    #[test]
    fn streaming_video_skips_linear_mirror_and_reuses_pixel_buffer_capacity() {
        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        let key = "/api/project-assets/cam01.mp4".to_owned();

        let mut frame1 = HashMap::new();
        frame1.insert(key.clone(), (64, 64, vec![32_u8; 64 * 64 * 4]));
        hub.ingest_pending_assets(&mut HashMap::new(), &frame1, None, &mut images);

        let handle = hub
            .resolve_image(&key, false)
            .expect("streaming video sRGB handle");
        assert!(
            hub.resolve_image(&key, true).is_none(),
            "streaming video must not duplicate a linear mirror image",
        );

        let initial_ptr = images
            .get(&handle)
            .and_then(|img| img.data.as_ref())
            .map(Vec::as_ptr)
            .expect("frame1 RGBA buffer");
        assert_eq!(
            images
                .get(&handle)
                .map(|img| img.texture_descriptor.mip_level_count),
            Some(1)
        );

        let mut frame2 = HashMap::new();
        frame2.insert(key.clone(), (64, 64, vec![96_u8; 64 * 64 * 4]));
        hub.ingest_pending_assets(&mut HashMap::new(), &frame2, None, &mut images);

        let reused_ptr = images
            .get(&handle)
            .and_then(|img| img.data.as_ref())
            .map(Vec::as_ptr)
            .expect("frame2 RGBA buffer");
        assert_eq!(
            reused_ptr, initial_ptr,
            "same-dimension video updates should reuse the existing Vec buffer allocation",
        );
    }

    #[test]
    fn upsert_external_gpu_image_reuses_handle_without_cpu_pixels_and_resizes_in_place() {
        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        let key = "ext://video-1";

        let h1 = hub.upsert_external_gpu_image(key, 1280, 720, &mut images);
        let gen_after_first = hub.asset_generation();
        assert_eq!(
            hub.resolve_srgb_rgba_handle(key).map(Handle::id),
            Some(h1.id())
        );
        assert_eq!(hub.rgba_revision_for_id(h1.id()), Some(1));
        let img1 = images.get(&h1).expect("external image shell");
        assert!(
            img1.data.is_none(),
            "external GPU image must hold zero CPU pixel bytes"
        );
        assert!(img1.texture_descriptor.usage.contains(
            TextureUsages::COPY_DST
                | TextureUsages::RENDER_ATTACHMENT
                | TextureUsages::TEXTURE_BINDING
        ));
        assert_eq!(
            img1.texture_descriptor.format,
            TextureFormat::Rgba8UnormSrgb
        );

        // Same dimensions keep exact handle, zero asset_generation churn, and bump frame revision.
        let h2 = hub.upsert_external_gpu_image(key, 1280, 720, &mut images);
        assert_eq!(h1.id(), h2.id());
        assert_eq!(hub.asset_generation(), gen_after_first);
        assert_eq!(hub.rgba_revision_for_id(h1.id()), Some(2));

        // Resolution change updates dimensions in place on the same Handle<Image>.
        let h3 = hub.upsert_external_gpu_image(key, 1920, 1080, &mut images);
        assert_eq!(h1.id(), h3.id());
        let img3 = images.get(&h3).expect("resized external image shell");
        assert_eq!(img3.texture_descriptor.size.width, 1920);
        assert_eq!(img3.texture_descriptor.size.height, 1080);
        assert!(img3.data.is_none());
        assert_eq!(hub.rgba_revision_for_id(h1.id()), Some(3));
    }

    #[test]
    fn generic_rgba_allocates_single_space_and_drops_main_world_cpu_copy() {
        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        let srgb_key = "/assets/dashboard/hero_banner.png".to_owned();
        let linear_key = "/kits/materials/textures/metal_roughness.webp".to_owned();

        let mut pending = HashMap::new();
        pending.insert(srgb_key.clone(), (2, 2, vec![200_u8; 16]));
        pending.insert(linear_key.clone(), (2, 2, vec![128_u8; 16]));
        hub.ingest_pending_assets(&mut HashMap::new(), &pending, None, &mut images);

        let srgb_h = hub
            .resolve_image(&srgb_key, false)
            .expect("generic sRGB handle");
        assert!(
            hub.resolve_image(&srgb_key, true).is_none(),
            "Generic sRGB texture must not allocate a duplicate linear Image"
        );
        let srgb_img = images.get(&srgb_h).expect("sRGB image");
        assert_eq!(srgb_img.asset_usage, RenderAssetUsages::RENDER_WORLD);
        assert_eq!(
            srgb_img.texture_descriptor.format,
            TextureFormat::Rgba8UnormSrgb
        );

        let linear_h = hub
            .resolve_image(&linear_key, true)
            .expect("linear material handle");
        assert!(
            hub.resolve_image(&linear_key, false).is_none(),
            "Linear material texture must not allocate a duplicate sRGB Image"
        );
        let linear_img = images.get(&linear_h).expect("linear image");
        assert_eq!(linear_img.asset_usage, RenderAssetUsages::RENDER_WORLD);
        assert_eq!(
            linear_img.texture_descriptor.format,
            TextureFormat::Rgba8Unorm
        );

        // Builtin procedural textures must also use RENDER_WORLD so GPU upload frees CPU RAM.
        let grid_h = hub
            .resolve_image(BUILTIN_GROUND_GRID_URI, false)
            .expect("builtin ground grid");
        assert_eq!(
            images.get(&grid_h).expect("grid img").asset_usage,
            RenderAssetUsages::RENDER_WORLD
        );
    }

    #[test]
    fn fingerprint_dedup_survives_render_world_extraction_and_detects_real_changes() {
        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        let key = "/assets/ui/card_bg.webp".to_owned();
        let rgba_v1 = vec![10, 20, 30, 255, 40, 50, 60, 255];

        let mut pending = HashMap::new();
        pending.insert(key.clone(), (2, 1, rgba_v1));
        hub.ingest_pending_assets(&mut HashMap::new(), &pending, None, &mut images);

        let handle = hub.resolve_image(&key, false).expect("handle");
        assert_eq!(
            hub.resolve_rgba_with_revision(&key).map(|(_, r)| r),
            Some(1)
        );

        // Simulate Bevy RenderAssetUsages::RENDER_WORLD extraction (`GpuImage::take_gpu_data`).
        images.get_mut(&handle).expect("extracted image").data = None;

        // Re-ingesting identical RGBA must deduplicate via fingerprint and NOT repopulate `data`
        // or bump revision.
        hub.ingest_pending_assets(&mut HashMap::new(), &pending, None, &mut images);
        assert_eq!(
            hub.resolve_rgba_with_revision(&key).map(|(_, r)| r),
            Some(1)
        );
        assert!(
            images.get(&handle).expect("still present").data.is_none(),
            "identical re-ingest after GPU extraction must remain a zero-write no-op"
        );

        // Changing even a single byte must miss the fingerprint, repopulate `data`, and bump revision.
        let mut pending_v2 = HashMap::new();
        pending_v2.insert(key.clone(), (2, 1, vec![10, 20, 31, 255, 40, 50, 60, 255]));
        hub.ingest_pending_assets(&mut HashMap::new(), &pending_v2, None, &mut images);
        assert_eq!(
            hub.resolve_rgba_with_revision(&key).map(|(_, r)| r),
            Some(2)
        );
        assert_eq!(
            images.get(&handle).expect("updated img").data.as_deref(),
            Some(&[10, 20, 31, 255, 40, 50, 60, 255][..])
        );
    }

    #[test]
    fn ingest_pending_assets_owned_moves_map3d_dem_buffer_without_cloning() {
        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        let dem_key = "/kits/map3d/textures/110000/dem.png".to_owned();
        let dem_rgba = vec![64_u8; 4 * 4 * 4];
        let orig_ptr = dem_rgba.as_ptr();

        let mut pending_rgba = HashMap::new();
        pending_rgba.insert(dem_key.clone(), (4, 4, dem_rgba));
        hub.ingest_pending_assets_owned(&mut HashMap::new(), &mut pending_rgba, None, &mut images);

        assert!(
            !pending_rgba.contains_key(&dem_key),
            "3D-only Map3dDem entry must be consumed out of pending_rgba"
        );
        let (dem_w, dem_h, dem_slice) = hub
            .resolve_map3d_dem(&dem_key)
            .expect("Map3dDemRef registered");
        assert_eq!(dem_w, 4);
        assert_eq!(dem_h, 4);
        assert_eq!(
            dem_slice.as_ptr(),
            orig_ptr,
            "Map3dDem RGBA Vec must move directly into Arc without cloning"
        );
        let dem_handle = hub.resolve_image(&dem_key, true).expect("dem handle");
        let dem_img = images.get(&dem_handle).expect("dem metadata image");
        assert_eq!(dem_img.asset_usage, RenderAssetUsages::MAIN_WORLD);
        assert!(
            dem_img.data.is_none(),
            "Map3dDem Image shell must not duplicate pixel data already held in Map3dDemRef"
        );
    }

    #[test]
    fn sync_scene_texture_intents_routes_opaque_asset_urls_to_exact_space_and_usage() {
        use digitaltwin_scene::{
            TwinGisImageryProvider, TwinGisProjection, TwinMaterialDef, TwinMaterialKind,
            TwinNodeKind, TwinNodePayload, TwinPbrMaterialConfig, TwinSceneDocument, TwinSceneNode,
        };

        let mut doc = TwinSceneDocument::default();
        let pbr_normal_url = "/api/project-assets/opaque-normal-id".to_owned();
        let pbr_base_url = "/api/project-assets/opaque-albedo-id".to_owned();
        let terrain_hm_url = "/api/project-assets/opaque-heightmap-id".to_owned();
        let pano_url = "/api/project-assets/opaque-pano-id".to_owned();
        let gis_graded_tmpl = "https://tiles.example.com/{z}/{x}/{y}.png".to_owned();
        let gis_graded_tile = "https://tiles.example.com/5/12/18.png".to_owned();

        doc.materials.push(TwinMaterialDef {
            id: "mat-pbr".to_owned(),
            name: "PBR".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_texture_url: Some(pbr_base_url.clone()),
                normal_texture_url: Some(pbr_normal_url.clone()),
                ..TwinPbrMaterialConfig::default()
            }),
            water: None,
            ao_region: None,
            extra_props: Default::default(),
        });
        let terrain_node = TwinSceneNode {
            id: "n-terrain".to_owned(),
            name: "Terrain".to_owned(),
            kind: TwinNodeKind::Terrain,
            payload: Some(TwinNodePayload::Terrain {
                width: 100.0,
                height: 100.0,
                subdivisions: 16,
                heightmap_url: Some(terrain_hm_url.clone()),
                flatten_zones: Vec::new(),
            }),
            ..TwinSceneNode::default()
        };
        let pano_node = TwinSceneNode {
            id: "n-pano".to_owned(),
            name: "Pano".to_owned(),
            kind: TwinNodeKind::Panorama,
            payload: Some(TwinNodePayload::Panorama {
                enabled: true,
                texture_mode: "panorama".to_owned(),
                media_type: "image".to_owned(),
                preset_id: String::new(),
                texture_url: Some(pano_url.clone()),
                video_url: None,
                cube_faces: [None, None, None, None, None, None],
                panorama_color: "#ffffff".to_owned(),
                skybox_color: "#ffffff".to_owned(),
                intensity: 1.0,
                follow_camera_id: None,
                allow_pick: false,
            }),
            ..TwinSceneNode::default()
        };
        let gis_node = TwinSceneNode {
            id: "n-gis".to_owned(),
            name: "GIS".to_owned(),
            kind: TwinNodeKind::GisImagery,
            payload: Some(TwinNodePayload::GisImagery {
                provider: TwinGisImageryProvider::UrlTemplate,
                preset_id: None,
                url_template: Some(gis_graded_tmpl),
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
                brightness: 1.35, // non-identity grading -> requires CPU readback
                contrast: 1.0,
                hue: 0.0,
                saturation: 1.0,
                is_test_imagery: false,
            }),
            ..TwinSceneNode::default()
        };
        doc.nodes = vec![terrain_node, pano_node, gis_node];

        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        hub.sync_scene_texture_intents(0, &doc);

        let mut pending = HashMap::new();
        for url in [
            &pbr_normal_url,
            &pbr_base_url,
            &terrain_hm_url,
            &pano_url,
            &gis_graded_tile,
        ] {
            pending.insert(url.clone(), (2, 2, vec![128_u8; 16]));
        }
        hub.ingest_pending_assets(&mut HashMap::new(), &pending, None, &mut images);

        // Opaque normal map -> linear only, GPU-only (RENDER_WORLD).
        let norm_h = hub
            .resolve_image(&pbr_normal_url, true)
            .expect("linear normal");
        assert!(hub.resolve_image(&pbr_normal_url, false).is_none());
        assert_eq!(
            images.get(&norm_h).expect("norm").asset_usage,
            RenderAssetUsages::RENDER_WORLD
        );

        // Opaque albedo -> sRGB only, GPU-only (RENDER_WORLD).
        let base_h = hub.resolve_image(&pbr_base_url, false).expect("srgb base");
        assert!(hub.resolve_image(&pbr_base_url, true).is_none());
        assert_eq!(
            images.get(&base_h).expect("base").asset_usage,
            RenderAssetUsages::RENDER_WORLD
        );

        // Opaque terrain heightmap -> linear only, CPU readback retained.
        let hm_h = hub
            .resolve_image(&terrain_hm_url, true)
            .expect("linear heightmap");
        assert!(hub.resolve_image(&terrain_hm_url, false).is_none());
        assert!(
            images
                .get(&hm_h)
                .expect("hm")
                .asset_usage
                .contains(RenderAssetUsages::MAIN_WORLD)
        );

        // Opaque panorama -> sRGB only, CPU readback retained for cubemap baking.
        let pano_h = hub.resolve_image(&pano_url, false).expect("srgb pano");
        assert!(hub.resolve_image(&pano_url, true).is_none());
        assert_eq!(
            images.get(&pano_h).expect("pano").asset_usage,
            RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD
        );

        // Non-identity color-graded GIS tile matching URL template -> retains CPU readback.
        let gis_h = hub
            .resolve_image(&gis_graded_tile, false)
            .expect("srgb gis tile");
        assert!(hub.resolve_image(&gis_graded_tile, true).is_none());
        assert_eq!(
            images.get(&gis_h).expect("gis").asset_usage,
            RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD
        );
    }

    #[test]
    fn upgrading_external_gpu_image_to_cpu_or_linear_bumps_asset_generation_without_idle_churn() {
        use digitaltwin_scene::{
            TwinMaterialDef, TwinMaterialKind, TwinPbrMaterialConfig, TwinSceneDocument,
        };

        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        let key = "/api/project-assets/shared-tex-01".to_owned();

        // 1. Initially uploaded GPU-only via `register_external_bitmap` (`data: None`, sRGB only).
        let ext_h = hub.upsert_external_gpu_image(&key, 4, 4, &mut images);
        assert!(images.get(&ext_h).expect("ext shell").data.is_none());
        assert!(hub.resolve_image(&key, true).is_none());
        let gen_after_ext = hub.asset_generation();

        // 2. Scene later assigns this asset to a PBR normal map (linear) and re-uploads via CPU.
        let mut doc = TwinSceneDocument::default();
        doc.materials.push(TwinMaterialDef {
            id: "mat-normal".to_owned(),
            name: "Norm".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                normal_texture_url: Some(key.clone()),
                ..TwinPbrMaterialConfig::default()
            }),
            water: None,
            ao_region: None,
            extra_props: Default::default(),
        });
        hub.sync_scene_texture_intents(0, &doc);

        let rgba = vec![128_u8; 4 * 4 * 4];
        hub.ingest_rgba_owned(key.clone(), 4, 4, rgba.clone(), &mut images);
        let linear_h = hub
            .resolve_image(&key, true)
            .expect("linear handle must be created after late intent update");
        assert_ne!(linear_h.id(), ext_h.id());
        assert!(
            hub.asset_generation() > gen_after_ext,
            "adding linear variant for existing key must bump asset_generation"
        );
        let gen_after_upgrade = hub.asset_generation();

        // 3. Re-ingesting identical RGBA must deduplicate via fingerprint with zero generation churn.
        hub.ingest_rgba_owned(key, 4, 4, rgba, &mut images);
        assert_eq!(
            hub.asset_generation(),
            gen_after_upgrade,
            "identical static re-ingest must not churn asset_generation"
        );
    }

    #[test]
    fn texture_image_uses_slot_intents_render_world_and_evicts_mem_dir_after_load() {
        use bevy::{
            asset::{
                AssetApp, AssetMetaCheck, AssetPlugin, LoadState,
                io::{AssetSourceBuilder, memory::MemoryAssetReader},
            },
            image::{CompressedImageFormats, ImageLoader, ImagePlugin},
        };
        use digitaltwin_scene::{
            TwinMaterialDef, TwinMaterialKind, TwinPbrMaterialConfig, TwinSceneDocument,
        };

        const PNG_1X1: &[u8] = &[
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78,
            0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0, 0x1f, 0x00, 0x05, 0x00, 0x01, 0xff, 0x89, 0x99,
            0x3d, 0x1d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
        ];

        let mem_dir = Dir::default();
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
        app.insert_resource(MemoryAssetDir(mem_dir.clone()));
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin {
                meta_check: AssetMetaCheck::Never,
                ..default()
            },
            ImagePlugin::default(),
            crate::TwinScene3dPlugin,
        ));
        app.register_asset_loader(ImageLoader::new(CompressedImageFormats::NONE));
        app.init_asset::<Gltf>();
        app.finish();
        app.cleanup();

        let albedo_key = "/api/project-assets/albedo01.png".to_owned();
        let normal_key = "/api/project-assets/normal01.png".to_owned();
        let mut doc = TwinSceneDocument::default();
        doc.materials.push(TwinMaterialDef {
            id: "mat-intent".to_owned(),
            name: "Intent".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_texture_url: Some(albedo_key.clone()),
                normal_texture_url: Some(normal_key.clone()),
                ..TwinPbrMaterialConfig::default()
            }),
            water: None,
            ao_region: None,
            extra_props: Default::default(),
        });

        let mut pending = HashMap::new();
        pending.insert(
            albedo_key.clone(),
            ("image/png".to_owned(), PNG_1X1.to_vec()),
        );
        pending.insert(
            normal_key.clone(),
            ("image/png".to_owned(), PNG_1X1.to_vec()),
        );

        let asset_server = app.world().resource::<AssetServer>().clone();
        let mut images_tmp = std::mem::take(&mut *app.world_mut().resource_mut::<Assets<Image>>());
        {
            let mut hub = app.world_mut().resource_mut::<BinaryAssetHub>();
            hub.sync_scene_texture_intents(0, &doc);
            hub.ingest_pending_assets(
                &mut pending,
                &HashMap::new(),
                Some(&asset_server),
                &mut images_tmp,
            );
        }
        *app.world_mut().resource_mut::<Assets<Image>>() = images_tmp;

        let (albedo_h, normal_h) = {
            let hub = app.world().resource::<BinaryAssetHub>();
            let albedo_h = hub
                .resolve_image(&albedo_key, false)
                .expect("albedo sRGB handle");
            assert!(
                hub.resolve_image(&albedo_key, true).is_none(),
                "albedo must not load redundant linear handle"
            );
            let normal_h = hub
                .resolve_image(&normal_key, true)
                .expect("normal linear handle");
            assert!(
                hub.resolve_image(&normal_key, false).is_none(),
                "normal must not load redundant sRGB handle"
            );
            assert_eq!(hub.mem_asset_byte_len(&albedo_key), Some(PNG_1X1.len()));
            assert_eq!(hub.mem_asset_byte_len(&normal_key), Some(PNG_1X1.len()));
            (albedo_h, normal_h)
        };

        for _ in 0..200 {
            app.update();
            let s1 = asset_server.get_load_state(&albedo_h);
            let s2 = asset_server.get_load_state(&normal_h);
            if matches!(s1, Some(LoadState::Loaded)) && matches!(s2, Some(LoadState::Loaded)) {
                app.update();
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }

        assert!(matches!(
            asset_server.get_load_state(&albedo_h),
            Some(LoadState::Loaded)
        ));
        assert!(matches!(
            asset_server.get_load_state(&normal_h),
            Some(LoadState::Loaded)
        ));

        let images = app.world().resource::<Assets<Image>>();
        assert_eq!(
            images.get(&albedo_h).expect("albedo img").asset_usage,
            RenderAssetUsages::RENDER_WORLD
        );
        assert_eq!(
            images.get(&normal_h).expect("normal img").asset_usage,
            RenderAssetUsages::RENDER_WORLD
        );

        // Raw PNG bytes must be evicted from mem_dir once loaded, while byte-length metadata stays.
        assert!(
            mem_dir
                .get_asset(Path::new("api/project-assets/albedo01.png"))
                .is_none(),
            "loaded sRGB PNG raw bytes must be evicted from mem_dir"
        );
        assert!(
            mem_dir
                .get_asset(Path::new("__linear__/api/project-assets/normal01.png"))
                .is_none(),
            "loaded linear PNG raw bytes must be evicted from mem_dir"
        );
        let hub = app.world().resource::<BinaryAssetHub>();
        assert_eq!(hub.mem_asset_byte_len(&albedo_key), Some(PNG_1X1.len()));
        assert_eq!(hub.mem_asset_byte_len(&normal_key), Some(PNG_1X1.len()));
    }

    #[test]
    fn texture_image_late_color_space_and_cpu_readback_upgrade_after_mem_eviction() {
        use bevy::{
            asset::{
                AssetApp, AssetMetaCheck, AssetPlugin, LoadState,
                io::{AssetSourceBuilder, memory::MemoryAssetReader},
            },
            image::{CompressedImageFormats, ImageLoader, ImagePlugin},
        };
        use digitaltwin_scene::{
            TwinMaterialDef, TwinMaterialKind, TwinPbrMaterialConfig, TwinSceneDocument,
            TwinSceneNode,
        };

        const PNG_1X1: &[u8] = &[
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78,
            0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0, 0x1f, 0x00, 0x05, 0x00, 0x01, 0xff, 0x89, 0x99,
            0x3d, 0x1d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
        ];

        let mem_dir = Dir::default();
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
        app.insert_resource(MemoryAssetDir(mem_dir.clone()));
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin {
                meta_check: AssetMetaCheck::Never,
                ..default()
            },
            ImagePlugin::default(),
            crate::TwinScene3dPlugin,
        ));
        app.register_asset_loader(ImageLoader::new(CompressedImageFormats::NONE));
        app.init_asset::<Gltf>();
        app.finish();
        app.cleanup();

        let key = "/api/project-assets/reassigned01.png".to_owned();
        let asset_server = app.world().resource::<AssetServer>().clone();

        let wait_loaded = |app: &mut App, handle: &Handle<Image>| {
            for _ in 0..200 {
                app.update();
                if matches!(asset_server.get_load_state(handle), Some(LoadState::Loaded)) {
                    app.update();
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            assert!(matches!(
                asset_server.get_load_state(handle),
                Some(LoadState::Loaded)
            ));
        };

        // Phase 1: Initial upload as sRGB-only (albedo) -> RENDER_WORLD + evicted from mem_dir.
        let mut doc = TwinSceneDocument::default();
        doc.materials.push(TwinMaterialDef {
            id: "mat-upgrade".to_owned(),
            name: "Upgrade".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_texture_url: Some(key.clone()),
                ..TwinPbrMaterialConfig::default()
            }),
            water: None,
            ao_region: None,
            extra_props: Default::default(),
        });
        let mut pending =
            HashMap::from([(key.clone(), ("image/png".to_owned(), PNG_1X1.to_vec()))]);
        let mut images_tmp = std::mem::take(&mut *app.world_mut().resource_mut::<Assets<Image>>());
        {
            let mut hub = app.world_mut().resource_mut::<BinaryAssetHub>();
            hub.sync_scene_texture_intents(0, &doc);
            hub.ingest_pending_assets(
                &mut pending,
                &HashMap::new(),
                Some(&asset_server),
                &mut images_tmp,
            );
        }
        *app.world_mut().resource_mut::<Assets<Image>>() = images_tmp;

        let srgb_gpu_h = app
            .world()
            .resource::<BinaryAssetHub>()
            .resolve_image(&key, false)
            .expect("initial sRGB handle");
        assert!(
            app.world()
                .resource::<BinaryAssetHub>()
                .resolve_image(&key, true)
                .is_none()
        );
        wait_loaded(&mut app, &srgb_gpu_h);
        assert_eq!(
            app.world()
                .resource::<Assets<Image>>()
                .get(&srgb_gpu_h)
                .expect("srgb gpu img")
                .asset_usage,
            RenderAssetUsages::RENDER_WORLD
        );
        assert!(
            mem_dir
                .get_asset(Path::new("api/project-assets/reassigned01.png"))
                .is_none()
        );

        // Phase 2: Reassign to ALSO require linear space (normal map) -> re-upload materializes linear handle.
        doc.materials[0].pbr.as_mut().unwrap().normal_texture_url = Some(key.clone());
        let mut pending2 =
            HashMap::from([(key.clone(), ("image/png".to_owned(), PNG_1X1.to_vec()))]);
        let mut images_tmp = std::mem::take(&mut *app.world_mut().resource_mut::<Assets<Image>>());
        {
            let mut hub = app.world_mut().resource_mut::<BinaryAssetHub>();
            hub.sync_scene_texture_intents(0, &doc);
            hub.ingest_pending_assets(
                &mut pending2,
                &HashMap::new(),
                Some(&asset_server),
                &mut images_tmp,
            );
        }
        *app.world_mut().resource_mut::<Assets<Image>>() = images_tmp;

        let linear_gpu_h = app
            .world()
            .resource::<BinaryAssetHub>()
            .resolve_image(&key, true)
            .expect("upgraded linear handle");
        wait_loaded(&mut app, &linear_gpu_h);
        assert_eq!(
            app.world()
                .resource::<Assets<Image>>()
                .get(&linear_gpu_h)
                .expect("linear gpu img")
                .asset_usage,
            RenderAssetUsages::RENDER_WORLD
        );
        assert!(
            mem_dir
                .get_asset(Path::new("__linear__/api/project-assets/reassigned01.png"))
                .is_none()
        );

        // Phase 3: Reassign to require CPU readback (panorama-texture) -> fresh __cpu__ path avoids
        // Bevy AssetServer's stale RENDER_WORLD cache entry and loads MAIN_WORLD | RENDER_WORLD.
        let mut pano = TwinSceneNode {
            id: "pano-upgrade".to_owned(),
            ..TwinSceneNode::default()
        };
        pano.extra_props.insert(
            "panorama-texture".to_owned(),
            TwinPropValue::Str(key.clone()),
        );
        doc.nodes.push(pano);
        let mut pending3 =
            HashMap::from([(key.clone(), ("image/png".to_owned(), PNG_1X1.to_vec()))]);
        let mut images_tmp = std::mem::take(&mut *app.world_mut().resource_mut::<Assets<Image>>());
        {
            let mut hub = app.world_mut().resource_mut::<BinaryAssetHub>();
            hub.sync_scene_texture_intents(0, &doc);
            hub.ingest_pending_assets(
                &mut pending3,
                &HashMap::new(),
                Some(&asset_server),
                &mut images_tmp,
            );
        }
        *app.world_mut().resource_mut::<Assets<Image>>() = images_tmp;

        let srgb_cpu_h = app
            .world()
            .resource::<BinaryAssetHub>()
            .resolve_image(&key, false)
            .expect("CPU-readback upgraded sRGB handle");
        assert_ne!(
            srgb_cpu_h.id(),
            srgb_gpu_h.id(),
            "CPU readback upgrade must load a distinct AssetPath instead of returning stale GPU-only handle"
        );
        wait_loaded(&mut app, &srgb_cpu_h);
        assert_eq!(
            app.world()
                .resource::<Assets<Image>>()
                .get(&srgb_cpu_h)
                .expect("srgb cpu img")
                .asset_usage,
            RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD
        );
        assert!(
            mem_dir
                .get_asset(Path::new("__cpu__/api/project-assets/reassigned01.png"))
                .is_none()
        );
    }

    #[test]
    fn compute_scene_image_telemetry_stats_estimates_extracted_render_world_images_and_guards_edges()
     {
        let mut images = Assets::<Image>::default();
        let mut hub = BinaryAssetHub::default();
        hub.ensure_builtin_textures(&mut images);

        // Simulate extraction of every built-in `RENDER_WORLD` texture: builtins must stay excluded.
        let builtin_ids: Vec<AssetId<Image>> = images
            .iter()
            .filter_map(|(id, _)| hub.is_builtin_image_id(id).then_some(id))
            .collect();
        for id in builtin_ids {
            if let Some(mut img) = images.get_mut(id) {
                img.data = None;
            }
        }
        assert_eq!(
            compute_scene_image_telemetry_stats(&images, None, Some(&hub)),
            (0, 0)
        );

        // 1. Multi-mip `RENDER_WORLD` RGBA image: byte count must match pre-extraction `data.len()`.
        let mut pending_rgba = HashMap::from([(
            "/api/project-assets/mip64.png".to_owned(),
            (64, 64, vec![200_u8; 64 * 64 * 4]),
        )]);
        hub.ingest_pending_assets(&mut HashMap::new(), &pending_rgba, None, &mut images);
        pending_rgba.clear();
        let mip_h = hub
            .resolve_image("/api/project-assets/mip64.png", false)
            .expect("mip64 handle");
        let expected_mip_bytes = images
            .get(&mip_h)
            .and_then(|img| img.data.as_ref())
            .map(Vec::len)
            .expect("mip64 pre-extraction data");
        assert_eq!(
            images.get(&mip_h).expect("mip64").asset_usage,
            RenderAssetUsages::RENDER_WORLD
        );
        images.get_mut(&mip_h).expect("mip64 mut").data = None;
        assert_eq!(
            compute_scene_image_telemetry_stats(&images, None, Some(&hub)),
            (64, expected_mip_bytes)
        );

        // 2. Single-mip 2048x1024 `RENDER_WORLD` image after `take_gpu_data` (`data: None`).
        let gpu_2048 = images.add(Image::new_uninit(
            Extent3d {
                width: 2048,
                height: 1024,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            TextureFormat::Rgba8UnormSrgb,
            RenderAssetUsages::RENDER_WORLD,
        ));
        let expected_2048 = 2048 * 1024 * 4;
        assert_eq!(
            compute_scene_image_telemetry_stats(&images, None, Some(&hub)),
            (2048, expected_mip_bytes + expected_2048)
        );

        // 3. Compressed BC7 NPOT 10x6 with 4 mip levels:
        //    (3*2 + 2*1 + 1*1 + 1*1) * 16 = 160 bytes.
        let mut bc7 = Image::new_uninit(
            Extent3d {
                width: 10,
                height: 6,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            TextureFormat::Bc7RgbaUnormSrgb,
            RenderAssetUsages::RENDER_WORLD,
        );
        bc7.texture_descriptor.mip_level_count = 4;
        let bc7_h = images.add(bc7);
        assert_eq!(
            compute_scene_image_telemetry_stats(&images, None, Some(&hub)),
            (2048, expected_mip_bytes + expected_2048 + 160)
        );

        // 4. `MAIN_WORLD`-only metadata shell (e.g. `Map3dDem`) and uninitialized `MAIN_WORLD |
        //    RENDER_WORLD` shell with `data: None` must contribute 0 bytes.
        let _main_only = images.add(Image::new_uninit(
            Extent3d {
                width: 512,
                height: 512,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            TextureFormat::Rgba8Unorm,
            RenderAssetUsages::MAIN_WORLD,
        ));
        let _both_uninit = images.add(Image::new_uninit(
            Extent3d {
                width: 512,
                height: 512,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            TextureFormat::Rgba8Unorm,
            RenderAssetUsages::default(),
        ));
        assert_eq!(
            compute_scene_image_telemetry_stats(&images, None, Some(&hub)),
            (2048, expected_mip_bytes + expected_2048 + 160)
        );

        // 5. Degenerate descriptors must return 0 or saturate without panicking/hanging.
        let zero_w = Image::new_uninit(
            Extent3d {
                width: 0,
                height: 64,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            TextureFormat::Rgba8Unorm,
            RenderAssetUsages::RENDER_WORLD,
        );
        assert_eq!(estimate_2d_image_gpu_bytes(&zero_w), 0);

        let mut zero_mips = Image::new_uninit(
            Extent3d {
                width: 64,
                height: 64,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            TextureFormat::Rgba8Unorm,
            RenderAssetUsages::RENDER_WORLD,
        );
        zero_mips.texture_descriptor.mip_level_count = 0;
        assert_eq!(estimate_2d_image_gpu_bytes(&zero_mips), 0);

        let mut excessive_mips = Image::new_uninit(
            Extent3d {
                width: 4,
                height: 4,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            TextureFormat::Rgba8Unorm,
            RenderAssetUsages::RENDER_WORLD,
        );
        excessive_mips.texture_descriptor.mip_level_count = u32::MAX;
        assert_eq!(
            estimate_2d_image_gpu_bytes(&excessive_mips),
            (16 + 4 + 1) * 4
        );

        let mut huge = Image::new_uninit(
            Extent3d {
                width: u32::MAX,
                height: u32::MAX,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            TextureFormat::Rgba32Float,
            RenderAssetUsages::RENDER_WORLD,
        );
        huge.texture_descriptor.mip_level_count = u32::MAX;
        assert_eq!(estimate_2d_image_gpu_bytes(&huge), usize::MAX);

        let mut astc_6x5 = Image::new_uninit(
            Extent3d {
                width: 13,
                height: 11,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            TextureFormat::Astc {
                block: bevy::render::render_resource::AstcBlock::B6x5,
                channel: bevy::render::render_resource::AstcChannel::UnormSrgb,
            },
            RenderAssetUsages::RENDER_WORLD,
        );
        astc_6x5.texture_descriptor.mip_level_count = 2;
        // mip 0: ceil(13/6)*ceil(11/5) = 3*3 = 9 blocks; mip 1 (6x5): 1*1 = 1 block; 10 * 16 = 160.
        assert_eq!(estimate_2d_image_gpu_bytes(&astc_6x5), 160);

        let mut msaa = Image::new_uninit(
            Extent3d {
                width: 8,
                height: 4,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            TextureFormat::Rgba8Unorm,
            RenderAssetUsages::RENDER_WORLD,
        );
        msaa.texture_descriptor.sample_count = 4;
        assert_eq!(estimate_2d_image_gpu_bytes(&msaa), 8 * 4 * 4 * 4);
        msaa.texture_descriptor.sample_count = 0;
        assert_eq!(estimate_2d_image_gpu_bytes(&msaa), 8 * 4 * 4);

        let multi_aspect = Image::new_uninit(
            Extent3d {
                width: 16,
                height: 16,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            TextureFormat::Depth24PlusStencil8,
            RenderAssetUsages::RENDER_WORLD,
        );
        assert_eq!(estimate_2d_image_gpu_bytes(&multi_aspect), 0);

        // 6. Removing user handles drops telemetry back to only the remaining `mip64` image.
        images.remove(&gpu_2048);
        images.remove(&bc7_h);
        assert_eq!(
            compute_scene_image_telemetry_stats(&images, None, Some(&hub)),
            (512, expected_mip_bytes)
        );
    }

    #[test]
    fn gltf_and_glb_load_textures_render_world_only_while_keeping_meshes_in_main_world() {
        use bevy::{
            asset::{
                AssetApp, AssetMetaCheck, AssetPlugin, LoadState,
                io::{AssetSourceBuilder, memory::MemoryAssetReader},
            },
            gltf::{GltfMesh, GltfPlugin},
            image::{CompressedImageFormatSupport, CompressedImageFormats, ImagePlugin},
            mesh::skinning::SkinnedMeshInverseBindposes,
            world_serialization::WorldSerializationPlugin,
        };

        let (glb_bytes, gltf_bytes, bin_bytes, png_bytes) = build_test_gltf_and_glb_fixtures();
        let mem_dir = Dir::default();
        // Stage `ext/albedo.png` directly in `mem_dir` (not via `BinaryAssetHub::TextureImage`)
        // so only `GltfLoader`'s `ImageOrPath::Path` issues the `Image` load with `load_materials`.
        mem_dir.insert_asset(Path::new("api/project-assets/ext/albedo.png"), png_bytes);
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
        app.insert_resource(MemoryAssetDir(mem_dir));
        app.insert_resource(CompressedImageFormatSupport(CompressedImageFormats::NONE));
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin {
                meta_check: AssetMetaCheck::Never,
                ..default()
            },
            ImagePlugin::default(),
            WorldSerializationPlugin,
            GltfPlugin::default(),
            crate::TwinScene3dPlugin,
        ));
        app.register_asset_loader(bevy::image::ImageLoader::new(CompressedImageFormats::NONE));
        app.init_asset::<SkinnedMeshInverseBindposes>();
        app.finish();
        app.cleanup();

        let mut images_tmp = std::mem::take(&mut *app.world_mut().resource_mut::<Assets<Image>>());
        app.world_mut()
            .resource_mut::<BinaryAssetHub>()
            .ensure_builtin_textures(&mut images_tmp);
        *app.world_mut().resource_mut::<Assets<Image>>() = images_tmp;
        let baseline = {
            let images = app.world().resource::<Assets<Image>>();
            let hub = app.world().resource::<BinaryAssetHub>();
            compute_scene_image_telemetry_stats(images, None, Some(hub))
        };

        let asset_server = app.world().resource::<AssetServer>().clone();
        let data_uri_gltf = br#"{"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],"meshes":[{"primitives":[{"attributes":{"POSITION":0},"material":0}]}],"materials":[{"pbrMetallicRoughness":{"baseColorTexture":{"index":0}}}],"textures":[{"source":0}],"images":[{"uri":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=="}],"accessors":[{"bufferView":0,"componentType":5126,"count":3,"type":"VEC3","min":[0,0,0],"max":[1,1,0]}],"bufferViews":[{"buffer":0,"byteOffset":0,"byteLength":36,"target":34962}],"buffers":[{"uri":"model.bin","byteLength":36}]}"#.to_vec();
        // Ingest `.bin` sidecar and `.gltf` files in the SAME `HashMap` batch to verify
        // `ingest_pending_binary_assets` stages sidecars before dispatching `GltfLoader`.
        let mut pending = HashMap::from([
            (
                "/api/project-assets/ext/model.bin".to_owned(),
                ("application/octet-stream".to_owned(), bin_bytes),
            ),
            (
                "/api/project-assets/embedded.glb".to_owned(),
                ("model/gltf-binary".to_owned(), glb_bytes),
            ),
            (
                "/api/project-assets/ext/model.gltf".to_owned(),
                ("model/gltf+json".to_owned(), gltf_bytes),
            ),
            (
                "/api/project-assets/ext/data_uri.gltf".to_owned(),
                ("model/gltf+json".to_owned(), data_uri_gltf),
            ),
        ]);
        let mut images_tmp = std::mem::take(&mut *app.world_mut().resource_mut::<Assets<Image>>());
        app.world_mut()
            .resource_mut::<BinaryAssetHub>()
            .ingest_pending_assets(
                &mut pending,
                &HashMap::new(),
                Some(&asset_server),
                &mut images_tmp,
            );
        *app.world_mut().resource_mut::<Assets<Image>>() = images_tmp;

        let (glb_h, gltf_h, data_uri_h) = {
            let hub = app.world().resource::<BinaryAssetHub>();
            (
                hub.resolve_gltf("/api/project-assets/embedded.glb")
                    .expect("glb handle")
                    .clone(),
                hub.resolve_gltf("/api/project-assets/ext/model.gltf")
                    .expect("gltf handle")
                    .clone(),
                hub.resolve_gltf("/api/project-assets/ext/data_uri.gltf")
                    .expect("data_uri gltf handle")
                    .clone(),
            )
        };

        for _ in 0..300 {
            app.update();
            if matches!(asset_server.get_load_state(&glb_h), Some(LoadState::Loaded))
                && matches!(
                    asset_server.get_recursive_dependency_load_state(&gltf_h),
                    Some(RecursiveDependencyLoadState::Loaded)
                )
                && matches!(
                    asset_server.get_recursive_dependency_load_state(&data_uri_h),
                    Some(RecursiveDependencyLoadState::Loaded)
                )
            {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert!(
            matches!(asset_server.get_load_state(&glb_h), Some(LoadState::Loaded)),
            "glb failed to load: {:?}",
            asset_server.get_load_state(&glb_h)
        );
        assert!(
            matches!(
                asset_server.get_recursive_dependency_load_state(&gltf_h),
                Some(RecursiveDependencyLoadState::Loaded)
            ),
            "gltf deps failed to load: {:?} / {:?}",
            asset_server.get_load_state(&gltf_h),
            asset_server.get_recursive_dependency_load_state(&gltf_h)
        );
        assert!(
            matches!(
                asset_server.get_recursive_dependency_load_state(&data_uri_h),
                Some(RecursiveDependencyLoadState::Loaded)
            ),
            "data_uri gltf deps failed to load: {:?} / {:?}",
            asset_server.get_load_state(&data_uri_h),
            asset_server.get_recursive_dependency_load_state(&data_uri_h)
        );

        let check_asset = |label: &str, handle: &Handle<Gltf>| {
            let gltfs = app.world().resource::<Assets<Gltf>>();
            let gmeshes = app.world().resource::<Assets<GltfMesh>>();
            let meshes = app.world().resource::<Assets<Mesh>>();
            let gltf_mats = app.world().resource::<Assets<bevy::gltf::GltfMaterial>>();
            let images = app.world().resource::<Assets<Image>>();

            let gltf = gltfs.get(handle).expect(label);
            assert!(!gltf.meshes.is_empty(), "{label}: expected at least 1 mesh");
            for gm_h in &gltf.meshes {
                let gm = gmeshes.get(gm_h).expect("gltf mesh");
                for prim in &gm.primitives {
                    let mesh = meshes.get(&prim.mesh).expect("primitive mesh");
                    assert_eq!(
                        mesh.asset_usage,
                        RenderAssetUsages::MAIN_WORLD | RenderAssetUsages::RENDER_WORLD,
                        "{label}: normal GLTF mesh must stay in MAIN_WORLD | RENDER_WORLD"
                    );
                }
            }
            let mat = gltf_mats
                .get(gltf.materials.first().expect("material handle"))
                .expect("gltf material");
            let tex_h = mat
                .base_color_texture
                .as_ref()
                .expect("base_color_texture handle");
            let img = images.get(tex_h).expect("decoded gltf texture image");
            assert_eq!(
                img.asset_usage,
                RenderAssetUsages::RENDER_WORLD,
                "{label}: GLTF texture must use RENDER_WORLD only"
            );
            tex_h.id()
        };

        let glb_tex_id = check_asset("embedded.glb", &glb_h);
        let gltf_tex_id = check_asset("ext/model.gltf", &gltf_h);
        let data_uri_tex_id = check_asset("ext/data_uri.gltf", &data_uri_h);

        // Exercise real `GpuImage::take_gpu_data` (clearing CPU pixels while keeping the `Image`
        // shell and `texture_descriptor` in `Assets<Image>` via `get_mut_untracked`); telemetry
        // must continue reporting exact dimensions and byte count until all handles drop.
        let before = {
            let images = app.world().resource::<Assets<Image>>();
            let hub = app.world().resource::<BinaryAssetHub>();
            compute_scene_image_telemetry_stats(images, None, Some(hub))
        };
        {
            use bevy::render::{render_asset::RenderAsset, texture::GpuImage};
            let mut images = app.world_mut().resource_mut::<Assets<Image>>();
            for (label, id) in [
                ("glb tex", glb_tex_id),
                ("gltf tex", gltf_tex_id),
                ("data_uri tex", data_uri_tex_id),
            ] {
                let img = images.get_mut_untracked(id).expect(label);
                let taken = GpuImage::take_gpu_data(img, None).expect(label);
                assert!(taken.data.is_some());
                assert!(img.data.is_none());
            }
        }
        let after = {
            let images = app.world().resource::<Assets<Image>>();
            let hub = app.world().resource::<BinaryAssetHub>();
            compute_scene_image_telemetry_stats(images, None, Some(hub))
        };
        assert_eq!(after, before);
        assert_eq!(after.0, baseline.0.max(1));
        assert_eq!(
            after.1,
            baseline.1 + 12,
            "expected exact +12 bytes for three 1x1 RGBA GLTF textures"
        );

        // Dropping every `Handle<Gltf>` must cascade `AssetEvent::Unused` through `Gltf` ->
        // `GltfMaterial` / `WorldAsset` -> `Image` so all 3 extracted `Image` shells are removed
        // and texture telemetry drops by exactly those 12 bytes (back to the pre-load baseline).
        app.world_mut()
            .resource_mut::<BinaryAssetHub>()
            .gltf_handles
            .clear();
        drop((glb_h, gltf_h, data_uri_h));
        for _ in 0..12 {
            app.update();
        }
        let images = app.world().resource::<Assets<Image>>();
        assert!(!images.contains(glb_tex_id), "glb extracted image leaked");
        assert!(!images.contains(gltf_tex_id), "gltf extracted image leaked");
        assert!(
            !images.contains(data_uri_tex_id),
            "data_uri extracted image leaked"
        );
        let hub = app.world().resource::<BinaryAssetHub>();
        let released = compute_scene_image_telemetry_stats(images, None, Some(hub));
        assert_eq!(
            released, baseline,
            "telemetry must return to pre-load baseline after all GLTF handles drop"
        );
    }

    #[test]
    fn gltf_shared_external_texture_and_late_cpu_readback_promotion_preserve_render_world() {
        use bevy::{
            asset::{
                AssetApp, AssetMetaCheck, AssetPlugin, LoadState,
                io::{AssetSourceBuilder, memory::MemoryAssetReader},
            },
            gltf::GltfPlugin,
            image::{CompressedImageFormatSupport, CompressedImageFormats, ImagePlugin},
            mesh::skinning::SkinnedMeshInverseBindposes,
            world_serialization::WorldSerializationPlugin,
        };
        use digitaltwin_scene::{TwinSceneDocument, TwinSceneNode};

        let (_, gltf_bytes, bin_bytes, png_bytes) = build_test_gltf_and_glb_fixtures();
        let mem_dir = Dir::default();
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
        app.insert_resource(MemoryAssetDir(mem_dir));
        app.insert_resource(CompressedImageFormatSupport(CompressedImageFormats::NONE));
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin {
                meta_check: AssetMetaCheck::Never,
                ..default()
            },
            ImagePlugin::default(),
            WorldSerializationPlugin,
            GltfPlugin::default(),
            crate::TwinScene3dPlugin,
        ));
        app.register_asset_loader(bevy::image::ImageLoader::new(CompressedImageFormats::NONE));
        app.init_asset::<SkinnedMeshInverseBindposes>();
        app.finish();
        app.cleanup();

        let asset_server = app.world().resource::<AssetServer>().clone();
        let tex_key = "/api/project-assets/shared/albedo.png".to_owned();
        let gltf_key = "/api/project-assets/shared/model.gltf".to_owned();
        let bin_key = "/api/project-assets/shared/model.bin".to_owned();

        // Phase 1: Ingest `.gltf`, `.bin`, and standalone `albedo.png` in a single `HashMap` batch.
        let mut pending = HashMap::from([
            (gltf_key.clone(), ("model/gltf+json".to_owned(), gltf_bytes)),
            (bin_key, ("application/octet-stream".to_owned(), bin_bytes)),
            (tex_key.clone(), ("image/png".to_owned(), png_bytes.clone())),
        ]);
        let mut images_tmp = std::mem::take(&mut *app.world_mut().resource_mut::<Assets<Image>>());
        app.world_mut()
            .resource_mut::<BinaryAssetHub>()
            .ingest_pending_assets(
                &mut pending,
                &HashMap::new(),
                Some(&asset_server),
                &mut images_tmp,
            );
        *app.world_mut().resource_mut::<Assets<Image>>() = images_tmp;

        let (gltf_h, standalone_h) = {
            let hub = app.world().resource::<BinaryAssetHub>();
            (
                hub.resolve_gltf(&gltf_key).expect("gltf handle").clone(),
                hub.resolve_image(&tex_key, false)
                    .expect("standalone image handle"),
            )
        };

        for _ in 0..300 {
            app.update();
            if matches!(
                asset_server.get_recursive_dependency_load_state(&gltf_h),
                Some(RecursiveDependencyLoadState::Loaded)
            ) && matches!(
                asset_server.get_load_state(&standalone_h),
                Some(LoadState::Loaded)
            ) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert!(matches!(
            asset_server.get_recursive_dependency_load_state(&gltf_h),
            Some(RecursiveDependencyLoadState::Loaded)
        ));

        let gltf_tex_id = {
            let gltfs = app.world().resource::<Assets<Gltf>>();
            let gltf_mats = app.world().resource::<Assets<bevy::gltf::GltfMaterial>>();
            let gltf = gltfs.get(&gltf_h).expect("loaded gltf");
            let mat = gltf_mats
                .get(gltf.materials.first().expect("mat handle"))
                .expect("loaded gltf mat");
            mat.base_color_texture
                .as_ref()
                .expect("base_color_texture")
                .id()
        };
        assert_eq!(
            gltf_tex_id,
            standalone_h.id(),
            "shared external .gltf texture and standalone TextureImage must share one AssetId"
        );
        assert_eq!(
            app.world()
                .resource::<Assets<Image>>()
                .get(gltf_tex_id)
                .expect("shared img")
                .asset_usage,
            RenderAssetUsages::RENDER_WORLD
        );

        // Phase 2: Promote `albedo.png` to CPU readback (`panorama-texture`) and re-ingest;
        // standalone handle switches to `__cpu__/` while GLTF keeps its `RENDER_WORLD` image.
        let mut doc = TwinSceneDocument::default();
        let mut pano = TwinSceneNode {
            id: "pano-shared".to_owned(),
            ..TwinSceneNode::default()
        };
        pano.extra_props.insert(
            "panorama-texture".to_owned(),
            TwinPropValue::Str(tex_key.clone()),
        );
        doc.nodes.push(pano);
        let mut pending2 = HashMap::from([(tex_key.clone(), ("image/png".to_owned(), png_bytes))]);
        let mut images_tmp = std::mem::take(&mut *app.world_mut().resource_mut::<Assets<Image>>());
        {
            let mut hub = app.world_mut().resource_mut::<BinaryAssetHub>();
            hub.sync_scene_texture_intents(0, &doc);
            hub.ingest_pending_assets(
                &mut pending2,
                &HashMap::new(),
                Some(&asset_server),
                &mut images_tmp,
            );
        }
        *app.world_mut().resource_mut::<Assets<Image>>() = images_tmp;

        let cpu_h = app
            .world()
            .resource::<BinaryAssetHub>()
            .resolve_image(&tex_key, false)
            .expect("promoted cpu handle");
        assert_ne!(cpu_h.id(), gltf_tex_id);
        for _ in 0..300 {
            app.update();
            if matches!(asset_server.get_load_state(&cpu_h), Some(LoadState::Loaded)) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        let images = app.world().resource::<Assets<Image>>();
        assert_eq!(
            images.get(&cpu_h).expect("cpu img").asset_usage,
            RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD
        );
        assert_eq!(
            images
                .get(gltf_tex_id)
                .expect("gltf img still alive")
                .asset_usage,
            RenderAssetUsages::RENDER_WORLD
        );
    }

    #[test]
    fn ktx2_compressed_mip_chain_telemetry_matches_decoded_bytes_after_take_gpu_data() {
        use bevy::{
            image::{CompressedImageFormats, ImageType},
            render::{render_asset::RenderAsset, texture::GpuImage},
        };

        let build_ktx2 = |vk_format: u32,
                          width: u32,
                          height: u32,
                          level_count: u32,
                          block_w: u32,
                          block_h: u32,
                          block_bytes: usize| {
            let mut level_lens = Vec::with_capacity(level_count as usize);
            for level in 0..level_count {
                let mw = (width >> level).max(1);
                let mh = (height >> level).max(1);
                let len =
                    (mw.div_ceil(block_w) as usize) * (mh.div_ceil(block_h) as usize) * block_bytes;
                level_lens.push(len);
            }
            let dfd_offset = 80 + 24 * (level_count as usize);
            let dfd_len = 4_usize;
            let payload_start = dfd_offset + dfd_len;
            let total_payload: usize = level_lens.iter().sum();
            let mut buf = Vec::with_capacity(payload_start + total_payload);
            buf.extend_from_slice(&[
                0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A,
            ]);
            for field in [
                vk_format,
                1,                 // typeSize
                width,             // pixelWidth
                height,            // pixelHeight
                0,                 // pixelDepth
                0,                 // layerCount
                1,                 // faceCount
                level_count,       // levelCount
                0,                 // supercompressionScheme
                dfd_offset as u32, // dfdByteOffset
                dfd_len as u32,    // dfdByteLength
                0,                 // kvdByteOffset
                0,                 // kvdByteLength
            ] {
                buf.extend_from_slice(&field.to_le_bytes());
            }
            buf.extend_from_slice(&0_u64.to_le_bytes()); // sgdByteOffset
            buf.extend_from_slice(&0_u64.to_le_bytes()); // sgdByteLength

            let mut offset = payload_start as u64;
            for &len in &level_lens {
                let len_u64 = len as u64;
                buf.extend_from_slice(&offset.to_le_bytes());
                buf.extend_from_slice(&len_u64.to_le_bytes());
                buf.extend_from_slice(&len_u64.to_le_bytes());
                offset += len_u64;
            }
            buf.extend_from_slice(&(dfd_len as u32).to_le_bytes()); // DFD totalSize (0 blocks)
            buf.resize(payload_start + total_payload, 0x5A);
            buf
        };

        let cases = [
            (
                "bc7-npot", 146_u32, 10_u32, 6_u32, 4_u32, 4_u32, 4_u32, 16_usize,
            ),
            ("etc2-rgba", 152, 8, 8, 4, 4, 4, 16),
            ("astc-4x4", 158, 16, 8, 5, 4, 4, 16),
            ("astc-8x8", 172, 20, 12, 5, 8, 8, 16),
        ];

        for (label, vk_fmt, w, h, mips, bw, bh, bpb) in cases {
            let ktx_bytes = build_ktx2(vk_fmt, w, h, mips, bw, bh, bpb);
            let mut img = Image::from_buffer(
                &ktx_bytes,
                ImageType::Extension("ktx2"),
                CompressedImageFormats::all(),
                true,
                ImageSampler::Default,
                RenderAssetUsages::RENDER_WORLD,
            )
            .expect("decode valid KTX2 fixture");
            let decoded_len = img.data.as_ref().expect("decoded payload").len();
            assert_eq!(
                estimate_2d_image_gpu_bytes(&img),
                decoded_len,
                "{label}: estimate must match decoded KTX2 mip-chain data.len()"
            );

            let taken = GpuImage::take_gpu_data(&mut img, None).expect("extract KTX2 image");
            assert_eq!(taken.data.as_ref().map(Vec::len), Some(decoded_len));
            assert!(img.data.is_none());

            let mut images = Assets::<Image>::default();
            let _handle = images.add(img);
            assert_eq!(
                compute_scene_image_telemetry_stats(&images, None, None),
                (w.max(h), decoded_len),
                "{label}: telemetry after GpuImage::take_gpu_data must match pre-extraction bytes"
            );
        }
    }

    #[test]
    fn ensure_image_mip_chain_and_anisotropy_upgrades_pot_rgba8_and_skips_ineligible() {
        use bevy::render::render_resource::Extent3d;

        let make_img = |w: u32, h: u32, format: TextureFormat, address: ImageAddressMode| {
            let mut img = Image::new_fill(
                Extent3d {
                    width: w,
                    height: h,
                    depth_or_array_layers: 1,
                },
                TextureDimension::D2,
                &[200, 140, 40, 255],
                format,
                RenderAssetUsages::RENDER_WORLD,
            );
            let mut desc = ImageSamplerDescriptor::linear();
            desc.address_mode_u = address;
            desc.address_mode_v = address;
            img.sampler = ImageSampler::Descriptor(desc);
            img
        };

        let mut pot = make_img(
            128,
            128,
            TextureFormat::Rgba8UnormSrgb,
            ImageAddressMode::Repeat,
        );
        assert!(ensure_image_mip_chain_and_anisotropy(&mut pot, 8));
        assert_eq!(pot.texture_descriptor.mip_level_count, 8);
        assert_eq!(pot.data_order, TextureDataOrder::MipMajor);
        match &pot.sampler {
            ImageSampler::Descriptor(desc) => {
                assert_eq!(desc.anisotropy_clamp, 8);
                assert_eq!(desc.address_mode_u, ImageAddressMode::Repeat);
                assert_eq!(desc.mipmap_filter, ImageFilterMode::Linear);
            }
            ImageSampler::Default => panic!("expected explicit sampler descriptor"),
        }
        // Calling again on an already-mipmapped image is a no-op.
        assert!(!ensure_image_mip_chain_and_anisotropy(&mut pot, 8));

        // Non-power-of-two and small (<64) images are skipped.
        let mut npot = make_img(
            100,
            128,
            TextureFormat::Rgba8UnormSrgb,
            ImageAddressMode::ClampToEdge,
        );
        assert!(!ensure_image_mip_chain_and_anisotropy(&mut npot, 8));
        assert_eq!(npot.texture_descriptor.mip_level_count, 1);

        let mut tiny = make_img(32, 32, TextureFormat::Rgba8Unorm, ImageAddressMode::Repeat);
        assert!(!ensure_image_mip_chain_and_anisotropy(&mut tiny, 8));

        // Already-extracted `RENDER_WORLD` images (`data: None`) and already-mipmapped images
        // report `false` from `is_image_eligible_for_mip_chain` so callers never call `get_mut`
        // and emit spurious `AssetEvent::Modified` events.
        let mut extracted = make_img(
            128,
            128,
            TextureFormat::Rgba8UnormSrgb,
            ImageAddressMode::Repeat,
        );
        extracted.data = None;
        assert!(!is_image_eligible_for_mip_chain(&extracted));
        assert!(!ensure_image_mip_chain_and_anisotropy(&mut extracted, 8));
        assert!(!is_image_eligible_for_mip_chain(&pot));
    }

    #[test]
    fn binary_asset_hub_tracks_decode_states_and_idle_eviction() {
        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        let mut pending = HashMap::from([
            (
                "/api/project-assets/mesh.obj".to_owned(),
                ("text/plain".to_owned(), b"v 0 0 0\n".to_vec()),
            ),
            (
                "/api/project-assets/model.glb".to_owned(),
                ("model/gltf-binary".to_owned(), b"glTF".to_vec()),
            ),
            (
                "/api/project-assets/data.geojson".to_owned(),
                ("application/geo+json".to_owned(), b"{}".to_vec()),
            ),
            (
                "/api/project-assets/bad.unknown".to_owned(),
                ("application/x-unknown".to_owned(), b"???".to_vec()),
            ),
        ]);

        hub.ingest_pending_assets(&mut pending, &HashMap::new(), None, &mut images);

        assert_eq!(
            hub.key_decode_state("/api/project-assets/mesh.obj"),
            Some(AssetDecodeState::Loaded)
        );
        assert_eq!(
            hub.key_decode_state("/api/project-assets/model.glb"),
            Some(AssetDecodeState::Loaded)
        );
        assert_eq!(
            hub.key_decode_state("/api/project-assets/data.geojson"),
            Some(AssetDecodeState::Loaded)
        );
        assert_eq!(
            hub.key_decode_state("/api/project-assets/bad.unknown"),
            Some(AssetDecodeState::Failed)
        );
        assert!(hub.is_failed("/api/project-assets/bad.unknown"));

        let summary = hub.decode_summary();
        assert_eq!(summary.loading, 0);
        assert_eq!(summary.loaded, 3);
        assert_eq!(summary.failed, 1);
        assert_eq!(summary.total, 4);
        let rev_after_ingest = summary.revision;
        assert!(rev_after_ingest > 0);

        // Idempotent mark_loaded / mark_failed do not bump revision.
        hub.mark_loaded("/api/project-assets/mesh.obj");
        hub.mark_failed("/api/project-assets/bad.unknown");
        assert_eq!(hub.decode_summary().revision, rev_after_ingest);

        // Transitioning Loaded -> Failed bumps revision and updates failed_keys.
        hub.mark_failed("/api/project-assets/mesh.obj");
        assert!(hub.is_failed("/api/project-assets/mesh.obj"));
        assert_eq!(hub.decode_summary().loaded, 2);
        assert_eq!(hub.decode_summary().failed, 2);
        assert_eq!(hub.decode_summary().revision, rev_after_ingest + 1);

        // Idle evict_loaded_mem_assets is a zero-work no-op.
        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin {
                meta_check: bevy::asset::AssetMetaCheck::Never,
                ..default()
            },
        ));
        let asset_server = app.world().resource::<AssetServer>().clone();
        assert_eq!(hub.evict_loaded_mem_assets(&asset_server), 0);
        assert_eq!(hub.decode_summary().revision, rev_after_ingest + 1);
    }

    #[test]
    fn pipeline_heatmap_and_video_fusion_textures_retain_cpu_readback_usage() {
        use digitaltwin_scene::{
            TwinAlphaBlendMode, TwinHeatmapMode, TwinNodeKind, TwinNodePayload, TwinSceneDocument,
            TwinSceneNode, TwinVideoFusionKind,
        };

        let doc = TwinSceneDocument {
            nodes: vec![
                TwinSceneNode {
                    id: "pipe-1".to_owned(),
                    kind: TwinNodeKind::Pipeline,
                    payload: Some(TwinNodePayload::Pipeline {
                        points: vec![[0.0, 0.0, 0.0], [10.0, 0.0, 0.0]],
                        radius: 0.5,
                        offset: [0.0; 3],
                        lod_distance: 0.0,
                        connect_segments: false,
                        base_texture_url: Some("pipe_base.png".to_owned()),
                        alpha_texture_url: Some("pipe_alpha.png".to_owned()),
                        emissive_texture_url: None,
                        rough_metal_texture_url: None,
                        uv_speed: 1.0,
                        disable_lighting: false,
                        unlit: false,
                        emissive_intensity: 0.0,
                        emissive_at_night: false,
                        metallic: 0.0,
                        albedo_color: None,
                        emissive_color: None,
                    }),
                    ..Default::default()
                },
                TwinSceneNode {
                    id: "heat-1".to_owned(),
                    kind: TwinNodeKind::Heatmap,
                    payload: Some(TwinNodePayload::Heatmap {
                        mode: TwinHeatmapMode::default(),
                        radius: 2.0,
                        intensity: 1.0,
                        precision: 1.0,
                        gradient_colors: Vec::new(),
                        max_threshold: 100.0,
                        max_height: 2.0,
                        wireframe: false,
                        alpha_index: 0,
                        alpha_mode: TwinAlphaBlendMode::default(),
                        points: Vec::new(),
                        render_mode: None,
                        blur: 0.5,
                        divisions: 16,
                        bar_size: 1.0,
                        bar_min_height: 0.0,
                        bar_bloom_weight: 0.0,
                        bar_gradient_weight: 1.0,
                        position_offset: [0.0; 3],
                        rotation_y_offset: 0.0,
                        bump_texture_url: None,
                        opacity_texture_url: Some("heat_opacity.png".to_owned()),
                    }),
                    ..Default::default()
                },
                TwinSceneNode {
                    id: "vf-1".to_owned(),
                    kind: TwinNodeKind::VideoFusion,
                    payload: Some(TwinNodePayload::VideoFusion {
                        kind: TwinVideoFusionKind::Projection,
                        target_node_ids: Vec::new(),
                        fov: 45.0,
                        size: [8.0, 4.5],
                        near: 0.5,
                        far: 100.0,
                        depth_bias: 0.01,
                        video_url: "vf_cam.png".to_owned(),
                        alpha: 1.0,
                        alpha_map_url: Some("vf_mask.png".to_owned()),
                        camera_pose: None,
                        protocol_type: Some("hls".to_owned()),
                        hls_url: Some("https://cdn.example.com/cam.m3u8".to_owned()),
                        rtsp_url: None,
                        rtsp_transport: None,
                        allow_h265: false,
                        plane_distance: 20.0,
                        back_face_culling: false,
                    }),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };

        let mut hub = BinaryAssetHub::with_dir(Dir::default());
        hub.sync_scene_texture_intents(0, &doc);

        let mut images = Assets::<Image>::default();
        let mut pending_rgba = HashMap::new();
        for key in [
            "pipe_base.png",
            "pipe_alpha.png",
            "heat_opacity.png",
            "vf_cam.png",
            "https://cdn.example.com/cam.m3u8",
            "vf_mask.png",
        ] {
            pending_rgba.insert(key.to_owned(), (2, 2, vec![200_u8; 16]));
        }
        hub.ingest_pending_assets(&mut HashMap::new(), &pending_rgba, None, &mut images);

        for (key, linear) in [
            ("pipe_base.png", false),
            ("pipe_alpha.png", true),
            ("heat_opacity.png", true),
            ("vf_cam.png", false),
            ("https://cdn.example.com/cam.m3u8", false),
            ("vf_mask.png", true),
        ] {
            let handle = hub
                .resolve_image(key, linear)
                .unwrap_or_else(|| panic!("expected resolved image for {key}"));
            let img = images
                .get(&handle)
                .unwrap_or_else(|| panic!("expected Image asset for {key}"));
            assert!(
                img.asset_usage.contains(RenderAssetUsages::MAIN_WORLD),
                "{key} must retain RenderAssetUsages::MAIN_WORLD for CPU compositing/atlasing, got {:?}",
                img.asset_usage
            );
            assert!(
                img.data.is_some(),
                "{key} must preserve CPU pixel data for compositing/atlasing"
            );
        }
    }
}
