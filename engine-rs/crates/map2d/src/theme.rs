//! ShanHaiBi 7-theme color grading palette, CSS hex/rgba parser, and RGBA pixel filter engine.

use egui::Color32;

use crate::config::{MapFilter, MapTheme};

/// Vector fallback & overlay color palette for one ShanHaiBi GIS theme.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ThemePalette {
    /// Ocean / void background fill.
    pub ocean: Color32,
    /// Land polygon fallback fill.
    pub land: Color32,
    /// Secondary grid / graticule stroke.
    pub grid: Color32,
    /// Outer country / active region glow stroke.
    pub outer_glow: Color32,
    /// Primary outer border stroke.
    pub outer_border: Color32,
    /// Inner administrative division border stroke.
    pub inner_border: Color32,
    /// Region fill hover tint.
    pub hover_fill: Color32,
    /// Region fill selected tint.
    pub selected_fill: Color32,
    /// Region label color.
    pub label_text: Color32,
    /// Label shadow / halo color.
    pub label_shadow: Color32,
    /// Dim-outside mask overlay fill.
    pub mask_dim: Color32,
    /// Scale bar pill background fill.
    pub scale_bg: Color32,
    /// Scale bar bracket border stroke.
    pub scale_border: Color32,
    /// Scale bar foreground text color.
    pub scale_fg: Color32,
    /// Default marker pin color matching the GIS theme.
    pub default_marker: Color32,
    /// Return button background.
    pub back_btn_bg: Color32,
    /// Return button border.
    pub back_btn_border: Color32,
    /// Return button text.
    pub back_btn_text: Color32,
}

impl ThemePalette {
    /// Returns the exact ShanHaiBi palette for the requested theme.
    #[must_use]
    pub fn for_theme(theme: MapTheme) -> Self {
        match theme {
            MapTheme::Satellite => Self {
                ocean: Color32::from_rgb(10, 26, 44),
                land: Color32::from_rgb(38, 62, 46),
                grid: Color32::from_rgba_unmultiplied(255, 255, 255, 16),
                outer_glow: Color32::from_rgb(148, 214, 255),
                outer_border: Color32::from_rgb(232, 245, 255),
                inner_border: Color32::from_rgba_unmultiplied(236, 248, 255, 130),
                hover_fill: Color32::from_rgba_unmultiplied(56, 189, 248, 56),
                selected_fill: Color32::from_rgba_unmultiplied(245, 158, 11, 70),
                label_text: Color32::from_rgb(248, 250, 252),
                label_shadow: Color32::from_rgba_unmultiplied(0, 0, 0, 210),
                mask_dim: Color32::from_rgba_unmultiplied(5, 16, 28, 138),
                scale_bg: Color32::from_rgba_unmultiplied(10, 24, 40, 210),
                scale_border: Color32::from_rgba_unmultiplied(214, 236, 255, 190),
                scale_fg: Color32::from_rgb(240, 249, 255),
                default_marker: Color32::from_rgb(0x6B, 0x9C, 0xF6),
                back_btn_bg: Color32::from_rgba_unmultiplied(12, 34, 56, 222),
                back_btn_border: Color32::from_rgb(125, 211, 252),
                back_btn_text: Color32::from_rgb(240, 249, 255),
            },
            MapTheme::Basic => Self {
                ocean: Color32::from_rgb(112, 194, 248),
                land: Color32::from_rgb(233, 246, 226),
                grid: Color32::from_rgba_unmultiplied(100, 116, 139, 24),
                outer_glow: Color32::from_rgb(0x16, 0x77, 0xFF),
                outer_border: Color32::from_rgb(0x16, 0x77, 0xFF),
                inner_border: Color32::from_rgba_unmultiplied(22, 119, 255, 118),
                hover_fill: Color32::from_rgba_unmultiplied(38, 136, 235, 52),
                selected_fill: Color32::from_rgba_unmultiplied(245, 158, 11, 68),
                label_text: Color32::from_rgb(26, 38, 56),
                label_shadow: Color32::from_rgba_unmultiplied(255, 255, 255, 232),
                mask_dim: Color32::from_rgba_unmultiplied(15, 23, 42, 118),
                scale_bg: Color32::from_rgba_unmultiplied(255, 255, 255, 224),
                scale_border: Color32::from_rgba_unmultiplied(71, 85, 105, 195),
                scale_fg: Color32::from_rgb(30, 41, 59),
                default_marker: Color32::from_rgb(0x16, 0x77, 0xFF),
                back_btn_bg: Color32::from_rgba_unmultiplied(20, 56, 82, 214),
                back_btn_border: Color32::from_rgba_unmultiplied(110, 198, 248, 180),
                back_btn_text: Color32::from_rgb(244, 248, 252),
            },
            MapTheme::BlackGold => Self {
                ocean: Color32::from_rgb(7, 7, 9),
                land: Color32::from_rgb(26, 23, 18),
                grid: Color32::from_rgba_unmultiplied(212, 175, 55, 22),
                outer_glow: Color32::from_rgb(0xD9, 0xA7, 0x40),
                outer_border: Color32::from_rgb(0xE8, 0xBE, 0x60),
                inner_border: Color32::from_rgba_unmultiplied(217, 167, 64, 140),
                hover_fill: Color32::from_rgba_unmultiplied(234, 179, 8, 56),
                selected_fill: Color32::from_rgba_unmultiplied(249, 115, 22, 82),
                label_text: Color32::from_rgb(248, 236, 200),
                label_shadow: Color32::from_rgba_unmultiplied(0, 0, 0, 235),
                mask_dim: Color32::from_rgba_unmultiplied(5, 4, 3, 178),
                scale_bg: Color32::from_rgba_unmultiplied(245, 245, 245, 206),
                scale_border: Color32::from_rgba_unmultiplied(64, 64, 64, 210),
                scale_fg: Color32::from_rgb(38, 38, 38),
                default_marker: Color32::from_rgb(0xE8, 0xBE, 0x60),
                back_btn_bg: Color32::from_rgba_unmultiplied(88, 74, 34, 198),
                back_btn_border: Color32::from_rgba_unmultiplied(212, 184, 102, 160),
                back_btn_text: Color32::from_rgb(245, 232, 192),
            },
            MapTheme::BlueBlack => Self {
                ocean: Color32::from_rgb(8, 13, 27),
                land: Color32::from_rgb(28, 38, 66),
                grid: Color32::from_rgba_unmultiplied(120, 165, 245, 20),
                outer_glow: Color32::from_rgb(112, 172, 255),
                outer_border: Color32::from_rgb(214, 232, 255),
                inner_border: Color32::from_rgba_unmultiplied(186, 214, 255, 130),
                hover_fill: Color32::from_rgba_unmultiplied(56, 189, 248, 60),
                selected_fill: Color32::from_rgba_unmultiplied(245, 158, 11, 78),
                label_text: Color32::from_rgb(232, 242, 255),
                label_shadow: Color32::from_rgba_unmultiplied(4, 8, 22, 232),
                mask_dim: Color32::from_rgba_unmultiplied(8, 12, 26, 182),
                scale_bg: Color32::from_rgba_unmultiplied(10, 18, 38, 215),
                scale_border: Color32::from_rgba_unmultiplied(148, 197, 255, 195),
                scale_fg: Color32::from_rgb(232, 242, 255),
                default_marker: Color32::from_rgb(112, 172, 255),
                back_btn_bg: Color32::from_rgba_unmultiplied(12, 22, 44, 230),
                back_btn_border: Color32::from_rgb(148, 197, 255),
                back_btn_text: Color32::from_rgb(232, 242, 255),
            },
            // ShanHaiBi `GIS地图（草绿）`: verified 1:1 against live editor (dark-teal surround, luminous emerald-cyan satellite relief, crisp glowing white outline)
            MapTheme::GrassGreen => Self {
                ocean: Color32::from_rgb(9, 32, 35),
                land: Color32::from_rgb(22, 82, 64),
                grid: Color32::from_rgba_unmultiplied(52, 211, 153, 20),
                outer_glow: Color32::from_rgb(108, 242, 204),
                outer_border: Color32::from_rgb(236, 255, 248),
                inner_border: Color32::from_rgba_unmultiplied(222, 255, 244, 145),
                hover_fill: Color32::from_rgba_unmultiplied(16, 185, 129, 64),
                selected_fill: Color32::from_rgba_unmultiplied(245, 158, 11, 76),
                label_text: Color32::from_rgb(245, 255, 250),
                label_shadow: Color32::from_rgba_unmultiplied(4, 22, 20, 235),
                mask_dim: Color32::from_rgba_unmultiplied(6, 26, 28, 178),
                scale_bg: Color32::from_rgba_unmultiplied(9, 32, 35, 215),
                scale_border: Color32::from_rgba_unmultiplied(108, 242, 204, 195),
                scale_fg: Color32::from_rgb(236, 255, 248),
                default_marker: Color32::from_rgb(52, 211, 153),
                back_btn_bg: Color32::from_rgba_unmultiplied(10, 40, 38, 228),
                back_btn_border: Color32::from_rgb(110, 231, 183),
                back_btn_text: Color32::from_rgb(236, 253, 245),
            },
            MapTheme::LightBlue => Self {
                ocean: Color32::from_rgb(118, 202, 248),
                land: Color32::from_rgb(232, 246, 254),
                grid: Color32::from_rgba_unmultiplied(3, 105, 161, 22),
                outer_glow: Color32::from_rgb(20, 142, 235),
                outer_border: Color32::from_rgb(20, 142, 235),
                inner_border: Color32::from_rgba_unmultiplied(56, 138, 194, 132),
                hover_fill: Color32::from_rgba_unmultiplied(14, 165, 233, 56),
                selected_fill: Color32::from_rgba_unmultiplied(245, 158, 11, 72),
                label_text: Color32::from_rgb(15, 62, 98),
                label_shadow: Color32::from_rgba_unmultiplied(248, 252, 255, 232),
                mask_dim: Color32::from_rgba_unmultiplied(8, 47, 73, 118),
                scale_bg: Color32::from_rgba_unmultiplied(255, 255, 255, 224),
                scale_border: Color32::from_rgba_unmultiplied(56, 138, 194, 195),
                scale_fg: Color32::from_rgb(15, 62, 98),
                default_marker: Color32::from_rgb(20, 142, 235),
                back_btn_bg: Color32::from_rgba_unmultiplied(20, 56, 92, 220),
                back_btn_border: Color32::from_rgb(56, 189, 248),
                back_btn_text: Color32::from_rgb(240, 249, 255),
            },
            // Exact ShanHaiBi deep-blue specification
            MapTheme::DarkBlue => Self {
                ocean: Color32::from_rgb(6, 20, 44),
                land: Color32::from_rgb(13, 43, 84),
                grid: Color32::from_rgba_unmultiplied(0, 171, 255, 22),
                outer_glow: Color32::from_rgb(0x00, 0xAB, 0xFF),
                outer_border: Color32::from_rgb(0x00, 0xAB, 0xFF),
                inner_border: Color32::from_rgb(0x4F, 0xA0, 0xDB),
                hover_fill: Color32::from_rgba_unmultiplied(0, 171, 255, 68),
                selected_fill: Color32::from_rgba_unmultiplied(245, 158, 11, 78),
                label_text: Color32::from_rgb(0xCD, 0xE6, 0xFF),
                label_shadow: Color32::from_rgba_unmultiplied(3, 12, 28, 228),
                mask_dim: Color32::from_rgba_unmultiplied(3, 10, 24, 172),
                scale_bg: Color32::from_rgba_unmultiplied(6, 20, 44, 220),
                scale_border: Color32::from_rgba_unmultiplied(0, 171, 255, 195),
                scale_fg: Color32::from_rgb(0xCD, 0xE6, 0xFF),
                default_marker: Color32::from_rgb(0x00, 0xAB, 0xFF),
                back_btn_bg: Color32::from_rgba_unmultiplied(8, 28, 60, 235),
                back_btn_border: Color32::from_rgb(0x00, 0xAB, 0xFF),
                back_btn_text: Color32::from_rgb(0xCD, 0xE6, 0xFF),
            },
        }
    }
}

/// Applies ShanHaiBi 7-theme color-grading and the 8-field `MapFilter` directly to RGBA pixels in place.
///
/// Delegates to [`digitaltwin_map2d_gis_worker::apply_theme_and_filter_rgba_raw`] so the standalone
/// GIS Web Worker WASM and main-thread fallback produce bit-identical pixels.
pub fn apply_theme_and_filter_rgba(rgba: &mut [u8], theme: MapTheme, filter: &MapFilter) {
    let kind = match theme {
        MapTheme::Satellite => digitaltwin_map2d_gis_worker::TileThemeKind::Satellite,
        MapTheme::Basic => digitaltwin_map2d_gis_worker::TileThemeKind::Basic,
        MapTheme::BlackGold => digitaltwin_map2d_gis_worker::TileThemeKind::BlackGold,
        MapTheme::BlueBlack => digitaltwin_map2d_gis_worker::TileThemeKind::BlueBlack,
        MapTheme::GrassGreen => digitaltwin_map2d_gis_worker::TileThemeKind::GrassGreen,
        MapTheme::LightBlue => digitaltwin_map2d_gis_worker::TileThemeKind::LightBlue,
        MapTheme::DarkBlue => digitaltwin_map2d_gis_worker::TileThemeKind::DarkBlue,
    };
    let params = digitaltwin_map2d_gis_worker::TileFilterParams {
        enabled: filter.enabled,
        grayscale: filter.grayscale,
        invert: filter.invert,
        sepia: filter.sepia,
        hue_rotate: filter.hue_rotate,
        saturate: filter.saturate,
        brightness: filter.brightness,
        contrast: filter.contrast,
    };
    digitaltwin_map2d_gis_worker::apply_theme_and_filter_rgba_raw(rgba, kind, &params);
}

/// Parses `#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`, or `rgb(...)` / `rgba(...)` into `Color32`.
#[must_use]
pub fn parse_css_color(raw: &str, fallback: Color32) -> Color32 {
    let s = raw.trim();
    if let Some(hex) = s.strip_prefix('#') {
        let b = hex.as_bytes();
        let nibble = |c: u8| -> Option<u8> {
            match c {
                b'0'..=b'9' => Some(c - b'0'),
                b'a'..=b'f' => Some(c - b'a' + 10),
                b'A'..=b'F' => Some(c - b'A' + 10),
                _ => None,
            }
        };
        let byte = |hi: u8, lo: u8| -> Option<u8> { Some((nibble(hi)? << 4) | nibble(lo)?) };
        return match b.len() {
            3 => {
                if let (Some(r), Some(g), Some(bl)) =
                    (byte(b[0], b[0]), byte(b[1], b[1]), byte(b[2], b[2]))
                {
                    Color32::from_rgb(r, g, bl)
                } else {
                    fallback
                }
            }
            4 => {
                if let (Some(r), Some(g), Some(bl), Some(a)) = (
                    byte(b[0], b[0]),
                    byte(b[1], b[1]),
                    byte(b[2], b[2]),
                    byte(b[3], b[3]),
                ) {
                    Color32::from_rgba_unmultiplied(r, g, bl, a)
                } else {
                    fallback
                }
            }
            6 => {
                if let (Some(r), Some(g), Some(bl)) =
                    (byte(b[0], b[1]), byte(b[2], b[3]), byte(b[4], b[5]))
                {
                    Color32::from_rgb(r, g, bl)
                } else {
                    fallback
                }
            }
            8 => {
                if let (Some(r), Some(g), Some(bl), Some(a)) = (
                    byte(b[0], b[1]),
                    byte(b[2], b[3]),
                    byte(b[4], b[5]),
                    byte(b[6], b[7]),
                ) {
                    Color32::from_rgba_unmultiplied(r, g, bl, a)
                } else {
                    fallback
                }
            }
            _ => fallback,
        };
    }

    if let Some(inner) = s
        .strip_prefix("rgba(")
        .or_else(|| s.strip_prefix("rgb("))
        .and_then(|v| v.strip_suffix(')'))
    {
        let parts: Vec<&str> = inner.split(',').map(str::trim).collect();
        if parts.len() >= 3
            && let (Ok(r), Ok(g), Ok(b)) = (
                parts[0].parse::<f32>(),
                parts[1].parse::<f32>(),
                parts[2].parse::<f32>(),
            )
        {
            let a = parts
                .get(3)
                .and_then(|p| p.parse::<f32>().ok())
                .unwrap_or(1.0)
                .clamp(0.0, 1.0);
            return Color32::from_rgba_unmultiplied(
                r.clamp(0.0, 255.0) as u8,
                g.clamp(0.0, 255.0) as u8,
                b.clamp(0.0, 255.0) as u8,
                (a * 255.0).round() as u8,
            );
        }
    }

    fallback
}

/// Strips opaque studio backdrop frames (e.g. uniform dark-slate `/kits/modellib/thumbs/*.webp`
/// studio backgrounds and optional floor strips) into clean transparent cutouts via border
/// flood-fill with soft anti-aliased edge feathering. Already-transparent icons are untouched.
pub fn strip_opaque_icon_backdrop_rgba(rgba: &mut [u8], width: u32, height: u32) {
    let w = width as usize;
    let h = height as usize;
    let Some(pixel_count) = w.checked_mul(h) else {
        return;
    };
    if w < 8 || h < 8 || rgba.len() != pixel_count.saturating_mul(4) {
        return;
    }

    let read_px = |x: usize, y: usize| -> [u8; 4] {
        let i = (y * w + x) * 4;
        [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
    };

    let tl = read_px(0, 0);
    let tr = read_px(w - 1, 0);
    let bl = read_px(0, h - 1);
    let br = read_px(w - 1, h - 1);

    // Leave icons that already carry transparency untouched (e.g. POI pins, weather SVGs).
    if tl[3] < 250 || tr[3] < 250 || bl[3] < 250 || br[3] < 250 {
        return;
    }

    let max_diff = |a: [u8; 4], b: [u8; 4]| -> u8 {
        a[0].abs_diff(b[0])
            .max(a[1].abs_diff(b[1]))
            .max(a[2].abs_diff(b[2]))
    };

    // Only key out uniform dark-slate studio backdrops (top-left ~= top-right, dark blue-gray).
    if max_diff(tl, tr) > 16 {
        return;
    }
    let bg_top = [
        ((u16::from(tl[0]) + u16::from(tr[0])) / 2) as u8,
        ((u16::from(tl[1]) + u16::from(tr[1])) / 2) as u8,
        ((u16::from(tl[2]) + u16::from(tr[2])) / 2) as u8,
        255,
    ];
    let is_dark_studio_top = bg_top[0] <= 64
        && bg_top[1] <= 76
        && bg_top[2] <= 96
        && bg_top[2].saturating_sub(bg_top[0]) <= 40;
    if !is_dark_studio_top {
        return;
    }

    // Some studio thumbnails (e.g. generators / buildings) also have a uniform slate floor plane at the bottom corners.
    let bg_bot = if max_diff(bl, br) <= 18 && max_diff(bl, bg_top) > 14 {
        let avg = [
            ((u16::from(bl[0]) + u16::from(br[0])) / 2) as u8,
            ((u16::from(bl[1]) + u16::from(br[1])) / 2) as u8,
            ((u16::from(bl[2]) + u16::from(br[2])) / 2) as u8,
            255,
        ];
        let is_slate_floor = avg[0] >= 48
            && avg[0] <= 98
            && avg[1] >= 58
            && avg[1] <= 110
            && avg[2] >= 70
            && avg[2] <= 124
            && avg[2].saturating_sub(avg[0]) <= 36;
        is_slate_floor.then_some(avg)
    } else {
        None
    };

    let mut visited = vec![false; pixel_count];
    let mut queue = std::collections::VecDeque::with_capacity((w + h) * 4);
    let enqueue = |x: usize,
                   y: usize,
                   visited: &mut [bool],
                   q: &mut std::collections::VecDeque<(usize, usize)>| {
        let idx = y * w + x;
        if !visited[idx] {
            visited[idx] = true;
            q.push_back((x, y));
        }
    };
    for x in 0..w {
        enqueue(x, 0, &mut visited, &mut queue);
        enqueue(x, h - 1, &mut visited, &mut queue);
    }
    for y in 1..(h - 1) {
        enqueue(0, y, &mut visited, &mut queue);
        enqueue(w - 1, y, &mut visited, &mut queue);
    }

    while let Some((x, y)) = queue.pop_front() {
        let i = (y * w + x) * 4;
        let px = [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]];
        let d_top = max_diff(px, bg_top);
        let d_bot = bg_bot.map_or(u8::MAX, |bb| {
            if y * 2 >= h {
                max_diff(px, bb)
            } else {
                u8::MAX
            }
        });
        let dist = d_top.min(d_bot);
        if dist <= 14 {
            rgba[i + 3] = 0;
            if x > 0 {
                enqueue(x - 1, y, &mut visited, &mut queue);
            }
            if x + 1 < w {
                enqueue(x + 1, y, &mut visited, &mut queue);
            }
            if y > 0 {
                enqueue(x, y - 1, &mut visited, &mut queue);
            }
            if y + 1 < h {
                enqueue(x, y + 1, &mut visited, &mut queue);
            }
        } else if dist <= 26 {
            let frac = f32::from(dist - 14) / 12.0;
            rgba[i + 3] = ((f32::from(rgba[i + 3]) * frac).round()).clamp(0.0, 255.0) as u8;
        }
    }
}

/// Applies ShanHaiBi `默认元素` `后处理` pixel filters (`灰度`, `反相`, `褐色`, `色相旋转`,
/// `饱和度`, `亮度`, `对比度`, `模糊`, and `背景处理` blend curves) directly to unmultiplied RGBA
/// icon pixels while preserving transparent cutout alpha.
pub fn apply_icon_postfx_rgba(
    rgba: &mut [u8],
    width: u32,
    height: u32,
    filter: &MapFilter,
    blur_px: f32,
    blend_mode: &str,
) {
    let w = width as usize;
    let h = height as usize;
    let Some(pixel_count) = w.checked_mul(h) else {
        return;
    };
    if w == 0 || h == 0 || rgba.len() != pixel_count.saturating_mul(4) {
        return;
    }

    if filter.enabled {
        let params = digitaltwin_map2d_gis_worker::TileFilterParams {
            enabled: true,
            grayscale: filter.grayscale,
            invert: filter.invert,
            sepia: filter.sepia,
            hue_rotate: filter.hue_rotate,
            saturate: filter.saturate,
            brightness: filter.brightness,
            contrast: filter.contrast,
        };
        // Basic theme is an identity pass in `apply_theme_and_filter_rgba_raw` so only the
        // 7-channel CSS filter executes, and transparent pixels stay cleanly alpha=0.
        digitaltwin_map2d_gis_worker::apply_theme_and_filter_rgba_raw(
            rgba,
            digitaltwin_map2d_gis_worker::TileThemeKind::Basic,
            &params,
        );
    }

    match blend_mode {
        "multiply" => {
            for px in rgba.as_chunks_mut::<4>().0 {
                if px[3] == 0 {
                    continue;
                }
                for ch in &mut px[..3] {
                    let v = f32::from(*ch) / 255.0;
                    *ch = ((v * v * 0.88 + v * 0.12) * 255.0)
                        .round()
                        .clamp(0.0, 255.0) as u8;
                }
            }
        }
        "screen" => {
            for px in rgba.as_chunks_mut::<4>().0 {
                if px[3] == 0 {
                    continue;
                }
                for ch in &mut px[..3] {
                    let v = f32::from(*ch) / 255.0;
                    let lifted = 1.0 - (1.0 - v) * (1.0 - v * 0.65);
                    *ch = (lifted * 255.0).round().clamp(0.0, 255.0) as u8;
                }
            }
        }
        "overlay" => {
            for px in rgba.as_chunks_mut::<4>().0 {
                if px[3] == 0 {
                    continue;
                }
                for ch in &mut px[..3] {
                    let v = f32::from(*ch) / 255.0;
                    let curved = if v < 0.5 {
                        2.0 * v * v
                    } else {
                        1.0 - 2.0 * (1.0 - v) * (1.0 - v)
                    };
                    let mixed = v * 0.35 + curved * 0.65;
                    *ch = (mixed * 255.0).round().clamp(0.0, 255.0) as u8;
                }
            }
        }
        _ => {}
    }

    let radius = (blur_px * 0.5).round().clamp(0.0, 12.0) as usize;
    if radius >= 1 && w >= 3 && h >= 3 {
        // Separable 2-pass box blur over premultiplied RGBA so transparent fringes never bleed dark RGB.
        let mut premul = vec![0.0_f32; pixel_count * 4];
        for i in 0..pixel_count {
            let base = i * 4;
            let a = f32::from(rgba[base + 3]) / 255.0;
            premul[base] = f32::from(rgba[base]) * a;
            premul[base + 1] = f32::from(rgba[base + 1]) * a;
            premul[base + 2] = f32::from(rgba[base + 2]) * a;
            premul[base + 3] = f32::from(rgba[base + 3]);
        }
        let mut horiz = vec![0.0_f32; pixel_count * 4];
        let win = (radius * 2 + 1) as f32;
        for y in 0..h {
            let row = y * w;
            for x in 0..w {
                let mut acc = [0.0_f32; 4];
                for k in 0..=(radius * 2) {
                    let sx = (x + k).saturating_sub(radius).min(w - 1);
                    let src = (row + sx) * 4;
                    acc[0] += premul[src];
                    acc[1] += premul[src + 1];
                    acc[2] += premul[src + 2];
                    acc[3] += premul[src + 3];
                }
                let dst = (row + x) * 4;
                horiz[dst] = acc[0] / win;
                horiz[dst + 1] = acc[1] / win;
                horiz[dst + 2] = acc[2] / win;
                horiz[dst + 3] = acc[3] / win;
            }
        }
        for y in 0..h {
            for x in 0..w {
                let mut acc = [0.0_f32; 4];
                for k in 0..=(radius * 2) {
                    let sy = (y + k).saturating_sub(radius).min(h - 1);
                    let src = (sy * w + x) * 4;
                    acc[0] += horiz[src];
                    acc[1] += horiz[src + 1];
                    acc[2] += horiz[src + 2];
                    acc[3] += horiz[src + 3];
                }
                let dst = (y * w + x) * 4;
                let a_byte = (acc[3] / win).round().clamp(0.0, 255.0);
                if a_byte < 1.0 {
                    rgba[dst] = 0;
                    rgba[dst + 1] = 0;
                    rgba[dst + 2] = 0;
                    rgba[dst + 3] = 0;
                } else {
                    let inv_a = 255.0 / a_byte;
                    rgba[dst] = ((acc[0] / win) * inv_a).round().clamp(0.0, 255.0) as u8;
                    rgba[dst + 1] = ((acc[1] / win) * inv_a).round().clamp(0.0, 255.0) as u8;
                    rgba[dst + 2] = ((acc[2] / win) * inv_a).round().clamp(0.0, 255.0) as u8;
                    rgba[dst + 3] = a_byte as u8;
                }
            }
        }
    }
}
