//! 山海鲸媒体组件（图片/视频/轮播图/轮播视频/音频）egui 绘制与命中。
//!
//! 几何裁剪（圆角多边形 UV 裁剪）、图片缓动展示动画顶点变换、轮播卡片层叠与
//! 平移/翻转过渡、指示胶囊与自定义箭头、视频控制条、音频胶囊条均在此实现，
//! 产出标准 [`Shape::Mesh`] 与图元；像素由前端解码上传（`register_image`），
//! 纹理槽位协议：`${id}` 主图 / `${id}::selected` 选中态 /
//! `${id}::slide:${idx}` 轮播各卡 / `${id}::arrow:prev|next` 自定义箭头。

use std::hash::{BuildHasher, DefaultHasher, Hash, Hasher};

use bevy_egui::egui::epaint::{Shape, Vertex, WHITE_UV};
use bevy_egui::egui::{
    Align2, Color32, FontFamily, FontId, Mesh, Painter, Pos2, Rect, Stroke, StrokeKind, TextureId,
    Vec2, pos2, vec2,
};

use crate::model::{
    AnimKind, Arrows, BorderStyle, ButtonPosition, Media, MediaRuntime, MonitorProtocol,
    PdfButtonFontSpec,
};
use crate::{MediaFit, MediaKind, has_media_source};

/// 山海鲸主题色（与 data-wind media.rs 同源）。
const ACCENT: Color32 = Color32::from_rgb(0x00, 0x89, 0xff);
const TEXT: Color32 = Color32::from_rgb(0xe9, 0xf4, 0xff);
const MUTED: Color32 = Color32::from_rgb(0x8a, 0x94, 0xa6);

/// 注册纹理槽位的查找接口；widgets 层传入画布纹理表。
pub trait TextureSource {
    /// Returns the registered texture ID and pixel dimensions `[w, h]` for a slot key (e.g. `${id}::slide:0`).
    fn texture(&self, key: &str) -> Option<(TextureId, [f32; 2])>;
}

impl<S: BuildHasher> TextureSource for std::collections::HashMap<String, (TextureId, [f32; 2]), S> {
    fn texture(&self, key: &str) -> Option<(TextureId, [f32; 2])> {
        self.get(key).copied()
    }
}

/// 引擎→解码器的媒体命令；序列化为 `WidgetInteraction` 的 `value` JSON。
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MediaCommand {
    Toggle,
    ToggleMute,
    /// 进度比例 0..1。
    Seek(f32),
    /// 音量 0..100。
    Volume(f32),
    Step(i32),
    Goto(usize),
    /// 轮播图本体图片点击（已排除切换箭头、页码胶囊与卡片模式副卡）。
    ImageClick,
}

impl MediaCommand {
    /// JSON payload consumed by the browser media runtime.
    #[must_use]
    pub fn to_value(&self) -> String {
        match *self {
            Self::Toggle => String::from("{\"cmd\":\"toggle\"}"),
            Self::ToggleMute => String::from("{\"cmd\":\"toggleMute\"}"),
            Self::Seek(ratio) => format!("{{\"cmd\":\"seek\",\"ratio\":{ratio:.3}}}"),
            Self::Volume(volume) => format!("{{\"cmd\":\"volume\",\"volume\":{volume:.0}}}"),
            Self::Step(delta) => format!("{{\"cmd\":\"step\",\"delta\":{delta}}}"),
            Self::Goto(index) => format!("{{\"cmd\":\"goto\",\"index\":{index}}}"),
            Self::ImageClick => String::from("{\"cmd\":\"imageClick\"}"),
        }
    }
}

/// 媒体内部布局 fit（`original_size` 由快照布尔映射为 `OriginalSize`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Fit {
    Stretch,
    Contain,
    Cover,
    OriginalSize,
    Tile,
}

fn resolve_fit(media: &Media, selected: bool) -> Fit {
    if media.kind == MediaKind::Image && media.original_size {
        return Fit::OriginalSize;
    }
    let fit = if media.kind == MediaKind::Image && selected {
        media.selected_fit
    } else {
        media.fit
    };
    match fit {
        MediaFit::Contain => Fit::Contain,
        MediaFit::Cover => Fit::Cover,
        MediaFit::Tile => Fit::Tile,
        _ => Fit::Stretch,
    }
}

/// Active drag handle target inside a media control bar (`DEF-VID-11` / `DEF-AUD-07`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaDragTarget {
    Seek,
    Volume,
}

/// 图片逐层视图状态：动画重播跟踪 + 滚轮缩放/拖拽漫游（allow_zoom）+ 世界浮雕动画相位 + 进度/音量条拖拽态。
#[derive(Debug, Clone, Copy, Default)]
pub struct MediaViewState {
    anim_start_ms: Option<f64>,
    anim_sig: u64,
    /// 预览态滚轮缩放（0.25..8）。
    pub zoom: f32,
    /// 预览态拖拽平移（层局部像素）。
    pub pan_x: f32,
    pub pan_y: f32,
    pub(crate) world_relief_phase_sec: f64,
    pub(crate) world_relief_last_ms: Option<f64>,
    pub(crate) world_relief_last_runtime_sec: f32,
    pub(crate) world_relief_initialized: bool,
    pub(crate) active_drag: Option<MediaDragTarget>,
    pub(crate) suppress_next_click: bool,
}

/// 绘制期指针状态（坐标已由调用方按图层旋转换算到本地矩形空间）。
#[derive(Clone, Copy, Default)]
pub struct MediaPointer {
    pub position: Option<Pos2>,
    pub clicked: bool,
    /// Left mouse button is currently held down (enables drag-seek and drag-volume).
    pub primary_down: bool,
}

/// 山海鲸实机 10 种缓动函数（索引序与前端 `MEDIA_EASING_CHOICES` 一致）。
#[must_use]
pub fn media_ease(t: f32, easing: usize) -> f32 {
    let t = t.clamp(0.0, 1.0);
    if t <= 0.0 || t >= 1.0 {
        return t;
    }
    const BACK_C1: f32 = 1.70158;
    const BACK_C2: f32 = BACK_C1 * 1.525;
    const BACK_C3: f32 = BACK_C1 + 1.0;
    match easing {
        0 => t,
        1 => 2.0_f32.powf(10.0 * (t - 1.0)),
        2 => 1.0 - 2.0_f32.powf(-10.0 * t),
        3 => {
            if t < 0.5 {
                0.5 * 2.0_f32.powf(20.0 * t - 10.0)
            } else {
                1.0 - 0.5 * 2.0_f32.powf(-20.0 * t + 10.0)
            }
        }
        4 => BACK_C3 * t * t * t - BACK_C1 * t * t,
        5 => 1.0 + BACK_C3 * (t - 1.0).powi(3) + BACK_C1 * (t - 1.0).powi(2),
        6 => {
            if t < 0.5 {
                ((2.0 * t).powi(2) * ((BACK_C2 + 1.0) * 2.0 * t - BACK_C2)) * 0.5
            } else {
                ((2.0 * t - 2.0).powi(2) * ((BACK_C2 + 1.0) * (t * 2.0 - 2.0) + BACK_C2) + 2.0)
                    * 0.5
            }
        }
        7 => t * t * t,
        8 => 1.0 - (1.0 - t).powi(3),
        9 => {
            if t < 0.5 {
                4.0 * t * t * t
            } else {
                1.0 - (-2.0 * t + 2.0).powi(3) * 0.5
            }
        }
        _ => t,
    }
}

/// 计算图片展示动画 `(angle_rad, alpha_mul, offset_x_frac, scale_x)`；签名变化时在当帧重新起播。
fn image_animation_transform(
    media: &Media,
    view: &mut MediaViewState,
    now_ms: f64,
) -> (f32, f32, f32, f32) {
    if !media.play_animation || media.anim_kind == AnimKind::None {
        return (0.0, 1.0, 0.0, 1.0);
    }
    let mut sig = DefaultHasher::new();
    media.anim_kind.hash(&mut sig);
    media.easing.hash(&mut sig);
    media.anim_delay.to_bits().hash(&mut sig);
    media.anim_duration.to_bits().hash(&mut sig);
    media.anim_loop.hash(&mut sig);
    media.anim_interval.to_bits().hash(&mut sig);
    let sig = sig.finish();
    if view.anim_sig != sig || view.anim_start_ms.is_none() {
        view.anim_sig = sig;
        view.anim_start_ms = Some(now_ms);
    }
    let start_at = view.anim_start_ms.unwrap_or(now_ms);

    let delay_ms = f64::from(media.anim_delay.max(0.0)) * 1000.0;
    let duration_ms = f64::from(media.anim_duration.max(0.05)) * 1000.0;
    let interval_ms = f64::from(media.anim_interval.max(0.0)) * 1000.0;
    let elapsed = now_ms - start_at - delay_ms;
    if elapsed <= 0.0 {
        return (0.0, 1.0, 0.0, 1.0);
    }
    let raw_t = if media.anim_loop {
        let cycle = (duration_ms + interval_ms).max(1.0);
        let within = elapsed.rem_euclid(cycle);
        if within >= duration_ms {
            1.0
        } else {
            (within / duration_ms).clamp(0.0, 1.0) as f32
        }
    } else if elapsed >= duration_ms {
        1.0
    } else {
        (elapsed / duration_ms).clamp(0.0, 1.0) as f32
    };

    let eased = media_ease(raw_t, media.easing);
    match media.anim_kind {
        AnimKind::Clockwise => (eased * std::f32::consts::TAU, 1.0, 0.0, 1.0),
        AnimKind::CounterClockwise => (-eased * std::f32::consts::TAU, 1.0, 0.0, 1.0),
        AnimKind::Blink => {
            let alpha = (0.5 + 0.5 * (eased * std::f32::consts::TAU).cos()).clamp(0.0, 1.0);
            (0.0, alpha, 0.0, 1.0)
        }
        AnimKind::Slide => {
            let offset_x = (eased * std::f32::consts::TAU).sin() * 0.22;
            (0.0, 1.0, offset_x, 1.0)
        }
        AnimKind::Flip => {
            let scale_x = (eased * std::f32::consts::TAU).cos().abs().max(0.04);
            (0.0, 1.0, 0.0, scale_x)
        }
        AnimKind::None => (0.0, 1.0, 0.0, 1.0),
    }
}

/// 生成闭合圆角矩形顶点序列（顺时针，无重复尾点）。`radius <= 0.5` 退化为 4 直角顶点。
fn rounded_rect_polygon(rect: Rect, radius: f32) -> Vec<Pos2> {
    if !rect.is_positive() {
        return Vec::new();
    }
    let r = radius
        .max(0.0)
        .min(rect.width() * 0.5)
        .min(rect.height() * 0.5);
    if r <= 0.5 {
        return vec![
            rect.left_top(),
            rect.right_top(),
            rect.right_bottom(),
            rect.left_bottom(),
        ];
    }
    const ARC_STEPS: usize = 16;
    let mut pts = Vec::with_capacity((ARC_STEPS + 1) * 4);
    let corners = [
        (
            pos2(rect.max.x - r, rect.min.y + r),
            -std::f32::consts::FRAC_PI_2,
            0.0_f32,
        ),
        (
            pos2(rect.max.x - r, rect.max.y - r),
            0.0,
            std::f32::consts::FRAC_PI_2,
        ),
        (
            pos2(rect.min.x + r, rect.max.y - r),
            std::f32::consts::FRAC_PI_2,
            std::f32::consts::PI,
        ),
        (
            pos2(rect.min.x + r, rect.min.y + r),
            std::f32::consts::PI,
            std::f32::consts::PI * 1.5,
        ),
    ];
    for (center, start_angle, end_angle) in corners {
        for step in 0..=ARC_STEPS {
            let a = start_angle + (end_angle - start_angle) * (step as f32 / ARC_STEPS as f32);
            let pt = pos2(center.x + r * a.cos(), center.y + r * a.sin());
            if pts
                .last()
                .is_none_or(|prev: &Pos2| prev.distance_sq(pt) > 1e-4)
            {
                pts.push(pt);
            }
        }
    }
    if pts.len() > 2
        && let (Some(first), Some(last)) = (pts.first(), pts.last())
        && first.distance_sq(*last) <= 1e-4
    {
        pts.pop();
    }
    pts
}

fn clip_half_plane(poly: &[Pos2], keep: impl Fn(Pos2) -> f32) -> Vec<Pos2> {
    let Some(&last) = poly.last() else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(poly.len() + 2);
    let mut prev = last;
    let mut prev_d = keep(prev);
    for &curr in poly {
        let curr_d = keep(curr);
        if (prev_d >= 0.0) != (curr_d >= 0.0) {
            let denom = prev_d - curr_d;
            if denom.abs() > 1e-6 {
                out.push(prev.lerp(curr, (prev_d / denom).clamp(0.0, 1.0)));
            }
        }
        if curr_d >= 0.0 {
            out.push(curr);
        }
        prev = curr;
        prev_d = curr_d;
    }
    out
}

/// 用轴对齐矩形 `bounds` 裁剪凸多边形 `poly`（Sutherland-Hodgman 四半平面）。
fn clip_polygon_to_rect(poly: &[Pos2], bounds: Rect) -> Vec<Pos2> {
    if poly.is_empty() || !bounds.is_positive() {
        return Vec::new();
    }
    let p = clip_half_plane(poly, |pt| pt.x - bounds.min.x);
    let p = clip_half_plane(&p, |pt| bounds.max.x - pt.x);
    let p = clip_half_plane(&p, |pt| pt.y - bounds.min.y);
    clip_half_plane(&p, |pt| bounds.max.y - pt.y)
}

/// 将纹理矩形 `(quad_rect, uv_rect)` 按圆角裁剪框裁剪为扇形三角网并压入 `mesh`。
/// 交集顶点精确线性插值 `(u, v)`，保证 `Tile` 平铺瓦片内部拼缝严丝合缝。
fn push_rounded_textured_rect(
    mesh: &mut Mesh,
    quad_rect: Rect,
    uv_rect: Rect,
    clip_rect: Rect,
    corner_radius: f32,
    tint: Color32,
) {
    if !quad_rect.is_positive() || !clip_rect.is_positive() || tint.a() == 0 {
        return;
    }
    let qw = quad_rect.width().max(1e-5);
    let qh = quad_rect.height().max(1e-5);
    let r = corner_radius
        .max(0.0)
        .min(clip_rect.width() * 0.5)
        .min(clip_rect.height() * 0.5);

    if r <= 0.5 {
        let inter = quad_rect.intersect(clip_rect);
        if !inter.is_positive() {
            return;
        }
        let u0 = uv_rect.min.x + ((inter.min.x - quad_rect.min.x) / qw) * uv_rect.width();
        let v0 = uv_rect.min.y + ((inter.min.y - quad_rect.min.y) / qh) * uv_rect.height();
        let u1 = uv_rect.min.x + ((inter.max.x - quad_rect.min.x) / qw) * uv_rect.width();
        let v1 = uv_rect.min.y + ((inter.max.y - quad_rect.min.y) / qh) * uv_rect.height();
        mesh.add_rect_with_uv(inter, Rect::from_min_max(pos2(u0, v0), pos2(u1, v1)), tint);
        return;
    }

    let clip_poly = rounded_rect_polygon(clip_rect, r);
    let poly = clip_polygon_to_rect(&clip_poly, quad_rect);
    if poly.len() < 3 {
        return;
    }
    let base = mesh.vertices.len() as u32;
    for pt in &poly {
        let u = uv_rect.min.x + ((pt.x - quad_rect.min.x) / qw) * uv_rect.width();
        let v = uv_rect.min.y + ((pt.y - quad_rect.min.y) / qh) * uv_rect.height();
        mesh.vertices.push(Vertex {
            pos: *pt,
            uv: pos2(u, v),
            color: tint,
        });
    }
    for i in 1..(poly.len() as u32 - 1) {
        mesh.add_triangle(base, base + i, base + i + 1);
    }
}

/// 生成按 `Fit`、`zoom`、`pan` 布局且严格受 `(clip_rect, clip_radius)` 圆角裁剪的纹理网格。
#[allow(clippy::too_many_arguments)]
fn build_media_texture_mesh(
    (tex_id, tex_size): (TextureId, [f32; 2]),
    container: Rect,
    clip_rect: Rect,
    clip_radius: f32,
    fit: Fit,
    zoom: f32,
    pan: Vec2,
    tint: Color32,
) -> Mesh {
    let mut mesh = Mesh::with_texture(tex_id);
    if !container.is_positive() || !clip_rect.is_positive() || tint.a() == 0 {
        return mesh;
    }
    let size = vec2(tex_size[0].max(1.0), tex_size[1].max(1.0));
    let uv = Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0));
    let zoom = zoom.clamp(0.25, 8.0);
    let center = container.center() + pan;

    match fit {
        Fit::Stretch => {
            let target = Rect::from_center_size(center, container.size() * zoom);
            push_rounded_textured_rect(&mut mesh, target, uv, clip_rect, clip_radius, tint);
        }
        Fit::Contain => {
            let scale = (container.width() / size.x).min(container.height() / size.y) * zoom;
            let target = Rect::from_center_size(center, size * scale);
            push_rounded_textured_rect(&mut mesh, target, uv, clip_rect, clip_radius, tint);
        }
        Fit::Cover => {
            let scale = (container.width() / size.x).max(container.height() / size.y) * zoom;
            let target = Rect::from_center_size(center, size * scale);
            push_rounded_textured_rect(&mut mesh, target, uv, clip_rect, clip_radius, tint);
        }
        Fit::OriginalSize => {
            let target = Rect::from_center_size(center, size * zoom);
            push_rounded_textured_rect(&mut mesh, target, uv, clip_rect, clip_radius, tint);
        }
        Fit::Tile => {
            let tile_size = (size * zoom).max(vec2(2.0, 2.0));
            let origin_base = container.min + pan;
            let start_col = ((clip_rect.min.x - origin_base.x) / tile_size.x).floor() as i32;
            let end_col = ((clip_rect.max.x - origin_base.x) / tile_size.x).ceil() as i32;
            let start_row = ((clip_rect.min.y - origin_base.y) / tile_size.y).floor() as i32;
            let end_row = ((clip_rect.max.y - origin_base.y) / tile_size.y).ceil() as i32;
            let max_span = 128_i32;
            for row in start_row..end_row.min(start_row + max_span) {
                for col in start_col..end_col.min(start_col + max_span) {
                    let origin =
                        origin_base + vec2(col as f32 * tile_size.x, row as f32 * tile_size.y);
                    let tile = Rect::from_min_size(origin, tile_size);
                    let clipped = tile.intersect(container);
                    if !clipped.is_positive() {
                        continue;
                    }
                    let tile_uv = Rect::from_min_max(
                        pos2(
                            (clipped.min.x - origin.x) / tile_size.x,
                            (clipped.min.y - origin.y) / tile_size.y,
                        ),
                        pos2(
                            (clipped.max.x - origin.x) / tile_size.x,
                            (clipped.max.y - origin.y) / tile_size.y,
                        ),
                    );
                    push_rounded_textured_rect(
                        &mut mesh,
                        clipped,
                        tile_uv,
                        clip_rect,
                        clip_radius,
                        tint,
                    );
                }
            }
        }
    }
    mesh
}

#[allow(clippy::too_many_arguments)]
fn draw_media_texture_clipped(
    painter: &Painter,
    texture: (TextureId, [f32; 2]),
    container: Rect,
    clip_rect: Rect,
    clip_radius: f32,
    fit: Fit,
    zoom: f32,
    pan: Vec2,
    tint: Color32,
) {
    let mesh = build_media_texture_mesh(
        texture,
        container,
        clip_rect,
        clip_radius,
        fit,
        zoom,
        pan,
        tint,
    );
    if !mesh.is_empty() {
        painter.add(Shape::Mesh(std::sync::Arc::new(mesh)));
    }
}

fn format_mm_ss(seconds: f32) -> String {
    let clamped = if seconds.is_finite() {
        seconds.max(0.0)
    } else {
        0.0
    };
    let total = if clamped > 0.0 && clamped < 1.0 {
        1_u64
    } else {
        clamped.round() as u64
    };
    format!("{:02}:{:02}", total / 60, total % 60)
}

fn draw_play_pause_glyph(p: &Painter, rect: Rect, playing: bool, tint: Color32) {
    let center = rect.center();
    let s = (rect.width().min(rect.height()) * 0.24).clamp(4.0, 9.0);
    if playing {
        let bar_w = (s * 0.42).clamp(2.0, 3.6);
        let gap = (s * 0.34).clamp(1.6, 3.0);
        let left = Rect::from_center_size(
            pos2(center.x - gap - bar_w * 0.5, center.y),
            vec2(bar_w, s * 1.75),
        );
        let right = Rect::from_center_size(
            pos2(center.x + gap + bar_w * 0.5, center.y),
            vec2(bar_w, s * 1.75),
        );
        p.rect_filled(left, 1.0, tint);
        p.rect_filled(right, 1.0, tint);
    } else {
        let pts = vec![
            pos2(center.x - s * 0.65, center.y - s * 0.9),
            pos2(center.x + s * 0.95, center.y),
            pos2(center.x - s * 0.65, center.y + s * 0.9),
        ];
        p.add(Shape::convex_polygon(pts, tint, Stroke::NONE));
    }
}

fn draw_speaker_glyph(p: &Painter, rect: Rect, muted: bool, tint: Color32) {
    let c = rect.center();
    let s = (rect.width().min(rect.height()) * 0.22).clamp(3.8, 7.5);
    let body = vec![
        pos2(c.x - s * 1.05, c.y - s * 0.42),
        pos2(c.x - s * 0.45, c.y - s * 0.42),
        pos2(c.x + s * 0.15, c.y - s * 0.95),
        pos2(c.x + s * 0.15, c.y + s * 0.95),
        pos2(c.x - s * 0.45, c.y + s * 0.42),
        pos2(c.x - s * 1.05, c.y + s * 0.42),
    ];
    p.add(Shape::convex_polygon(body, tint, Stroke::NONE));
    let stroke = Stroke::new(1.5, tint);
    if muted {
        let x0 = c.x + s * 0.48;
        let x1 = c.x + s * 1.25;
        let y0 = c.y - s * 0.48;
        let y1 = c.y + s * 0.48;
        p.line_segment([pos2(x0, y0), pos2(x1, y1)], stroke);
        p.line_segment([pos2(x0, y1), pos2(x1, y0)], stroke);
    } else {
        for (r_mul, a_span) in [(0.62_f32, 0.65_f32), (1.05, 0.78)] {
            let rad = s * r_mul;
            let arc: Vec<Pos2> = (0..=6)
                .map(|i| {
                    let a = -a_span + (2.0 * a_span) * (i as f32 / 6.0);
                    pos2(c.x + s * 0.2 + rad * a.cos(), c.y + rad * a.sin())
                })
                .collect();
            p.add(Shape::line(arc, stroke));
        }
    }
}

fn draw_chevron_glyph(p: &Painter, rect: Rect, dir: (f32, f32), tint: Color32) {
    let c = rect.center();
    let arm = (rect.width().min(rect.height()) * 0.22).clamp(4.0, 12.0);
    let sw = (rect.width().min(rect.height()) * 0.08).clamp(1.6, 3.2);
    let pts = if dir.0.abs() > dir.1.abs() {
        let sx = dir.0.signum();
        vec![
            pos2(c.x - sx * arm * 0.45, c.y - arm),
            pos2(c.x + sx * arm * 0.55, c.y),
            pos2(c.x - sx * arm * 0.45, c.y + arm),
        ]
    } else {
        let sy = dir.1.signum();
        vec![
            pos2(c.x - arm, c.y - sy * arm * 0.45),
            pos2(c.x, c.y + sy * arm * 0.55),
            pos2(c.x + arm, c.y - sy * arm * 0.45),
        ]
    };
    p.add(Shape::line(pts, Stroke::new(sw, tint)));
}

fn draw_slider_rail(p: &Painter, track: Rect, ratio: f32, active_color: Color32) {
    let ratio = ratio.clamp(0.0, 1.0);
    let rail_h = 4.0_f32.min(track.height());
    let rail = Rect::from_center_size(track.center(), vec2(track.width(), rail_h));
    let rad = rail_h * 0.5;
    p.rect_filled(
        rail,
        rad,
        Color32::from_rgba_unmultiplied(255, 255, 255, 51),
    );
    if ratio > 0.001 {
        let filled = Rect::from_min_size(rail.min, vec2(rail.width() * ratio, rail.height()));
        p.rect_filled(filled, rad, active_color);
    }
    let knob_x = (rail.min.x + rail.width() * ratio).clamp(rail.min.x, rail.max.x);
    p.circle_filled(pos2(knob_x, rail.center().y), 4.8, Color32::WHITE);
}

/// 按钮底色亮（或近不透明的浅色）时用深色箭头，其余用白色箭头。
fn media_glyph_color(fill: Color32) -> Color32 {
    let [r, g, b, a] = fill.to_srgba_unmultiplied();
    let luminance = (u32::from(r) * 299 + u32::from(g) * 587 + u32::from(b) * 114) / 1000;
    if a < 128 || luminance < 160 {
        Color32::WHITE
    } else {
        Color32::from_rgb(15, 30, 48)
    }
}

/// 山海鲸原味双行空地址占位：蓝色主标题 + 灰色副标题。
fn draw_empty_placeholder(p: &Painter, r: Rect, title: &str, subtitle: &str, alpha: f32) {
    let clipped = p.with_clip_rect(p.clip_rect().intersect(r));
    let avail_w = (r.width() - 8.0).max(16.0);
    let title_chars = title.chars().count().max(1) as f32;
    let title_size = 16.0_f32
        .min(r.height() * 0.22)
        .min(avail_w / (title_chars * 1.05))
        .clamp(8.5, 16.0);
    let sub_chars = subtitle.chars().count().max(1) as f32;
    let sub_size = 12.0_f32
        .min(r.height() * 0.16)
        .min(avail_w / (sub_chars * 1.05))
        .clamp(7.0, 12.0);
    let gap = (title_size * 0.72).max(8.0);
    let title_col = Color32::from_rgba_unmultiplied(38, 129, 255, (255.0 * alpha) as u8);
    let sub_col = Color32::from_rgba_unmultiplied(138, 148, 166, (255.0 * alpha) as u8);
    clipped.text(
        pos2(r.center().x, r.center().y - gap * 0.65),
        Align2::CENTER_CENTER,
        title,
        FontId::proportional(title_size),
        title_col,
    );
    if r.height() >= 48.0 && r.width() >= 64.0 {
        clipped.text(
            pos2(r.center().x, r.center().y + gap * 0.85),
            Align2::CENTER_CENTER,
            subtitle,
            FontId::proportional(sub_size),
            sub_col,
        );
    }
}

fn loading_text(p: &Painter, r: Rect, alpha: f32) {
    loading_text_with(p, r, "正在加载媒体…", alpha);
}

// ============================================================================
// 轮播图：多槽位独立纹理、卡片层叠、平移/翻转过渡、指示胶囊与箭头
// ============================================================================

#[derive(Clone, Copy, Debug)]
struct CarouselState {
    count: usize,
    curr_idx: usize,
    from_idx: usize,
    progress: f32,
}

#[derive(Clone, Copy, Debug)]
struct CardPose {
    slide_idx: usize,
    rect: Rect,
    alpha: f32,
    depth_abs: f32,
}

fn slide_texture(
    textures: &dyn TextureSource,
    layer_id: &str,
    idx: usize,
) -> Option<(TextureId, [f32; 2])> {
    if let Some(tex) = textures.texture(&format!("{layer_id}::slide:{idx}")) {
        return Some(tex);
    }
    textures.texture(layer_id)
}

fn draw_media_placeholder(painter: &Painter, media: &Media, rect: Rect, alpha: f32) {
    if media.src_urls.is_empty() {
        draw_empty_placeholder(painter, rect, "未添加图片", "请在右侧窗口设置图片", alpha);
    } else {
        loading_text(painter, rect, alpha);
    }
}

fn carousel_count(media: &Media) -> usize {
    media.src_urls.len().max(media.count).min(64)
}

fn carousel_state(media: &Media, runtime: &MediaRuntime) -> CarouselState {
    let count = carousel_count(media);
    if count == 0 {
        return CarouselState {
            count: 0,
            curr_idx: 0,
            from_idx: 0,
            progress: 1.0,
        };
    }
    let curr_idx = runtime.index % count;
    let from_idx = runtime.from_index % count;
    let progress = if curr_idx == from_idx {
        1.0
    } else {
        runtime.transition.clamp(0.0, 1.0)
    };
    CarouselState {
        count,
        curr_idx,
        from_idx,
        progress,
    }
}

fn card_slot_geometry(r: Rect, vertical: bool, slot_offset: f32, side_opacity: f32) -> (Rect, f32) {
    let w = r.width();
    let h = r.height();
    let abs_off = slot_offset.abs().clamp(0.0, 2.0);
    let sign = slot_offset.signum();

    if !vertical {
        // 水平卡片模式：主卡居中 (0.70w x 0.88h)，左右副卡 (0.54w x 0.72h) 中心位于 0.29w / 0.71w
        let (cx_norm, cw_norm, ch_norm, alpha) = if abs_off <= 1.0 {
            let t = abs_off;
            (
                0.50 + sign * 0.21 * t,
                0.70 + (0.54 - 0.70) * t,
                0.88 + (0.72 - 0.88) * t,
                1.0 + (side_opacity - 1.0) * t,
            )
        } else {
            let t = abs_off - 1.0;
            (
                0.50 + sign * (0.21 + 0.11 * t),
                0.54 + (0.42 - 0.54) * t,
                0.72 + (0.58 - 0.72) * t,
                side_opacity * (1.0 - t),
            )
        };
        let rect = Rect::from_center_size(
            pos2(r.min.x + w * cx_norm, r.center().y),
            vec2((w * cw_norm).max(2.0), (h * ch_norm).max(2.0)),
        );
        (rect, alpha.clamp(0.0, 1.0))
    } else {
        // 竖直卡片模式：主卡居中 (0.88w x 0.70h)，上下副卡 (0.72w x 0.54h) 中心位于 0.29h / 0.71h
        let (cy_norm, cw_norm, ch_norm, alpha) = if abs_off <= 1.0 {
            let t = abs_off;
            (
                0.50 + sign * 0.21 * t,
                0.88 + (0.72 - 0.88) * t,
                0.70 + (0.54 - 0.70) * t,
                1.0 + (side_opacity - 1.0) * t,
            )
        } else {
            let t = abs_off - 1.0;
            (
                0.50 + sign * (0.21 + 0.11 * t),
                0.72 + (0.58 - 0.72) * t,
                0.54 + (0.42 - 0.54) * t,
                side_opacity * (1.0 - t),
            )
        };
        let rect = Rect::from_center_size(
            pos2(r.center().x, r.min.y + h * cy_norm),
            vec2((w * cw_norm).max(2.0), (h * ch_norm).max(2.0)),
        );
        (rect, alpha.clamp(0.0, 1.0))
    }
}

fn carousel_card_poses(media: &Media, r: Rect, st: CarouselState) -> Vec<CardPose> {
    if st.count == 0 {
        return Vec::new();
    }
    let vertical = media.vertical;
    let side_opacity = (media.side_opacity / 100.0).clamp(0.0, 1.0);
    if st.count == 1 {
        let (rect, alpha) = card_slot_geometry(r, vertical, 0.0, side_opacity);
        return vec![CardPose {
            slide_idx: 0,
            rect,
            alpha,
            depth_abs: 0.0,
        }];
    }

    let n = st.count;
    let mut poses = Vec::with_capacity(4);
    if st.progress >= 0.999 || st.from_idx == st.curr_idx {
        let prev_idx = (st.curr_idx + n - 1) % n;
        let next_idx = (st.curr_idx + 1) % n;
        for (idx, off) in [
            (prev_idx, -1.0_f32),
            (next_idx, 1.0_f32),
            (st.curr_idx, 0.0_f32),
        ] {
            let (rect, alpha) = card_slot_geometry(r, vertical, off, side_opacity);
            poses.push(CardPose {
                slide_idx: idx,
                rect,
                alpha,
                depth_abs: off.abs(),
            });
        }
    } else {
        let p = st.progress;
        let forward = (st.from_idx + 1) % n == st.curr_idx
            || (st.curr_idx > st.from_idx && !(st.from_idx == 0 && st.curr_idx == n - 1));
        let slots: [(usize, f32); 4] = if forward {
            [
                ((st.from_idx + n - 1) % n, -1.0 - p),
                (st.from_idx, -p),
                (st.curr_idx, 1.0 - p),
                ((st.curr_idx + 1) % n, 2.0 - p),
            ]
        } else {
            [
                ((st.from_idx + 1) % n, 1.0 + p),
                (st.from_idx, p),
                (st.curr_idx, -1.0 + p),
                ((st.curr_idx + n - 1) % n, -2.0 + p),
            ]
        };
        for (idx, off) in slots {
            let (rect, alpha) = card_slot_geometry(r, vertical, off, side_opacity);
            if alpha > 0.005 {
                poses.push(CardPose {
                    slide_idx: idx,
                    rect,
                    alpha,
                    depth_abs: off.abs(),
                });
            }
        }
    }
    // 远端副卡先画，中心主卡（depth_abs 最小）最后压顶绘制
    poses.sort_by(|a, b| b.depth_abs.total_cmp(&a.depth_abs));
    poses
}

/// 轮播图页码指示胶囊矩形列表（第 `k` 项对应 slide `k`）。
fn carousel_indicator_rects(media: &Media, r: Rect, count: usize, scale: f32) -> Vec<Rect> {
    if count == 0 || !media.indicator_enabled {
        return Vec::new();
    }
    let pill_w = media.button_width.clamp(4.0, 200.0) * scale;
    let pill_h = media.button_height.clamp(4.0, 200.0) * scale;
    let outside = media.button_position == ButtonPosition::Outside;
    let vertical = media.vertical;
    let gap = 6.0_f32 * scale;

    if !vertical {
        let raw_total = count as f32 * pill_w + count.saturating_sub(1) as f32 * gap;
        let max_span = (r.width() - 16.0).max(24.0);
        let s = if raw_total > max_span {
            max_span / raw_total
        } else {
            1.0
        };
        let w = (pill_w * s).max(3.0);
        let g = gap * s;
        let total = count as f32 * w + count.saturating_sub(1) as f32 * g;
        let start_x = r.center().x - total * 0.5;
        let cy = if outside {
            r.max.y + pill_h * 0.5 + 8.0
        } else {
            (r.max.y - pill_h * 0.5 - 10.0).max(r.min.y + pill_h * 0.5)
        };
        (0..count)
            .map(|i| {
                Rect::from_center_size(
                    pos2(start_x + i as f32 * (w + g) + w * 0.5, cy),
                    vec2(w, pill_h),
                )
            })
            .collect()
    } else {
        let raw_total = count as f32 * pill_h + count.saturating_sub(1) as f32 * gap;
        let max_span = (r.height() - 16.0).max(24.0);
        let s = if raw_total > max_span {
            max_span / raw_total
        } else {
            1.0
        };
        let h = (pill_h * s).max(3.0);
        let g = gap * s;
        let total = count as f32 * h + count.saturating_sub(1) as f32 * g;
        let start_y = r.center().y - total * 0.5;
        let cx = if outside {
            r.max.x + pill_w * 0.5 + 8.0
        } else {
            (r.max.x - pill_w * 0.5 - 10.0).max(r.min.x + pill_w * 0.5)
        };
        (0..count)
            .map(|i| {
                Rect::from_center_size(
                    pos2(cx, start_y + i as f32 * (h + g) + h * 0.5),
                    vec2(pill_w, h),
                )
            })
            .collect()
    }
}

/// 轮播图切换箭头尺寸与矩形（兼容水平左右与竖直上下）。
fn carousel_arrow_rects(media: &Media, r: Rect, scale: f32) -> (Rect, Rect, f32, bool) {
    let size = media
        .button_width
        .max(media.button_height)
        .max(24.0)
        .clamp(16.0, 120.0)
        * scale;
    let outside = media.button_position == ButtonPosition::Outside;
    let vertical = media.vertical;
    if !vertical {
        let (prev_cx, next_cx) = if outside {
            (r.min.x - size * 0.7, r.max.x + size * 0.7)
        } else {
            (r.min.x + size * 0.55, r.max.x - size * 0.55)
        };
        let cy = r.center().y;
        (
            Rect::from_center_size(pos2(prev_cx, cy), vec2(size, size)),
            Rect::from_center_size(pos2(next_cx, cy), vec2(size, size)),
            size,
            false,
        )
    } else {
        let (prev_cy, next_cy) = if outside {
            (r.min.y - size * 0.7, r.max.y + size * 0.7)
        } else {
            (r.min.y + size * 0.55, r.max.y - size * 0.55)
        };
        let cx = r.center().x;
        (
            Rect::from_center_size(pos2(cx, prev_cy), vec2(size, size)),
            Rect::from_center_size(pos2(cx, next_cy), vec2(size, size)),
            size,
            true,
        )
    }
}

fn arrows_visible(media: &Media, hovered: bool) -> bool {
    match media.arrows {
        Arrows::Never => false,
        Arrows::Always => true,
        Arrows::Hover => hovered,
    }
}

// ============================================================================
// 视频控制条 & 音频胶囊条几何布局
// ============================================================================

#[derive(Clone, Copy, Debug)]
struct VideoBarLayout {
    bar_rect: Rect,
    play_rect: Rect,
    mute_rect: Rect,
    seek_track: Option<Rect>,
    time_rect: Rect,
}

#[derive(Clone, Copy, Debug)]
struct AudioBarLayout {
    capsule_rect: Rect,
    capsule_radius: f32,
    play_rect: Rect,
    time_rect: Rect,
    seek_track: Option<Rect>,
    mute_rect: Rect,
    volume_track: Option<Rect>,
}

fn show_video_control_bar(media: &Media) -> bool {
    match media.kind {
        MediaKind::Video | MediaKind::CarouselVideo => !media.hide_controls,
        // 山海鲸实机监控「显示控制条」默认 false！
        MediaKind::Monitor => media.show_controls,
        _ => false,
    }
}

fn video_bar_layout(media: &Media, r: Rect, scale: f32) -> Option<VideoBarLayout> {
    if !show_video_control_bar(media) || !r.is_positive() {
        return None;
    }
    let bar_h = (34.0 * scale).clamp(20.0, 44.0).min(r.height());
    let bar_rect = Rect::from_min_max(pos2(r.min.x, r.max.y - bar_h), r.max);
    let btn_w = (34.0 * scale)
        .clamp(18.0, 34.0)
        .min(bar_rect.width() * 0.28);
    let play_rect = Rect::from_min_size(bar_rect.min, vec2(btn_w, bar_h));
    let mute_rect = Rect::from_min_size(
        pos2(
            (bar_rect.max.x - btn_w).max(play_rect.max.x),
            bar_rect.min.y,
        ),
        vec2(btn_w, bar_h),
    );
    let mid_left = play_rect.max.x + 4.0;
    let mid_right = (mute_rect.min.x - 4.0).max(mid_left);
    let mid_w = mid_right - mid_left;

    if media.kind == MediaKind::Monitor {
        let time_rect = Rect::from_min_max(
            pos2(mid_left, bar_rect.min.y),
            pos2(mid_right, bar_rect.max.y),
        );
        return Some(VideoBarLayout {
            bar_rect,
            play_rect,
            mute_rect,
            seek_track: None,
            time_rect,
        });
    }

    let time_reserve = if media.kind == MediaKind::CarouselVideo {
        106.0_f32.min(mid_w * 0.55)
    } else {
        80.0_f32.min(mid_w * 0.50)
    };
    let track_right = (mid_right - time_reserve - 6.0).max(mid_left);
    let seek_track = (track_right - mid_left >= 20.0).then(|| {
        Rect::from_center_size(
            pos2((mid_left + track_right) * 0.5, bar_rect.center().y),
            vec2(track_right - mid_left, bar_h.min(22.0)),
        )
    });
    let time_rect = Rect::from_min_max(
        pos2(
            if seek_track.is_some() {
                track_right + 4.0
            } else {
                mid_left
            },
            bar_rect.min.y,
        ),
        pos2(mid_right, bar_rect.max.y),
    );
    Some(VideoBarLayout {
        bar_rect,
        play_rect,
        mute_rect,
        seek_track,
        time_rect,
    })
}

fn audio_bar_layout(media: &Media, r: Rect, _scale: f32, preview: bool) -> Option<AudioBarLayout> {
    if media.kind != MediaKind::Audio || (media.hide_controls && preview) || !r.is_positive() {
        return None;
    }
    let cap_h = r.height().clamp(26.0, 52.0);
    let pad_x = (r.width() * 0.02).clamp(0.0, 6.0);
    let capsule_rect =
        Rect::from_center_size(r.center(), vec2((r.width() - pad_x * 2.0).max(16.0), cap_h));
    let capsule_radius = cap_h * 0.5;
    let cy = capsule_rect.center().y;
    let btn_d = (cap_h * 0.64).clamp(18.0, 32.0);
    let play_rect = Rect::from_center_size(
        pos2(capsule_rect.min.x + 10.0 + btn_d * 0.5, cy),
        vec2(btn_d, btn_d),
    );

    let show_vol_slider = capsule_rect.width() >= 210.0;
    let vol_w = if show_vol_slider {
        (capsule_rect.width() * 0.16).clamp(42.0, 68.0)
    } else {
        0.0
    };
    let volume_track = show_vol_slider.then(|| {
        let right = capsule_rect.max.x - 12.0;
        Rect::from_center_size(pos2(right - vol_w * 0.5, cy), vec2(vol_w, cap_h.min(22.0)))
    });
    let mute_right = volume_track.map_or(capsule_rect.max.x - 8.0, |vt| vt.min.x - 4.0);
    let mute_w = 28.0_f32.min(capsule_rect.width() * 0.22);
    let mute_rect =
        Rect::from_center_size(pos2(mute_right - mute_w * 0.5, cy), vec2(mute_w, cap_h));

    let time_left = play_rect.max.x + 8.0;
    let time_w = if capsule_rect.width() >= 165.0 {
        76.0_f32
    } else {
        38.0_f32
    }
    .min((mute_rect.min.x - time_left).max(0.0));
    let time_rect = Rect::from_min_max(
        pos2(time_left, capsule_rect.min.y),
        pos2(time_left + time_w, capsule_rect.max.y),
    );

    let seek_left = time_rect.max.x + 8.0;
    let seek_right = mute_rect.min.x - 8.0;
    let seek_track = (seek_right - seek_left >= 18.0).then(|| {
        Rect::from_center_size(
            pos2((seek_left + seek_right) * 0.5, cy),
            vec2(seek_right - seek_left, cap_h.min(22.0)),
        )
    });

    Some(AudioBarLayout {
        capsule_rect,
        capsule_radius,
        play_rect,
        time_rect,
        seek_track,
        mute_rect,
        volume_track,
    })
}

fn volume_at(track: Rect, x: f32) -> f32 {
    (((x - track.min.x) / track.width().max(1.0)).clamp(0.0, 1.0) * 100.0).round()
}

fn ratio_at(track: Rect, x: f32) -> f32 {
    ((x - track.min.x) / track.width().max(1.0)).clamp(0.0, 1.0)
}

/// 返回本地坐标 `point` 是否命中绘制在图层矩形外部的交互控件（如 `ButtonPosition::Outside` 的轮播箭头/指示胶囊）。
#[must_use]
pub fn hit_test_outside_controls(media: &Media, r: Rect, scale: f32, point: Pos2) -> bool {
    if media.kind != MediaKind::Carousel
        || !media.indicator_enabled
        || media.button_position != ButtonPosition::Outside
    {
        return false;
    }
    if media.arrows != Arrows::Never {
        let (prev, next, _, _) = carousel_arrow_rects(media, r, scale);
        if prev.contains(point) || next.contains(point) {
            return true;
        }
    }
    let count = carousel_count(media);
    count >= 2
        && carousel_indicator_rects(media, r, count, scale)
            .into_iter()
            .any(|pill| pill.expand(2.0).contains(point))
}

/// Handles press-and-drag scrubbing on media seek/volume bars (`DEF-VID-11` / `DEF-AUD-07`).
fn handle_media_drag(
    media: &Media,
    r: Rect,
    scale: f32,
    point: Pos2,
    view: &mut MediaViewState,
) -> Option<MediaCommand> {
    match media.kind {
        MediaKind::Video | MediaKind::CarouselVideo | MediaKind::Monitor => {
            let layout = video_bar_layout(media, r, scale)?;
            let track = layout.seek_track?;
            match view.active_drag {
                Some(MediaDragTarget::Seek) => Some(MediaCommand::Seek(ratio_at(track, point.x))),
                None if rect_contains(r, point) && track.expand(3.0).contains(point) => {
                    view.active_drag = Some(MediaDragTarget::Seek);
                    Some(MediaCommand::Seek(ratio_at(track, point.x)))
                }
                _ => None,
            }
        }
        MediaKind::Audio => {
            let layout = audio_bar_layout(media, r, scale, true)?;
            match view.active_drag {
                Some(MediaDragTarget::Volume) => {
                    let vol_track = layout.volume_track?;
                    Some(MediaCommand::Volume(volume_at(vol_track, point.x)))
                }
                Some(MediaDragTarget::Seek) => {
                    let seek_track = layout.seek_track?;
                    Some(MediaCommand::Seek(ratio_at(seek_track, point.x)))
                }
                None if rect_contains(r, point) => {
                    if let Some(vol_track) = layout.volume_track
                        && vol_track.expand(3.0).contains(point)
                    {
                        view.active_drag = Some(MediaDragTarget::Volume);
                        return Some(MediaCommand::Volume(volume_at(vol_track, point.x)));
                    }
                    if let Some(seek_track) = layout.seek_track
                        && seek_track.expand(3.0).contains(point)
                    {
                        view.active_drag = Some(MediaDragTarget::Seek);
                        return Some(MediaCommand::Seek(ratio_at(seek_track, point.x)));
                    }
                    None
                }
                None => None,
            }
        }
        _ => None,
    }
}

/// 处理媒体组件的点击（预览态），返回应下发给解码器的命令。
fn handle_media_click(media: &Media, r: Rect, scale: f32, point: Pos2) -> Option<MediaCommand> {
    // 图片选中态：仅在命中图层矩形内时切换 主图↔选中图（JS 翻转 selected 并推送运行时）
    if media.kind == MediaKind::Image && media.show_selected {
        return rect_contains(r, point).then_some(MediaCommand::Toggle);
    }
    match media.kind {
        MediaKind::Video | MediaKind::CarouselVideo | MediaKind::Monitor => {
            if !rect_contains(r, point) {
                return None;
            }
            let layout = video_bar_layout(media, r, scale)?;
            if layout.mute_rect.contains(point) {
                return Some(MediaCommand::ToggleMute);
            }
            if let Some(track) = layout.seek_track
                && track.expand(3.0).contains(point)
            {
                return Some(MediaCommand::Seek(ratio_at(track, point.x)));
            }
            Some(MediaCommand::Toggle)
        }
        MediaKind::Audio => {
            if !rect_contains(r, point) {
                return None;
            }
            let layout = audio_bar_layout(media, r, scale, true)?;
            if layout.mute_rect.contains(point) {
                return Some(MediaCommand::ToggleMute);
            }
            if let Some(vol_track) = layout.volume_track
                && vol_track.expand(3.0).contains(point)
            {
                return Some(MediaCommand::Volume(volume_at(vol_track, point.x)));
            }
            if let Some(track) = layout.seek_track
                && track.expand(3.0).contains(point)
            {
                return Some(MediaCommand::Seek(ratio_at(track, point.x)));
            }
            if layout.play_rect.contains(point) || layout.capsule_rect.contains(point) {
                return Some(MediaCommand::Toggle);
            }
            None
        }
        MediaKind::Carousel => {
            let count = carousel_count(media);
            if media.indicator_enabled
                && (media.button_position == ButtonPosition::Outside || rect_contains(r, point))
            {
                if media.arrows != Arrows::Never {
                    let (prev, next, _, _) = carousel_arrow_rects(media, r, scale);
                    if prev.contains(point) {
                        return Some(MediaCommand::Step(-1));
                    }
                    if next.contains(point) {
                        return Some(MediaCommand::Step(1));
                    }
                }
                if count >= 2 {
                    for (idx, pill) in carousel_indicator_rects(media, r, count, scale)
                        .into_iter()
                        .enumerate()
                    {
                        if pill.expand(2.0).contains(point) {
                            return Some(MediaCommand::Goto(idx));
                        }
                    }
                }
            }
            if !rect_contains(r, point) {
                return None;
            }
            // 卡片模式命中两侧副卡 -> step ±1，命中主卡 -> ImageClick
            if media.card_style && count > 1 {
                let side_opacity = (media.side_opacity / 100.0).clamp(0.0, 1.0);
                let (main_rect, _) = card_slot_geometry(r, media.vertical, 0.0, side_opacity);
                if main_rect.contains(point) {
                    return Some(MediaCommand::ImageClick);
                }
                let (prev_rect, _) = card_slot_geometry(r, media.vertical, -1.0, side_opacity);
                if prev_rect.contains(point) {
                    return Some(MediaCommand::Step(-1));
                }
                let (next_rect, _) = card_slot_geometry(r, media.vertical, 1.0, side_opacity);
                if next_rect.contains(point) {
                    return Some(MediaCommand::Step(1));
                }
                return None;
            }
            if count > 0 {
                return Some(MediaCommand::ImageClick);
            }
            None
        }
        MediaKind::Pdf => {
            if !rect_contains(r, point) {
                return None;
            }
            let (prev, next) = pdf_button_rects(media.pdf_button_size * scale, r);
            if prev.contains(point) {
                return Some(MediaCommand::Step(-1));
            }
            if next.contains(point) {
                return Some(MediaCommand::Step(1));
            }
            if media.click_next {
                return Some(MediaCommand::Step(1));
            }
            None
        }
        _ => None,
    }
}

/// 基础 PDF 翻页按钮矩形：左右边缘垂直居中。
fn pdf_button_rects(size: f32, r: Rect) -> (Rect, Rect) {
    let size = size.clamp(16.0, 120.0);
    let cy = r.center().y;
    (
        Rect::from_center_size(pos2(r.min.x + size * 0.55, cy), vec2(size, size)),
        Rect::from_center_size(pos2(r.max.x - size * 0.55, cy), vec2(size, size)),
    )
}

fn rect_contains(r: Rect, point: Pos2) -> bool {
    r.contains(point)
}

// ============================================================================
// 媒体绘制主入口
// ============================================================================

#[allow(clippy::too_many_arguments)]
fn draw_media_nine_patch_clipped(
    painter: &Painter,
    (tex_id, tex_size): (TextureId, [f32; 2]),
    container: Rect,
    clip_rect: Rect,
    clip_radius: f32,
    insets: [f32; 4],
    scale: f32,
    tint: Color32,
) {
    let tex_w = tex_size[0].max(1.0);
    let tex_h = tex_size[1].max(1.0);
    if !container.is_positive() || !clip_rect.is_positive() || tint.a() == 0 {
        return;
    }
    let [raw_t, raw_r, raw_b, raw_l] = insets;
    let max_x = (tex_w * 0.49).max(0.0);
    let max_y = (tex_h * 0.49).max(0.0);
    let src_l = raw_l.max(0.0).min(max_x);
    let src_r = raw_r.max(0.0).min(max_x);
    let src_t = raw_t.max(0.0).min(max_y);
    let src_b = raw_b.max(0.0).min(max_y);

    let max_dst_x = (container.width() * 0.5).max(0.0);
    let max_dst_y = (container.height() * 0.5).max(0.0);
    let dst_l = (src_l * scale).min(max_dst_x);
    let dst_r = (src_r * scale).min(max_dst_x);
    let dst_t = (src_t * scale).min(max_dst_y);
    let dst_b = (src_b * scale).min(max_dst_y);

    let xs = [
        container.min.x,
        container.min.x + dst_l,
        container.max.x - dst_r,
        container.max.x,
    ];
    let ys = [
        container.min.y,
        container.min.y + dst_t,
        container.max.y - dst_b,
        container.max.y,
    ];
    let us = [0.0, src_l / tex_w, 1.0 - src_r / tex_w, 1.0];
    let vs = [0.0, src_t / tex_h, 1.0 - src_b / tex_h, 1.0];

    let mut mesh = Mesh::with_texture(tex_id);
    for row in 0..3 {
        if ys[row + 1] <= ys[row] + 0.01 {
            continue;
        }
        for col in 0..3 {
            if xs[col + 1] <= xs[col] + 0.01 {
                continue;
            }
            let dst = Rect::from_min_max(pos2(xs[col], ys[row]), pos2(xs[col + 1], ys[row + 1]));
            let uv = Rect::from_min_max(pos2(us[col], vs[row]), pos2(us[col + 1], vs[row + 1]));
            push_rounded_textured_rect(&mut mesh, dst, uv, clip_rect, clip_radius, tint);
        }
    }
    if !mesh.is_empty() {
        painter.add(Shape::Mesh(std::sync::Arc::new(mesh)));
    }
}

/// 媒体组件绘制入口。返回本次点击应下发给解码器的媒体命令。
///
/// `painter` 已裁剪到图层矩形；`unclipped` 仅受看板裁剪（旋转动画网格需要）。
/// 指针坐标已由调用方按图层旋转换算到本地空间。
#[allow(clippy::too_many_arguments)]
pub fn draw(
    painter: &Painter,
    unclipped: &Painter,
    layer_id: &str,
    media: &Media,
    runtime: &MediaRuntime,
    view: &mut MediaViewState,
    rect: Rect,
    clip_rect: Rect,
    clip_radius: f32,
    scale: f32,
    alpha: f32,
    preview: bool,
    hovered: bool,
    textures: &dyn TextureSource,
    pointer: MediaPointer,
    now_ms: f64,
) -> Option<MediaCommand> {
    let drag_cmd = if preview && pointer.primary_down {
        pointer
            .position
            .and_then(|pt| handle_media_drag(media, rect, scale, pt, view))
    } else {
        if view.active_drag.take().is_some() {
            view.suppress_next_click = true;
        }
        None
    };

    let command = if drag_cmd.is_some() {
        drag_cmd
    } else if preview && pointer.clicked {
        if view.suppress_next_click {
            view.suppress_next_click = false;
            None
        } else {
            pointer
                .position
                .and_then(|pt| handle_media_click(media, rect, scale, pt))
        }
    } else {
        if !pointer.primary_down && !pointer.clicked {
            view.suppress_next_click = false;
        }
        None
    };

    // 背景设置：仅在 show_background 开启时绘制背景图/视频（${id}::bg 槽位）与背景模糊
    if media.show_background {
        if !media.background_url.is_empty()
            && let Some(bg_tex) = textures.texture(&format!("{layer_id}::bg"))
        {
            let bg_tint = Color32::from_rgba_unmultiplied(255, 255, 255, (255.0 * alpha) as u8);
            if media.background_fit == 0 && media.use_nine_patch {
                draw_media_nine_patch_clipped(
                    painter,
                    bg_tex,
                    rect,
                    clip_rect,
                    clip_radius,
                    media.nine_patch,
                    scale,
                    bg_tint,
                );
            } else {
                let (bg_fit, bg_zoom) = match media.background_fit {
                    1 => (Fit::Tile, scale.max(0.1)),
                    2 => (Fit::OriginalSize, scale.max(0.1)),
                    _ => (Fit::Stretch, 1.0),
                };
                draw_media_texture_clipped(
                    painter,
                    bg_tex,
                    rect,
                    clip_rect,
                    clip_radius,
                    bg_fit,
                    bg_zoom,
                    Vec2::ZERO,
                    bg_tint,
                );
            }
        }
        if media.background_blur > 0.0 {
            draw_background_blur_overlay(
                painter,
                clip_rect,
                clip_radius,
                media.background_blur,
                alpha,
            );
        }
    }

    match media.kind {
        MediaKind::Image => draw_image(
            painter,
            unclipped,
            layer_id,
            media,
            runtime,
            view,
            rect,
            clip_rect,
            clip_radius,
            alpha,
            preview,
            now_ms,
            textures,
        ),
        MediaKind::Carousel => draw_carousel(
            painter,
            layer_id,
            media,
            runtime,
            rect,
            clip_rect,
            clip_radius,
            scale,
            alpha,
            preview,
            hovered,
            textures,
        ),
        MediaKind::Video | MediaKind::CarouselVideo | MediaKind::Monitor => draw_stream(
            painter,
            layer_id,
            media,
            runtime,
            view,
            rect,
            clip_rect,
            clip_radius,
            scale,
            alpha,
            now_ms,
            textures,
        ),
        MediaKind::Audio => draw_audio(painter, media, runtime, rect, scale, alpha, preview),
        MediaKind::Pdf => draw_pdf(
            painter,
            layer_id,
            media,
            runtime,
            rect,
            clip_rect,
            clip_radius,
            scale,
            alpha,
            textures,
        ),
        _ => {}
    }
    command
}

/// 媒体按钮层（轮播指示胶囊/箭头）绘制；在图层 chrome 之后调用以保证置顶。
#[allow(clippy::too_many_arguments)]
pub fn draw_buttons(
    painter: &Painter,
    layer_id: &str,
    media: &Media,
    runtime: &MediaRuntime,
    rect: Rect,
    scale: f32,
    alpha: f32,
    hovered: bool,
    textures: &dyn TextureSource,
) {
    if media.kind == MediaKind::Pdf {
        draw_pdf_buttons(
            painter, layer_id, media, runtime, rect, scale, alpha, textures,
        );
        return;
    }
    if media.kind != MediaKind::Carousel || !media.indicator_enabled {
        return;
    }
    let st = carousel_state(media, runtime);
    // 1. 页码指示胶囊
    if st.count >= 2 {
        let active_col = Color32::from_rgba_unmultiplied(
            (media.button_color >> 24) as u8,
            (media.button_color >> 16) as u8,
            (media.button_color >> 8) as u8,
            (media.button_color & 0xff) as u8,
        );
        let inactive_col = Color32::from_rgba_unmultiplied(255, 255, 255, 64);
        for (idx, pill) in carousel_indicator_rects(media, rect, st.count, scale)
            .into_iter()
            .enumerate()
        {
            let rad = media
                .button_radius
                .clamp(0.0, pill.width().min(pill.height()) * 0.5);
            painter.rect_filled(
                pill,
                rad,
                if idx == st.curr_idx {
                    active_col
                } else {
                    inactive_col
                },
            );
        }
    }

    // 2. 切换箭头（always / hover）
    if !arrows_visible(media, hovered) {
        return;
    }
    let (prev_rect, next_rect, size, vertical) = carousel_arrow_rects(media, rect, scale);
    let fill = Color32::from_rgba_unmultiplied(10, 21, 34, 170);
    let glyph_col = media_glyph_color(fill);
    let radius = media.button_radius.clamp(0.0, size * 0.5);
    let tint = Color32::WHITE;

    for (rect, slot, dir) in [
        (
            prev_rect,
            "prev",
            if vertical { (0.0, -1.0) } else { (-1.0, 0.0) },
        ),
        (
            next_rect,
            "next",
            if vertical { (0.0, 1.0) } else { (1.0, 0.0) },
        ),
    ] {
        let custom_id = format!("{layer_id}::arrow:{slot}");
        if let Some(tex) = textures.texture(&custom_id) {
            draw_media_texture_clipped(
                painter,
                tex,
                rect,
                rect,
                radius,
                Fit::Contain,
                1.0,
                Vec2::ZERO,
                tint,
            );
        } else {
            painter.rect_filled(rect, radius, fill);
            draw_chevron_glyph(painter, rect, dir, glyph_col);
        }
    }
    let _ = alpha;
}

#[allow(clippy::too_many_arguments)]
fn draw_image(
    painter: &Painter,
    unclipped: &Painter,
    layer_id: &str,
    media: &Media,
    runtime: &MediaRuntime,
    view: &mut MediaViewState,
    rect: Rect,
    clip_rect: Rect,
    clip_radius: f32,
    alpha: f32,
    preview: bool,
    now_ms: f64,
    textures: &dyn TextureSource,
) {
    let selected = media.show_selected && runtime.selected;
    let fit = resolve_fit(media, selected);
    // 无源（如「是否加载」已关）：忽略残留纹理，绘制占位
    let texture = if has_media_source(media) {
        if selected {
            textures
                .texture(&format!("{layer_id}::selected"))
                .or_else(|| textures.texture(layer_id))
        } else {
            textures.texture(layer_id)
        }
    } else {
        None
    };

    let Some(texture) = texture else {
        if media.src_urls.is_empty() && media.selected_url.is_empty() {
            draw_empty_placeholder(painter, rect, "未添加图片", "请在右侧窗口设置图片", alpha);
        } else {
            loading_text(painter, rect, alpha);
        }
        return;
    };

    let (angle, alpha_mul, offset_x_frac, scale_x) = if preview {
        image_animation_transform(media, view, now_ms)
    } else {
        (0.0, 1.0, 0.0, 1.0)
    };
    let a = (alpha_mul.clamp(0.0, 1.0) * 255.0).round() as u8;
    if a == 0 {
        return;
    }
    let tint = Color32::from_rgba_unmultiplied(255, 255, 255, a);
    let zoom = if media.allow_zoom { runtime.zoom } else { 1.0 };
    let pan = if media.allow_zoom {
        vec2(runtime.pan_x, runtime.pan_y)
    } else {
        Vec2::ZERO
    };
    let animated_rect = if offset_x_frac.abs() > 1e-4 || (scale_x - 1.0).abs() > 1e-4 {
        let cx = rect.center().x + rect.width() * offset_x_frac;
        Rect::from_center_size(
            pos2(cx, rect.center().y),
            vec2(rect.width() * scale_x, rect.height()),
        )
    } else {
        rect
    };
    let mut mesh = build_media_texture_mesh(
        texture,
        animated_rect,
        clip_rect,
        clip_radius * scale_x,
        fit,
        zoom,
        pan,
        tint,
    );
    if mesh.is_empty() {
        return;
    }
    if angle.abs() > 1e-4 {
        mesh.rotate(
            bevy_egui::egui::emath::Rot2::from_angle(angle),
            rect.center(),
        );
        // 旋转顶点直接走未裁剪画笔，避免组件框切掉长方形图片旋转四角
        unclipped.add(Shape::Mesh(std::sync::Arc::new(mesh)));
    } else {
        painter.add(Shape::Mesh(std::sync::Arc::new(mesh)));
    }
    if crate::world_relief::is_world_relief_media(media) {
        let src = media.src_urls.first().map_or("", String::as_str);
        let t = crate::world_relief::advance_world_relief_phase(media, runtime, view, now_ms);
        crate::world_relief::paint_world_relief_overlay(
            painter,
            rect,
            clip_rect,
            alpha * alpha_mul.clamp(0.0, 1.0),
            crate::world_relief::is_world_relief_light_source(src),
            media.transparent_black,
            &media.post_process,
            t,
            textures,
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_carousel(
    painter: &Painter,
    layer_id: &str,
    media: &Media,
    runtime: &MediaRuntime,
    rect: Rect,
    clip_rect: Rect,
    clip_radius: f32,
    scale: f32,
    alpha: f32,
    _preview: bool,
    hovered: bool,
    textures: &dyn TextureSource,
) {
    let fit = resolve_fit(media, false);
    let st = carousel_state(media, runtime);
    if st.count == 0 {
        draw_media_placeholder(painter, media, rect, alpha);
        return;
    }
    let any_tex = (0..st.count).any(|i| slide_texture(textures, layer_id, i).is_some());
    if !any_tex {
        loading_text(painter, rect, alpha);
        return;
    }

    if media.card_style {
        let poses = carousel_card_poses(media, rect, st);
        for pose in poses {
            let Some(tex) = slide_texture(textures, layer_id, pose.slide_idx) else {
                continue;
            };
            let a = (pose.alpha.clamp(0.0, 1.0) * 255.0).round() as u8;
            if a == 0 {
                continue;
            }
            let card_radius = clip_radius
                .max(6.0)
                .min(pose.rect.width().min(pose.rect.height()) * 0.25);
            if pose.depth_abs < 0.35 {
                // 主卡微阴影增强卡片悬浮层次感
                let shadow = bevy_egui::egui::epaint::Shadow {
                    offset: [0, 4],
                    blur: 12,
                    spread: 0,
                    color: Color32::from_black_alpha((110.0 * pose.alpha) as u8),
                };
                painter.add(shadow.as_shape(pose.rect, card_radius));
            }
            let card_clip = pose.rect.intersect(clip_rect);
            if card_clip.is_positive() {
                draw_media_texture_clipped(
                    painter,
                    tex,
                    pose.rect,
                    card_clip,
                    card_radius,
                    fit,
                    1.0,
                    Vec2::ZERO,
                    Color32::from_rgba_unmultiplied(255, 255, 255, a),
                );
            }
        }
        return;
    }

    // 普通模式：静态 / slide（水平或竖直平移）/ flip（中心轴余弦压宽/压高）
    let vertical = media.vertical;
    if st.progress >= 0.999 || st.from_idx == st.curr_idx || st.count <= 1 {
        if let Some(tex) = slide_texture(textures, layer_id, st.curr_idx) {
            draw_media_texture_clipped(
                painter,
                tex,
                rect,
                clip_rect,
                clip_radius,
                fit,
                1.0,
                Vec2::ZERO,
                Color32::WHITE,
            );
        }
        return;
    }

    let prog = st.progress;
    let n = st.count;
    let forward = (st.from_idx + 1) % n == st.curr_idx
        || (st.curr_idx > st.from_idx && !(st.from_idx == 0 && st.curr_idx == n - 1));
    let dir_sign = if forward { 1.0_f32 } else { -1.0_f32 };

    if media.anim_kind == AnimKind::Flip {
        let active_idx = if prog < 0.5 { st.from_idx } else { st.curr_idx };
        if let Some(tex) = slide_texture(textures, layer_id, active_idx) {
            let factor = (prog * std::f32::consts::PI).cos().abs().max(0.02);
            let target = if !vertical {
                Rect::from_center_size(rect.center(), vec2(rect.width() * factor, rect.height()))
            } else {
                Rect::from_center_size(rect.center(), vec2(rect.width(), rect.height() * factor))
            };
            let flip_clip = target.intersect(clip_rect);
            draw_media_texture_clipped(
                painter,
                tex,
                target,
                flip_clip,
                clip_radius * factor,
                fit,
                1.0,
                Vec2::ZERO,
                Color32::WHITE,
            );
        }
    } else {
        // slide 平移过渡
        let (from_rect, to_rect) = if !vertical {
            (
                rect.translate(vec2(-dir_sign * prog * rect.width(), 0.0)),
                rect.translate(vec2(dir_sign * (1.0 - prog) * rect.width(), 0.0)),
            )
        } else {
            (
                rect.translate(vec2(0.0, -dir_sign * prog * rect.height())),
                rect.translate(vec2(0.0, dir_sign * (1.0 - prog) * rect.height())),
            )
        };
        if let Some(from_tex) = slide_texture(textures, layer_id, st.from_idx) {
            draw_media_texture_clipped(
                painter,
                from_tex,
                from_rect,
                clip_rect,
                clip_radius,
                fit,
                1.0,
                Vec2::ZERO,
                Color32::WHITE,
            );
        }
        if let Some(to_tex) = slide_texture(textures, layer_id, st.curr_idx) {
            draw_media_texture_clipped(
                painter,
                to_tex,
                to_rect,
                clip_rect,
                clip_radius,
                fit,
                1.0,
                Vec2::ZERO,
                Color32::WHITE,
            );
        }
    }
    let _ = hovered;
    let _ = scale;
}

/// 轮播过渡类型（由快照 `anim_kind` 承载：Slide=平移，Blink 复用为翻转）。
/// 见 schema 注释；一期只有 平移/翻转 两种，映射在 JS wire 层完成。
#[allow(clippy::too_many_arguments)]
fn draw_stream(
    painter: &Painter,
    layer_id: &str,
    media: &Media,
    runtime: &MediaRuntime,
    view: &mut MediaViewState,
    rect: Rect,
    clip_rect: Rect,
    clip_radius: f32,
    scale: f32,
    alpha: f32,
    now_ms: f64,
    textures: &dyn TextureSource,
) {
    let fit = resolve_fit(media, false);
    // 无源（如「是否加载」已关）：忽略残留纹理，绘制占位
    let texture = if has_media_source(media) {
        textures.texture(layer_id)
    } else {
        None
    };
    let has_source = !media.src_urls.is_empty();
    let bar_layout = video_bar_layout(media, rect, scale);

    if let Some(texture) = texture {
        draw_media_texture_clipped(
            painter,
            texture,
            rect,
            clip_rect,
            clip_radius,
            fit,
            1.0,
            Vec2::ZERO,
            Color32::WHITE,
        );
        if crate::world_relief::is_world_relief_media(media) {
            let src = media.src_urls.first().map_or("", String::as_str);
            let t = crate::world_relief::advance_world_relief_phase(media, runtime, view, now_ms);
            let tex_w = texture.1[0].max(1.0);
            let tex_h = texture.1[1].max(1.0);
            let overlay_rect = match fit {
                Fit::Contain => {
                    let s = (rect.width() / tex_w).min(rect.height() / tex_h);
                    Rect::from_center_size(rect.center(), vec2(tex_w * s, tex_h * s))
                }
                Fit::Cover => {
                    let s = (rect.width() / tex_w).max(rect.height() / tex_h);
                    Rect::from_center_size(rect.center(), vec2(tex_w * s, tex_h * s))
                }
                _ => rect,
            };
            crate::world_relief::paint_world_relief_overlay(
                painter,
                overlay_rect,
                clip_rect,
                alpha,
                crate::world_relief::is_world_relief_light_source(src),
                media.transparent_black,
                &media.post_process,
                t,
                textures,
            );
        }
    } else {
        if !media.transparent_black {
            painter.rect_filled(
                clip_rect,
                clip_radius,
                Color32::from_rgba_unmultiplied(28, 30, 34, (255.0 * alpha) as u8),
            );
        }
        let placeholder_rect = bar_layout.map_or(rect, |l| {
            Rect::from_min_max(
                rect.min,
                pos2(rect.max.x, l.bar_rect.min.y.max(rect.min.y + 1.0)),
            )
        });
        if media.kind == MediaKind::Monitor
            && matches!(
                media.protocol,
                MonitorProtocol::Rtsp | MonitorProtocol::Rtmp
            )
        {
            loading_text_with(
                painter,
                placeholder_rect,
                "RTSP/RTMP 浏览器无法实播，请使用 HLS/FLV",
                alpha,
            );
        } else if has_source {
            loading_text(painter, placeholder_rect, alpha);
        } else if media.kind == MediaKind::Monitor {
            draw_empty_placeholder(
                painter,
                placeholder_rect,
                "未配置监控地址",
                "支持 HLS / FLV / RTSP / RTMP",
                alpha,
            );
        } else {
            draw_empty_placeholder(
                painter,
                placeholder_rect,
                "请设置媒体地址",
                "支持本地文件与网络链接",
                alpha,
            );
        }
    }

    if let Some(layout) = bar_layout {
        let mut bar_mesh = Mesh::default();
        push_rounded_textured_rect(
            &mut bar_mesh,
            layout.bar_rect,
            Rect::from_min_max(WHITE_UV, WHITE_UV),
            clip_rect,
            clip_radius,
            Color32::from_rgba_unmultiplied(10, 21, 34, 221),
        );
        if !bar_mesh.is_empty() {
            painter.add(Shape::Mesh(std::sync::Arc::new(bar_mesh)));
        }

        draw_play_pause_glyph(painter, layout.play_rect, runtime.playing, TEXT);
        draw_speaker_glyph(painter, layout.mute_rect, runtime.muted, TEXT);

        if media.kind == MediaKind::Monitor {
            let dot_pos = pos2(layout.time_rect.min.x + 10.0, layout.time_rect.center().y);
            painter.circle_filled(dot_pos, 4.0, Color32::from_rgb(0xef, 0x44, 0x44));
            painter.text(
                pos2(dot_pos.x + 9.0, dot_pos.y),
                Align2::LEFT_CENTER,
                "LIVE",
                FontId::proportional(11.5),
                Color32::from_rgb(241, 245, 249),
            );
            return;
        }
        let cur_sec = runtime.current_sec.max(0.0);
        let dur_sec = runtime.duration_sec.max(0.0);
        if let Some(track) = layout.seek_track {
            let ratio = if dur_sec > 0.0 {
                (cur_sec / dur_sec).clamp(0.0, 1.0)
            } else {
                0.0
            };
            draw_slider_rail(painter, track, ratio, ACCENT);
        }
        if layout.time_rect.width() >= 30.0 {
            let time_label = if layout.time_rect.width() < 64.0 {
                format_mm_ss(cur_sec)
            } else {
                let mut label = format!("{} / {}", format_mm_ss(cur_sec), format_mm_ss(dur_sec));
                if media.kind == MediaKind::CarouselVideo {
                    let count = carousel_count(media);
                    if count > 0 {
                        label.push_str(&format!(" [{}/{}]", (runtime.index + 1).min(count), count));
                    }
                }
                label
            };
            let time_chars = time_label.chars().count().max(1) as f32;
            let font_size = 11.0_f32
                .min(layout.time_rect.width() / (time_chars * 0.62))
                .clamp(8.0, 11.0);
            let time_painter =
                painter.with_clip_rect(painter.clip_rect().intersect(layout.time_rect));
            time_painter.text(
                layout.time_rect.center(),
                Align2::CENTER_CENTER,
                time_label,
                FontId::proportional(font_size),
                TEXT,
            );
        }
    }
}

/// 支持 `radius > 0` 的闭合圆角虚线/点状内描边（data-wind 同源，弧长参数化步进）。
pub fn draw_rounded_dashed_rect(
    painter: &Painter,
    rect: Rect,
    radius: f32,
    stroke: Stroke,
    dotted: bool,
) {
    if stroke.width <= 0.0 || stroke.color.a() == 0 {
        return;
    }
    let inner = rect.shrink(stroke.width * 0.5);
    if !inner.is_positive() {
        return;
    }
    let r = (radius - stroke.width * 0.5)
        .max(0.0)
        .min(inner.width() * 0.5)
        .min(inner.height() * 0.5);
    let mut points = rounded_rect_polygon(inner, r);
    if points.len() < 3 {
        return;
    }
    points.push(points[0]);

    let mut cum_len = Vec::with_capacity(points.len());
    cum_len.push(0.0_f32);
    let mut total = 0.0_f32;
    for pair in points.windows(2) {
        total += pair[0].distance(pair[1]);
        cum_len.push(total);
    }
    if total <= 0.5 {
        return;
    }

    let dash_len = if dotted {
        stroke.width.max(1.2)
    } else {
        7.0_f32.max(stroke.width * 2.2)
    };
    let gap_len = if dotted {
        (stroke.width * 1.8).max(4.0)
    } else {
        4.0_f32.max(stroke.width * 1.2)
    };
    let period = (dash_len + gap_len).max(1.0);
    let count = (total / period).round().max(1.0);
    let adjusted_period = total / count;
    let scale = adjusted_period / period;
    let d_len = dash_len * scale;

    let sample_at = |dist: f32| -> Pos2 {
        let d = dist.clamp(0.0, total);
        let idx = cum_len
            .partition_point(|&l| l < d)
            .saturating_sub(1)
            .min(points.len() - 2);
        let seg = (cum_len[idx + 1] - cum_len[idx]).max(1e-5);
        points[idx].lerp(points[idx + 1], ((d - cum_len[idx]) / seg).clamp(0.0, 1.0))
    };

    let mut cursor = 0.0_f32;
    let mut guard = 0_usize;
    while cursor < total - 1e-3 && guard < 2048 {
        guard += 1;
        let end = (cursor + d_len).min(total);
        if dotted && stroke.width >= 1.5 {
            let mid = sample_at((cursor + end) * 0.5);
            painter.circle_filled(mid, stroke.width * 0.5, stroke.color);
        } else {
            let mut slice = Vec::with_capacity(6);
            slice.push(sample_at(cursor));
            for i in 1..points.len() - 1 {
                if cum_len[i] > cursor + 1e-3 && cum_len[i] < end - 1e-3 {
                    slice.push(points[i]);
                }
            }
            let tail = sample_at(end);
            if slice
                .last()
                .is_none_or(|p: &Pos2| p.distance_sq(tail) > 1e-4)
            {
                slice.push(tail);
            }
            if slice.len() >= 2 {
                painter.add(Shape::line(slice, stroke));
            }
        }
        cursor += adjusted_period;
    }
}

/// 按媒体边框样式绘制描边（solid 走快速 rect_stroke；dashed/dotted 逐段）。
pub fn draw_media_border(
    painter: &Painter,
    rect: Rect,
    radius: f32,
    width: f32,
    color: Color32,
    style: BorderStyle,
) {
    match style {
        BorderStyle::Solid => {
            painter.rect_stroke(rect, radius, Stroke::new(width, color), StrokeKind::Inside);
        }
        BorderStyle::Dashed => {
            draw_rounded_dashed_rect(painter, rect, radius, Stroke::new(width, color), false)
        }
        BorderStyle::Dotted => {
            draw_rounded_dashed_rect(painter, rect, radius, Stroke::new(width, color), true)
        }
        BorderStyle::None => {}
    }
}

/// 自适应高反差文字色：深色/半透明底上返回亮白，浅色底上返回深灰黑。
fn contrast_text_color(bg: Color32) -> Color32 {
    let [r, g, b, a] = bg.to_srgba_unmultiplied();
    let lum = (u32::from(r) * 299 + u32::from(g) * 587 + u32::from(b) * 114) / 1000;
    if a < 128 || lum < 155 {
        Color32::from_rgb(248, 250, 252)
    } else {
        Color32::from_rgb(20, 28, 38)
    }
}

fn loading_text_with(p: &Painter, r: Rect, message: &str, alpha: f32) {
    let clipped = p.with_clip_rect(p.clip_rect().intersect(r));
    let display = if r.width() < 200.0
        && let Some((a, b)) = message.split_once('，')
    {
        format!("{a}\n{b}")
    } else {
        message.to_owned()
    };
    let max_line_chars = display
        .lines()
        .map(|line| line.chars().count())
        .max()
        .unwrap_or(1)
        .max(1) as f32;
    let font_size = 14.0_f32
        .min(r.height() * 0.22)
        .min((r.width() - 8.0).max(16.0) / (max_line_chars * 1.05))
        .clamp(8.0, 14.0);
    clipped.text(
        r.center(),
        Align2::CENTER_CENTER,
        display,
        FontId::proportional(font_size),
        Color32::from_rgba_unmultiplied(MUTED.r(), MUTED.g(), MUTED.b(), (255.0 * alpha) as u8),
    );
}

/// 绘制媒体「背景模糊」毛玻璃遮罩层（与组件背景模糊和看板背景模糊一致，并严格服从圆角裁剪）。
fn draw_background_blur_overlay(
    painter: &Painter,
    clip_rect: Rect,
    clip_radius: f32,
    blur_px: f32,
    alpha: f32,
) {
    if !clip_rect.is_positive() || blur_px <= 0.0 || alpha <= 0.005 {
        return;
    }
    let veil_alpha = ((blur_px / 40.0).clamp(0.05, 0.65) * 255.0 * alpha).round() as u8;
    let sheen_alpha = ((6.0 + 18.0 * (blur_px / 40.0).clamp(0.0, 1.0)) * alpha).round() as u8;
    let mut blur_mesh = Mesh::default();
    let white_uv = Rect::from_min_max(WHITE_UV, WHITE_UV);
    push_rounded_textured_rect(
        &mut blur_mesh,
        clip_rect,
        white_uv,
        clip_rect,
        clip_radius,
        Color32::from_rgba_unmultiplied(12, 16, 22, veil_alpha),
    );
    if sheen_alpha > 0 {
        push_rounded_textured_rect(
            &mut blur_mesh,
            clip_rect,
            white_uv,
            clip_rect,
            clip_radius,
            Color32::from_rgba_unmultiplied(248, 250, 252, sheen_alpha),
        );
    }
    if !blur_mesh.is_empty() {
        painter.add(Shape::Mesh(std::sync::Arc::new(blur_mesh)));
    }
}

fn is_monospace_pdf_family(family: &str) -> bool {
    let lower = family.to_ascii_lowercase();
    lower.contains("mono")
        || lower.contains("consolas")
        || lower.contains("courier")
        || lower.contains("menlo")
        || family.contains("等宽")
}

fn is_cjk_pdf_family(family: &str) -> bool {
    let lower = family.to_ascii_lowercase();
    lower.contains("cjk")
        || lower.contains("yahei")
        || lower.contains("pingfang")
        || lower.contains("simsun")
        || lower.contains("simhei")
        || lower.contains("songti")
        || lower.contains("kaiti")
        || lower.contains("heiti")
        || family
            .chars()
            .any(|ch| ('\u{4e00}'..='\u{9fff}').contains(&ch))
}

/// 山海鲸 PDF 按钮字体：优先匹配已注册自定义字体族，识别等宽/中文字体族，
/// 并与前端 Canvas 渲染的 `${id}::pdf:prev|next|page` 纹理槽位协同。
fn pdf_font_id(painter: &Painter, font: &PdfButtonFontSpec, scale: f32) -> FontId {
    let size = (font.size * scale.max(0.1)).clamp(8.0, 72.0);
    let trimmed = font.family.trim();
    if trimmed.is_empty() || trimmed == "系统默认字体" {
        return FontId::proportional(size);
    }
    let named = FontFamily::Name(trimmed.into());
    if painter.fonts(|fonts| fonts.families().contains(&named)) {
        return FontId::new(size, named);
    }
    if is_monospace_pdf_family(trimmed) {
        return FontId::monospace(size);
    }
    if is_cjk_pdf_family(trimmed) {
        let cjk = FontFamily::Name("workspace-cjk".into());
        if painter.fonts(|fonts| fonts.families().contains(&cjk)) {
            return FontId::new(size, cjk);
        }
    }
    FontId::proportional(size)
}

fn pdf_font_color(font: &PdfButtonFontSpec, alpha: f32) -> Color32 {
    let r = (font.color >> 24) as u8;
    let g = (font.color >> 16) as u8;
    let b = (font.color >> 8) as u8;
    let a = (font.color & 0xff) as u8;
    Color32::from_rgba_unmultiplied(
        r,
        g,
        b,
        ((u32::from(a) as f32 * alpha).round() as u8).min(a),
    )
}

#[allow(clippy::too_many_arguments)]
fn paint_pdf_text(
    painter: &Painter,
    rect: Rect,
    text: &str,
    font: &PdfButtonFontSpec,
    scale: f32,
    alpha: f32,
) {
    let color = pdf_font_color(font, alpha);
    let font_id = pdf_font_id(painter, font, scale);
    let mut job = bevy_egui::egui::text::LayoutJob::default();
    job.append(
        text,
        0.0,
        bevy_egui::egui::TextFormat {
            font_id,
            color,
            italics: font.italic,
            ..Default::default()
        },
    );
    let galley = painter.layout_job(job);
    let center = rect.center();
    let size = galley.size();
    let top_left = pos2(center.x - size.x * 0.5, center.y - size.y * 0.5);
    painter.galley(top_left, galley.clone(), color);
    if font.bold {
        painter.galley(
            pos2(top_left.x + 0.8 * scale.max(0.5), top_left.y),
            galley,
            color,
        );
    }
    if font.underline {
        let y = top_left.y + size.y - 1.5;
        painter.line_segment(
            [pos2(top_left.x, y), pos2(top_left.x + size.x, y)],
            Stroke::new(1.0, color),
        );
    }
    if font.strike {
        let y = center.y;
        painter.line_segment(
            [pos2(top_left.x, y), pos2(top_left.x + size.x, y)],
            Stroke::new(1.0, color),
        );
    }
}

/// PDF 翻页按钮 + 底部页码指示栏（置于页面纹理之上）。
/// 优先消费前端按真实 CSS 字体族栅格化的 `${id}::pdf:prev|next|page` 纹理槽位，缺失时回落 egui 文本绘制。
#[allow(clippy::too_many_arguments)]
fn draw_pdf_buttons(
    painter: &Painter,
    layer_id: &str,
    media: &Media,
    runtime: &MediaRuntime,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &dyn TextureSource,
) {
    let default_font = PdfButtonFontSpec::default();
    let font = media.button_font.as_ref().unwrap_or(&default_font);
    let (prev, next) = pdf_button_rects(media.pdf_button_size * scale, rect);
    let sprite_tint = Color32::from_rgba_unmultiplied(255, 255, 255, (255.0 * alpha).round() as u8);
    for (r, glyph, slot) in [(prev, "<", "prev"), (next, ">", "next")] {
        painter.rect_filled(r, 4.0, Color32::from_rgba_unmultiplied(10, 21, 34, 170));
        if let Some(tex) = textures.texture(&format!("{layer_id}::pdf:{slot}")) {
            let inner = r.shrink(2.0_f32.min(r.width() * 0.12));
            draw_media_texture_clipped(
                painter,
                tex,
                inner,
                r,
                4.0,
                Fit::Contain,
                1.0,
                Vec2::ZERO,
                sprite_tint,
            );
        } else {
            paint_pdf_text(painter, r, glyph, font, scale, alpha);
        }
    }
    if runtime.pages > 1 {
        let page = runtime.page.max(1).min(runtime.pages);
        let font_size = (font.size * scale).clamp(8.0, 72.0);
        let ind_h = (font_size * 1.45).clamp(20.0, 64.0);
        let indicator = Rect::from_center_size(
            pos2(
                rect.center().x,
                (rect.max.y - ind_h * 0.5 - 4.0).max(rect.min.y),
            ),
            vec2((font_size * 6.5).clamp(90.0, rect.width() * 0.7), ind_h),
        );
        painter.rect_filled(
            indicator,
            ind_h * 0.35,
            Color32::from_rgba_unmultiplied(10, 21, 34, 136),
        );
        if let Some(tex) = textures.texture(&format!("{layer_id}::pdf:page")) {
            let inner = indicator.shrink(2.0_f32.min(indicator.height() * 0.12));
            draw_media_texture_clipped(
                painter,
                tex,
                inner,
                indicator,
                ind_h * 0.35,
                Fit::Contain,
                1.0,
                Vec2::ZERO,
                sprite_tint,
            );
        } else {
            paint_pdf_text(
                painter,
                indicator,
                &format!("{page} / {}", runtime.pages),
                font,
                scale,
                alpha,
            );
        }
    }
}

/// 基础 PDF：页面纹理（contain）+ 加载底色/反差提示；按钮由 draw_buttons 绘制。
#[allow(clippy::too_many_arguments)]
fn draw_pdf(
    painter: &Painter,
    layer_id: &str,
    media: &Media,
    _runtime: &MediaRuntime,
    rect: Rect,
    clip_rect: Rect,
    clip_radius: f32,
    _scale: f32,
    alpha: f32,
    textures: &dyn TextureSource,
) {
    let texture = if has_media_source(media) {
        textures.texture(layer_id)
    } else {
        None
    };
    if let Some(texture) = texture {
        draw_media_texture_clipped(
            painter,
            texture,
            rect,
            clip_rect,
            clip_radius,
            Fit::Contain,
            1.0,
            Vec2::ZERO,
            Color32::WHITE,
        );
        return;
    }
    let has_source = !media.src_urls.is_empty();
    if has_source {
        let r = (media.loading_color >> 24) as u8;
        let g = (media.loading_color >> 16) as u8;
        let b = (media.loading_color >> 8) as u8;
        let a = (media.loading_color & 0xff) as u8;
        let loading_bg = Color32::from_rgba_unmultiplied(
            r,
            g,
            b,
            ((u32::from(a) as f32 * alpha).round() as u8).min(a),
        );
        painter.rect_filled(clip_rect, clip_radius, loading_bg);
        // 错误/加载提示必须在底色上用自适应高反差前景色绘出
        let fg = contrast_text_color(loading_bg);
        painter.text(
            rect.shrink(16.0).center(),
            Align2::CENTER_CENTER,
            "正在加载文档…",
            FontId::proportional(14.0),
            fg,
        );
    } else {
        draw_empty_placeholder(
            painter,
            rect,
            "未设置数据",
            "请在右侧窗口设置数据字段",
            alpha,
        );
    }
}

fn draw_audio(
    painter: &Painter,
    media: &Media,
    runtime: &MediaRuntime,
    rect: Rect,
    scale: f32,
    alpha: f32,
    preview: bool,
) {
    if media.hide_controls && !preview {
        // 编辑态：轻量半透虚线胶囊角标以便辨识与点选拖拽
        painter.text(
            rect.center(),
            Align2::CENTER_CENTER,
            "♪ 音频 (隐藏控制条)",
            FontId::proportional(12.0),
            Color32::from_rgba_unmultiplied(144, 172, 193, (170.0 * alpha) as u8),
        );
        return;
    }
    if media.hide_controls && preview {
        return;
    }

    let Some(layout) = audio_bar_layout(media, rect, scale, preview) else {
        return;
    };
    if !media.transparent_black {
        painter.rect_filled(
            layout.capsule_rect,
            layout.capsule_radius,
            Color32::from_rgba_unmultiplied(28, 33, 41, (238.0 * alpha) as u8),
        );
        painter.rect_stroke(
            layout.capsule_rect,
            layout.capsule_radius,
            Stroke::new(1.0, Color32::from_rgba_unmultiplied(255, 255, 255, 28)),
            StrokeKind::Inside,
        );
    }

    let accent = ACCENT;
    painter.circle_filled(
        layout.play_rect.center(),
        layout.play_rect.width() * 0.5,
        Color32::from_rgba_unmultiplied(0x38, 0xbd, 0xf8, 46),
    );
    draw_play_pause_glyph(painter, layout.play_rect, runtime.playing, Color32::WHITE);

    let time_str = if layout.time_rect.width() >= 64.0 {
        format!(
            "{} / {}",
            format_mm_ss(runtime.current_sec),
            format_mm_ss(runtime.duration_sec)
        )
    } else {
        format_mm_ss(runtime.current_sec)
    };
    painter.text(
        layout.time_rect.center(),
        Align2::CENTER_CENTER,
        time_str,
        FontId::proportional(11.5),
        TEXT,
    );

    if let Some(seek_track) = layout.seek_track {
        let ratio = if runtime.duration_sec > 0.0 {
            (runtime.current_sec / runtime.duration_sec).clamp(0.0, 1.0)
        } else {
            0.0
        };
        draw_slider_rail(painter, seek_track, ratio, accent);
    }

    draw_speaker_glyph(
        painter,
        layout.mute_rect,
        runtime.muted || runtime.volume <= 0.5,
        TEXT,
    );
    if let Some(vol_track) = layout.volume_track {
        let vol_ratio = if runtime.muted {
            0.0
        } else {
            runtime.volume / 100.0
        };
        draw_slider_rail(
            painter,
            vol_track,
            vol_ratio,
            Color32::from_rgb(0x38, 0xbd, 0xf8),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x0: f32, y0: f32, x1: f32, y1: f32) -> Rect {
        Rect::from_min_max(pos2(x0, y0), pos2(x1, y1))
    }

    #[test]
    fn easing_table_matches_shanhai_curves() {
        assert_eq!(media_ease(0.0, 1), 0.0);
        assert_eq!(media_ease(1.0, 1), 1.0);
        // exponentialOut(0.5) = 1 - 2^-5
        assert!((media_ease(0.5, 2) - (1.0 - 2.0_f32.powf(-5.0))).abs() < 1e-5);
        // slowIn = t³
        assert!((media_ease(0.5, 7) - 0.125).abs() < 1e-5);
        // slowOut = 1-(1-t)³
        assert!((media_ease(0.5, 8) - 0.875).abs() < 1e-5);
    }

    #[test]
    fn rounded_polygon_degenerates_to_quad_and_clips() {
        let r = rect(0.0, 0.0, 10.0, 10.0);
        assert_eq!(rounded_rect_polygon(r, 0.0).len(), 4);
        let round = rounded_rect_polygon(r, 3.0);
        assert!(round.len() > 8);
        let clipped = clip_polygon_to_rect(&round, rect(2.0, 0.0, 20.0, 10.0));
        assert!(clipped.iter().all(|p| p.x >= 2.0 - 1e-4));
    }

    #[test]
    fn uv_interpolation_tracks_container_offset() {
        // Cover 场景：容器 100x50，纹理 50x50 → 目标 100x100，上下溢出被裁剪。
        let mesh_rect = rect(0.0, 0.0, 100.0, 100.0);
        let clip = rect(0.0, 25.0, 100.0, 75.0);
        let mut mesh = Mesh::default();
        push_rounded_textured_rect(
            &mut mesh,
            mesh_rect,
            Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0)),
            clip,
            0.0,
            Color32::WHITE,
        );
        let v_min = mesh
            .vertices
            .iter()
            .min_by(|a, b| a.pos.y.total_cmp(&b.pos.y))
            .unwrap();
        let v_max = mesh
            .vertices
            .iter()
            .max_by(|a, b| a.pos.y.total_cmp(&b.pos.y))
            .unwrap();
        assert!((v_min.pos.y - 25.0).abs() < 1e-3);
        assert!((v_min.uv.y - 0.25).abs() < 1e-3, "top clip maps to uv 0.25");
        assert!((v_max.uv.y - 0.75).abs() < 1e-3);
    }

    #[test]
    fn media_commands_serialize_to_decoder_json() {
        assert_eq!(MediaCommand::Toggle.to_value(), "{\"cmd\":\"toggle\"}");
        assert_eq!(
            MediaCommand::Seek(0.5).to_value(),
            "{\"cmd\":\"seek\",\"ratio\":0.500}"
        );
        assert_eq!(
            MediaCommand::Volume(40.0).to_value(),
            "{\"cmd\":\"volume\",\"volume\":40}"
        );
        assert_eq!(
            MediaCommand::Step(-1).to_value(),
            "{\"cmd\":\"step\",\"delta\":-1}"
        );
        assert_eq!(
            MediaCommand::Goto(2).to_value(),
            "{\"cmd\":\"goto\",\"index\":2}"
        );
        assert_eq!(
            MediaCommand::ImageClick.to_value(),
            "{\"cmd\":\"imageClick\"}"
        );
    }

    #[test]
    fn image_and_video_clicks_outside_rect_are_ignored() {
        let img = Media {
            kind: MediaKind::Image,
            show_selected: true,
            src_urls: vec!["a.png".into()],
            ..Default::default()
        };
        let vid = Media {
            kind: MediaKind::Video,
            hide_controls: false,
            src_urls: vec!["a.mp4".into()],
            ..Default::default()
        };
        let r = rect(100.0, 100.0, 300.0, 200.0);
        let outside = pos2(500.0, 500.0);
        assert_eq!(handle_media_click(&img, r, 1.0, outside), None);
        assert_eq!(
            handle_media_click(&img, r, 1.0, r.center()),
            Some(MediaCommand::Toggle)
        );
        assert_eq!(handle_media_click(&vid, r, 1.0, outside), None);
        assert_eq!(
            handle_media_click(&vid, r, 1.0, r.center()),
            Some(MediaCommand::Toggle)
        );
    }

    #[test]
    fn video_bar_layout_yields_track_and_time() {
        let mut media = Media {
            kind: MediaKind::Video,
            hide_controls: false,
            ..Default::default()
        };
        let r = rect(0.0, 0.0, 480.0, 270.0);
        let layout = video_bar_layout(&media, r, 1.0).expect("bar");
        assert!(layout.play_rect.width() > 0.0);
        assert!(layout.seek_track.is_some());
        media.hide_controls = true;
        assert!(video_bar_layout(&media, r, 1.0).is_none());
    }

    #[test]
    fn video_bar_layout_narrow_zoom_keeps_controls_disjoint() {
        let media = Media {
            kind: MediaKind::Video,
            hide_controls: false,
            ..Default::default()
        };
        let r = rect(0.0, 0.0, 88.0, 88.0);
        let layout = video_bar_layout(&media, r, 0.44).expect("bar");
        assert!(layout.play_rect.max.x <= layout.time_rect.min.x);
        assert!(layout.time_rect.max.x <= layout.mute_rect.min.x);
    }

    #[test]
    fn audio_capsule_volume_track_appears_when_wide() {
        let media = Media {
            kind: MediaKind::Audio,
            ..Default::default()
        };
        let wide = rect(0.0, 0.0, 360.0, 72.0);
        let layout = audio_bar_layout(&media, wide, 1.0, true).expect("capsule");
        assert!(layout.volume_track.is_some());
        let narrow = rect(0.0, 0.0, 160.0, 72.0);
        let layout = audio_bar_layout(&media, narrow, 1.0, true).expect("capsule");
        assert!(layout.volume_track.is_none());
    }

    #[test]
    fn carousel_click_routes_to_pill_step_and_arrows() {
        let media = Media {
            kind: MediaKind::Carousel,
            arrows: Arrows::Always,
            src_urls: vec!["a".into(), "b".into(), "c".into()],
            ..Default::default()
        };
        let r = rect(0.0, 0.0, 480.0, 270.0);
        let (prev, next, _, _) = carousel_arrow_rects(&media, r, 1.0);
        assert_eq!(
            handle_media_click(&media, r, 1.0, prev.center()),
            Some(MediaCommand::Step(-1))
        );
        assert_eq!(
            handle_media_click(&media, r, 1.0, next.center()),
            Some(MediaCommand::Step(1))
        );
        let pills = carousel_indicator_rects(&media, r, 3, 1.0);
        assert_eq!(pills.len(), 3);
        assert_eq!(
            handle_media_click(&media, r, 1.0, pills[2].center()),
            Some(MediaCommand::Goto(2))
        );
        // Main image body (away from arrows & pills) emits deterministic ImageClick
        assert_eq!(
            handle_media_click(&media, r, 1.0, r.center()),
            Some(MediaCommand::ImageClick)
        );
        // Even with indicator_enabled=false, clicking the main image still emits ImageClick
        let no_ind = Media {
            indicator_enabled: false,
            ..media
        };
        assert_eq!(
            handle_media_click(&no_ind, r, 1.0, r.center()),
            Some(MediaCommand::ImageClick)
        );
        assert_eq!(
            handle_media_click(&no_ind, r, 1.0, pos2(600.0, 600.0)),
            None
        );
    }

    #[test]
    fn card_mode_side_click_steps() {
        let media = Media {
            kind: MediaKind::Carousel,
            card_style: true,
            src_urls: vec!["a".into(), "b".into()],
            ..Default::default()
        };
        let r = rect(0.0, 0.0, 480.0, 270.0);
        let (prev_rect, _) = card_slot_geometry(r, false, -1.0, 1.0);
        // 副卡与主卡存在重叠；只有主卡范围之外的可见区可点击步进
        let (main_rect, _) = card_slot_geometry(r, false, 0.0, 1.0);
        let visible_pt = pos2(
            prev_rect
                .min
                .x
                .max(main_rect.min.x - 24.0)
                .max(prev_rect.min.x + 4.0),
            r.center().y,
        );
        assert!(prev_rect.contains(visible_pt));
        assert!(!main_rect.contains(visible_pt));
        assert_eq!(
            handle_media_click(&media, r, 1.0, visible_pt),
            Some(MediaCommand::Step(-1))
        );
    }

    #[test]
    fn outside_carousel_controls_hit_test_matches_click_routing() {
        let outside = Media {
            kind: MediaKind::Carousel,
            arrows: Arrows::Always,
            button_position: ButtonPosition::Outside,
            indicator_enabled: true,
            src_urls: vec!["a".into(), "b".into(), "c".into()],
            ..Default::default()
        };
        let r = rect(200.0, 100.0, 400.0, 220.0);
        let (prev, next, _, _) = carousel_arrow_rects(&outside, r, 1.0);
        let pills = carousel_indicator_rects(&outside, r, 3, 1.0);
        assert!(!r.contains(prev.center()));
        assert!(!r.contains(next.center()));
        assert!(!r.contains(pills[1].center()));
        assert!(hit_test_outside_controls(&outside, r, 1.0, prev.center()));
        assert!(hit_test_outside_controls(&outside, r, 1.0, next.center()));
        assert!(hit_test_outside_controls(
            &outside,
            r,
            1.0,
            pills[1].center()
        ));
        assert!(!hit_test_outside_controls(&outside, r, 1.0, r.center()));
        assert_eq!(
            handle_media_click(&outside, r, 1.0, prev.center()),
            Some(MediaCommand::Step(-1))
        );
        assert_eq!(
            handle_media_click(&outside, r, 1.0, pills[1].center()),
            Some(MediaCommand::Goto(1))
        );

        // ButtonPosition::Inside, Arrows::Never, and indicator_enabled=false must never match outside.
        let inside = Media {
            button_position: ButtonPosition::Inside,
            ..outside.clone()
        };
        assert!(!hit_test_outside_controls(&inside, r, 1.0, prev.center()));
        let no_arrows = Media {
            arrows: Arrows::Never,
            ..outside.clone()
        };
        assert!(!hit_test_outside_controls(
            &no_arrows,
            r,
            1.0,
            prev.center()
        ));
        assert!(hit_test_outside_controls(
            &no_arrows,
            r,
            1.0,
            pills[1].center()
        ));
        let disabled = Media {
            indicator_enabled: false,
            ..outside
        };
        assert!(!hit_test_outside_controls(&disabled, r, 1.0, prev.center()));
        assert!(!hit_test_outside_controls(
            &disabled,
            r,
            1.0,
            pills[1].center()
        ));
    }
}

#[cfg(test)]
mod paint_smoke_tests {
    use super::*;
    use crate::media_generated::{self as wire, MediaSnapshotArgs};
    use crate::model::decode_media;
    use bevy_egui::egui;
    use flatbuffers::FlatBufferBuilder;
    use rustc_hash::FxHashMap;

    struct NullTextures;
    impl TextureSource for NullTextures {
        fn texture(&self, _key: &str) -> Option<(TextureId, [f32; 2])> {
            None
        }
    }

    fn encode_kind(kind: wire::MediaKind, urls: &[&str]) -> Vec<u8> {
        let mut fbb = FlatBufferBuilder::new();
        let url_refs: Vec<_> = urls.iter().map(|u| fbb.create_string(u)).collect();
        let urls_vec = fbb.create_vector(&url_refs);
        let root = wire::MediaSnapshot::create(
            &mut fbb,
            &MediaSnapshotArgs {
                kind,
                fit: wire::MediaFit::Contain,
                src_urls: Some(urls_vec),
                autoplay: false,
                indicator_enabled: true,
                ..Default::default()
            },
        );
        wire::finish_media_snapshot_buffer(&mut fbb, root);
        fbb.finished_data().to_vec()
    }

    fn paint_kind(kind: wire::MediaKind, urls: &[&str]) {
        let bytes = encode_kind(kind, urls);
        let media = decode_media(&bytes).expect("decode");
        let ctx = egui::Context::default();
        let input = egui::RawInput {
            screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(800.0, 600.0))),
            ..Default::default()
        };
        let rect = Rect::from_min_max(pos2(100.0, 100.0), pos2(580.0, 380.0));
        let mut view = MediaViewState::default();
        let runtime = MediaRuntime::default();
        let mut clicked = false;
        for _ in 0..3 {
            ctx.begin_pass(input.clone());
            let painter = ctx.layer_painter(bevy_egui::egui::LayerId::new(
                bevy_egui::egui::Order::Background,
                bevy_egui::egui::Id::new("test"),
            ));
            let unclipped = ctx.layer_painter(bevy_egui::egui::LayerId::new(
                bevy_egui::egui::Order::Background,
                bevy_egui::egui::Id::new("unclipped"),
            ));
            let command = draw(
                &painter,
                &unclipped,
                "layer-x",
                &media,
                &runtime,
                &mut view,
                rect,
                rect,
                6.0,
                1.0,
                1.0,
                true,
                false,
                &NullTextures,
                MediaPointer {
                    position: Some(pos2(300.0, 240.0)),
                    clicked,
                    primary_down: false,
                },
                1000.0,
            );
            let _ = command;
            clicked = true;
            draw_buttons(
                &painter,
                "layer-x",
                &media,
                &runtime,
                rect,
                1.0,
                1.0,
                false,
                &NullTextures,
            );
            let output = ctx.end_pass();
            let mut textures = output.textures_delta;
            textures.clear();
        }
    }

    #[test]
    fn all_media_kinds_paint_without_panic() {
        paint_kind(wire::MediaKind::Image, &["resources/a.svg"]);
        paint_kind(wire::MediaKind::Video, &["resources/v.mp4"]);
        paint_kind(
            wire::MediaKind::Monitor,
            &["resources/园区主干道监控_01.m3u8"],
        );
        paint_kind(wire::MediaKind::Carousel, &["a", "b", "c"]);
        paint_kind(wire::MediaKind::CarouselVideo, &["a.mp4", "b.mp4"]);
        paint_kind(wire::MediaKind::Audio, &["a.wav"]);
        paint_kind(wire::MediaKind::Pdf, &["a.pdf"]);
    }

    #[test]
    fn pdf_font_color_fades_alpha_proportionally() {
        let spec = PdfButtonFontSpec {
            color: 0x3366_99c8, // alpha = 200
            ..Default::default()
        };
        let faded = pdf_font_color(&spec, 0.25);
        assert_eq!(faded.a(), 50);
        let full = pdf_font_color(&spec, 1.0);
        assert_eq!(full.a(), 200);
        let over = pdf_font_color(&spec, 2.0);
        assert_eq!(over.a(), 200);
    }

    #[test]
    fn defaults_align_with_shanhaibi_v4714() {
        let media = Media::default();
        assert_eq!(media.arrows, Arrows::Never);
        assert_eq!(PdfButtonFontSpec::default().size, 30.0);
        assert!(!media.show_border);
        assert!(!media.show_background);
        assert!(!media.use_nine_patch);
        assert_eq!(media.nine_patch, [10.0, 10.0, 10.0, 10.0]);
        let r = rect_from_wh(480.0, 270.0);
        let carousel = Media {
            kind: MediaKind::Carousel,
            src_urls: vec!["a".into(), "b".into()],
            ..Default::default()
        };
        let (prev, _next, _, _) = carousel_arrow_rects(&carousel, r, 1.0);
        assert_eq!(
            handle_media_click(&carousel, r, 1.0, prev.center()),
            Some(MediaCommand::ImageClick)
        );
    }

    #[test]
    fn background_texture_and_blur_respect_show_background_and_url() {
        let ctx = egui::Context::default();
        let input = egui::RawInput {
            screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(800.0, 600.0))),
            ..Default::default()
        };
        let rect = Rect::from_min_max(pos2(10.0, 10.0), pos2(210.0, 110.0));
        let bg_tex_id = TextureId::Managed(77);
        let mut textures = FxHashMap::default();
        textures.insert("m-bg::bg".to_owned(), (bg_tex_id, [64.0, 64.0]));
        let runtime = MediaRuntime::default();

        let render_shapes = |media: &Media| -> Vec<Shape> {
            let mut view = MediaViewState::default();
            ctx.begin_pass(input.clone());
            let layer_id = bevy_egui::egui::LayerId::new(
                bevy_egui::egui::Order::Background,
                bevy_egui::egui::Id::new("bg-blur-test"),
            );
            let painter = ctx.layer_painter(layer_id);
            let _ = draw(
                &painter,
                &painter,
                "m-bg",
                media,
                &runtime,
                &mut view,
                rect,
                rect,
                8.0,
                1.0,
                1.0,
                false,
                false,
                &textures,
                MediaPointer::default(),
                0.0,
            );
            let mut out = ctx.end_pass();
            out.textures_delta.clear();
            out.shapes.into_iter().map(|s| s.shape).collect()
        };

        // show_background + background_url + background_blur emits both bg texture mesh and blur mesh.
        let with_bg_and_blur = Media {
            kind: MediaKind::Image,
            show_background: true,
            background_url: "https://example.com/bg.png".into(),
            background_fit: 0,
            use_nine_patch: true,
            nine_patch: [8.0, 8.0, 8.0, 8.0],
            background_blur: 16.0,
            ..Default::default()
        };
        let shapes = render_shapes(&with_bg_and_blur);
        assert!(
            shapes
                .iter()
                .any(|s| matches!(s, Shape::Mesh(m) if m.texture_id == bg_tex_id)),
            "expected ${{id}}::bg textured mesh when show_background && !background_url.is_empty()"
        );
        let blur_meshes_with_blur = shapes
            .iter()
            .filter(|s| matches!(s, Shape::Mesh(m) if m.texture_id == TextureId::default()))
            .count();
        assert!(
            blur_meshes_with_blur >= 1,
            "expected frosted blur mesh when background_blur > 0"
        );

        // Clearing background_url hides stale ${id}::bg texture even if still cached in map.
        let cleared_url = Media {
            background_url: String::new(),
            background_blur: 0.0,
            ..with_bg_and_blur.clone()
        };
        let cleared_shapes = render_shapes(&cleared_url);
        assert!(
            !cleared_shapes
                .iter()
                .any(|s| matches!(s, Shape::Mesh(m) if m.texture_id == bg_tex_id)),
            "clearing background_url must not paint stale ${{id}}::bg texture"
        );
        assert_eq!(
            cleared_shapes
                .iter()
                .filter(|s| matches!(s, Shape::Mesh(m) if m.texture_id == TextureId::default()))
                .count(),
            0,
            "background_blur == 0 must not emit blur overlay mesh"
        );

        // show_background == false suppresses both bg texture and blur.
        let bg_off = Media {
            show_background: false,
            ..with_bg_and_blur
        };
        let off_shapes = render_shapes(&bg_off);
        assert!(
            !off_shapes
                .iter()
                .any(|s| matches!(s, Shape::Mesh(m) if m.texture_id == bg_tex_id))
        );
        assert_eq!(
            off_shapes
                .iter()
                .filter(|s| matches!(s, Shape::Mesh(m) if m.texture_id == TextureId::default()))
                .count(),
            0
        );
    }

    #[test]
    fn pdf_font_id_resolves_mono_cjk_and_named_families_and_consumes_button_sprites() {
        let ctx = egui::Context::default();
        let mut defs = egui::FontDefinitions::default();
        let prop_fonts = defs.families[&FontFamily::Proportional].clone();
        defs.families
            .insert(FontFamily::Name("workspace-cjk".into()), prop_fonts.clone());
        defs.families
            .insert(FontFamily::Name("DejaVu Serif".into()), prop_fonts);
        ctx.set_fonts(defs);

        let input = egui::RawInput {
            screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(800.0, 600.0))),
            ..Default::default()
        };
        ctx.begin_pass(input.clone());
        let painter = ctx.layer_painter(bevy_egui::egui::LayerId::new(
            bevy_egui::egui::Order::Background,
            bevy_egui::egui::Id::new("pdf-font-test"),
        ));

        let mono_spec = PdfButtonFontSpec {
            family: "DejaVu Sans Mono".into(),
            size: 24.0,
            ..Default::default()
        };
        assert_eq!(
            pdf_font_id(&painter, &mono_spec, 1.0).family,
            FontFamily::Monospace
        );

        let cjk_spec = PdfButtonFontSpec {
            family: "宋体".into(),
            size: 24.0,
            ..Default::default()
        };
        assert_eq!(
            pdf_font_id(&painter, &cjk_spec, 1.0).family,
            FontFamily::Name("workspace-cjk".into())
        );

        let exact_spec = PdfButtonFontSpec {
            family: "DejaVu Serif".into(),
            size: 20.0,
            ..Default::default()
        };
        assert_eq!(
            pdf_font_id(&painter, &exact_spec, 0.5),
            FontId::new(10.0, FontFamily::Name("DejaVu Serif".into()))
        );

        let default_spec = PdfButtonFontSpec {
            family: "系统默认字体".into(),
            size: 30.0,
            ..Default::default()
        };
        assert_eq!(
            pdf_font_id(&painter, &default_spec, 1.0).family,
            FontFamily::Proportional
        );

        // Verify draw_pdf_buttons consumes ${id}::pdf:prev/next/page sprite textures when registered.
        let prev_tex = TextureId::Managed(101);
        let next_tex = TextureId::Managed(102);
        let page_tex = TextureId::Managed(103);
        let mut textures = FxHashMap::default();
        textures.insert("pdf-1::pdf:prev".to_owned(), (prev_tex, [48.0, 48.0]));
        textures.insert("pdf-1::pdf:next".to_owned(), (next_tex, [48.0, 48.0]));
        textures.insert("pdf-1::pdf:page".to_owned(), (page_tex, [120.0, 36.0]));
        let pdf_media = Media {
            kind: MediaKind::Pdf,
            button_font: Some(PdfButtonFontSpec {
                family: "楷体".into(),
                size: 26.0,
                bold: true,
                italic: true,
                underline: true,
                strike: true,
                ..Default::default()
            }),
            ..Default::default()
        };
        let pdf_runtime = MediaRuntime {
            page: 2,
            pages: 5,
            ..Default::default()
        };
        draw_buttons(
            &painter,
            "pdf-1",
            &pdf_media,
            &pdf_runtime,
            Rect::from_min_max(pos2(0.0, 0.0), pos2(600.0, 400.0)),
            1.0,
            1.0,
            false,
            &textures,
        );
        let mut out = ctx.end_pass();
        out.textures_delta.clear();
        let mesh_tex_ids: Vec<TextureId> = out
            .shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Mesh(m) => Some(m.texture_id),
                _ => None,
            })
            .collect();
        assert!(mesh_tex_ids.contains(&prev_tex));
        assert!(mesh_tex_ids.contains(&next_tex));
        assert!(mesh_tex_ids.contains(&page_tex));
    }

    #[test]
    fn video_and_audio_support_drag_seek_and_drag_volume_without_spurious_toggle() {
        let mut video = Media {
            kind: MediaKind::Video,
            show_controls: true,
            ..Default::default()
        };
        video.src_urls = vec!["demo.mp4".into()];
        let rect = rect_from_wh(400.0, 240.0);
        let layout = video_bar_layout(&video, rect, 1.0).expect("video bar layout");
        let seek_track = layout.seek_track.expect("video seek track");
        let mut view = MediaViewState::default();

        let p_start = pos2(
            seek_track.left() + seek_track.width() * 0.25,
            seek_track.center().y,
        );
        let cmd1 = handle_media_drag(&video, rect, 1.0, p_start, &mut view);
        assert!(matches!(cmd1, Some(MediaCommand::Seek(r)) if (r - 0.25).abs() < 0.05));
        assert_eq!(view.active_drag, Some(MediaDragTarget::Seek));

        // Dragging outside the vertical bounds of the track still tracks horizontal seek smoothly.
        let p_drag = pos2(
            seek_track.left() + seek_track.width() * 0.75,
            rect.top() + 10.0,
        );
        let cmd2 = handle_media_drag(&video, rect, 1.0, p_drag, &mut view);
        assert!(matches!(cmd2, Some(MediaCommand::Seek(r)) if (r - 0.75).abs() < 0.05));

        let audio = Media {
            kind: MediaKind::Audio,
            show_controls: true,
            ..Default::default()
        };
        let a_layout = audio_bar_layout(&audio, rect, 1.0, true).expect("audio bar layout");
        let vol_track = a_layout.volume_track.expect("audio volume track");
        let mut a_view = MediaViewState::default();
        let pv = pos2(
            vol_track.left() + vol_track.width() * 0.6,
            vol_track.center().y,
        );
        let vcmd = handle_media_drag(&audio, rect, 1.0, pv, &mut a_view);
        assert!(matches!(vcmd, Some(MediaCommand::Volume(v)) if (55.0..=65.0).contains(&v)));
        assert_eq!(a_view.active_drag, Some(MediaDragTarget::Volume));
    }

    fn rect_from_wh(w: f32, h: f32) -> Rect {
        Rect::from_min_max(Pos2::ZERO, pos2(w, h))
    }
}
