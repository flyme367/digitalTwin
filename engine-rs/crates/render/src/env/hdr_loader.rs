//! Pure-Rust Radiance `.hdr` (RGBE/XYZE) decoder and CPU equirectangular-to-cubemap IBL builder.
//!
//! Produces `Rgba16Float` cubemaps in `TextureDataOrder::LayerMajor` so `Skybox` and
//! `EnvironmentMapLight` remain filterable and compliant on both WebGPU and WebGL2.

use std::{
    collections::{HashMap, HashSet},
    error::Error,
    fmt,
};

use bevy::{
    asset::RenderAssetUsages,
    image::{ImageAddressMode, ImageFilterMode, ImageSampler, ImageSamplerDescriptor},
    prelude::*,
    render::render_resource::{
        Extent3d, TextureDataOrder, TextureDimension, TextureFormat, TextureUsages,
        TextureViewDescriptor, TextureViewDimension,
    },
};

/// Maximum equirectangular width kept on CPU to keep WASM32 peak memory bounded.
pub const DEFAULT_MAX_EQUIRECT_W: u32 = 1024;
/// Maximum equirectangular height kept on CPU.
pub const DEFAULT_MAX_EQUIRECT_H: u32 = 512;

/// Default cubemap face dimensions matching Bevy `Skybox` & `EnvironmentMapLight`.
pub const DEFAULT_SKYBOX_FACE_SIZE: u32 = 256;
/// Default specular prefiltered cubemap base face size (`8` mips down to `1×1`).
pub const DEFAULT_SPECULAR_FACE_SIZE: u32 = 128;
/// Default L2 SH diffuse irradiance cubemap face size.
pub const DEFAULT_DIFFUSE_FACE_SIZE: u32 = 16;

/// Error returned when parsing a Radiance `.hdr` buffer fails.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HdrParseError {
    /// Human-readable reason for the parse failure.
    pub message: String,
}

impl HdrParseError {
    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

impl fmt::Display for HdrParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "HDR parse error: {}", self.message)
    }
}

impl Error for HdrParseError {}

/// Decoded linear HDR equirectangular image (row-major top-to-bottom, left-to-right).
#[derive(Debug, Clone)]
pub struct DecodedHdrEquirect {
    /// Image width in pixels.
    pub width: u32,
    /// Image height in pixels.
    pub height: u32,
    /// Linear RGB triplets clamped to half-float finite range `[0.0, 65504.0]`.
    pub pixels: Vec<[f32; 3]>,
}

/// GPU image handles produced from an `.hdr` asset or fallback sky color.
#[derive(Debug, Clone)]
pub struct HdrCubemapBundle {
    /// High-res skybox cubemap (`256×256×6`).
    pub skybox: Handle<Image>,
    /// L2 SH diffuse irradiance cubemap (`16×16×6`).
    pub diffuse_ibl: Handle<Image>,
    /// Mip-chained specular IBL cubemap (`128×128×6`, `8` mips).
    pub specular_ibl: Handle<Image>,
}

/// Registry caching parsed `.hdr` cubemap bundles and fallback cubemaps.
#[derive(Resource, Default)]
pub struct HdrCubemapRegistry {
    /// Successfully parsed `.hdr`/`.dds` bundles keyed by asset URL/key.
    pub entries: HashMap<String, HdrCubemapBundle>,
    /// Cached linear equirectangular source per `.hdr`/`.dds` key for tinted panorama variants.
    pub equirect_sources: HashMap<String, DecodedHdrEquirect>,
    /// Default fallback cubemap bundle when no HDRI is loaded or a `.hdr` fails to parse.
    pub default_bundle: Option<HdrCubemapBundle>,
    /// Solid-color cubemap cache keyed by quantized `(r, g, b)` bytes.
    solid_cache: HashMap<[u8; 3], HdrCubemapBundle>,
    /// Keys that failed parsing so repeated frames do not re-attempt invalid bytes.
    failed_keys: HashSet<String>,
    /// Last parse failure message (if any).
    pub last_error: Option<String>,
}

impl HdrCubemapRegistry {
    /// Returns `true` if `key` has already been parsed or failed.
    #[must_use]
    pub fn has_key(&self, key: &str) -> bool {
        self.entries.contains_key(key) || self.failed_keys.contains(key)
    }

    /// Drains `.hdr` and `.dds` binary assets from `pending_binary_assets` without touching `.cube`/`.3dl`/`.glb`.
    pub fn ingest_pending_hdrs(
        &mut self,
        pending_binary_assets: &mut HashMap<String, (String, Vec<u8>)>,
        images: &mut Assets<Image>,
    ) {
        let env_keys: Vec<(String, bool)> = pending_binary_assets
            .iter()
            .filter_map(|(key, (mime, bytes))| {
                let is_dds = super::panorama_sky::is_dds_asset(key, mime, bytes);
                if is_dds || is_hdr_asset(key, mime) {
                    Some((key.clone(), is_dds))
                } else {
                    None
                }
            })
            .collect();

        for (key, is_dds) in env_keys {
            let Some((_, bytes)) = pending_binary_assets.remove(&key) else {
                continue;
            };
            if is_dds {
                match super::panorama_sky::parse_dds_to_cubemap_images(&bytes) {
                    Ok((sky_img, diff_img, spec_img, eq)) => {
                        let bundle = HdrCubemapBundle {
                            skybox: images.add(sky_img),
                            diffuse_ibl: images.add(diff_img),
                            specular_ibl: images.add(spec_img),
                        };
                        self.failed_keys.remove(&key);
                        self.equirect_sources.insert(key.clone(), eq);
                        self.entries.insert(key, bundle);
                    }
                    Err(err) => {
                        self.last_error = Some(format!("{key}: {err}"));
                        self.failed_keys.insert(key);
                    }
                }
                continue;
            }
            match parse_radiance_hdr(&bytes, DEFAULT_MAX_EQUIRECT_W, DEFAULT_MAX_EQUIRECT_H) {
                Ok(eq) => {
                    let (sky_img, diff_img, spec_img) = build_cubemap_images_from_equirect(
                        &eq,
                        DEFAULT_SKYBOX_FACE_SIZE,
                        DEFAULT_SPECULAR_FACE_SIZE,
                        DEFAULT_DIFFUSE_FACE_SIZE,
                    );
                    let bundle = HdrCubemapBundle {
                        skybox: images.add(sky_img),
                        diffuse_ibl: images.add(diff_img),
                        specular_ibl: images.add(spec_img),
                    };
                    self.failed_keys.remove(&key);
                    self.equirect_sources.insert(key.clone(), eq);
                    self.entries.insert(key, bundle);
                }
                Err(err) => {
                    self.last_error = Some(format!("{key}: {err}"));
                    self.failed_keys.insert(key);
                }
            }
        }
    }

    /// Resolves a cubemap bundle for `key`, falling back to a procedural solid/gradient cubemap.
    pub fn resolve_bundle_or_fallback(
        &mut self,
        key: Option<&str>,
        fallback_color: Color,
        images: &mut Assets<Image>,
    ) -> (HdrCubemapBundle, bool) {
        if let Some(k) = key
            && let Some(bundle) = self.entries.get(k)
        {
            return (bundle.clone(), true);
        }

        let srgb = fallback_color.to_srgba();
        let cache_key = [
            (srgb.red.clamp(0.0, 1.0) * 255.0).round() as u8,
            (srgb.green.clamp(0.0, 1.0) * 255.0).round() as u8,
            (srgb.blue.clamp(0.0, 1.0) * 255.0).round() as u8,
        ];
        if let Some(bundle) = self.solid_cache.get(&cache_key) {
            return (bundle.clone(), false);
        }

        let lin = fallback_color.to_linear();
        let top = [
            (lin.red * 1.15).clamp(0.0, 65504.0),
            (lin.green * 1.15).clamp(0.0, 65504.0),
            (lin.blue * 1.15).clamp(0.0, 65504.0),
        ];
        let bot = [
            (lin.red * 0.55).clamp(0.0, 65504.0),
            (lin.green * 0.55).clamp(0.0, 65504.0),
            (lin.blue * 0.55).clamp(0.0, 65504.0),
        ];
        let bundle = build_gradient_cubemap_bundle(top, bot, images);
        self.solid_cache.insert(cache_key, bundle.clone());
        if self.default_bundle.is_none() {
            self.default_bundle = Some(bundle.clone());
        }
        (bundle, false)
    }
}

/// Returns `true` when `key` or `mime` identifies a Radiance `.hdr` asset.
#[must_use]
pub fn is_hdr_asset(key: &str, mime: &str) -> bool {
    let lower_mime = mime.to_ascii_lowercase();
    if lower_mime.contains("radiance")
        || lower_mime.contains("image/hdr")
        || lower_mime.contains("image/x-hdr")
    {
        return true;
    }
    let clean = key
        .split(['?', '#'])
        .next()
        .unwrap_or(key)
        .trim()
        .to_ascii_lowercase();
    clean.ends_with(".hdr")
        || clean.ends_with("/image/vnd.radiance")
        || clean.ends_with("/image/x-hdr")
        || clean.ends_with("/image/hdr")
}

/// Converts an `f32` to IEEE-754 binary16 (`u16`), clamping overflows to max finite `65504.0`
/// and mapping `NaN`/negatives cleanly so IBL/bloom never receive `Inf`/`NaN`.
#[must_use]
pub fn f32_to_f16(value: f32) -> u16 {
    if !value.is_finite() {
        return if value.is_nan() {
            0
        } else if value.is_sign_negative() {
            0xFBFF
        } else {
            0x7BFF
        };
    }

    let bits = value.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let abs_bits = bits & 0x7FFF_FFFF;

    // Overflow -> max finite half-float (0x7BFF = 65504.0).
    if abs_bits >= 0x477F_E000 {
        return sign | 0x7BFF;
    }
    // Underflow / subnormal range.
    if abs_bits < 0x3880_0000 {
        if abs_bits < 0x3300_0000 {
            return sign;
        }
        let exp = (abs_bits >> 23) as i32;
        let mant = (abs_bits & 0x007F_FFFF) | 0x0080_0000;
        let shift = (126 - exp) - 13;
        if shift >= 24 {
            return sign;
        }
        let round_bit = 1u32 << (shift - 1);
        let sub = (mant + round_bit) >> shift;
        return sign | (sub as u16);
    }

    let exp = (((abs_bits >> 23) as i32) - 127 + 15) as u16;
    let mant = abs_bits & 0x007F_FFFF;
    // Round to nearest even.
    let rounded = mant + 0x0000_0FFF + ((mant >> 13) & 1);
    let (final_exp, final_mant) = if rounded >= 0x0080_0000 {
        (exp + 1, 0u16)
    } else {
        (exp, (rounded >> 13) as u16)
    };
    if final_exp >= 31 {
        return sign | 0x7BFF;
    }
    sign | (final_exp << 10) | final_mant
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum HdrColorFormat {
    Rgbe,
    Xyze,
}

/// Parses a Radiance `.hdr` file (adaptive RLE `[2, 2, hi, lo]`, legacy RLE, or uncompressed RGBE)
/// and downsamples per scanline on the fly to fit within `(max_equirect_w, max_equirect_h)`.
///
/// # Errors
/// Returns [`HdrParseError`] if the header, format, or dimensions are invalid or if the pixel data
/// is truncated.
pub fn parse_radiance_hdr(
    bytes: &[u8],
    max_equirect_w: u32,
    max_equirect_h: u32,
) -> Result<DecodedHdrEquirect, HdrParseError> {
    if bytes.len() < 12 {
        return Err(HdrParseError::new("file too short"));
    }

    let mut pos = 0usize;
    let first_line = read_header_line(bytes, &mut pos)?;
    if !first_line.starts_with("#?RADIANCE") && !first_line.starts_with("#?RGBE") {
        return Err(HdrParseError::new("missing #?RADIANCE or #?RGBE magic"));
    }

    let mut exposure = 1.0_f32;
    let mut format = HdrColorFormat::Rgbe;
    let mut seen_blank = false;
    while pos < bytes.len() {
        let line = read_header_line(bytes, &mut pos)?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            seen_blank = true;
            break;
        }
        if trimmed.starts_with('#') {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("FORMAT=") {
            match rest.trim() {
                "32-bit_rle_rgbe" => format = HdrColorFormat::Rgbe,
                "32-bit_rle_xyze" => format = HdrColorFormat::Xyze,
                other => {
                    return Err(HdrParseError::new(format!(
                        "unsupported HDR format '{other}'"
                    )));
                }
            }
        } else if let Some(rest) = trimmed.strip_prefix("EXPOSURE=")
            && let Ok(val) = rest.trim().parse::<f32>()
            && val.is_finite()
            && val > 0.0
        {
            exposure *= val;
        }
    }
    if !seen_blank {
        return Err(HdrParseError::new("unterminated HDR header"));
    }

    let res_line = read_header_line(bytes, &mut pos)?;
    let (src_w, src_h, flip_x, flip_y) = parse_resolution_line(&res_line)?;

    let dst_w = src_w.min(max_equirect_w.max(4)) as usize;
    let dst_h = src_h.min(max_equirect_h.max(2)) as usize;
    let w = src_w as usize;
    let h = src_h as usize;

    let mut accum = vec![[0.0_f32; 3]; dst_w * dst_h];
    let mut counts = vec![0_u32; dst_w * dst_h];
    let mut scanline = vec![[0_u8; 4]; w];
    let inv_exposure = if exposure > 1e-6 { 1.0 / exposure } else { 1.0 };

    for y in 0..h {
        decode_hdr_scanline(bytes, &mut pos, &mut scanline)?;
        let dst_y_raw = (y * dst_h) / h;
        let dst_y = if flip_y {
            dst_h - 1 - dst_y_raw
        } else {
            dst_y_raw
        };
        let row_offset = dst_y * dst_w;
        for (x, rgbe) in scanline.iter().enumerate() {
            let src_x = if flip_x { w - 1 - x } else { x };
            let dst_x = (src_x * dst_w) / w;
            let rgb = decode_rgbe_pixel(*rgbe, inv_exposure, format);
            let idx = row_offset + dst_x;
            accum[idx][0] += rgb[0];
            accum[idx][1] += rgb[1];
            accum[idx][2] += rgb[2];
            counts[idx] += 1;
        }
    }

    let pixels = accum
        .into_iter()
        .zip(counts)
        .map(|(sum, count)| {
            if count == 0 {
                [0.0; 3]
            } else {
                let inv = 1.0 / (count as f32);
                [
                    (sum[0] * inv).clamp(0.0, 65504.0),
                    (sum[1] * inv).clamp(0.0, 65504.0),
                    (sum[2] * inv).clamp(0.0, 65504.0),
                ]
            }
        })
        .collect();

    Ok(DecodedHdrEquirect {
        width: dst_w as u32,
        height: dst_h as u32,
        pixels,
    })
}

fn read_header_line(bytes: &[u8], pos: &mut usize) -> Result<String, HdrParseError> {
    let start = *pos;
    if start >= bytes.len() {
        return Err(HdrParseError::new("unexpected EOF in header"));
    }
    while *pos < bytes.len() && bytes[*pos] != b'\n' {
        *pos += 1;
        if *pos - start > 4096 {
            return Err(HdrParseError::new("header line exceeds 4096 bytes"));
        }
    }
    let end = *pos;
    if *pos < bytes.len() && bytes[*pos] == b'\n' {
        *pos += 1;
    }
    let slice = if end > start && bytes[end - 1] == b'\r' {
        &bytes[start..end - 1]
    } else {
        &bytes[start..end]
    };
    Ok(String::from_utf8_lossy(slice).into_owned())
}

fn parse_resolution_line(line: &str) -> Result<(u32, u32, bool, bool), HdrParseError> {
    let parts: Vec<&str> = line.split_whitespace().collect();
    if parts.len() != 4 {
        return Err(HdrParseError::new(format!(
            "invalid resolution line '{line}'"
        )));
    }
    let y_sign = parts[0];
    let h: u32 = parts[1]
        .parse()
        .map_err(|_| HdrParseError::new("invalid HDR height"))?;
    let x_sign = parts[2];
    let w: u32 = parts[3]
        .parse()
        .map_err(|_| HdrParseError::new("invalid HDR width"))?;

    if w == 0 || h == 0 || w > 16_384 || h > 16_384 {
        return Err(HdrParseError::new(format!(
            "HDR dimensions out of range: {w}x{h}"
        )));
    }
    let flip_y = match y_sign {
        "-Y" => false,
        "+Y" => true,
        _ => return Err(HdrParseError::new("expected -Y or +Y axis")),
    };
    let flip_x = match x_sign {
        "+X" => false,
        "-X" => true,
        _ => return Err(HdrParseError::new("expected +X or -X axis")),
    };
    Ok((w, h, flip_x, flip_y))
}

fn decode_hdr_scanline(
    bytes: &[u8],
    pos: &mut usize,
    out: &mut [[u8; 4]],
) -> Result<(), HdrParseError> {
    let w = out.len();
    if *pos + 4 > bytes.len() {
        return Err(HdrParseError::new("truncated HDR scanline"));
    }

    let b0 = bytes[*pos];
    let b1 = bytes[*pos + 1];
    let b2 = bytes[*pos + 2];
    let b3 = bytes[*pos + 3];
    let encoded_w = (usize::from(b2) << 8) | usize::from(b3);

    // New adaptive RLE scanline (`[2, 2, w_hi, w_lo]`, width 8..=32767).
    if b0 == 2 && b1 == 2 && encoded_w == w && (8..=32767).contains(&w) {
        *pos += 4;
        for channel in 0..4 {
            let mut x = 0usize;
            while x < w {
                if *pos >= bytes.len() {
                    return Err(HdrParseError::new("truncated adaptive RLE channel"));
                }
                let code = bytes[*pos];
                *pos += 1;
                if code > 128 {
                    let run_len = usize::from(code - 128);
                    if x + run_len > w || *pos >= bytes.len() {
                        return Err(HdrParseError::new("invalid adaptive RLE run"));
                    }
                    let val = bytes[*pos];
                    *pos += 1;
                    for px in &mut out[x..x + run_len] {
                        px[channel] = val;
                    }
                    x += run_len;
                } else {
                    let count = usize::from(code);
                    if count == 0 || x + count > w || *pos + count > bytes.len() {
                        return Err(HdrParseError::new("invalid adaptive RLE literal"));
                    }
                    for (offset, px) in out[x..x + count].iter_mut().enumerate() {
                        px[channel] = bytes[*pos + offset];
                    }
                    *pos += count;
                    x += count;
                }
            }
        }
        return Ok(());
    }

    // Legacy RLE or uncompressed raw RGBE (`bb04105f...hdr` uses uncompressed raw RGBE).
    let mut x = 0usize;
    let mut shift = 0u32;
    while x < w {
        if *pos + 4 > bytes.len() {
            return Err(HdrParseError::new("truncated raw/legacy RGBE scanline"));
        }
        let q = [
            bytes[*pos],
            bytes[*pos + 1],
            bytes[*pos + 2],
            bytes[*pos + 3],
        ];
        *pos += 4;
        if q[0] == 1 && q[1] == 1 && q[2] == 1 && x > 0 {
            let run_len = usize::from(q[3])
                .checked_shl(shift)
                .unwrap_or(w - x)
                .min(w - x);
            let prev = out[x - 1];
            out[x..x + run_len].fill(prev);
            x += run_len;
            shift += 8;
        } else {
            out[x] = q;
            x += 1;
            shift = 0;
        }
    }
    Ok(())
}

fn decode_rgbe_pixel(rgbe: [u8; 4], inv_exposure: f32, format: HdrColorFormat) -> [f32; 3] {
    if rgbe[3] == 0 {
        return [0.0, 0.0, 0.0];
    }
    let exp = i32::from(rgbe[3]) - 128 - 8;
    let scale = exp2_i32(exp) * inv_exposure;
    let c0 = (f32::from(rgbe[0]) + 0.5) * scale;
    let c1 = (f32::from(rgbe[1]) + 0.5) * scale;
    let c2 = (f32::from(rgbe[2]) + 0.5) * scale;

    match format {
        HdrColorFormat::Rgbe => [
            c0.clamp(0.0, 65504.0),
            c1.clamp(0.0, 65504.0),
            c2.clamp(0.0, 65504.0),
        ],
        HdrColorFormat::Xyze => {
            // CIE XYZ -> linear sRGB matrix.
            let r = 3.240_454 * c0 - 1.537_138 * c1 - 0.498_531 * c2;
            let g = -0.969_266 * c0 + 1.876_011 * c1 + 0.041_556 * c2;
            let b = 0.055_643 * c0 - 0.204_026 * c1 + 1.057_225 * c2;
            [
                r.clamp(0.0, 65504.0),
                g.clamp(0.0, 65504.0),
                b.clamp(0.0, 65504.0),
            ]
        }
    }
}

fn exp2_i32(exp: i32) -> f32 {
    (exp as f32).exp2()
}

/// Maps cubemap texel `(face, u, v)` (`u, v in [0, 1]`) to Bevy's world-space sampling ray.
///
/// Matches Bevy `skybox.wesl` / `environment.wesl` (`dir.z = -dir.z`).
#[must_use]
pub fn cube_face_uv_to_world_dir(face: usize, u: f32, v: f32) -> Vec3 {
    let uvc_x = 2.0 * u - 1.0;
    let uvc_y = 2.0 * v - 1.0;
    let mut dir = match face {
        0 => Vec3::new(1.0, -uvc_y, -uvc_x),
        1 => Vec3::new(-1.0, -uvc_y, uvc_x),
        2 => Vec3::new(uvc_x, 1.0, uvc_y),
        3 => Vec3::new(uvc_x, -1.0, -uvc_y),
        4 => Vec3::new(uvc_x, -uvc_y, 1.0),
        _ => Vec3::new(-uvc_x, -uvc_y, -1.0),
    };
    dir.z = -dir.z;
    dir.normalize_or(Vec3::Y)
}

/// Bilinearly samples an equirectangular HDR image for a normalized 3D world direction.
#[must_use]
pub fn sample_equirect_bilinear(eq: &DecodedHdrEquirect, dir: Vec3) -> [f32; 3] {
    let d = dir.normalize_or(Vec3::Y);
    let phi = d.z.atan2(d.x);
    let theta = d.y.clamp(-1.0, 1.0).acos();
    let u = (phi / std::f32::consts::TAU + 0.5).rem_euclid(1.0);
    let v = (theta / std::f32::consts::PI).clamp(0.0, 1.0);

    let wf = eq.width as f32;
    let hf = eq.height as f32;
    let fx = u * wf - 0.5;
    let fy = (v * hf - 0.5).clamp(0.0, (hf - 1.0).max(0.0));

    let w = eq.width as usize;
    let h = eq.height as usize;
    let x0 = (fx.floor() as isize).rem_euclid(w as isize) as usize;
    let x1 = (x0 + 1) % w;
    let y0 = (fy.floor() as usize).min(h.saturating_sub(1));
    let y1 = (y0 + 1).min(h.saturating_sub(1));
    let tx = fx - fx.floor();
    let ty = fy - fy.floor();

    let p00 = eq.pixels[y0 * w + x0];
    let p10 = eq.pixels[y0 * w + x1];
    let p01 = eq.pixels[y1 * w + x0];
    let p11 = eq.pixels[y1 * w + x1];

    let lerp = |a: f32, b: f32, t: f32| a + (b - a) * t;
    [
        lerp(lerp(p00[0], p10[0], tx), lerp(p01[0], p11[0], tx), ty),
        lerp(lerp(p00[1], p10[1], tx), lerp(p01[1], p11[1], tx), ty),
        lerp(lerp(p00[2], p10[2], tx), lerp(p01[2], p11[2], tx), ty),
    ]
}

pub(super) fn pack_rgba16f_pixel(rgb: [f32; 3], out: &mut Vec<u8>) {
    let r = f32_to_f16(rgb[0].clamp(0.0, 65504.0)).to_le_bytes();
    let g = f32_to_f16(rgb[1].clamp(0.0, 65504.0)).to_le_bytes();
    let b = f32_to_f16(rgb[2].clamp(0.0, 65504.0)).to_le_bytes();
    let a = f32_to_f16(1.0).to_le_bytes();
    out.extend_from_slice(&[r[0], r[1], g[0], g[1], b[0], b[1], a[0], a[1]]);
}

pub(super) fn make_cubemap_image(
    face_size: u32,
    mip_count: u32,
    data: Vec<u8>,
    asset_usage: RenderAssetUsages,
) -> Image {
    let mut img = Image::new_uninit(
        Extent3d {
            width: face_size,
            height: face_size,
            depth_or_array_layers: 6,
        },
        TextureDimension::D2,
        TextureFormat::Rgba16Float,
        asset_usage,
    );
    img.texture_descriptor.mip_level_count = mip_count;
    img.texture_descriptor.usage = TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST;
    img.data_order = TextureDataOrder::LayerMajor;
    img.data = Some(data);
    img.texture_view_descriptor = Some(TextureViewDescriptor {
        dimension: Some(TextureViewDimension::Cube),
        ..default()
    });
    img.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor {
        address_mode_u: ImageAddressMode::ClampToEdge,
        address_mode_v: ImageAddressMode::ClampToEdge,
        address_mode_w: ImageAddressMode::ClampToEdge,
        mag_filter: ImageFilterMode::Linear,
        min_filter: ImageFilterMode::Linear,
        mipmap_filter: ImageFilterMode::Linear,
        ..default()
    });
    img
}

/// Computes L2 Spherical Harmonics irradiance coefficients from a downsampled equirectangular grid.
pub(super) fn compute_sh_irradiance_coeffs(eq: &DecodedHdrEquirect) -> [Vec3; 9] {
    let sw = 64usize;
    let sh = 32usize;
    let mut coeffs = [Vec3::ZERO; 9];
    let dphi = std::f32::consts::TAU / (sw as f32);
    let dtheta = std::f32::consts::PI / (sh as f32);

    for iy in 0..sh {
        let theta = ((iy as f32) + 0.5) * dtheta;
        let sin_theta = theta.sin();
        let cos_theta = theta.cos();
        let dw = sin_theta * dphi * dtheta;

        for ix in 0..sw {
            let phi = (((ix as f32) + 0.5) / (sw as f32) - 0.5) * std::f32::consts::TAU;
            let n = Vec3::new(sin_theta * phi.cos(), cos_theta, sin_theta * phi.sin());
            let rgb = sample_equirect_bilinear(eq, n);
            let rad = Vec3::new(rgb[0], rgb[1], rgb[2]) * dw;

            let y00 = 0.282_095;
            let y1m1 = 0.488_603 * n.y;
            let y10 = 0.488_603 * n.z;
            let y1p1 = 0.488_603 * n.x;
            let y2m2 = 1.092_548 * n.x * n.y;
            let y2m1 = 1.092_548 * n.y * n.z;
            let y20 = 0.315_392 * (3.0 * n.z * n.z - 1.0);
            let y2p1 = 1.092_548 * n.x * n.z;
            let y2p2 = 0.546_274 * (n.x * n.x - n.y * n.y);

            coeffs[0] += rad * y00;
            coeffs[1] += rad * y1m1;
            coeffs[2] += rad * y10;
            coeffs[3] += rad * y1p1;
            coeffs[4] += rad * y2m2;
            coeffs[5] += rad * y2m1;
            coeffs[6] += rad * y20;
            coeffs[7] += rad * y2p1;
            coeffs[8] += rad * y2p2;
        }
    }
    coeffs
}

pub(super) fn eval_sh_irradiance(coeffs: &[Vec3; 9], n: Vec3) -> [f32; 3] {
    // Cosine-lobe convolution factors A0 = pi, A1 = 2*pi/3, A2 = pi/4 (divided by pi for IBL).
    let c0 = 1.0_f32;
    let c1 = 2.0_f32 / 3.0_f32;
    let c2 = 0.25_f32;

    let irr = coeffs[0] * (c0 * 0.282_095)
        + coeffs[1] * (c1 * 0.488_603 * n.y)
        + coeffs[2] * (c1 * 0.488_603 * n.z)
        + coeffs[3] * (c1 * 0.488_603 * n.x)
        + coeffs[4] * (c2 * 1.092_548 * n.x * n.y)
        + coeffs[5] * (c2 * 1.092_548 * n.y * n.z)
        + coeffs[6] * (c2 * 0.315_392 * (3.0 * n.z * n.z - 1.0))
        + coeffs[7] * (c2 * 1.092_548 * n.x * n.z)
        + coeffs[8] * (c2 * 0.546_274 * (n.x * n.x - n.y * n.y));
    [
        irr.x.clamp(0.0, 65504.0),
        irr.y.clamp(0.0, 65504.0),
        irr.z.clamp(0.0, 65504.0),
    ]
}

pub(super) fn downsample_face_2x(src: &[[f32; 3]], src_size: usize) -> (Vec<[f32; 3]>, usize) {
    let dst_size = (src_size / 2).max(1);
    let mut dst = Vec::with_capacity(dst_size * dst_size);
    for dy in 0..dst_size {
        for dx in 0..dst_size {
            let mut sum = [0.0_f32; 3];
            let mut count = 0.0_f32;
            // 3x3 cross-weighted box average increases blur smoothly with roughness mip level.
            for oy in -1_isize..=2 {
                for ox in -1_isize..=2 {
                    let sx = (dx as isize * 2 + ox).clamp(0, src_size as isize - 1) as usize;
                    let sy = (dy as isize * 2 + oy).clamp(0, src_size as isize - 1) as usize;
                    let w = if (0..=1).contains(&ox) && (0..=1).contains(&oy) {
                        2.0
                    } else {
                        0.5
                    };
                    let p = src[sy * src_size + sx];
                    sum[0] += p[0] * w;
                    sum[1] += p[1] * w;
                    sum[2] += p[2] * w;
                    count += w;
                }
            }
            dst.push([sum[0] / count, sum[1] / count, sum[2] / count]);
        }
    }
    (dst, dst_size)
}

/// Builds `(skybox, diffuse_ibl, specular_ibl)` `Rgba16Float` cubemaps in `LayerMajor` order.
#[must_use]
pub fn build_cubemap_images_from_equirect(
    eq: &DecodedHdrEquirect,
    sky_face_size: u32,
    spec_face_size: u32,
    diff_face_size: u32,
) -> (Image, Image, Image) {
    let sky_n = sky_face_size.max(4);
    let spec_n = spec_face_size.max(4).next_power_of_two();
    let diff_n = diff_face_size.max(4);

    // 1. Skybox cubemap (1 mip).
    let mut sky_bytes = Vec::with_capacity((sky_n as usize) * (sky_n as usize) * 6 * 8);
    for face in 0..6 {
        for py in 0..sky_n {
            let v = (py as f32 + 0.5) / (sky_n as f32);
            for px in 0..sky_n {
                let u = (px as f32 + 0.5) / (sky_n as f32);
                let dir = cube_face_uv_to_world_dir(face, u, v);
                pack_rgba16f_pixel(sample_equirect_bilinear(eq, dir), &mut sky_bytes);
            }
        }
    }
    let sky_img = make_cubemap_image(sky_n, 1, sky_bytes, RenderAssetUsages::RENDER_WORLD);

    // 2. Diffuse irradiance cubemap (L2 SH, 1 mip).
    let sh_coeffs = compute_sh_irradiance_coeffs(eq);
    let mut diff_bytes = Vec::with_capacity((diff_n as usize) * (diff_n as usize) * 6 * 8);
    for face in 0..6 {
        for py in 0..diff_n {
            let v = (py as f32 + 0.5) / (diff_n as f32);
            for px in 0..diff_n {
                let u = (px as f32 + 0.5) / (diff_n as f32);
                let dir = cube_face_uv_to_world_dir(face, u, v);
                pack_rgba16f_pixel(eval_sh_irradiance(&sh_coeffs, dir), &mut diff_bytes);
            }
        }
    }
    let diff_img = make_cubemap_image(diff_n, 1, diff_bytes, RenderAssetUsages::RENDER_WORLD);

    // 3. Specular prefiltered cubemap (LayerMajor: for face in 0..6 { for mip in 0..mip_count }).
    let mip_count = spec_n.trailing_zeros() + 1;
    let mut spec_bytes = Vec::new();
    for face in 0..6 {
        let mut level_pixels = Vec::with_capacity((spec_n as usize) * (spec_n as usize));
        for py in 0..spec_n {
            let v = (py as f32 + 0.5) / (spec_n as f32);
            for px in 0..spec_n {
                let u = (px as f32 + 0.5) / (spec_n as f32);
                let dir = cube_face_uv_to_world_dir(face, u, v);
                level_pixels.push(sample_equirect_bilinear(eq, dir));
            }
        }
        let mut cur_size = spec_n as usize;
        for mip in 0..mip_count {
            for px in &level_pixels {
                pack_rgba16f_pixel(*px, &mut spec_bytes);
            }
            if mip + 1 < mip_count {
                let (next_pixels, next_size) = downsample_face_2x(&level_pixels, cur_size);
                level_pixels = next_pixels;
                cur_size = next_size;
            }
        }
    }
    let spec_img = make_cubemap_image(
        spec_n,
        mip_count,
        spec_bytes,
        RenderAssetUsages::RENDER_WORLD,
    );

    (sky_img, diff_img, spec_img)
}

/// Builds a lightweight procedural gradient cubemap bundle for static solid skies or 404 fallbacks.
#[must_use]
pub fn build_gradient_cubemap_bundle(
    top_rgb: [f32; 3],
    bottom_rgb: [f32; 3],
    images: &mut Assets<Image>,
) -> HdrCubemapBundle {
    let eq_w = 32u32;
    let eq_h = 16u32;
    let mut pixels = Vec::with_capacity((eq_w * eq_h) as usize);
    for y in 0..eq_h {
        let t = 1.0 - (y as f32 + 0.5) / (eq_h as f32);
        let horizon = (1.0 - (t * 2.0 - 1.0).abs()).powf(2.0) * 0.15;
        let row_px = [
            bottom_rgb[0] + (top_rgb[0] - bottom_rgb[0]) * t + horizon * 0.25,
            bottom_rgb[1] + (top_rgb[1] - bottom_rgb[1]) * t + horizon * 0.35,
            bottom_rgb[2] + (top_rgb[2] - bottom_rgb[2]) * t + horizon * 0.5,
        ];
        for _ in 0..eq_w {
            pixels.push(row_px);
        }
    }
    let eq = DecodedHdrEquirect {
        width: eq_w,
        height: eq_h,
        pixels,
    };
    let (sky_img, diff_img, spec_img) = build_cubemap_images_from_equirect(&eq, 16, 32, 8);
    HdrCubemapBundle {
        skybox: images.add(sky_img),
        diffuse_ibl: images.add(diff_img),
        specular_ibl: images.add(spec_img),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode_rgbe(rgb: [f32; 3]) -> [u8; 4] {
        let max_c = rgb[0].max(rgb[1]).max(rgb[2]);
        if max_c < 1e-32 {
            return [0, 0, 0, 0];
        }
        let (mant, exp) = (max_c, max_c.log2().floor() as i32 + 1);
        let scale = 256.0 * (1.0 / (exp as f32).exp2());
        let _ = mant;
        [
            (rgb[0] * scale).clamp(0.0, 255.0) as u8,
            (rgb[1] * scale).clamp(0.0, 255.0) as u8,
            (rgb[2] * scale).clamp(0.0, 255.0) as u8,
            (exp + 128).clamp(0, 255) as u8,
        ]
    }

    fn make_adaptive_rle_hdr(w: usize, h: usize) -> Vec<u8> {
        let mut out = format!("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y {h} +X {w}\n").into_bytes();
        for y in 0..h {
            out.extend_from_slice(&[2, 2, (w >> 8) as u8, (w & 0xFF) as u8]);
            let r_val = ((y * 40 + 40).min(255)) as u8;
            let channels = [r_val, 140, 200, 129];
            for ch in channels {
                let mut rem = w;
                while rem > 0 {
                    let run = rem.min(127);
                    out.push((128 + run) as u8);
                    out.push(ch);
                    rem -= run;
                }
            }
        }
        out
    }

    fn make_uncompressed_rgbe_hdr(w: usize, h: usize) -> Vec<u8> {
        let mut out = format!("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y {h} +X {w}\n").into_bytes();
        for y in 0..h {
            for x in 0..w {
                let px = encode_rgbe([
                    0.5 + (x as f32) / (w as f32),
                    0.25 + (y as f32) / (h as f32),
                    1.2,
                ]);
                out.extend_from_slice(&px);
            }
        }
        out
    }

    #[test]
    fn f32_to_f16_preserves_values_and_clamps_overflow() {
        assert_eq!(f32_to_f16(1.0), 0x3C00);
        assert_eq!(f32_to_f16(0.0), 0x0000);
        assert_eq!(f32_to_f16(100_000.0), 0x7BFF);
        assert_eq!(f32_to_f16(f32::INFINITY), 0x7BFF);
        assert_eq!(f32_to_f16(f32::NAN), 0x0000);
    }

    #[test]
    fn parses_adaptive_rle_and_uncompressed_rgbe_and_rejects_malformed() {
        let rle_bytes = make_adaptive_rle_hdr(16, 8);
        let rle_eq = parse_radiance_hdr(&rle_bytes, 1024, 512).expect("adaptive RLE parse");
        assert_eq!(rle_eq.width, 16);
        assert_eq!(rle_eq.height, 8);
        assert!(rle_eq.pixels.iter().all(|p| p[0].is_finite() && p[2] > 0.5));

        // Matches anomalous `bb04105f...hdr` format (FORMAT=32-bit_rle_rgbe but raw RGBE pixels).
        let raw_bytes = make_uncompressed_rgbe_hdr(12, 6);
        let raw_eq = parse_radiance_hdr(&raw_bytes, 1024, 512).expect("raw RGBE parse");
        assert_eq!(raw_eq.width, 12);
        assert_eq!(raw_eq.height, 6);
        assert!(raw_eq.pixels[0][2] > 0.8);

        assert!(parse_radiance_hdr(b"NOT_HDR", 1024, 512).is_err());
        assert!(parse_radiance_hdr(b"#?RADIANCE\n\n-Y 0 +X 10\n", 1024, 512).is_err());
    }

    #[test]
    fn downsamples_large_hdr_and_builds_layer_major_rgba16f_cubemaps() {
        let big = make_adaptive_rle_hdr(2048, 16);
        let eq = parse_radiance_hdr(&big, 512, 256).expect("downsampled HDR");
        assert_eq!(eq.width, 512);
        assert_eq!(eq.height, 16);

        let (sky, diff, spec) = build_cubemap_images_from_equirect(&eq, 32, 128, 16);
        for img in [&sky, &diff, &spec] {
            assert_eq!(img.texture_descriptor.format, TextureFormat::Rgba16Float);
            assert_eq!(img.texture_descriptor.dimension, TextureDimension::D2);
            assert_eq!(img.texture_descriptor.size.depth_or_array_layers, 6);
            assert_eq!(img.data_order, TextureDataOrder::LayerMajor);
            assert_eq!(
                img.texture_view_descriptor
                    .as_ref()
                    .and_then(|d| d.dimension),
                Some(TextureViewDimension::Cube)
            );
        }

        assert_eq!(spec.texture_descriptor.mip_level_count, 8);
        let expected_mip_texels: usize = (0..8).map(|m| (128 >> m) * (128 >> m)).sum();
        assert_eq!(
            spec.data.as_ref().expect("specular data").len(),
            6 * expected_mip_texels * 8
        );
    }

    #[test]
    fn registry_ingests_hdr_without_consuming_lut_or_glb_and_provides_fallback() {
        let mut pending = HashMap::new();
        pending.insert(
            "/kits/assets/sky.hdr".to_owned(),
            (
                "image/vnd.radiance".to_owned(),
                make_uncompressed_rgbe_hdr(10, 4),
            ),
        );
        pending.insert(
            "/kits/assets/cine.cube".to_owned(),
            ("text/plain".to_owned(), b"LUT_3D_SIZE 2".to_vec()),
        );
        pending.insert(
            "/kits/assets/broken.hdr".to_owned(),
            ("image/vnd.radiance".to_owned(), b"bad hdr".to_vec()),
        );

        let mut images = Assets::<Image>::default();
        let mut registry = HdrCubemapRegistry::default();
        registry.ingest_pending_hdrs(&mut pending, &mut images);

        assert!(registry.entries.contains_key("/kits/assets/sky.hdr"));
        assert!(!registry.entries.contains_key("/kits/assets/broken.hdr"));
        assert!(pending.contains_key("/kits/assets/cine.cube"));
        assert!(!pending.contains_key("/kits/assets/sky.hdr"));

        let (_bundle, hit) = registry.resolve_bundle_or_fallback(
            Some("/kits/assets/missing.hdr"),
            Color::BLACK,
            &mut images,
        );
        assert!(!hit);
    }

    #[test]
    fn legacy_rle_excessive_consecutive_markers_do_not_overflow_shift() {
        // Case 1: 4 consecutive `(1, 1, 1, 0)` markers reach `shift = 32` (`wasm32` usize::BITS),
        // followed by `(1, 1, 1, 1)` which fills the remaining pixels cleanly on both 32-bit and 64-bit.
        let w = 16usize;
        let h = 1usize;
        let mut bytes_32 =
            format!("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y {h} +X {w}\n").into_bytes();
        bytes_32.extend_from_slice(&[120, 140, 200, 129]);
        for _ in 0..4 {
            bytes_32.extend_from_slice(&[1, 1, 1, 0]);
        }
        bytes_32.extend_from_slice(&[1, 1, 1, 1]);

        let decoded_32 = parse_radiance_hdr(&bytes_32, 1024, 512).expect("shift=32 legacy RLE");
        assert_eq!(decoded_32.width, w as u32);
        assert_eq!(decoded_32.height, h as u32);
        assert!(
            decoded_32
                .pixels
                .iter()
                .all(|p| p[0].is_finite() && p[2] > 0.5)
        );

        // Case 2: 9 consecutive `(1, 1, 1, 0)` markers reach `shift = 64` (64-bit usize::BITS).
        let mut bytes_64 =
            format!("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y {h} +X {w}\n").into_bytes();
        bytes_64.extend_from_slice(&[120, 140, 200, 129]);
        for _ in 0..9 {
            bytes_64.extend_from_slice(&[1, 1, 1, 0]);
        }

        let decoded_64 = parse_radiance_hdr(&bytes_64, 1024, 512).expect("shift=64 legacy RLE");
        assert_eq!(decoded_64.width, w as u32);
        assert_eq!(decoded_64.height, h as u32);
        assert!(
            decoded_64
                .pixels
                .iter()
                .all(|p| p[0].is_finite() && p[2] > 0.5)
        );
    }

    #[test]
    fn is_hdr_asset_accepts_extensionless_api_project_assets_and_x_hdr_mime() {
        assert!(is_hdr_asset(
            "/api/project-assets/deadbeef0003/image/vnd.radiance",
            "image/vnd.radiance"
        ));
        assert!(is_hdr_asset(
            "/api/project-assets/deadbeef0003/image/x-hdr",
            "image/x-hdr"
        ));
        assert!(is_hdr_asset(
            "/api/project-assets/deadbeef0003/image/x-hdr",
            "application/octet-stream"
        ));
        assert!(!is_hdr_asset(
            "/api/project-assets/deadbeef0004/image/png",
            "image/png"
        ));
    }

    #[test]
    fn tier5_adversarial_hdr_missing_resolution_rle_overrun_and_inf_clamp() {
        // 1. Missing -Y/+X resolution header after blank separator
        let missing_res = b"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n\x00\x00\x00\x00";
        assert!(parse_radiance_hdr(missing_res, 1024, 512).is_err());

        // 2. Adaptive RLE scanline run-length out-of-bounds overrun (run=127 when width=8)
        let mut rle_overrun = b"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 8\n".to_vec();
        rle_overrun.extend_from_slice(&[2, 2, 0, 8]); // adaptive RLE marker for w=8
        rle_overrun.extend_from_slice(&[128 + 127, 200]); // run_len=127 > w=8!
        assert!(parse_radiance_hdr(&rle_overrun, 1024, 512).is_err());

        // 3. Extreme exponent (255) + tiny exposure clamps cleanly to finite <= 65504.0 (no Inf/NaN)
        let mut huge_hdr =
            b"#?RADIANCE\nEXPOSURE=0.000001\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 4\n".to_vec();
        for _ in 0..4 {
            huge_hdr.extend_from_slice(&[255, 255, 255, 255]);
        }
        let decoded = parse_radiance_hdr(&huge_hdr, 1024, 512).expect("clamped HDR");
        assert!(
            decoded
                .pixels
                .iter()
                .flatten()
                .all(|c| c.is_finite() && *c <= 65504.0)
        );
        assert_eq!(f32_to_f16(f32::INFINITY), 0x7BFF);
        assert_eq!(f32_to_f16(f32::NEG_INFINITY), 0xFBFF);
    }

    #[test]
    fn static_cubemaps_use_render_world_and_move_data_without_zero_init_copy() {
        let data = vec![42_u8; 4 * 4 * 6 * 8];
        let orig_ptr = data.as_ptr();
        let img = make_cubemap_image(4, 1, data, RenderAssetUsages::RENDER_WORLD);
        assert_eq!(img.asset_usage, RenderAssetUsages::RENDER_WORLD);
        assert_eq!(
            img.data.as_ref().expect("cubemap bytes").as_ptr(),
            orig_ptr,
            "make_cubemap_image must adopt caller data buffer directly"
        );

        let eq = DecodedHdrEquirect {
            width: 8,
            height: 4,
            pixels: vec![[0.5, 0.7, 1.0]; 32],
        };
        let (sky, diff, spec) = build_cubemap_images_from_equirect(&eq, 4, 4, 4);
        assert_eq!(sky.asset_usage, RenderAssetUsages::RENDER_WORLD);
        assert_eq!(diff.asset_usage, RenderAssetUsages::RENDER_WORLD);
        assert_eq!(spec.asset_usage, RenderAssetUsages::RENDER_WORLD);
    }
}
