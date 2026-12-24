//! Pure-Rust `.cube` and `.3dl` 3D LUT parser and GPU `TextureDimension::D3` registry.

use bevy::{
    asset::RenderAssetUsages,
    image::{ImageAddressMode, ImageFilterMode, ImageSampler, ImageSamplerDescriptor},
    platform::collections::{HashMap, HashSet},
    prelude::*,
    render::render_resource::{
        Extent3d, TextureDataOrder, TextureDescriptor, TextureDimension, TextureFormat,
        TextureUsages,
    },
};

const MAX_LUT_DIMENSION: usize = 65;

/// Error returned when parsing a `.cube` or `.3dl` 3D LUT fails.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LutParseError {
    /// Human-readable reason describing the invalid LUT structure.
    pub message: String,
}

impl LutParseError {
    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

impl std::fmt::Display for LutParseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for LutParseError {}

/// Supported binary/text 3D LUT file formats.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LutFormat {
    Cube,
    ThreeDl,
}

/// Resource caching parsed `.cube` / `.3dl` 3D LUT images and a `2×2×2` identity fallback.
#[derive(Resource, Clone)]
pub struct BinaryLutRegistry {
    /// Identity `2×2×2` `Rgba8Unorm` 3D LUT image used when color grading LUT is inactive.
    pub identity_lut: Handle<Image>,
    /// Parsed 3D LUT image handles keyed by asset URL/key.
    pub entries: HashMap<String, Handle<Image>>,
    /// Keys that failed parsing so malformed assets are not re-parsed every frame.
    failed_keys: HashSet<String>,
}

impl BinaryLutRegistry {
    /// Initializes the registry with a `2×2×2` identity LUT image added to `images`.
    #[must_use]
    pub fn with_images(images: &mut Assets<Image>) -> Self {
        Self {
            identity_lut: images.add(build_identity_lut_image()),
            entries: HashMap::new(),
            failed_keys: HashSet::new(),
        }
    }

    /// Consumes pending `.3dl` and `.cube` payloads from `pending_binary_assets` and uploads them to `images`.
    ///
    /// Extensionless `text/plain` assets (such as `/api/project-assets/<sha>/text/plain`) are sniffed
    /// and consumed only when they parse as a valid 3D LUT; non-LUT `text/plain` and other binary
    /// assets are left untouched in `pending_binary_assets`.
    pub fn ingest_pending_luts(
        &mut self,
        pending_binary_assets: &mut HashMap<String, (String, Vec<u8>)>,
        images: &mut Assets<Image>,
    ) {
        let mut explicit_keys: Vec<(String, LutFormat)> = Vec::new();
        let mut sniffed_images: Vec<(String, Image)> = Vec::new();

        for (key, (mime, bytes)) in pending_binary_assets.iter() {
            if let Some(format) = detect_lut_format(key, mime) {
                explicit_keys.push((key.clone(), format));
            } else if is_text_plain_lut_candidate(key, mime)
                && let Some(format) = sniff_lut_format(bytes)
                && let Ok(image) = parse_lut_to_image(format, bytes)
            {
                sniffed_images.push((key.clone(), image));
            }
        }

        for (key, format) in explicit_keys {
            let Some((_, bytes)) = pending_binary_assets.remove(&key) else {
                continue;
            };
            match parse_lut_to_image(format, &bytes) {
                Ok(image) => {
                    let handle = images.add(image);
                    self.entries.insert(key.clone(), handle);
                    self.failed_keys.remove(&key);
                }
                Err(_err) => {
                    self.failed_keys.insert(key);
                }
            }
        }

        for (key, image) in sniffed_images {
            if pending_binary_assets.remove(&key).is_some() {
                let handle = images.add(image);
                self.entries.insert(key.clone(), handle);
                self.failed_keys.remove(&key);
            }
        }
    }

    /// Returns `true` if a parsed LUT handle is cached for `key`.
    #[must_use]
    pub fn has_key(&self, key: &str) -> bool {
        self.entries.contains_key(key)
    }

    /// Resolves the active LUT handle for `lut_url` if enabled and loaded, or falls back to `identity_lut`.
    #[must_use]
    pub fn resolve_handle(&self, enabled: bool, lut_url: Option<&str>) -> Handle<Image> {
        if !enabled {
            return self.identity_lut.clone();
        }
        let Some(url) = lut_url.map(str::trim).filter(|u| !u.is_empty()) else {
            return self.identity_lut.clone();
        };
        self.entries
            .get(url)
            .cloned()
            .unwrap_or_else(|| self.identity_lut.clone())
    }
}

/// Detects whether `(key, mime)` refers to a `.cube` or `.3dl` LUT file.
#[must_use]
pub fn detect_lut_format(key: &str, mime: &str) -> Option<LutFormat> {
    let clean_key = key
        .split(['?', '#'])
        .next()
        .unwrap_or(key)
        .trim()
        .to_ascii_lowercase();
    let lower_mime = mime.trim().to_ascii_lowercase();
    if clean_key.ends_with(".cube")
        || lower_mime.contains("cube")
        || clean_key.ends_with("/x-cube")
        || clean_key.ends_with("/cube")
    {
        Some(LutFormat::Cube)
    } else if clean_key.ends_with(".3dl")
        || lower_mime.contains("3dl")
        || clean_key.ends_with("/x-3dl")
        || clean_key.ends_with("/3dl")
    {
        Some(LutFormat::ThreeDl)
    } else {
        None
    }
}

fn is_text_plain_lut_candidate(key: &str, mime: &str) -> bool {
    let clean_key = key
        .split(['?', '#'])
        .next()
        .unwrap_or(key)
        .trim()
        .to_ascii_lowercase();
    let clean_mime = mime
        .split(';')
        .next()
        .unwrap_or(mime)
        .trim()
        .to_ascii_lowercase();
    clean_mime == "text/plain" || clean_key.ends_with("/text/plain")
}

/// Sniffs UTF-8 payload bytes to detect `.cube` or `.3dl` 3D LUT formats when MIME is `text/plain`.
#[must_use]
pub fn sniff_lut_format(bytes: &[u8]) -> Option<LutFormat> {
    if bytes.contains(&0) {
        return None;
    }
    let text = std::str::from_utf8(bytes).ok()?;

    let mut has_cube_3d_header = false;
    let mut has_cube_1d_header = false;
    let mut has_3dl_header = false;
    let mut has_3dl_rgb_row = false;
    let mut all_3dl_lines_valid = true;

    for raw_line in text.trim_start_matches('\u{feff}').lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line.split_whitespace();
        let Some(first) = parts.next() else {
            continue;
        };
        let upper = first.to_ascii_uppercase();
        if upper == "LUT_3D_SIZE" {
            has_cube_3d_header = true;
            break;
        }
        if upper == "LUT_1D_SIZE" {
            has_cube_1d_header = true;
            break;
        }
        if upper == "3DMESH" || upper == "MESH" {
            has_3dl_header = true;
            continue;
        }
        let token_count = 1 + parts.clone().count();
        let all_u32 = first.parse::<u32>().is_ok() && parts.all(|tok| tok.parse::<u32>().is_ok());
        if all_u32 {
            if token_count == 3 {
                has_3dl_rgb_row = true;
            }
        } else {
            all_3dl_lines_valid = false;
        }
    }

    if has_cube_3d_header {
        Some(LutFormat::Cube)
    } else if has_cube_1d_header {
        None
    } else if all_3dl_lines_valid && (has_3dl_rgb_row || has_3dl_header) {
        Some(LutFormat::ThreeDl)
    } else {
        None
    }
}

/// Builds a `2×2×2` `Rgba8Unorm` identity 3D LUT image with trilinear `ClampToEdge` sampling.
#[must_use]
pub fn build_identity_lut_image() -> Image {
    let mut data = Vec::with_capacity(2 * 2 * 2 * 4);
    for z in 0..2 {
        for y in 0..2 {
            for x in 0..2 {
                data.push(if x == 0 { 0 } else { 255 });
                data.push(if y == 0 { 0 } else { 255 });
                data.push(if z == 0 { 0 } else { 255 });
                data.push(255);
            }
        }
    }
    build_rgba8_3d_image(2, data, "identity_3d_lut")
}

/// Parses `.cube` or `.3dl` bytes into a Bevy `Rgba8Unorm` `TextureDimension::D3` `Image`.
///
/// # Errors
/// Returns [`LutParseError`] if the UTF-8 payload is malformed, dimension is outside `2..=65`,
/// or the triplet count does not match `N³`.
pub fn parse_lut_to_image(format: LutFormat, bytes: &[u8]) -> Result<Image, LutParseError> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| LutParseError::new("LUT file is not valid UTF-8 text"))?;
    match format {
        LutFormat::Cube => parse_cube_lut(text),
        LutFormat::ThreeDl => parse_3dl_lut(text),
    }
}

/// Parses an Adobe/Resolve `.cube` 3D LUT into a Bevy `Rgba8Unorm` `TextureDimension::D3` `Image`.
///
/// # Errors
/// Returns [`LutParseError`] if `LUT_3D_SIZE` is missing/invalid or the RGB rows do not equal `N³`.
pub fn parse_cube_lut(text: &str) -> Result<Image, LutParseError> {
    let mut size: Option<usize> = None;
    let mut domain_min = [0.0_f32; 3];
    let mut domain_max = [1.0_f32; 3];
    let mut samples: Vec<[f32; 3]> = Vec::new();

    for raw_line in text.trim_start_matches('\u{feff}').lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line.split_whitespace();
        let Some(first) = parts.next() else {
            continue;
        };
        match first.to_ascii_uppercase().as_str() {
            "TITLE" => continue,
            "LUT_1D_SIZE" => {
                return Err(LutParseError::new(
                    "1D LUTs (LUT_1D_SIZE) are not supported; expected 3D LUT",
                ));
            }
            "LUT_3D_SIZE" => {
                let dim_str = parts
                    .next()
                    .ok_or_else(|| LutParseError::new("LUT_3D_SIZE missing dimension"))?;
                let dim: usize = dim_str
                    .parse()
                    .map_err(|_| LutParseError::new("LUT_3D_SIZE is not a valid integer"))?;
                if !(2..=MAX_LUT_DIMENSION).contains(&dim) {
                    return Err(LutParseError::new(format!(
                        "LUT_3D_SIZE {dim} out of supported range 2..={MAX_LUT_DIMENSION}"
                    )));
                }
                size = Some(dim);
                samples.reserve(dim * dim * dim);
            }
            "DOMAIN_MIN" => {
                domain_min = parse_f32_triplet(parts)?;
            }
            "DOMAIN_MAX" => {
                domain_max = parse_f32_triplet(parts)?;
            }
            _ => {
                let r = first
                    .parse::<f32>()
                    .map_err(|_| LutParseError::new(format!("Unexpected .cube token: {first}")))?;
                let g = parts
                    .next()
                    .ok_or_else(|| LutParseError::new("Incomplete RGB row in .cube LUT"))?
                    .parse::<f32>()
                    .map_err(|_| LutParseError::new("Invalid green value in .cube LUT"))?;
                let b = parts
                    .next()
                    .ok_or_else(|| LutParseError::new("Incomplete RGB row in .cube LUT"))?
                    .parse::<f32>()
                    .map_err(|_| LutParseError::new("Invalid blue value in .cube LUT"))?;
                if !r.is_finite() || !g.is_finite() || !b.is_finite() {
                    return Err(LutParseError::new("Non-finite float in .cube LUT"));
                }
                samples.push([r, g, b]);
            }
        }
    }

    let dim = size.ok_or_else(|| LutParseError::new("Missing LUT_3D_SIZE header in .cube LUT"))?;
    let expected = dim * dim * dim;
    if samples.len() != expected {
        return Err(LutParseError::new(format!(
            "Expected {expected} RGB rows for {dim}³ .cube LUT, found {}",
            samples.len()
        )));
    }

    // `.cube` stores R fastest, G middle, B slowest -> matches x + y*N + z*N*N directly!
    let mut data = Vec::with_capacity(expected * 4);
    for [r, g, b] in samples {
        let nr = normalize_domain(r, domain_min[0], domain_max[0]);
        let ng = normalize_domain(g, domain_min[1], domain_max[1]);
        let nb = normalize_domain(b, domain_min[2], domain_max[2]);
        data.push(unit_to_u8(nr));
        data.push(unit_to_u8(ng));
        data.push(unit_to_u8(nb));
        data.push(255);
    }

    Ok(build_rgba8_3d_image(dim as u32, data, "cube_3d_lut"))
}

/// Parses an Autodesk/Smoke/Resolve `.3dl` 3D LUT into a Bevy `Rgba8Unorm` `TextureDimension::D3` `Image`.
///
/// # Errors
/// Returns [`LutParseError`] if rows are malformed or the sample count is not a valid cube `N³` (`2..=65`).
pub fn parse_3dl_lut(text: &str) -> Result<Image, LutParseError> {
    let mut parsed_rows: Vec<Vec<u32>> = Vec::new();
    let mut max_val: u32 = 0;

    for raw_line in text.trim_start_matches('\u{feff}').lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let tokens: Vec<&str> = line.split_whitespace().collect();
        // Skip optional non-numeric header/comment metadata if present, else require integers.
        let mut vals = Vec::with_capacity(tokens.len());
        let mut all_ints = true;
        for tok in &tokens {
            match tok.parse::<u32>() {
                Ok(v) => vals.push(v),
                Err(_) => {
                    all_ints = false;
                    break;
                }
            }
        }
        if !all_ints {
            continue;
        }
        if vals.len() == 3 {
            max_val = max_val.max(vals[0]).max(vals[1]).max(vals[2]);
            parsed_rows.push(vals);
        } else if vals.len() >= 2 && parsed_rows.is_empty() {
            // Optional 1D input shaper table line at the top of `.3dl` files (e.g. "0 64 128 ... 1023").
            continue;
        } else {
            return Err(LutParseError::new(
                "Malformed row in .3dl LUT (expected 3 integer channels)",
            ));
        }
    }

    if parsed_rows.is_empty() {
        return Err(LutParseError::new("No RGB entries found in .3dl LUT"));
    }

    let dim = integer_cbrt(parsed_rows.len()).ok_or_else(|| {
        LutParseError::new(format!(
            ".3dl entry count {} is not a perfect cube N³",
            parsed_rows.len()
        ))
    })?;
    if !(2..=MAX_LUT_DIMENSION).contains(&dim) {
        return Err(LutParseError::new(format!(
            ".3dl dimension {dim} out of supported range 2..={MAX_LUT_DIMENSION}"
        )));
    }

    let scale_max = if max_val <= 255 {
        255.0_f32
    } else if max_val <= 1023 {
        1023.0_f32
    } else if max_val <= 4095 {
        4095.0_f32
    } else {
        65535.0_f32
    };

    // Standard `.3dl` orders entries R-outer, G-middle, B-inner: idx = r*N*N + g*N + b.
    // Reorder into GPU 3D texture order (x=R, y=G, z=B): dst_idx = z*N*N + y*N + x.
    let mut data = vec![0_u8; dim * dim * dim * 4];
    for r in 0..dim {
        for g in 0..dim {
            for b in 0..dim {
                let src_idx = r * dim * dim + g * dim + b;
                let row = &parsed_rows[src_idx];
                let dst_idx = (b * dim * dim + g * dim + r) * 4;
                data[dst_idx] = unit_to_u8(row[0] as f32 / scale_max);
                data[dst_idx + 1] = unit_to_u8(row[1] as f32 / scale_max);
                data[dst_idx + 2] = unit_to_u8(row[2] as f32 / scale_max);
                data[dst_idx + 3] = 255;
            }
        }
    }

    Ok(build_rgba8_3d_image(dim as u32, data, "3dl_3d_lut"))
}

fn parse_f32_triplet<'a>(
    mut parts: impl Iterator<Item = &'a str>,
) -> Result<[f32; 3], LutParseError> {
    let mut out = [0.0_f32; 3];
    for slot in &mut out {
        let s = parts
            .next()
            .ok_or_else(|| LutParseError::new("Expected 3 floats in .cube DOMAIN directive"))?;
        let val: f32 = s
            .parse()
            .map_err(|_| LutParseError::new("Invalid float in .cube DOMAIN directive"))?;
        if !val.is_finite() {
            return Err(LutParseError::new(
                "Non-finite float in .cube DOMAIN directive",
            ));
        }
        *slot = val;
    }
    Ok(out)
}

fn normalize_domain(value: f32, min_v: f32, max_v: f32) -> f32 {
    let span = max_v - min_v;
    if span.abs() <= 1e-6 {
        value.clamp(0.0, 1.0)
    } else {
        ((value - min_v) / span).clamp(0.0, 1.0)
    }
}

fn unit_to_u8(value: f32) -> u8 {
    (value.clamp(0.0, 1.0) * 255.0).round() as u8
}

fn integer_cbrt(count: usize) -> Option<usize> {
    let approx = (count as f64).cbrt().round() as usize;
    (approx.saturating_sub(1)..=approx.saturating_add(1)).find(|&candidate| {
        candidate
            .checked_mul(candidate)
            .and_then(|s| s.checked_mul(candidate))
            == Some(count)
    })
}

fn build_rgba8_3d_image(dim: u32, data: Vec<u8>, label: &'static str) -> Image {
    let sampler = ImageSampler::Descriptor(ImageSamplerDescriptor {
        label: Some(format!("{label}_sampler")),
        address_mode_u: ImageAddressMode::ClampToEdge,
        address_mode_v: ImageAddressMode::ClampToEdge,
        address_mode_w: ImageAddressMode::ClampToEdge,
        mag_filter: ImageFilterMode::Linear,
        min_filter: ImageFilterMode::Linear,
        mipmap_filter: ImageFilterMode::Linear,
        ..default()
    });
    Image {
        data: Some(data),
        data_order: TextureDataOrder::default(),
        texture_descriptor: TextureDescriptor {
            label: Some(label),
            size: Extent3d {
                width: dim,
                height: dim,
                depth_or_array_layers: dim,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: TextureDimension::D3,
            format: TextureFormat::Rgba8Unorm,
            usage: TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST,
            view_formats: &[],
        },
        sampler,
        texture_view_descriptor: None,
        asset_usage: RenderAssetUsages::RENDER_WORLD,
        copy_on_resize: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identity_lut_has_2x2x2_corners() {
        let img = build_identity_lut_image();
        assert_eq!(img.texture_descriptor.dimension, TextureDimension::D3);
        assert_eq!(img.texture_descriptor.format, TextureFormat::Rgba8Unorm);
        assert_eq!(img.asset_usage, RenderAssetUsages::RENDER_WORLD);
        assert_eq!(
            img.texture_descriptor.size,
            Extent3d {
                width: 2,
                height: 2,
                depth_or_array_layers: 2,
            }
        );
        let data = img.data.as_ref().expect("identity lut data");
        assert_eq!(&data[0..4], &[0, 0, 0, 255]);
        assert_eq!(&data[data.len() - 4..], &[255, 255, 255, 255]);
    }

    #[test]
    fn parses_cube_lut_with_domain_and_comments() {
        let cube = "\
# Sample 2x2x2 .cube LUT
TITLE \"Test\"
LUT_3D_SIZE 2
DOMAIN_MIN 0.0 0.0 0.0
DOMAIN_MAX 1.0 1.0 1.0
0.0 0.0 0.0
1.0 0.0 0.0
0.0 1.0 0.0
1.0 1.0 0.0
0.0 0.0 1.0
1.0 0.0 1.0
0.0 1.0 1.0
1.0 1.0 1.0
";
        let img = parse_lut_to_image(LutFormat::Cube, cube.as_bytes()).expect("valid .cube");
        assert_eq!(img.texture_descriptor.size.width, 2);
        let data = img.data.as_ref().expect("cube data");
        assert_eq!(data.len(), 2 * 2 * 2 * 4);
        assert_eq!(&data[4..8], &[255, 0, 0, 255]);
        assert_eq!(&data[16..20], &[0, 0, 255, 255]);
    }

    #[test]
    fn parses_3dl_lut_reordering_r_outer_to_d3_x_fastest() {
        // 2x2x2 10-bit .3dl in R-outer, G-middle, B-inner order:
        // (r=0,g=0,b=0), (0,0,1), (0,1,0), (0,1,1), (1,0,0), (1,0,1), (1,1,0), (1,1,1)
        let dl3 = "\
# Shaper header
0 1023
0 0 0
0 0 1023
0 1023 0
0 1023 1023
1023 0 0
1023 0 1023
1023 1023 0
1023 1023 1023
";
        let img = parse_lut_to_image(LutFormat::ThreeDl, dl3.as_bytes()).expect("valid .3dl");
        let data = img.data.as_ref().expect("3dl data");
        assert_eq!(img.texture_descriptor.size.width, 2);
        // Texel (x=1, y=0, z=0) -> index 1 -> [255, 0, 0, 255]
        assert_eq!(&data[4..8], &[255, 0, 0, 255]);
        // Texel (x=0, y=0, z=1) -> index 4 -> [0, 0, 255, 255]
        assert_eq!(&data[16..20], &[0, 0, 255, 255]);
    }

    #[test]
    fn rejects_malformed_and_oversized_luts() {
        assert!(parse_cube_lut("LUT_3D_SIZE 1\n0 0 0\n").is_err());
        assert!(parse_cube_lut("LUT_3D_SIZE 66\n").is_err());
        assert!(parse_cube_lut("LUT_3D_SIZE 2\n0 0 0\n").is_err());
        assert!(parse_3dl_lut("0 255 0\n255 255 255\n").is_err());
    }

    #[test]
    fn binary_lut_registry_consumes_only_lut_assets() {
        let mut images = Assets::<Image>::default();
        let mut registry = BinaryLutRegistry::with_images(&mut images);
        let mut pending = HashMap::new();
        pending.insert(
            "/api/project-assets/grade.cube".to_owned(),
            (
                "text/plain".to_owned(),
                b"LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n".to_vec(),
            ),
        );
        pending.insert(
            "/api/project-assets/model.glb".to_owned(),
            ("model/gltf-binary".to_owned(), vec![1, 2, 3, 4]),
        );

        registry.ingest_pending_luts(&mut pending, &mut images);
        assert!(
            registry
                .entries
                .contains_key("/api/project-assets/grade.cube")
        );
        assert!(!pending.contains_key("/api/project-assets/grade.cube"));
        assert!(pending.contains_key("/api/project-assets/model.glb"));
        assert_eq!(
            registry.resolve_handle(true, Some("/api/project-assets/grade.cube")),
            registry.entries["/api/project-assets/grade.cube"]
        );
        assert_eq!(
            registry.resolve_handle(false, Some("/api/project-assets/grade.cube")),
            registry.identity_lut
        );
    }

    #[test]
    fn ingest_pending_luts_consumes_extensionless_text_plain_cube_and_3dl_without_hub_failure() {
        let mut images = Assets::<Image>::default();
        let mut registry = BinaryLutRegistry::with_images(&mut images);
        let mut hub = crate::asset_hub::BinaryAssetHub::default();

        let cube_key = "/api/project-assets/deadbeef0001/text/plain".to_owned();
        let cube_charset_key = "/api/project-assets/deadbeef0002/text/plain?v=2#lut".to_owned();
        let dl3_key = "/api/project-assets/deadbeef0003/text/plain".to_owned();
        let dl3_mesh_key = "/api/project-assets/deadbeef0004/bin".to_owned();
        let path_only_text_plain_key = "/api/project-assets/deadbeef0005/text/plain".to_owned();

        let cube_bytes =
            b"LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n".to_vec();
        let dl3_bytes = b"\
# Shaper header
0 1023
0 0 0
0 0 1023
0 1023 0
0 1023 1023
1023 0 0
1023 0 1023
1023 1023 0
1023 1023 1023
"
        .to_vec();
        let dl3_mesh_bytes = b"\
3DMESH
Mesh 0 10
0 1023
0 0 0
0 0 1023
0 1023 0
0 1023 1023
1023 0 0
1023 0 1023
1023 1023 0
1023 1023 1023
"
        .to_vec();

        let mut pending = HashMap::new();
        pending.insert(
            cube_key.clone(),
            ("text/plain".to_owned(), cube_bytes.clone()),
        );
        pending.insert(
            cube_charset_key.clone(),
            ("TEXT/PLAIN; charset=utf-8".to_owned(), cube_bytes.clone()),
        );
        pending.insert(dl3_key.clone(), ("text/plain".to_owned(), dl3_bytes));
        pending.insert(
            dl3_mesh_key.clone(),
            ("text/plain; charset=utf-8".to_owned(), dl3_mesh_bytes),
        );
        pending.insert(
            path_only_text_plain_key.clone(),
            ("application/octet-stream".to_owned(), cube_bytes),
        );

        registry.ingest_pending_luts(&mut pending, &mut images);
        hub.ingest_pending_assets(&mut pending, &HashMap::new(), None, &mut images);

        for key in [
            &cube_key,
            &cube_charset_key,
            &dl3_key,
            &dl3_mesh_key,
            &path_only_text_plain_key,
        ] {
            assert!(
                registry.entries.contains_key(key),
                "expected LUT registry to ingest {key}"
            );
            assert!(
                !pending.contains_key(key),
                "expected LUT key {key} to be removed from pending_binary_assets"
            );
            assert!(
                !hub.is_failed(key),
                "expected BinaryAssetHub::is_failed({key}) to remain false"
            );
            assert_ne!(
                registry.resolve_handle(true, Some(key)),
                registry.identity_lut,
                "expected active handle for {key}"
            );
        }
        assert!(pending.is_empty());
    }

    #[test]
    fn ingest_pending_luts_leaves_non_lut_text_plain_untouched() {
        let mut images = Assets::<Image>::default();
        let mut registry = BinaryLutRegistry::with_images(&mut images);

        let plain_key = "/api/project-assets/deadbeef1001/text/plain".to_owned();
        let json_key = "/api/project-assets/deadbeef1002/text/plain".to_owned();
        let obj_key = "/api/project-assets/deadbeef1003/text/plain".to_owned();
        let lut_1d_key = "/api/project-assets/deadbeef1004/text/plain".to_owned();
        let broken_cube_key = "/api/project-assets/deadbeef1005/text/plain".to_owned();

        let mut pending = HashMap::new();
        pending.insert(
            plain_key.clone(),
            ("text/plain".to_owned(), b"Hello world\n1 2 3\n".to_vec()),
        );
        pending.insert(
            json_key.clone(),
            (
                "text/plain; charset=utf-8".to_owned(),
                br#"{"type":"FeatureCollection","features":[]}"#.to_vec(),
            ),
        );
        pending.insert(
            obj_key.clone(),
            ("text/plain".to_owned(), b"v 0 0 0\nf 1 2 3\n".to_vec()),
        );
        pending.insert(
            lut_1d_key.clone(),
            (
                "text/plain".to_owned(),
                b"LUT_1D_SIZE 2\n0 0 0\n1 1 1\n".to_vec(),
            ),
        );
        pending.insert(
            broken_cube_key.clone(),
            ("text/plain".to_owned(), b"LUT_3D_SIZE 2\n0 0 0\n".to_vec()),
        );

        registry.ingest_pending_luts(&mut pending, &mut images);

        assert!(registry.entries.is_empty());
        assert_eq!(pending.len(), 5);
        for key in [
            &plain_key,
            &json_key,
            &obj_key,
            &lut_1d_key,
            &broken_cube_key,
        ] {
            assert!(
                pending.contains_key(key),
                "non-LUT or invalid key {key} must remain untouched in pending_binary_assets"
            );
        }
    }

    #[test]
    fn tier5_adversarial_lut_zero_oom_cap_and_truncated_rows() {
        assert!(parse_cube_lut("LUT_3D_SIZE 0\n").is_err());
        assert!(parse_cube_lut("LUT_3D_SIZE 256\n0 0 0\n").is_err());
        // Truncated 2x2x2 cube (7 rows instead of 8)
        assert!(
            parse_cube_lut("LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n")
                .is_err()
        );
        // Non-finite float row
        assert!(
            parse_cube_lut(
                "LUT_3D_SIZE 2\nNaN 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n"
            )
            .is_err()
        );
    }
}
