//! Pure-Rust Bevy-free & egui-free 7-theme tile color grading and 8-field `MapFilter` RGBA engine.

/// Canonical 7 ShanHaiBi GIS tile themes (lightweight egui-free enum).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum TileThemeKind {
    /// Satellite remote-sensing imagery (`map-gis-satellite`).
    Satellite,
    /// Standard light electronic vector map (`map-gis`).
    Basic,
    /// Dark gold command-center theme (`map-gis-blackgold`).
    BlackGold,
    /// Blue-black night twin theme (`map-gis-blueblack`).
    BlueBlack,
    /// Grass-green ecological theme (`map-gis-grassgreen`).
    GrassGreen,
    /// Crisp light-blue theme (`map-gis-lightblue`).
    LightBlue,
    /// Flagship deep-blue night theme (`map-gis-darkblue`).
    #[default]
    DarkBlue,
}

impl TileThemeKind {
    /// Parses a theme slug or preset alias (case-insensitive).
    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "satellite" | "map-gis-satellite" => Some(Self::Satellite),
            "basic" | "streets" | "vector" | "map-gis" | "map-gis-vector" => Some(Self::Basic),
            "blackgold" | "black-gold" | "map-gis-blackgold" => Some(Self::BlackGold),
            "blueblack" | "blue-black" | "dark" | "map-gis-blueblack" => Some(Self::BlueBlack),
            "grassgreen" | "grass-green" | "map-gis-grassgreen" => Some(Self::GrassGreen),
            "lightblue" | "light-blue" | "map-gis-lightblue" => Some(Self::LightBlue),
            "darkblue" | "dark-blue" | "map-gis-darkblue" => Some(Self::DarkBlue),
            _ => None,
        }
    }
}

/// 8-field raster tile filter parameters.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TileFilterParams {
    /// Master enable switch.
    pub enabled: bool,
    /// Grayscale percentage (`0..=100`).
    pub grayscale: f32,
    /// Invert percentage (`0..=100`).
    pub invert: f32,
    /// Sepia percentage (`0..=100`).
    pub sepia: f32,
    /// Hue rotation in degrees.
    pub hue_rotate: f32,
    /// Saturation percentage (`100` = neutral).
    pub saturate: f32,
    /// Brightness percentage (`100` = neutral).
    pub brightness: f32,
    /// Contrast percentage (`100` = neutral).
    pub contrast: f32,
}

impl Default for TileFilterParams {
    fn default() -> Self {
        Self {
            enabled: false,
            grayscale: 0.0,
            invert: 0.0,
            sepia: 0.0,
            hue_rotate: 0.0,
            saturate: 100.0,
            brightness: 100.0,
            contrast: 100.0,
        }
    }
}

/// Returns whether `cache_key` identifies an icon texture (`element`/`poi`) that must bypass
/// raster map theme grading and `地图滤镜` pixel filters.
#[inline]
#[must_use]
pub fn is_icon_texture_key(key: &str) -> bool {
    key.starts_with("map2d:icon:")
}

/// Parses `(theme, filter)` encoded inside a canonical `map2d:*` tile cache key.
#[must_use]
pub fn parse_theme_and_filter_from_tile_key(key: &str) -> (TileThemeKind, TileFilterParams) {
    let parts: Vec<&str> = key.split(':').collect();
    let is_ext = parts.get(1).copied() == Some("ext");
    let theme_idx = if is_ext { 2 } else { 1 };
    let filter_idx = if is_ext { 3 } else { 2 };
    let theme = parts
        .get(theme_idx)
        .and_then(|s| TileThemeKind::parse(s))
        .unwrap_or(TileThemeKind::DarkBlue);
    let mut filter = TileFilterParams::default();
    if let Some(tag) = parts.get(filter_idx).and_then(|s| s.strip_prefix('f'))
        && tag != "0"
    {
        let vals: Vec<f32> = tag
            .split('_')
            .filter_map(|v| v.parse::<f32>().ok())
            .collect();
        if vals.len() == 7 {
            filter.enabled = true;
            filter.grayscale = vals[0];
            filter.invert = vals[1];
            filter.sepia = vals[2];
            filter.hue_rotate = vals[3];
            filter.saturate = vals[4];
            filter.brightness = vals[5];
            filter.contrast = vals[6];
        }
    }
    (theme, filter)
}

/// Returns whether a tile cache key requires non-identity pixel grading.
#[must_use]
pub fn tile_key_needs_grading(key: &str) -> bool {
    if is_icon_texture_key(key) {
        return false;
    }
    let (theme, filter) = parse_theme_and_filter_from_tile_key(key);
    !matches!(theme, TileThemeKind::Satellite) || filter.enabled
}

/// Applies theme grading and filter parameters encoded in `cache_key` to RGBA pixels in place.
pub fn grade_tile_rgba_by_key(cache_key: &str, rgba: &mut [u8]) {
    if is_icon_texture_key(cache_key) {
        return;
    }
    let (theme, filter) = parse_theme_and_filter_from_tile_key(cache_key);
    apply_theme_and_filter_rgba_raw(rgba, theme, &filter);
}

#[inline]
fn lerp_rgb(a: (f32, f32, f32), b: (f32, f32, f32), t: f32) -> (f32, f32, f32) {
    (
        a.0 + (b.0 - a.0) * t,
        a.1 + (b.1 - a.1) * t,
        a.2 + (b.2 - a.2) * t,
    )
}

#[derive(Clone, Copy)]
struct DarkGradePalette {
    water: (f32, f32, f32),
    land: (f32, f32, f32),
    park: (f32, f32, f32),
    line: (f32, f32, f32),
    road: (f32, f32, f32),
}

#[inline]
fn semantic_dark_grade(r: f32, g: f32, b: f32, p: DarkGradePalette) -> (f32, f32, f32) {
    let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if lum < 0.36 && (b - r).abs() < 0.08 && (r - g).abs() < 0.08 {
        let t = (lum / 0.36).clamp(0.0, 1.0);
        return lerp_rgb(p.water, lerp_rgb(p.land, p.line, 0.35), t);
    }
    let water_w = ((b - r - 0.05) / 0.16).clamp(0.0, 1.0);
    let road_w = ((r - b - 0.07) / 0.24).clamp(0.0, 1.0) * (1.0 - water_w);
    let park_w =
        (((g - r) + (g - b) - 0.04) / 0.18).clamp(0.0, 1.0) * (1.0 - water_w) * (1.0 - road_w);
    let line_w =
        ((0.94 - lum) / 0.28).clamp(0.0, 1.0) * (1.0 - water_w) * (1.0 - road_w) * (1.0 - park_w);

    let mut out = lerp_rgb(p.land, p.water, water_w);
    out = lerp_rgb(out, p.park, park_w);
    out = lerp_rgb(out, p.line, line_w);
    lerp_rgb(out, p.road, road_w)
}

#[inline]
fn satellite_relief_ramp(
    r: f32,
    g: f32,
    b: f32,
    deep_rgb: (f32, f32, f32),
    mid_rgb: (f32, f32, f32),
    high_rgb: (f32, f32, f32),
    peak_rgb: (f32, f32, f32),
) -> (f32, f32, f32) {
    let lum = (0.2126 * r + 0.7152 * g + 0.0722 * b).clamp(0.0, 1.0);
    let green_bias = ((g - r) * 0.45).clamp(-0.08, 0.12);
    let t = (lum + green_bias * 0.35).clamp(0.0, 1.0);
    if t < 0.22 {
        lerp_rgb(deep_rgb, mid_rgb, t / 0.22)
    } else if t < 0.56 {
        lerp_rgb(mid_rgb, high_rgb, (t - 0.22) / 0.34)
    } else {
        lerp_rgb(high_rgb, peak_rgb, (t - 0.56) / 0.44)
    }
}

/// Applies ShanHaiBi 7-theme color grading and the 8-field filter directly to RGBA pixels in place.
pub fn apply_theme_and_filter_rgba_raw(
    rgba: &mut [u8],
    theme: TileThemeKind,
    filter: &TileFilterParams,
) {
    let apply_theme = !matches!(theme, TileThemeKind::Satellite);
    if !apply_theme && !filter.enabled {
        return;
    }

    let gs = (filter.grayscale * 0.01).clamp(0.0, 1.0);
    let inv = (filter.invert * 0.01).clamp(0.0, 1.0);
    let sep = (filter.sepia * 0.01).clamp(0.0, 1.0);
    let sat = (filter.saturate * 0.01).clamp(0.0, 4.0);
    let bri = (filter.brightness * 0.01).clamp(0.0, 4.0);
    let con = (filter.contrast * 0.01).clamp(0.0, 4.0);
    let (hsin, hcos) = filter.hue_rotate.to_radians().sin_cos();

    for px in rgba.as_chunks_mut::<4>().0 {
        let mut r = f32::from(px[0]) / 255.0;
        let mut g = f32::from(px[1]) / 255.0;
        let mut b = f32::from(px[2]) / 255.0;

        if apply_theme {
            (r, g, b) = match theme {
                TileThemeKind::Basic => {
                    let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                    let water_w = ((b - r - 0.06) / 0.18).clamp(0.0, 1.0);
                    let land_w = ((lum - 0.86) / 0.12).clamp(0.0, 1.0)
                        * (1.0 - water_w)
                        * (1.0 - ((r - b - 0.06) / 0.20).clamp(0.0, 1.0));
                    let c = lerp_rgb((r, g, b), (0.89, 0.96, 0.86), land_w * 0.65);
                    lerp_rgb(c, (0.44, 0.77, 0.98), water_w * 0.55)
                }
                TileThemeKind::LightBlue => {
                    let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                    let water_w = ((b - r - 0.06) / 0.18).clamp(0.0, 1.0);
                    let land_w = ((lum - 0.84) / 0.14).clamp(0.0, 1.0) * (1.0 - water_w);
                    let c = lerp_rgb((r, g, b), (0.87, 0.94, 0.99), land_w * 0.75);
                    lerp_rgb(c, (0.45, 0.79, 0.98), water_w * 0.60)
                }
                TileThemeKind::BlackGold => satellite_relief_ramp(
                    r,
                    g,
                    b,
                    (0.028, 0.024, 0.014),
                    (0.105, 0.088, 0.042),
                    (0.220, 0.184, 0.092),
                    (0.415, 0.352, 0.195),
                ),
                TileThemeKind::BlueBlack => satellite_relief_ramp(
                    r,
                    g,
                    b,
                    (0.032, 0.052, 0.115),
                    (0.145, 0.205, 0.360),
                    (0.390, 0.465, 0.665),
                    (0.760, 0.815, 0.945),
                ),
                TileThemeKind::GrassGreen => satellite_relief_ramp(
                    r,
                    g,
                    b,
                    (0.032, 0.140, 0.155),
                    (0.078, 0.425, 0.270),
                    (0.255, 0.675, 0.625),
                    (0.620, 0.895, 0.865),
                ),
                TileThemeKind::DarkBlue => semantic_dark_grade(
                    r,
                    g,
                    b,
                    DarkGradePalette {
                        water: (0.018, 0.048, 0.135),
                        land: (0.050, 0.132, 0.292),
                        park: (0.058, 0.172, 0.335),
                        line: (0.125, 0.310, 0.595),
                        road: (0.140, 0.680, 1.000),
                    },
                ),
                TileThemeKind::Satellite => (r, g, b),
            };
        }

        if filter.enabled {
            if gs > 0.0 {
                let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                r += (lum - r) * gs;
                g += (lum - g) * gs;
                b += (lum - b) * gs;
            }
            if sep > 0.0 {
                let sr = r * 0.393 + g * 0.769 + b * 0.189;
                let sg = r * 0.349 + g * 0.686 + b * 0.168;
                let sb = r * 0.272 + g * 0.534 + b * 0.131;
                r += (sr - r) * sep;
                g += (sg - g) * sep;
                b += (sb - b) * sep;
            }
            if inv > 0.0 {
                r += ((1.0 - r) - r) * inv;
                g += ((1.0 - g) - g) * inv;
                b += ((1.0 - b) - b) * inv;
            }
            if filter.hue_rotate.abs() > 0.01 {
                let nr = r * (0.213 + hcos * 0.787 - hsin * 0.213)
                    + g * (0.715 - hcos * 0.715 - hsin * 0.715)
                    + b * (0.072 - hcos * 0.072 + hsin * 0.928);
                let ng = r * (0.213 - hcos * 0.213 + hsin * 0.143)
                    + g * (0.715 + hcos * 0.285 + hsin * 0.140)
                    + b * (0.072 - hcos * 0.072 - hsin * 0.283);
                let nb = r * (0.213 - hcos * 0.213 - hsin * 0.787)
                    + g * (0.715 - hcos * 0.715 + hsin * 0.715)
                    + b * (0.072 + hcos * 0.928 + hsin * 0.072);
                r = nr;
                g = ng;
                b = nb;
            }
            if (sat - 1.0).abs() > 0.01 {
                let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                r = lum + (r - lum) * sat;
                g = lum + (g - lum) * sat;
                b = lum + (b - lum) * sat;
            }
            r *= bri;
            g *= bri;
            b *= bri;
            r = (r - 0.5) * con + 0.5;
            g = (g - 0.5) * con + 0.5;
            b = (b - 0.5) * con + 0.5;
        }

        px[0] = (r.clamp(0.0, 1.0) * 255.0).round() as u8;
        px[1] = (g.clamp(0.0, 1.0) * 255.0).round() as u8;
        px[2] = (b.clamp(0.0, 1.0) * 255.0).round() as u8;
    }
}
