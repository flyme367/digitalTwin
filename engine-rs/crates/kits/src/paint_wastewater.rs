//! Native Bevy/egui 2.5D isometric vector, gradient mesh, and real-time fluid/mechanical
//! animation painters for the Wastewater Treatment Plant (`污水处理厂套件`) kit family.

use rustc_hash::FxHashMap;
use std::f32::consts::{PI, TAU};

use bevy_egui::egui::epaint::{Mesh, Vertex, WHITE_UV};
use bevy_egui::egui::{
    Color32, Painter, Pos2, Rect, Shape, Stroke, StrokeKind, TextureId, Vec2, pos2, vec2,
};

use crate::model::{KitAlign, KitItem, KitKind, KitTextStyle, KitVAlign, KitVisual};
use crate::paint::{KitPointer, draw_fill_style, draw_styled_text_ex, unpack_color};

/// Control bitflags shared by `ProcessEquipment25d` and `ProcessChain25d`.
pub const FLAG_SHOW_GRID: u32 = 1 << 0;
pub const FLAG_SHOW_LABELS: u32 = 1 << 1;
pub const FLAG_SHOW_CALLOUTS: u32 = 1 << 2;
pub const FLAG_SHOW_POWER_LINE: u32 = 1 << 3;
pub const FLAG_PILL_LABELS: u32 = 1 << 4;
pub const FLAG_REVERSE_FLOW: u32 = 1 << 5;
pub const FLAG_SHOW_ARROW: u32 = 1 << 6;

const COS_30: f32 = 0.866_025_4;
const SIN_30: f32 = 0.5;

/// Canonical 2.5D isometric equipment and scene decoration variants.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Equipment25dKind {
    Blower = 0,
    SubmersiblePump = 1,
    SubmersibleMixer = 2,
    ClarifierTank = 3,
    SedimentationTank = 4,
    GateValve = 5,
    ManualGateValve = 6,
    EffluentTank = 7,
    InfluentTank = 8,
    RetentionBasin = 9,
    UvDisinfection = 10,
    WaterManifold = 11,
    HorizontalTank = 12,
    ManualBallValve = 13,
    AirDryer = 14,
    CabinetChlorinator = 15,
    PowerCabinet = 16,
    MbrMembrane = 17,
    AirCompressor = 18,
    RootsBlower = 19,
    SolarPowerStation = 20,
    GasBoiler = 21,
    MeteringPump = 22,
    CirculationPump = 23,
    CoolingTower = 24,
    DosingTank = 25,
    PipeFlow = 26,
    IsoGridFloor = 27,
}

impl Equipment25dKind {
    /// Resolves an equipment variant from a string key or numeric index fallback.
    #[must_use]
    pub fn from_slug_or_index(slug: &str, index: usize) -> Self {
        let key = slug.trim().to_ascii_lowercase();
        match key.as_str() {
            "blower" | "鼓风机" => Self::Blower,
            "submersible-pump" | "pump" | "潜污泵" => Self::SubmersiblePump,
            "submersible-mixer" | "mixer" | "潜水搅拌器" => Self::SubmersibleMixer,
            "clarifier" | "aeration" | "澄清池" | "曝气池" => Self::ClarifierTank,
            "sedimentation" | "沉淀池" => Self::SedimentationTank,
            "gate-valve" | "闸阀" => Self::GateValve,
            "manual-gate-valve" | "手动闸阀" => Self::ManualGateValve,
            "effluent-tank" | "outlet" | "出水池" | "出水口" => Self::EffluentTank,
            "influent-tank" | "inlet" | "进水池" => Self::InfluentTank,
            "retention-basin" | "reservoir" | "蓄水池" => Self::RetentionBasin,
            "uv-disinfection" | "uv" | "uv消毒器" => Self::UvDisinfection,
            "water-manifold" | "manifold" | "集水器" => Self::WaterManifold,
            "horizontal-tank" | "storage-tank" | "卧式存储罐" | "储蓄罐" => {
                Self::HorizontalTank
            }
            "manual-ball-valve" | "ball-valve" | "手动球阀" => Self::ManualBallValve,
            "air-dryer" | "dryer" | "干燥机" => Self::AirDryer,
            "cabinet-chlorinator" | "chlorinator" | "柜式加氯机" => Self::CabinetChlorinator,
            "power-cabinet" | "substation" | "配电柜" | "配电站" => Self::PowerCabinet,
            "mbr-membrane" | "mbr" | "mbr膜组件" => Self::MbrMembrane,
            "air-compressor" | "compressor" | "空压机" => Self::AirCompressor,
            "roots-blower" | "罗茨鼓风机" => Self::RootsBlower,
            "solar-power" | "solar" | "太阳能电站" | "太阳能发电站" | "太阳能发电机" => {
                Self::SolarPowerStation
            }
            "gas-boiler" | "boiler" | "燃气热水锅炉" => Self::GasBoiler,
            "metering-pump" | "dosing-pump" | "计量泵" => Self::MeteringPump,
            "circulation-pump" | "hot-pump" | "热水循环泵" => Self::CirculationPump,
            "cooling-tower" | "冷却塔" => Self::CoolingTower,
            "dosing-tank" | "加药罐" => Self::DosingTank,
            "pipe-flow" | "pipe" | "管线" => Self::PipeFlow,
            "iso-grid" | "grid" | "网格底板" => Self::IsoGridFloor,
            _ => Self::from_index(index),
        }
    }

    /// Maps an integer index to an [`Equipment25dKind`].
    #[must_use]
    pub const fn from_index(index: usize) -> Self {
        match index % 28 {
            0 => Self::Blower,
            1 => Self::SubmersiblePump,
            2 => Self::SubmersibleMixer,
            3 => Self::ClarifierTank,
            4 => Self::SedimentationTank,
            5 => Self::GateValve,
            6 => Self::ManualGateValve,
            7 => Self::EffluentTank,
            8 => Self::InfluentTank,
            9 => Self::RetentionBasin,
            10 => Self::UvDisinfection,
            11 => Self::WaterManifold,
            12 => Self::HorizontalTank,
            13 => Self::ManualBallValve,
            14 => Self::AirDryer,
            15 => Self::CabinetChlorinator,
            16 => Self::PowerCabinet,
            17 => Self::MbrMembrane,
            18 => Self::AirCompressor,
            19 => Self::RootsBlower,
            20 => Self::SolarPowerStation,
            21 => Self::GasBoiler,
            22 => Self::MeteringPump,
            23 => Self::CirculationPump,
            24 => Self::CoolingTower,
            25 => Self::DosingTank,
            26 => Self::PipeFlow,
            _ => Self::IsoGridFloor,
        }
    }

    /// Default Chinese display name for each 2.5D equipment variant.
    #[must_use]
    pub const fn default_label(self) -> &'static str {
        match self {
            Self::Blower => "鼓风机",
            Self::SubmersiblePump => "潜污泵",
            Self::SubmersibleMixer => "潜水搅拌器",
            Self::ClarifierTank => "澄清池",
            Self::SedimentationTank => "沉淀池",
            Self::GateValve => "闸阀",
            Self::ManualGateValve => "手动闸阀",
            Self::EffluentTank => "出水池",
            Self::InfluentTank => "进水池",
            Self::RetentionBasin => "蓄水池",
            Self::UvDisinfection => "UV消毒器",
            Self::WaterManifold => "集水器",
            Self::HorizontalTank => "卧式存储罐",
            Self::ManualBallValve => "手动球阀",
            Self::AirDryer => "干燥机",
            Self::CabinetChlorinator => "柜式加氯机",
            Self::PowerCabinet => "配电柜",
            Self::MbrMembrane => "MBR膜组件",
            Self::AirCompressor => "空压机",
            Self::RootsBlower => "罗茨鼓风机",
            Self::SolarPowerStation => "太阳能电站",
            Self::GasBoiler => "燃气热水锅炉",
            Self::MeteringPump => "计量泵",
            Self::CirculationPump => "热水循环泵",
            Self::CoolingTower => "冷却塔",
            Self::DosingTank => "加药罐",
            Self::PipeFlow => "工艺管线",
            Self::IsoGridFloor => "",
        }
    }
}

#[derive(Clone, Copy)]
struct Palette25d {
    top_hi: Color32,
    top_lo: Color32,
    left_hi: Color32,
    left_lo: Color32,
    right_hi: Color32,
    right_lo: Color32,
    cavity: Color32,
    rim: Color32,
    shadow: Color32,
    aqua_core: Color32,
    aqua_mid: Color32,
    aqua_deep: Color32,
    aqua_glow: Color32,
}

impl Palette25d {
    fn new(accent_packed: u32, alpha: f32) -> Self {
        let a = alpha.clamp(0.0, 1.0);
        let rgba = |r: u8, g: u8, b: u8, ca: u8| -> Color32 {
            let sa = (f32::from(ca) * a).round().clamp(0.0, 255.0) as u8;
            Color32::from_rgba_unmultiplied(r, g, b, sa)
        };
        let base_accent = if accent_packed != 0 {
            unpack_color(accent_packed, 1.0)
        } else {
            Color32::from_rgb(34, 211, 238)
        };
        let [ar, ag, ab, _] = base_accent.to_srgba_unmultiplied();
        let core_r = u8::try_from((u16::from(ar) + 140).min(255)).unwrap_or(255);
        let core_g = u8::try_from((u16::from(ag) + 42).min(255)).unwrap_or(255);
        let core_b = u8::try_from((u16::from(ab) + 25).min(255)).unwrap_or(255);
        let deep_r = ar / 3;
        let deep_g = (u16::from(ag) * 3 / 5) as u8;
        let deep_b = (u16::from(ab) * 7 / 10) as u8;

        Self {
            top_hi: rgba(146, 173, 240, 255),
            top_lo: rgba(94, 121, 196, 255),
            left_hi: rgba(82, 108, 182, 255),
            left_lo: rgba(49, 68, 128, 255),
            right_hi: rgba(46, 64, 122, 255),
            right_lo: rgba(25, 36, 78, 255),
            cavity: rgba(14, 22, 48, 245),
            rim: rgba(168, 196, 255, 195),
            shadow: rgba(5, 9, 22, 140),
            aqua_core: rgba(core_r, core_g, core_b, 255),
            aqua_mid: rgba(ar, ag, ab, 240),
            aqua_deep: rgba(deep_r, deep_g, deep_b, 225),
            aqua_glow: rgba(ar, ag, ab, 56),
        }
    }
}

#[inline]
fn with_alpha(col: Color32, factor: f32) -> Color32 {
    let [r, g, b, a] = col.to_srgba_unmultiplied();
    let na = (f32::from(a) * factor.clamp(0.0, 1.0))
        .round()
        .clamp(0.0, 255.0) as u8;
    Color32::from_rgba_unmultiplied(r, g, b, na)
}

#[inline]
fn lerp_color(a: Color32, b: Color32, t: f32) -> Color32 {
    let t = t.clamp(0.0, 1.0);
    let [ar, ag, ab, aa] = a.to_srgba_unmultiplied();
    let [br, bg, bb, ba] = b.to_srgba_unmultiplied();
    let mix = |x: u8, y: u8| -> u8 {
        f32::from(x)
            .mul_add(1.0 - t, f32::from(y) * t)
            .round()
            .clamp(0.0, 255.0) as u8
    };
    Color32::from_rgba_unmultiplied(mix(ar, br), mix(ag, bg), mix(ab, bb), mix(aa, ba))
}

#[inline]
fn iso_pt(origin: Pos2, ux: f32, uy: f32, z: f32, unit: f32) -> Pos2 {
    pos2(
        origin.x + (ux - uy) * COS_30 * unit,
        origin.y + (ux + uy) * SIN_30 * unit - z * unit,
    )
}

fn push_quad(mesh: &mut Mesh, pts: [Pos2; 4], cols: [Color32; 4]) {
    let base = mesh.vertices.len() as u32;
    for i in 0..4 {
        mesh.vertices.push(Vertex {
            pos: pts[i],
            uv: WHITE_UV,
            color: cols[i],
        });
    }
    mesh.add_triangle(base, base + 1, base + 2);
    mesh.add_triangle(base, base + 2, base + 3);
}

fn push_fan(mesh: &mut Mesh, center: Pos2, center_col: Color32, ring: &[(Pos2, Color32)]) {
    if ring.len() < 2 {
        return;
    }
    let c_idx = mesh.vertices.len() as u32;
    mesh.vertices.push(Vertex {
        pos: center,
        uv: WHITE_UV,
        color: center_col,
    });
    for &(pt, col) in ring {
        mesh.vertices.push(Vertex {
            pos: pt,
            uv: WHITE_UV,
            color: col,
        });
    }
    let first = c_idx + 1;
    for i in 0..(ring.len() as u32 - 1) {
        mesh.add_triangle(c_idx, first + i, first + i + 1);
    }
}

fn draw_ellipse_filled(
    painter: &Painter,
    center: Pos2,
    rx: f32,
    ry: f32,
    inner_col: Color32,
    outer_col: Color32,
    steps: usize,
) {
    if rx <= 0.2 || ry <= 0.2 {
        return;
    }
    let n = steps.max(12);
    let mut mesh = Mesh::default();
    let mut ring = Vec::with_capacity(n + 1);
    for i in 0..=n {
        let a = (i as f32 / n as f32) * TAU;
        let (s, c) = a.sin_cos();
        ring.push((pos2(center.x + rx * c, center.y + ry * s), outer_col));
    }
    push_fan(&mut mesh, center, inner_col, &ring);
    painter.add(Shape::mesh(mesh));
}

fn draw_ellipse_stroke(
    painter: &Painter,
    center: Pos2,
    rx: f32,
    ry: f32,
    stroke: Stroke,
    steps: usize,
) {
    if rx <= 0.2 || ry <= 0.2 || stroke.width <= 0.0 {
        return;
    }
    let n = steps.max(12);
    let mut pts = Vec::with_capacity(n + 1);
    for i in 0..=n {
        let a = (i as f32 / n as f32) * TAU;
        let (s, c) = a.sin_cos();
        pts.push(pos2(center.x + rx * c, center.y + ry * s));
    }
    painter.add(Shape::line(pts, stroke));
}

/// Draws a vertex-shaded 2.5D isometric box spanning `[x0..x1] x [y0..y1] x [z0..z1]`.
#[allow(clippy::too_many_arguments)]
fn draw_iso_box(
    painter: &Painter,
    origin: Pos2,
    unit: f32,
    bounds: [f32; 6],
    pal: &Palette25d,
    rim_width: f32,
) {
    let [x0, x1, y0, y1, z0, z1] = bounds;
    // Isometric camera looks toward (-x, -y, -z); front-most corner is (x1, y1).
    let t00 = iso_pt(origin, x0, y0, z1, unit);
    let t10 = iso_pt(origin, x1, y0, z1, unit);
    let t11 = iso_pt(origin, x1, y1, z1, unit);
    let t01 = iso_pt(origin, x0, y1, z1, unit);

    let b10 = iso_pt(origin, x1, y0, z0, unit);
    let b11 = iso_pt(origin, x1, y1, z0, unit);
    let b01 = iso_pt(origin, x0, y1, z0, unit);

    let mut mesh = Mesh::default();
    // Left visible face: y = y1 (from x0 to x1)
    push_quad(
        &mut mesh,
        [t01, t11, b11, b01],
        [pal.left_hi, pal.left_hi, pal.left_lo, pal.left_lo],
    );
    // Right visible face: x = x1 (from y1 to y0)
    push_quad(
        &mut mesh,
        [t11, t10, b10, b11],
        [pal.right_hi, pal.right_lo, pal.right_lo, pal.right_hi],
    );
    // Top face
    push_quad(
        &mut mesh,
        [t00, t10, t11, t01],
        [pal.top_hi, pal.top_lo, pal.top_lo, pal.top_hi],
    );
    painter.add(Shape::mesh(mesh));

    if rim_width > 0.0 {
        let stroke = Stroke::new(rim_width, pal.rim);
        painter.add(Shape::closed_line(vec![t00, t10, t11, t01], stroke));
        painter.line_segment([t11, b11], Stroke::new(rim_width * 0.85, pal.rim));
    }
}

/// Draws an open-top 2.5D rectangular liquid basin with glowing animated water surface.
#[allow(clippy::too_many_arguments)]
fn draw_iso_open_basin(
    painter: &Painter,
    origin: Pos2,
    unit: f32,
    bounds: [f32; 6],
    wall: f32,
    water_ratio: f32,
    phase: f32,
    pal: &Palette25d,
) {
    let [x0, x1, y0, y1, z0, z1] = bounds;
    // Outer shell
    draw_iso_box(
        painter,
        origin,
        unit,
        bounds,
        pal,
        (1.0 * unit * 0.09).max(0.8),
    );

    // Inner cavity walls (back-left x0 and back-right y0 visible inside open top)
    let ix0 = x0 + wall;
    let ix1 = x1 - wall;
    let iy0 = y0 + wall;
    let iy1 = y1 - wall;
    let wz = z0 + (z1 - z0) * water_ratio.clamp(0.18, 0.88);

    let it00 = iso_pt(origin, ix0, iy0, z1, unit);
    let it10 = iso_pt(origin, ix1, iy0, z1, unit);
    let it11 = iso_pt(origin, ix1, iy1, z1, unit);
    let it01 = iso_pt(origin, ix0, iy1, z1, unit);

    let iw00 = iso_pt(origin, ix0, iy0, wz, unit);
    let iw10 = iso_pt(origin, ix1, iy0, wz, unit);
    let iw11 = iso_pt(origin, ix1, iy1, wz, unit);
    let iw01 = iso_pt(origin, ix0, iy1, wz, unit);

    let mut mesh = Mesh::default();
    // Inner back-right wall (y = iy0)
    push_quad(
        &mut mesh,
        [it00, it10, iw10, iw00],
        [pal.right_lo, pal.cavity, pal.cavity, pal.right_lo],
    );
    // Inner back-left wall (x = ix0)
    push_quad(
        &mut mesh,
        [it01, it00, iw00, iw01],
        [pal.left_lo, pal.right_lo, pal.cavity, pal.left_lo],
    );
    // Glowing aqua water surface
    let shimmer = (phase * 2.2).sin() * 0.5 + 0.5;
    let w_hi = lerp_color(pal.aqua_mid, pal.aqua_core, shimmer * 0.55);
    push_quad(
        &mut mesh,
        [iw00, iw10, iw11, iw01],
        [w_hi, pal.aqua_mid, pal.aqua_deep, pal.aqua_mid],
    );
    painter.add(Shape::mesh(mesh));

    // Animated water surface wave lines
    for i in 0..3 {
        let frac = ((i as f32 / 3.0) + phase * 0.28).fract();
        let wy = iy0 + (iy1 - iy0) * frac;
        let p_a = iso_pt(origin, ix0 + 0.12, wy, wz, unit);
        let p_b = iso_pt(origin, ix1 - 0.12, wy, wz, unit);
        let wave_a = (1.0 - (frac - 0.5).abs() * 1.8).clamp(0.15, 0.9);
        painter.line_segment(
            [p_a, p_b],
            Stroke::new(
                (unit * 0.08).max(0.9),
                with_alpha(pal.aqua_core, wave_a * 0.7),
            ),
        );
    }

    // Crisp inner rim outline
    painter.add(Shape::closed_line(
        vec![it00, it10, it11, it01],
        Stroke::new((unit * 0.07).max(0.75), pal.rim),
    ));
}

/// Draws a smooth vertex-shaded vertical 2.5D cylinder centered at `(cx, cy)` from `z0` to `z1`.
#[allow(clippy::too_many_arguments)]
fn draw_vertical_cylinder(
    painter: &Painter,
    origin: Pos2,
    unit: f32,
    cx: f32,
    cy: f32,
    radius: f32,
    z0: f32,
    z1: f32,
    pal: &Palette25d,
    translucent_liquid: Option<(f32, f32)>,
) {
    let top_c = iso_pt(origin, cx, cy, z1, unit);
    let bot_c = iso_pt(origin, cx, cy, z0, unit);
    let rx = radius * COS_30 * 1.38 * unit;
    let ry = radius * SIN_30 * 1.38 * unit;
    let steps = 24_usize;

    // Front lateral wall (angles 0..=PI in screen space: right -> bottom -> left)
    let mut wall_mesh = Mesh::default();
    let body_alpha = if translucent_liquid.is_some() {
        0.46
    } else {
        1.0
    };
    for i in 0..steps {
        let t0 = i as f32 / steps as f32;
        let t1 = (i + 1) as f32 / steps as f32;
        let a0 = t0 * PI;
        let a1 = t1 * PI;
        let shade = |t: f32| -> Color32 {
            // Specular highlight around t = 0.72 (front-left)
            let spec = (1.0 - ((t - 0.70).abs() * 3.4)).clamp(0.0, 1.0);
            let base = if t < 0.45 {
                lerp_color(pal.right_lo, pal.right_hi, t / 0.45)
            } else {
                lerp_color(pal.right_hi, pal.left_hi, (t - 0.45) / 0.55)
            };
            with_alpha(lerp_color(base, pal.top_hi, spec * 0.65), body_alpha)
        };
        let c0 = shade(t0);
        let c1 = shade(t1);
        let pt0 = pos2(top_c.x + rx * a0.cos(), top_c.y + ry * a0.sin());
        let pt1 = pos2(top_c.x + rx * a1.cos(), top_c.y + ry * a1.sin());
        let pb0 = pos2(bot_c.x + rx * a0.cos(), bot_c.y + ry * a0.sin());
        let pb1 = pos2(bot_c.x + rx * a1.cos(), bot_c.y + ry * a1.sin());
        push_quad(&mut wall_mesh, [pt0, pt1, pb1, pb0], [c0, c1, c1, c0]);
    }
    painter.add(Shape::mesh(wall_mesh));

    // Optional internal glowing liquid column for translucent dosing/dryer tanks
    if let Some((ratio, phase)) = translucent_liquid {
        let ratio = ratio.clamp(0.15, 0.88);
        let slosh = (phase * 2.4).sin() * 0.03;
        let lz = z0 + (z1 - z0) * (ratio + slosh).clamp(0.12, 0.90);
        let liq_top = iso_pt(origin, cx, cy, lz, unit);
        let lrx = rx * 0.92;
        let lry = ry * 0.92;
        let mut liq_mesh = Mesh::default();
        for i in 0..steps {
            let t0 = i as f32 / steps as f32;
            let t1 = (i + 1) as f32 / steps as f32;
            let a0 = t0 * PI;
            let a1 = t1 * PI;
            let pt0 = pos2(liq_top.x + lrx * a0.cos(), liq_top.y + lry * a0.sin());
            let pt1 = pos2(liq_top.x + lrx * a1.cos(), liq_top.y + lry * a1.sin());
            let pb0 = pos2(bot_c.x + lrx * a0.cos(), bot_c.y + lry * a0.sin());
            let pb1 = pos2(bot_c.x + lrx * a1.cos(), bot_c.y + lry * a1.sin());
            push_quad(
                &mut liq_mesh,
                [pt0, pt1, pb1, pb0],
                [pal.aqua_mid, pal.aqua_mid, pal.aqua_deep, pal.aqua_deep],
            );
        }
        painter.add(Shape::mesh(liq_mesh));
        draw_ellipse_filled(painter, liq_top, lrx, lry, pal.aqua_core, pal.aqua_mid, 24);
        draw_ellipse_stroke(
            painter,
            liq_top,
            lrx,
            lry,
            Stroke::new((unit * 0.08).max(0.8), pal.aqua_core),
            24,
        );
    }

    // Top cap
    draw_ellipse_filled(
        painter,
        top_c,
        rx,
        ry,
        with_alpha(pal.top_hi, body_alpha.max(0.75)),
        with_alpha(pal.top_lo, body_alpha.max(0.75)),
        28,
    );
    draw_ellipse_stroke(
        painter,
        top_c,
        rx,
        ry,
        Stroke::new((unit * 0.08).max(0.8), pal.rim),
        28,
    );
}

/// Draws a circular open-top 2.5D clarifier or sedimentation basin with glowing water & ripples.
#[allow(clippy::too_many_arguments)]
fn draw_circular_basin(
    painter: &Painter,
    origin: Pos2,
    unit: f32,
    cx: f32,
    cy: f32,
    radius: f32,
    z0: f32,
    z1: f32,
    phase: f32,
    pal: &Palette25d,
) -> (Pos2, f32, f32) {
    // Ground shadow
    let ground_c = iso_pt(origin, cx, cy, z0, unit);
    let rx = radius * COS_30 * 1.42 * unit;
    let ry = radius * SIN_30 * 1.42 * unit;
    draw_ellipse_filled(
        painter,
        pos2(ground_c.x, ground_c.y + unit * 0.16),
        rx * 1.06,
        ry * 1.08,
        pal.shadow,
        Color32::TRANSPARENT,
        28,
    );

    // Outer wall
    draw_vertical_cylinder(painter, origin, unit, cx, cy, radius, z0, z1, pal, None);

    // Inner water cavity on top face
    let top_c = iso_pt(origin, cx, cy, z1, unit);
    let irx = rx * 0.86;
    let iry = ry * 0.86;
    draw_ellipse_filled(painter, top_c, irx, iry, pal.cavity, pal.cavity, 28);

    let wrx = rx * 0.81;
    let wry = ry * 0.81;
    let water_c = pos2(top_c.x, top_c.y + ry * 0.08);
    draw_ellipse_filled(painter, water_c, wrx, wry, pal.aqua_core, pal.aqua_deep, 28);

    // Animated expanding concentric cyan ripples
    for r_idx in 0..3 {
        let t = ((phase * 0.45) + r_idx as f32 / 3.0).fract();
        let fade = (1.0 - t).powi(2);
        draw_ellipse_stroke(
            painter,
            water_c,
            wrx * (0.18 + 0.78 * t),
            wry * (0.18 + 0.78 * t),
            Stroke::new(
                (unit * 0.09).max(0.9),
                with_alpha(pal.aqua_core, fade * 0.85),
            ),
            28,
        );
    }

    // Outer launder rim stroke
    draw_ellipse_stroke(
        painter,
        top_c,
        irx,
        iry,
        Stroke::new((unit * 0.08).max(0.8), pal.rim),
        28,
    );
    (water_c, wrx, wry)
}

/// Draws an isometric skewed circular fan/pump impeller with rotating cyan blades.
#[allow(clippy::too_many_arguments)]
fn draw_spinning_impeller(
    painter: &Painter,
    center: Pos2,
    rx: f32,
    ry: f32,
    blades: usize,
    angle: f32,
    pal: &Palette25d,
) {
    draw_ellipse_filled(
        painter,
        center,
        rx * 1.12,
        ry * 1.12,
        pal.cavity,
        pal.right_lo,
        24,
    );
    draw_ellipse_filled(
        painter,
        center,
        rx * 0.95,
        ry * 0.95,
        pal.aqua_glow,
        Color32::TRANSPARENT,
        20,
    );

    let blade_count = blades.max(3);
    let mut mesh = Mesh::default();
    for i in 0..blade_count {
        let a0 = angle + (i as f32) * TAU / (blade_count as f32);
        let a1 = a0 + (TAU / (blade_count as f32)) * 0.52;
        let a_mid = (a0 + a1) * 0.5 + 0.22;
        let p_in = pos2(
            center.x + rx * 0.20 * a0.cos(),
            center.y + ry * 0.20 * a0.sin(),
        );
        let p_tip1 = pos2(
            center.x + rx * 0.88 * a0.cos(),
            center.y + ry * 0.88 * a0.sin(),
        );
        let p_tip2 = pos2(
            center.x + rx * 0.92 * a_mid.cos(),
            center.y + ry * 0.92 * a_mid.sin(),
        );
        let p_out = pos2(
            center.x + rx * 0.42 * a1.cos(),
            center.y + ry * 0.42 * a1.sin(),
        );
        push_quad(
            &mut mesh,
            [p_in, p_tip1, p_tip2, p_out],
            [pal.aqua_core, pal.aqua_mid, pal.aqua_core, pal.aqua_deep],
        );
    }
    painter.add(Shape::mesh(mesh));

    // Center hub + glowing rim
    draw_ellipse_filled(
        painter,
        center,
        rx * 0.24,
        ry * 0.24,
        pal.top_hi,
        pal.left_lo,
        14,
    );
    draw_ellipse_stroke(
        painter,
        center,
        rx,
        ry,
        Stroke::new((rx * 0.11).clamp(0.9, 2.4), pal.aqua_mid),
        24,
    );
}

/// Draws a 2.5D horizontal capsule/cylinder along an isometric axis (`along_x = true` -> +ux, `false` -> -uy).
#[allow(clippy::too_many_arguments)]
fn draw_horizontal_vessel(
    painter: &Painter,
    p_back: Pos2,
    p_front: Pos2,
    radius_px: f32,
    pal: &Palette25d,
    cutaway_liquid: Option<f32>,
) {
    let dir = p_front - p_back;
    let len = dir.length().max(1.0);
    let u = dir / len;
    let n = vec2(-u.y, u.x);
    let n_up = if n.y < 0.0 { n } else { -n };

    // Back dome
    painter.circle_filled(p_back, radius_px, pal.right_lo);

    // Shaded cylindrical barrel bands
    let bands = 10_usize;
    let mut mesh = Mesh::default();
    for i in 0..bands {
        let t0 = (i as f32 / bands as f32) * 2.0 - 1.0;
        let t1 = ((i + 1) as f32 / bands as f32) * 2.0 - 1.0;
        let shade = |t: f32| -> Color32 {
            // t = -1 is bottom, t = +1 is top; specular around +0.55
            let spec = (1.0 - (t - 0.55).abs() * 2.2).clamp(0.0, 1.0);
            let base = lerp_color(pal.right_lo, pal.left_hi, (t + 1.0) * 0.5);
            lerp_color(base, pal.top_hi, spec * 0.72)
        };
        let c0 = shade(t0);
        let c1 = shade(t1);
        let off0 = n_up * (t0 * radius_px);
        let off1 = n_up * (t1 * radius_px);
        push_quad(
            &mut mesh,
            [p_back + off0, p_front + off0, p_front + off1, p_back + off1],
            [c0, c0, c1, c1],
        );
    }
    painter.add(Shape::mesh(mesh));

    // Optional glowing cyan cutaway window on the side of the horizontal tank
    if let Some(phase) = cutaway_liquid {
        let q0 = p_back + u * (len * 0.14);
        let q1 = p_back + u * (len * 0.86);
        let wave = (phase * 2.3).sin() * radius_px * 0.08;
        let top_off = n_up * (radius_px * 0.12 + wave);
        let bot_off = n_up * (-radius_px * 0.78);
        let mut liq = Mesh::default();
        push_quad(
            &mut liq,
            [q0 + bot_off, q1 + bot_off, q1 + top_off, q0 + top_off],
            [pal.aqua_deep, pal.aqua_deep, pal.aqua_mid, pal.aqua_mid],
        );
        painter.add(Shape::mesh(liq));
        painter.line_segment(
            [q0 + top_off, q1 + top_off],
            Stroke::new((radius_px * 0.09).clamp(1.0, 2.2), pal.aqua_core),
        );
    }

    // Front dome cap with metallic highlight
    painter.circle_filled(p_front, radius_px, pal.left_hi);
    painter.circle_filled(
        p_front + n_up * (radius_px * 0.28) - u * (radius_px * 0.12),
        radius_px * 0.52,
        with_alpha(pal.top_hi, 0.65),
    );
    painter.circle_stroke(
        p_front,
        radius_px,
        Stroke::new((radius_px * 0.07).clamp(0.8, 1.8), pal.rim),
    );
}

/// Draws a gushing animated cyan water arc from `nozzle` toward `landing`.
fn draw_water_jet(
    painter: &Painter,
    nozzle: Pos2,
    landing: Pos2,
    thickness: f32,
    phase: f32,
    pal: &Palette25d,
) {
    let steps = 12_usize;
    let mut pts = Vec::with_capacity(steps + 1);
    for i in 0..=steps {
        let t = i as f32 / steps as f32;
        let x = nozzle.x + (landing.x - nozzle.x) * t;
        let y = nozzle.y + (landing.y - nozzle.y) * (t * t * 0.75 + t * 0.25);
        pts.push(pos2(x, y));
    }
    painter.add(Shape::line(
        pts.clone(),
        Stroke::new(thickness * 1.45, pal.aqua_glow),
    ));
    painter.add(Shape::line(
        pts.clone(),
        Stroke::new(thickness, pal.aqua_mid),
    ));
    // Streaming white-cyan foam streaks along the jet
    for k in 0..3 {
        let f = ((phase * 0.9) + k as f32 / 3.0).fract();
        let idx = ((f * (steps as f32 - 2.0)).floor() as usize).min(steps - 2);
        painter.line_segment(
            [pts[idx], pts[idx + 2]],
            Stroke::new(thickness * 0.52, pal.aqua_core),
        );
    }
    // Splash ripple puddle at landing
    let splash_r = thickness * (1.2 + ((phase * 2.6).sin() * 0.5 + 0.5) * 1.1);
    draw_ellipse_filled(
        painter,
        landing,
        splash_r * 1.6,
        splash_r * 0.82,
        with_alpha(pal.aqua_core, 0.78),
        pal.aqua_glow,
        16,
    );
}

/// Draws a 3D-shaded blue-violet pipeline polyline with animated glowing cyan flow slugs.
fn draw_pipe_25d(
    painter: &Painter,
    points: &[Pos2],
    width: f32,
    phase: f32,
    animate: bool,
    pal: &Palette25d,
) {
    if points.len() < 2 {
        return;
    }
    let w = width.max(2.0);
    // Drop shadow
    let shadow_pts: Vec<Pos2> = points.iter().map(|p| pos2(p.x, p.y + w * 0.48)).collect();
    painter.add(Shape::line(shadow_pts, Stroke::new(w * 1.05, pal.shadow)));
    // Outer metallic dark casing
    painter.add(Shape::line(points.to_vec(), Stroke::new(w, pal.right_lo)));
    // Mid indigo cylinder body
    painter.add(Shape::line(
        points.to_vec(),
        Stroke::new(w * 0.72, pal.left_hi),
    ));
    // Upper specular rim highlight
    let spec_pts: Vec<Pos2> = points.iter().map(|p| pos2(p.x, p.y - w * 0.16)).collect();
    painter.add(Shape::line(
        spec_pts,
        Stroke::new((w * 0.24).max(0.8), with_alpha(pal.top_hi, 0.85)),
    ));

    // Rounded 3D pipe elbows at interior polyline bends so doglegs look seamless
    for &bend in points.iter().skip(1).take(points.len().saturating_sub(2)) {
        painter.circle_filled(pos2(bend.x, bend.y + w * 0.44), w * 0.50, pal.shadow);
        painter.circle_filled(bend, w * 0.50, pal.right_lo);
        painter.circle_filled(bend, w * 0.36, pal.left_hi);
        painter.circle_filled(
            pos2(bend.x, bend.y - w * 0.14),
            (w * 0.16).max(0.9),
            with_alpha(pal.top_hi, 0.85),
        );
    }

    if !animate {
        return;
    }

    // Measure cumulative segment lengths for smooth traveling cyan fluid slugs
    let mut seg_lens = Vec::with_capacity(points.len() - 1);
    let mut total_len = 0.0_f32;
    for pair in points.windows(2) {
        let l = (pair[1] - pair[0]).length();
        seg_lens.push(l);
        total_len += l;
    }
    if total_len <= 1.0 {
        return;
    }

    let sample_at = |dist: f32| -> Pos2 {
        let mut rem = dist.clamp(0.0, total_len);
        for (idx, &seg_l) in seg_lens.iter().enumerate() {
            if rem <= seg_l || idx + 1 == seg_lens.len() {
                let frac = if seg_l > 1e-4 {
                    (rem / seg_l).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                return points[idx].lerp(points[idx + 1], frac);
            }
            rem -= seg_l;
        }
        points[points.len() - 1]
    };

    let slug_count = ((total_len / (w * 11.0)).round() as usize).clamp(1, 5);
    let slug_len = (w * 3.4).min(total_len * 0.35);
    for i in 0..slug_count {
        let u = ((phase * 0.42) + i as f32 / slug_count as f32).fract();
        let head = u * (total_len + slug_len) - slug_len * 0.2;
        let tail = (head - slug_len).max(0.0);
        let head_clamped = head.min(total_len);
        if head_clamped > tail + 1.0 {
            let p0 = sample_at(tail);
            let pm = sample_at((tail + head_clamped) * 0.5);
            let p1 = sample_at(head_clamped);
            painter.add(Shape::line(
                vec![p0, pm, p1],
                Stroke::new(w * 0.95, pal.aqua_glow),
            ));
            painter.add(Shape::line(
                vec![p0, pm, p1],
                Stroke::new((w * 0.42).max(1.2), pal.aqua_core),
            ));
            painter.circle_filled(p1, (w * 0.34).max(1.4), pal.aqua_core);
        }
    }
}

/// Draws a glowing cyan isometric power/telemetry conduit with animated electric spark packets.
fn draw_power_conduit_25d(
    painter: &Painter,
    points: &[Pos2],
    scale: f32,
    phase: f32,
    animate: bool,
    pal: &Palette25d,
) {
    if points.len() < 2 {
        return;
    }
    let w = (1.8 * scale).max(1.1);
    painter.add(Shape::line(
        points.to_vec(),
        Stroke::new(w * 2.8, with_alpha(pal.aqua_glow, 0.55)),
    ));
    painter.add(Shape::line(
        points.to_vec(),
        Stroke::new(w, with_alpha(pal.aqua_mid, 0.92)),
    ));

    if !animate {
        return;
    }

    let mut total_len = 0.0_f32;
    let mut seg_lens = Vec::with_capacity(points.len() - 1);
    for pair in points.windows(2) {
        let l = (pair[1] - pair[0]).length();
        seg_lens.push(l);
        total_len += l;
    }
    if total_len <= 2.0 {
        return;
    }
    let sample_at = |dist: f32| -> Pos2 {
        let mut rem = dist.clamp(0.0, total_len);
        for (idx, &seg_l) in seg_lens.iter().enumerate() {
            if rem <= seg_l || idx + 1 == seg_lens.len() {
                let frac = if seg_l > 1e-4 {
                    (rem / seg_l).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                return points[idx].lerp(points[idx + 1], frac);
            }
            rem -= seg_l;
        }
        points[points.len() - 1]
    };

    for spark in 0..3 {
        let u = ((phase * 0.34) + spark as f32 / 3.0).fract();
        let d = u * total_len;
        let head = sample_at(d);
        let tail = sample_at((d - 22.0 * scale).max(0.0));
        painter.line_segment([tail, head], Stroke::new(w * 2.4, pal.aqua_glow));
        painter.line_segment([tail, head], Stroke::new(w * 1.15, pal.aqua_core));
        painter.circle_filled(head, (4.5 * scale).max(2.0), pal.aqua_glow);
        painter.circle_filled(head, (2.0 * scale).max(1.1), Color32::WHITE);
    }
}

/// Draws the dark-ocean 2.5D isometric perspective diamond floor grid.
fn draw_iso_grid_backdrop(
    painter: &Painter,
    rect: Rect,
    scale: f32,
    alpha: f32,
    phase: f32,
    animate: bool,
    pal: &Palette25d,
) {
    let step = (46.0 * scale).clamp(18.0, 96.0);
    let dx = step * COS_30;
    let dy = step * SIN_30;
    let line_col =
        Color32::from_rgba_unmultiplied(38, 64, 118, (78.0 * alpha.clamp(0.0, 1.0)).round() as u8);
    let stroke = Stroke::new((0.9 * scale).max(0.6), line_col);

    let cols = ((rect.width() / dx).ceil() as i32) + ((rect.height() / dy).ceil() as i32) + 4;
    let cx = rect.center().x;
    let top_y = rect.top() - dy * 2.0;
    let span = rect.width().max(rect.height()) * 1.45;
    let dir_a = vec2(COS_30, SIN_30);
    let dir_b = vec2(-COS_30, SIN_30);

    for k in -cols..=cols {
        let anchor = pos2(cx + k as f32 * dx, top_y);
        painter.line_segment([anchor - dir_a * span, anchor + dir_a * span], stroke);
        painter.line_segment([anchor - dir_b * span, anchor + dir_b * span], stroke);
    }

    // Subtle animated glowing wave pulse along bottom-left tech horizon
    if animate {
        let wave_y = rect.bottom() - (22.0 * scale).min(rect.height() * 0.14);
        let segs = 36_usize;
        let mut wave_pts = Vec::with_capacity(segs + 1);
        for i in 0..=segs {
            let t = i as f32 / segs as f32;
            let x = rect.left() + rect.width() * t;
            let env = (1.0 - (t - 0.18).abs() * 2.4).clamp(0.08, 1.0);
            let y = wave_y - ((t * 18.0 - phase * 2.8).sin() * 6.5 * scale * env);
            wave_pts.push(pos2(x, y));
        }
        painter.add(Shape::line(
            wave_pts,
            Stroke::new((1.2 * scale).max(0.8), with_alpha(pal.aqua_mid, 0.35)),
        ));
    }
}

/// Paints a single 2.5D isometric equipment model centered inside `model_rect`.
#[allow(clippy::too_many_arguments)]
fn draw_equipment_icon_25d(
    painter: &Painter,
    kind: Equipment25dKind,
    model_rect: Rect,
    phase: f32,
    liquid_ratio: f32,
    animate: bool,
    pal: &Palette25d,
) {
    let min_dim = model_rect.width().min(model_rect.height()).max(8.0);
    let unit = min_dim * 0.21;
    let origin = pos2(
        model_rect.center().x,
        model_rect.center().y + min_dim * 0.18,
    );
    let spin = if animate { phase * 2.6 } else { 0.35 };
    let pulse = if animate {
        (phase * 2.4).sin() * 0.5 + 0.5
    } else {
        0.65
    };
    let ratio = if liquid_ratio > 0.01 {
        liquid_ratio.clamp(0.18, 0.92)
    } else {
        0.62
    };

    match kind {
        Equipment25dKind::Blower => {
            // A-frame base + centrifugal volute + side rectangular exhaust + spinning cyan impeller
            draw_ellipse_filled(
                painter,
                pos2(origin.x, origin.y + unit * 0.35),
                unit * 1.45,
                unit * 0.72,
                pal.shadow,
                Color32::TRANSPARENT,
                20,
            );
            draw_iso_box(
                painter,
                origin,
                unit,
                [-0.95, 0.95, -0.55, 0.55, 0.0, 0.18],
                pal,
                1.0,
            );
            let volute_c = pos2(origin.x - unit * 0.12, origin.y - unit * 0.95);
            draw_horizontal_vessel(
                painter,
                pos2(volute_c.x + unit * 0.34, volute_c.y - unit * 0.22),
                volute_c,
                unit * 1.02,
                pal,
                None,
            );
            // Discharge chute on right
            draw_iso_box(
                painter,
                origin,
                unit,
                [0.45, 1.18, -0.62, -0.05, 0.85, 1.42],
                pal,
                0.9,
            );
            draw_spinning_impeller(painter, volute_c, unit * 0.66, unit * 0.72, 7, spin, pal);
        }

        Equipment25dKind::SubmersiblePump => {
            // Suction foot + volute body + vertical motor + junction box + spinning cyan impeller
            draw_ellipse_filled(
                painter,
                pos2(origin.x, origin.y + unit * 0.42),
                unit * 1.15,
                unit * 0.60,
                pal.shadow,
                Color32::TRANSPARENT,
                18,
            );
            draw_vertical_cylinder(
                painter, origin, unit, 0.0, 0.0, 0.46, -0.25, 0.15, pal, None,
            );
            draw_ellipse_stroke(
                painter,
                iso_pt(origin, 0.0, 0.0, -0.22, unit),
                unit * 0.55,
                unit * 0.28,
                Stroke::new((unit * 0.10).max(1.0), pal.aqua_core),
                18,
            );
            // Side discharge nozzle with glowing cyan flange
            let side_p = pos2(origin.x + unit * 0.78, origin.y - unit * 0.72);
            painter.circle_filled(side_p, unit * 0.34, pal.left_hi);
            painter.circle_filled(
                side_p,
                unit * 0.22,
                lerp_color(pal.aqua_mid, pal.aqua_core, pulse),
            );
            // Pump volute + spinning front impeller
            let pump_c = pos2(origin.x - unit * 0.08, origin.y - unit * 0.65);
            painter.circle_filled(pump_c, unit * 0.76, pal.left_lo);
            painter.circle_stroke(pump_c, unit * 0.76, Stroke::new(1.1, pal.rim));
            draw_spinning_impeller(
                painter,
                pump_c,
                unit * 0.50,
                unit * 0.52,
                6,
                spin * 1.2,
                pal,
            );
            // Vertical ribbed motor on top
            let motor_orig = pos2(origin.x - unit * 0.05, origin.y - unit * 1.25);
            draw_vertical_cylinder(
                painter, motor_orig, unit, 0.0, 0.0, 0.48, 0.0, 1.15, pal, None,
            );
            draw_iso_box(
                painter,
                motor_orig,
                unit,
                [0.22, 0.68, -0.25, 0.25, 0.28, 0.78],
                pal,
                0.8,
            );
        }

        Equipment25dKind::SubmersibleMixer => {
            // Bottom 4-blade rotating cyan propeller + swirl ring + vertical cylinder + guide bracket
            let prop_c = pos2(origin.x, origin.y + unit * 0.32);
            draw_ellipse_stroke(
                painter,
                prop_c,
                unit * 0.98,
                unit * 0.48,
                Stroke::new(
                    (unit * 0.09).max(0.9),
                    with_alpha(pal.aqua_core, 0.35 + pulse * 0.45),
                ),
                24,
            );
            draw_spinning_impeller(
                painter,
                prop_c,
                unit * 0.88,
                unit * 0.42,
                4,
                spin * 1.35,
                pal,
            );
            // Vertical shaft
            let shaft_top = pos2(origin.x, origin.y - unit * 0.35);
            painter.line_segment(
                [prop_c, shaft_top],
                Stroke::new((unit * 0.20).max(1.5), pal.top_hi),
            );
            // Motor housing cylinder + mounting arm
            let body_orig = pos2(origin.x, origin.y - unit * 0.32);
            draw_vertical_cylinder(
                painter, body_orig, unit, 0.0, 0.0, 0.52, 0.0, 1.55, pal, None,
            );
            draw_iso_box(
                painter,
                body_orig,
                unit,
                [0.35, 1.05, -0.15, 0.15, 0.75, 0.95],
                pal,
                0.8,
            );
        }

        Equipment25dKind::ClarifierTank => {
            // Funnel base + stepped circular clarifier basin + central column + rising aeration bubbles
            draw_vertical_cylinder(
                painter, origin, unit, 0.0, 0.0, 0.78, -0.35, 0.12, pal, None,
            );
            let (water_c, wrx, wry) = draw_circular_basin(
                painter, origin, unit, 0.0, 0.0, 1.58, 0.05, 0.62, phase, pal,
            );
            // Central draft well + vertical drive shaft
            let well_orig = pos2(water_c.x, water_c.y + unit * 0.12);
            draw_vertical_cylinder(
                painter, well_orig, unit, 0.0, 0.0, 0.36, 0.0, 0.48, pal, None,
            );
            draw_vertical_cylinder(
                painter, well_orig, unit, 0.0, 0.0, 0.11, 0.45, 1.18, pal, None,
            );
            if animate {
                for b in 0..6 {
                    let a = (b as f32 / 6.0) * TAU + phase * 0.7;
                    let r_frac = 0.35 + ((phase * 0.6 + b as f32 * 0.27).fract()) * 0.48;
                    let bp = pos2(
                        water_c.x + wrx * r_frac * a.cos(),
                        water_c.y + wry * r_frac * a.sin(),
                    );
                    painter.circle_filled(bp, (unit * 0.09).max(1.1), pal.aqua_core);
                }
            }
        }

        Equipment25dKind::SedimentationTank => {
            // Wide circular sedimentation basin + rotating radial scraper bridge arm
            let (water_c, wrx, wry) =
                draw_circular_basin(painter, origin, unit, 0.0, 0.0, 1.68, 0.0, 0.55, phase, pal);
            let pier_orig = pos2(water_c.x, water_c.y + unit * 0.08);
            draw_vertical_cylinder(
                painter, pier_orig, unit, 0.0, 0.0, 0.24, 0.0, 0.55, pal, None,
            );
            let arm_angle = if animate { phase * 0.55 } else { -0.45 };
            let tip = pos2(
                water_c.x + wrx * 1.04 * arm_angle.cos(),
                water_c.y + wry * 1.04 * arm_angle.sin(),
            );
            let hub = pos2(water_c.x, water_c.y - unit * 0.32);
            let perp = vec2(-arm_angle.sin(), arm_angle.cos()) * (unit * 0.12);
            painter.line_segment(
                [hub - perp, tip - perp],
                Stroke::new((unit * 0.11).max(1.0), pal.top_hi),
            );
            painter.line_segment(
                [hub + perp, tip + perp],
                Stroke::new((unit * 0.11).max(1.0), pal.left_hi),
            );
            for k in 1..=4 {
                let f = k as f32 / 5.0;
                let a = (hub - perp).lerp(tip - perp, f);
                let b = (hub + perp).lerp(tip + perp, f);
                painter.line_segment([a, b], Stroke::new((unit * 0.08).max(0.8), pal.rim));
            }
        }

        Equipment25dKind::GateValve => {
            // Symmetric front-view flanged gate valve with handwheel + pulsing cyan port glow
            let cy = origin.y - unit * 0.55;
            let body_c = pos2(origin.x, cy);
            // Left & right vertical flanges
            for sign in [-1.0_f32, 1.0_f32] {
                let fx = origin.x + sign * unit * 1.05;
                draw_ellipse_filled(
                    painter,
                    pos2(fx, cy),
                    unit * 0.24,
                    unit * 0.72,
                    pal.top_hi,
                    pal.right_lo,
                    20,
                );
                draw_ellipse_filled(
                    painter,
                    pos2(fx + sign * unit * 0.06, cy),
                    unit * 0.11,
                    unit * 0.44,
                    lerp_color(pal.aqua_mid, pal.aqua_core, pulse),
                    pal.aqua_deep,
                    16,
                );
            }
            draw_horizontal_vessel(
                painter,
                pos2(origin.x - unit * 0.95, cy),
                pos2(origin.x + unit * 0.95, cy),
                unit * 0.46,
                pal,
                None,
            );
            painter.circle_filled(body_c, unit * 0.62, pal.left_hi);
            painter.circle_stroke(body_c, unit * 0.62, Stroke::new(1.0, pal.rim));
            // Rising stem & handwheel
            let wheel_c = pos2(origin.x, cy - unit * 1.25);
            painter.line_segment(
                [body_c, wheel_c],
                Stroke::new((unit * 0.20).max(1.6), pal.top_hi),
            );
            draw_ellipse_stroke(
                painter,
                wheel_c,
                unit * 0.72,
                unit * 0.28,
                Stroke::new((unit * 0.14).max(1.4), pal.top_hi),
                24,
            );
            for k in 0..4 {
                let a = spin * 0.35 + k as f32 * PI * 0.5;
                let sp = pos2(
                    wheel_c.x + unit * 0.68 * a.cos(),
                    wheel_c.y + unit * 0.26 * a.sin(),
                );
                painter.line_segment([wheel_c, sp], Stroke::new((unit * 0.09).max(0.9), pal.rim));
            }
        }

        Equipment25dKind::ManualGateValve => {
            // Angled 2.5D flanged gate valve with open glowing cyan bore + handwheel
            let p_back = pos2(origin.x + unit * 0.72, origin.y - unit * 0.82);
            let p_front = pos2(origin.x - unit * 0.72, origin.y - unit * 0.12);
            draw_horizontal_vessel(painter, p_back, p_front, unit * 0.52, pal, None);
            // Front flange with glowing cyan bore
            draw_ellipse_filled(
                painter,
                p_front,
                unit * 0.58,
                unit * 0.74,
                pal.top_hi,
                pal.left_lo,
                22,
            );
            draw_ellipse_filled(
                painter,
                p_front,
                unit * 0.36,
                unit * 0.48,
                pal.cavity,
                pal.aqua_mid,
                20,
            );
            draw_ellipse_stroke(
                painter,
                p_front,
                unit * 0.38,
                unit * 0.50,
                Stroke::new(
                    (unit * 0.10).max(1.0),
                    lerp_color(pal.aqua_mid, pal.aqua_core, pulse),
                ),
                20,
            );
            // Bonnet & handwheel
            let mid = p_back.lerp(p_front, 0.48);
            let wheel = pos2(mid.x, mid.y - unit * 1.28);
            painter.line_segment(
                [mid, wheel],
                Stroke::new((unit * 0.22).max(1.6), pal.left_hi),
            );
            draw_ellipse_stroke(
                painter,
                wheel,
                unit * 0.70,
                unit * 0.28,
                Stroke::new((unit * 0.14).max(1.4), pal.top_hi),
                24,
            );
        }

        Equipment25dKind::EffluentTank => {
            // Rectangular basin + mechanical bar screen weir + front outlet pipe gushing cyan water
            draw_iso_open_basin(
                painter,
                origin,
                unit,
                [-1.35, 1.25, -1.25, 1.25, 0.0, 0.92],
                0.18,
                ratio,
                phase,
                pal,
            );
            // Mechanical bar-screen rake at back-right edge
            draw_iso_box(
                painter,
                origin,
                unit,
                [-0.55, 0.75, -1.18, -0.58, 0.75, 1.32],
                pal,
                0.9,
            );
            for i in 0..6 {
                let x = -0.42 + i as f32 * 0.20;
                let a = iso_pt(origin, x, -0.56, 1.28, unit);
                let b = iso_pt(origin, x, -0.35, 0.78, unit);
                painter.line_segment([a, b], Stroke::new((unit * 0.07).max(0.8), pal.aqua_core));
            }
            // Front-left outlet nozzle + animated gushing water arc
            let p_wall = iso_pt(origin, -0.15, 1.25, 0.45, unit);
            let p_noz = iso_pt(origin, -0.15, 1.85, 0.35, unit);
            draw_horizontal_vessel(painter, p_wall, p_noz, unit * 0.28, pal, None);
            if animate {
                let land = pos2(p_noz.x - unit * 0.48, p_noz.y + unit * 0.56);
                draw_water_jet(painter, p_noz, land, (unit * 0.18).max(1.6), phase, pal);
            }
        }

        Equipment25dKind::InfluentTank => {
            // Rectangular basin + upper inlet spillway pouring cascading cyan waterfall sheet
            draw_iso_open_basin(
                painter,
                origin,
                unit,
                [-1.35, 1.35, -1.25, 1.25, 0.0, 0.88],
                0.18,
                ratio,
                phase,
                pal,
            );
            // Back-right inlet weir trough
            draw_iso_box(
                painter,
                origin,
                unit,
                [-0.65, 0.65, -1.48, -1.05, 0.72, 1.12],
                pal,
                0.9,
            );
            // Cascading cyan waterfall sheet from weir into basin
            let w0 = iso_pt(origin, -0.45, -1.05, 1.05, unit);
            let w1 = iso_pt(origin, 0.45, -1.05, 1.05, unit);
            let b0 = iso_pt(origin, -0.45, -0.62, 0.58, unit);
            let b1 = iso_pt(origin, 0.45, -0.62, 0.58, unit);
            let mut fall = Mesh::default();
            push_quad(
                &mut fall,
                [w0, w1, b1, b0],
                [pal.aqua_core, pal.aqua_core, pal.aqua_mid, pal.aqua_mid],
            );
            painter.add(Shape::mesh(fall));
            if animate {
                for s in 0..3 {
                    let f = ((phase * 0.85) + s as f32 / 3.0).fract();
                    let pa = w0.lerp(b0, f);
                    let pb = w1.lerp(b1, f);
                    painter.line_segment(
                        [pa, pb],
                        Stroke::new((unit * 0.09).max(0.9), Color32::WHITE),
                    );
                }
            }
        }

        Equipment25dKind::RetentionBasin => {
            // Ribbed square isometric reservoir + inlet spout + animated bottom outlet jet
            draw_iso_open_basin(
                painter,
                origin,
                unit,
                [-1.30, 1.30, -1.30, 1.30, 0.0, 1.05],
                0.18,
                ratio,
                phase,
                pal,
            );
            // Exterior vertical stiffener ribs
            for r in [-0.65_f32, 0.0, 0.65] {
                let lt = iso_pt(origin, r, 1.31, 1.02, unit);
                let lb = iso_pt(origin, r, 1.31, 0.05, unit);
                let rt = iso_pt(origin, 1.31, r, 1.02, unit);
                let rb = iso_pt(origin, 1.31, r, 0.05, unit);
                painter.line_segment([lt, lb], Stroke::new((unit * 0.08).max(0.8), pal.rim));
                painter.line_segment([rt, rb], Stroke::new((unit * 0.08).max(0.8), pal.left_lo));
            }
            let out_noz = iso_pt(origin, -0.35, 1.32, 0.25, unit);
            let out_land = pos2(out_noz.x - unit * 0.42, out_noz.y + unit * 0.52);
            draw_water_jet(
                painter,
                out_noz,
                out_land,
                (unit * 0.15).max(1.4),
                phase,
                pal,
            );
        }

        Equipment25dKind::UvDisinfection => {
            // Open channel + 4 glowing/pulsing cyan UV-C quartz lamp tubes + control box
            draw_iso_open_basin(
                painter,
                origin,
                unit,
                [-1.45, 1.45, -0.95, 0.95, 0.0, 0.78],
                0.18,
                0.42,
                phase,
                pal,
            );
            for i in 0..4 {
                let y = -0.52 + i as f32 * 0.35;
                let a = iso_pt(origin, -1.18, y, 0.64, unit);
                let b = iso_pt(origin, 1.18, y, 0.64, unit);
                let lamp_pulse = if animate {
                    ((phase * 3.4 + i as f32 * 0.8).sin() * 0.5 + 0.5) * 0.5 + 0.5
                } else {
                    0.85
                };
                painter.line_segment(
                    [a, b],
                    Stroke::new(
                        (unit * 0.26).max(2.2),
                        with_alpha(pal.aqua_glow, lamp_pulse),
                    ),
                );
                painter.line_segment(
                    [a, b],
                    Stroke::new(
                        (unit * 0.11).max(1.1),
                        lerp_color(pal.aqua_mid, Color32::WHITE, lamp_pulse * 0.65),
                    ),
                );
            }
            // Top-right UV ballast control box
            draw_iso_box(
                painter,
                origin,
                unit,
                [0.55, 1.05, -1.05, -0.65, 0.78, 1.25],
                pal,
                0.8,
            );
        }

        Equipment25dKind::WaterManifold => {
            // Horizontal cylindrical header + top gauges + 3 bottom spraying branch nozzles
            let p_back = pos2(origin.x + unit * 1.15, origin.y - unit * 0.95);
            let p_front = pos2(origin.x - unit * 1.05, origin.y + unit * 0.15);
            draw_horizontal_vessel(painter, p_back, p_front, unit * 0.54, pal, Some(phase));
            for k in 0..4 {
                let f = 0.20 + k as f32 * 0.22;
                let top_p = p_front.lerp(p_back, f) + vec2(0.0, -unit * 0.52);
                painter.line_segment(
                    [top_p, pos2(top_p.x, top_p.y - unit * 0.32)],
                    Stroke::new((unit * 0.10).max(1.0), pal.top_hi),
                );
                painter.circle_filled(
                    pos2(top_p.x, top_p.y - unit * 0.38),
                    unit * 0.11,
                    pal.aqua_core,
                );
            }
            if animate {
                for k in 0..3 {
                    let f = 0.25 + k as f32 * 0.26;
                    let noz = p_front.lerp(p_back, f) + vec2(unit * 0.22, unit * 0.36);
                    let land = pos2(noz.x + unit * 0.32, noz.y + unit * 0.45);
                    draw_water_jet(
                        painter,
                        noz,
                        land,
                        (unit * 0.12).max(1.2),
                        phase + k as f32 * 0.3,
                        pal,
                    );
                }
            }
        }

        Equipment25dKind::HorizontalTank => {
            // Saddle-mounted horizontal capsule storage vessel with sloshing cyan sight cutaway
            draw_iso_box(
                painter,
                origin,
                unit,
                [-0.95, 0.95, 0.35, 0.72, 0.0, 0.22],
                pal,
                0.8,
            );
            draw_iso_box(
                painter,
                origin,
                unit,
                [-0.95, 0.95, -0.72, -0.35, 0.0, 0.22],
                pal,
                0.8,
            );
            let p_back = pos2(origin.x + unit * 1.05, origin.y - unit * 0.95);
            let p_front = pos2(origin.x - unit * 0.95, origin.y + unit * 0.08);
            draw_horizontal_vessel(painter, p_back, p_front, unit * 0.76, pal, Some(phase));
            // Top manway dome
            let manway = p_front.lerp(p_back, 0.62) + vec2(0.0, -unit * 0.74);
            draw_ellipse_filled(
                painter,
                manway,
                unit * 0.26,
                unit * 0.14,
                pal.top_hi,
                pal.left_lo,
                16,
            );
        }

        Equipment25dKind::ManualBallValve => {
            // Isometric flanged ball valve + top lever handle + gushing cyan water jet from bore
            let p_back = pos2(origin.x + unit * 0.68, origin.y - unit * 0.78);
            let p_front = pos2(origin.x - unit * 0.68, origin.y - unit * 0.08);
            draw_horizontal_vessel(painter, p_back, p_front, unit * 0.56, pal, None);
            draw_ellipse_filled(
                painter,
                p_front,
                unit * 0.62,
                unit * 0.80,
                pal.top_hi,
                pal.left_lo,
                22,
            );
            draw_ellipse_filled(
                painter,
                p_front,
                unit * 0.38,
                unit * 0.50,
                pal.cavity,
                pal.aqua_mid,
                18,
            );
            // Quarter-turn lever handle on top
            let mid = p_back.lerp(p_front, 0.5);
            let stem_top = pos2(mid.x, mid.y - unit * 0.82);
            let lever_end = pos2(stem_top.x + unit * 0.85, stem_top.y - unit * 0.42);
            painter.line_segment(
                [mid, stem_top],
                Stroke::new((unit * 0.20).max(1.5), pal.top_hi),
            );
            painter.line_segment(
                [stem_top, lever_end],
                Stroke::new((unit * 0.16).max(1.4), pal.top_hi),
            );
            let land = pos2(p_front.x - unit * 0.65, p_front.y + unit * 0.68);
            draw_water_jet(painter, p_front, land, (unit * 0.22).max(1.8), phase, pal);
        }

        Equipment25dKind::AirDryer => {
            // Twin translucent adsorption towers on skid base with alternating cyan desiccant columns
            draw_iso_box(
                painter,
                origin,
                unit,
                [-1.15, 1.15, -0.65, 0.65, 0.0, 0.22],
                pal,
                0.9,
            );
            let r_a = if animate {
                0.45 + 0.32 * (phase * 1.4).sin().abs()
            } else {
                0.68
            };
            let r_b = if animate {
                0.45 + 0.32 * (phase * 1.4 + PI * 0.5).sin().abs()
            } else {
                0.52
            };
            draw_vertical_cylinder(
                painter,
                origin,
                unit,
                -0.55,
                0.12,
                0.42,
                0.22,
                2.05,
                pal,
                Some((r_a, phase)),
            );
            draw_vertical_cylinder(
                painter,
                origin,
                unit,
                0.52,
                -0.12,
                0.42,
                0.22,
                2.05,
                pal,
                Some((r_b, phase + 1.2)),
            );
            let top_a = iso_pt(origin, -0.55, 0.12, 2.10, unit);
            let top_b = iso_pt(origin, 0.52, -0.12, 2.10, unit);
            painter.line_segment(
                [top_a, top_b],
                Stroke::new((unit * 0.14).max(1.2), pal.top_hi),
            );
        }

        Equipment25dKind::CabinetChlorinator => {
            // Vertical dosing cabinet + glowing cyan controller screen + 3 pulsing dosing tubes
            draw_iso_box(
                painter,
                origin,
                unit,
                [-0.85, 0.85, -0.58, 0.58, 0.0, 2.25],
                pal,
                1.0,
            );
            // Front recess on left face (y = 0.58)
            let r0 = iso_pt(origin, -0.68, 0.59, 2.05, unit);
            let r1 = iso_pt(origin, 0.68, 0.59, 2.05, unit);
            let r2 = iso_pt(origin, 0.68, 0.59, 0.22, unit);
            let r3 = iso_pt(origin, -0.68, 0.59, 0.22, unit);
            let mut m = Mesh::default();
            push_quad(&mut m, [r0, r1, r2, r3], [pal.cavity; 4]);
            // Glowing controller screen
            let s0 = iso_pt(origin, -0.45, 0.60, 1.88, unit);
            let s1 = iso_pt(origin, 0.45, 0.60, 1.88, unit);
            let s2 = iso_pt(origin, 0.45, 0.60, 1.42, unit);
            let s3 = iso_pt(origin, -0.45, 0.60, 1.42, unit);
            push_quad(
                &mut m,
                [s0, s1, s2, s3],
                [pal.aqua_core, pal.aqua_mid, pal.aqua_deep, pal.aqua_mid],
            );
            painter.add(Shape::mesh(m));
            for k in -1..=1 {
                let x = k as f32 * 0.36;
                let a = iso_pt(origin, x, 0.60, 1.25, unit);
                let b = iso_pt(origin, x, 0.60, 0.32, unit);
                painter.line_segment([a, b], Stroke::new((unit * 0.09).max(0.9), pal.aqua_mid));
                let dot_t = ((phase * 0.8) + (k + 1) as f32 * 0.33).fract();
                painter.circle_filled(a.lerp(b, dot_t), (unit * 0.09).max(1.1), pal.aqua_core);
            }
        }

        Equipment25dKind::PowerCabinet => {
            // Electrical switchgear enclosure + internal breakers + animated cyan busbar energy pulse
            draw_iso_box(
                painter,
                origin,
                unit,
                [-0.88, 0.88, -0.58, 0.58, 0.0, 2.28],
                pal,
                1.0,
            );
            let r0 = iso_pt(origin, -0.68, 0.59, 2.06, unit);
            let r1 = iso_pt(origin, 0.68, 0.59, 2.06, unit);
            let r2 = iso_pt(origin, 0.68, 0.59, 0.22, unit);
            let r3 = iso_pt(origin, -0.68, 0.59, 0.22, unit);
            let mut m = Mesh::default();
            push_quad(&mut m, [r0, r1, r2, r3], [pal.cavity; 4]);
            painter.add(Shape::mesh(m));
            draw_iso_box(
                painter,
                origin,
                unit,
                [-0.42, 0.42, 0.48, 0.62, 1.32, 1.88],
                pal,
                0.7,
            );
            // Glowing cyan conduit loop inside cabinet
            let c_pts = vec![
                iso_pt(origin, -0.52, 0.61, 1.92, unit),
                iso_pt(origin, -0.52, 0.61, 0.42, unit),
                iso_pt(origin, 0.38, 0.61, 0.42, unit),
            ];
            draw_power_conduit_25d(painter, &c_pts, (unit * 0.08).max(0.7), phase, animate, pal);
            // Status LEDs (green + cyan + amber)
            let led_y = iso_pt(origin, 0.0, 0.62, 0.95, unit);
            painter.circle_filled(
                pos2(led_y.x - unit * 0.18, led_y.y),
                (unit * 0.07).max(1.0),
                Color32::from_rgb(52, 211, 153),
            );
            painter.circle_filled(
                led_y,
                (unit * 0.07).max(1.0),
                lerp_color(pal.aqua_mid, Color32::WHITE, pulse),
            );
            painter.circle_filled(
                pos2(led_y.x + unit * 0.18, led_y.y),
                (unit * 0.07).max(1.0),
                Color32::from_rgb(251, 191, 36),
            );
        }

        Equipment25dKind::MbrMembrane => {
            // Tall MBR hollow-fiber cassette frame + 6 glowing vertical cyan membrane curtains + rising bubbles
            draw_iso_box(
                painter,
                origin,
                unit,
                [-0.95, 0.95, -0.58, 0.58, 0.0, 2.38],
                pal,
                1.0,
            );
            let f0 = iso_pt(origin, -0.78, 0.59, 2.15, unit);
            let f1 = iso_pt(origin, 0.78, 0.59, 2.15, unit);
            let f2 = iso_pt(origin, 0.78, 0.59, 0.22, unit);
            let f3 = iso_pt(origin, -0.78, 0.59, 0.22, unit);
            let mut m = Mesh::default();
            push_quad(&mut m, [f0, f1, f2, f3], [pal.cavity; 4]);
            painter.add(Shape::mesh(m));

            for i in 0..6 {
                let x = -0.64 + i as f32 * 0.255;
                let a = iso_pt(origin, x, 0.60, 2.08, unit);
                let b = iso_pt(origin, x, 0.60, 0.28, unit);
                let shimmer = if animate {
                    (phase * 3.0 + i as f32 * 0.65).sin() * 0.5 + 0.5
                } else {
                    0.7
                };
                painter.line_segment(
                    [a, b],
                    Stroke::new(
                        (unit * 0.20).max(1.8),
                        lerp_color(pal.aqua_mid, pal.aqua_core, shimmer),
                    ),
                );
                if animate {
                    let bt = (1.0 - ((phase * 0.65 + i as f32 * 0.19).fract())).clamp(0.05, 0.95);
                    painter.circle_filled(a.lerp(b, bt), (unit * 0.07).max(1.0), Color32::WHITE);
                }
            }
            // Top permeate trough
            let t0 = iso_pt(origin, -0.58, -0.25, 2.39, unit);
            let t1 = iso_pt(origin, 0.58, -0.25, 2.39, unit);
            let t2 = iso_pt(origin, 0.58, 0.25, 2.39, unit);
            let t3 = iso_pt(origin, -0.58, 0.25, 2.39, unit);
            let mut top_m = Mesh::default();
            push_quad(
                &mut top_m,
                [t0, t1, t2, t3],
                [pal.aqua_core, pal.aqua_mid, pal.aqua_deep, pal.aqua_mid],
            );
            painter.add(Shape::mesh(top_m));
        }

        Equipment25dKind::AirCompressor => {
            // Acoustic cabinet + spinning left cooling fan + cutaway right motor/compressor block
            draw_iso_box(
                painter,
                origin,
                unit,
                [-1.15, 1.15, -0.88, 0.88, 0.0, 1.72],
                pal,
                1.0,
            );
            let fan_c = iso_pt(origin, -0.15, 0.89, 0.85, unit);
            draw_spinning_impeller(painter, fan_c, unit * 0.52, unit * 0.58, 6, spin * 1.1, pal);
            // Cutaway right face showing motor cylinder
            let c0 = iso_pt(origin, 1.16, 0.68, 1.45, unit);
            let c1 = iso_pt(origin, 1.16, -0.68, 1.45, unit);
            let c2 = iso_pt(origin, 1.16, -0.68, 0.22, unit);
            let c3 = iso_pt(origin, 1.16, 0.68, 0.22, unit);
            let mut m = Mesh::default();
            push_quad(&mut m, [c0, c1, c2, c3], [pal.cavity; 4]);
            painter.add(Shape::mesh(m));
            let m_back = iso_pt(origin, 1.12, -0.45, 0.65, unit);
            let m_front = iso_pt(origin, 1.12, 0.42, 0.65, unit);
            draw_horizontal_vessel(painter, m_back, m_front, unit * 0.34, pal, None);
        }

        Equipment25dKind::RootsBlower => {
            // Skid base + boxy acoustic hood + spinning front cyan intake fan + top silencer
            draw_iso_box(
                painter,
                origin,
                unit,
                [-1.20, 1.20, -0.95, 0.95, 0.0, 0.22],
                pal,
                0.9,
            );
            draw_iso_box(
                painter,
                origin,
                unit,
                [-1.02, 1.02, -0.78, 0.78, 0.22, 1.55],
                pal,
                1.0,
            );
            let intake = iso_pt(origin, -0.12, 0.82, 0.82, unit);
            draw_spinning_impeller(
                painter,
                intake,
                unit * 0.54,
                unit * 0.60,
                7,
                spin * 1.25,
                pal,
            );
            draw_vertical_cylinder(
                painter,
                origin,
                unit,
                0.28,
                -0.25,
                0.22,
                1.55,
                1.92,
                pal,
                Some((0.8, phase)),
            );
        }

        Equipment25dKind::SolarPowerStation => {
            // Platform base + 3 inverter cabinets + tilted 2x3 PV solar array with sunlight glint sweep
            draw_iso_box(
                painter,
                origin,
                unit,
                [-1.55, 1.55, -1.35, 1.35, 0.0, 0.16],
                pal,
                0.9,
            );
            // Inverter cabinets on right side of platform
            draw_iso_box(
                painter,
                origin,
                unit,
                [0.35, 0.88, -0.85, -0.25, 0.16, 0.98],
                pal,
                0.8,
            );
            draw_iso_box(
                painter,
                origin,
                unit,
                [0.35, 0.88, 0.05, 0.65, 0.16, 0.92],
                pal,
                0.8,
            );
            draw_iso_box(
                painter,
                origin,
                unit,
                [-0.15, 0.25, 0.25, 0.78, 0.16, 0.68],
                pal,
                0.7,
            );

            // Support struts
            for &(sx, sy) in &[(-1.1, 0.8), (-0.1, 0.8), (-1.1, -0.7), (-0.1, -0.7)] {
                let b = iso_pt(origin, sx, sy, 0.16, unit);
                let t = iso_pt(origin, sx, sy, 1.05, unit);
                painter.line_segment([b, t], Stroke::new((unit * 0.09).max(0.9), pal.left_hi));
            }

            // Tilted 2x3 photovoltaic panel deck
            let p00 = iso_pt(origin, -1.45, -1.15, 1.62, unit);
            let p10 = iso_pt(origin, 0.25, -1.15, 1.62, unit);
            let p11 = iso_pt(origin, 0.25, 1.05, 0.98, unit);
            let p01 = iso_pt(origin, -1.45, 1.05, 0.98, unit);
            let mut pv = Mesh::default();
            let glint = if animate {
                (phase * 0.55).fract()
            } else {
                0.35
            };
            let pv_hi = lerp_color(
                Color32::from_rgb(38, 88, 186),
                pal.aqua_core,
                (1.0 - (glint - 0.5).abs() * 2.0) * 0.45,
            );
            let pv_lo = Color32::from_rgb(24, 52, 128);
            push_quad(&mut pv, [p00, p10, p11, p01], [pv_hi, pv_lo, pv_hi, pv_lo]);
            painter.add(Shape::mesh(pv));
            painter.add(Shape::closed_line(
                vec![p00, p10, p11, p01],
                Stroke::new((unit * 0.10).max(1.0), pal.rim),
            ));
            // Cell grid lines
            for c in 1..3 {
                let f = c as f32 / 3.0;
                painter.line_segment(
                    [p00.lerp(p01, f), p10.lerp(p11, f)],
                    Stroke::new((unit * 0.06).max(0.7), pal.rim),
                );
            }
            painter.line_segment(
                [p00.lerp(p10, 0.5), p01.lerp(p11, 0.5)],
                Stroke::new((unit * 0.07).max(0.8), pal.rim),
            );
        }

        Equipment25dKind::GasBoiler => {
            // Horizontal cylindrical boiler + top flue stack + front burner with flickering warm orange flame glow
            let p_back = pos2(origin.x + unit * 0.95, origin.y - unit * 0.92);
            let p_front = pos2(origin.x - unit * 0.72, origin.y + unit * 0.05);
            draw_horizontal_vessel(painter, p_back, p_front, unit * 0.82, pal, None);
            // Flue chimney stack
            let flue_orig = pos2(origin.x + unit * 0.55, origin.y - unit * 1.48);
            draw_vertical_cylinder(
                painter, flue_orig, unit, 0.0, 0.0, 0.16, 0.0, 0.65, pal, None,
            );
            // Glowing orange combustion chamber window + front burner blower
            let flicker = if animate {
                (phase * 6.5).sin() * 0.25 + (phase * 11.3).cos() * 0.15 + 0.60
            } else {
                0.75
            };
            let flame_outer = Color32::from_rgba_unmultiplied(255, 108, 18, 235);
            let flame_core = lerp_color(
                flame_outer,
                Color32::from_rgb(255, 224, 112),
                flicker.clamp(0.0, 1.0),
            );
            let win_rect = Rect::from_center_size(
                pos2(p_front.x - unit * 0.06, p_front.y + unit * 0.05),
                vec2(unit * 0.58, unit * 0.62),
            );
            painter.rect_filled(
                win_rect.expand(unit * 0.12),
                unit * 0.10,
                with_alpha(flame_outer, 0.42),
            );
            painter.rect_filled(win_rect, unit * 0.06, flame_core);
            draw_iso_box(
                painter,
                origin,
                unit,
                [-1.15, -0.55, 0.35, 0.95, 0.18, 0.72],
                pal,
                0.8,
            );
        }

        Equipment25dKind::MeteringPump => {
            // Pedestal gearbox + vertical motor + dosing head + pulsing cyan discharge ring
            draw_iso_box(
                painter,
                origin,
                unit,
                [-0.68, 0.68, -0.58, 0.58, 0.0, 0.88],
                pal,
                0.9,
            );
            let m_orig = pos2(origin.x - unit * 0.06, origin.y - unit * 0.88);
            draw_vertical_cylinder(painter, m_orig, unit, 0.0, 0.0, 0.42, 0.0, 0.98, pal, None);
            let head_back = iso_pt(origin, 0.55, -0.15, 0.48, unit);
            let head_front = iso_pt(origin, 1.45, -0.15, 0.48, unit);
            draw_horizontal_vessel(painter, head_back, head_front, unit * 0.34, pal, None);
            painter.circle_filled(
                head_front,
                unit * (0.20 + pulse * 0.08),
                lerp_color(pal.aqua_mid, pal.aqua_core, pulse),
            );
        }

        Equipment25dKind::CirculationPump => {
            // Baseplate + horizontal finned motor + volute pump + top flange + spinning cyan impeller
            draw_iso_box(
                painter,
                origin,
                unit,
                [-1.25, 1.25, -0.58, 0.58, 0.0, 0.18],
                pal,
                0.9,
            );
            let m_back = iso_pt(origin, -1.05, 0.0, 0.68, unit);
            let m_front = iso_pt(origin, 0.15, 0.0, 0.68, unit);
            draw_horizontal_vessel(painter, m_back, m_front, unit * 0.52, pal, None);
            let vol_c = iso_pt(origin, 0.72, 0.0, 0.68, unit);
            painter.circle_filled(vol_c, unit * 0.68, pal.left_lo);
            draw_spinning_impeller(painter, vol_c, unit * 0.46, unit * 0.48, 6, spin * 1.3, pal);
            let top_flange = pos2(vol_c.x, vol_c.y - unit * 0.85);
            draw_vertical_cylinder(
                painter, top_flange, unit, 0.0, 0.0, 0.34, 0.0, 0.28, pal, None,
            );
        }

        Equipment25dKind::CoolingTower => {
            // Cylindrical ribbed tower on legs + translucent falling cyan water curtain + spinning top fan
            draw_ellipse_filled(
                painter,
                pos2(origin.x, origin.y + unit * 0.32),
                unit * 1.42,
                unit * 0.68,
                pal.shadow,
                Color32::TRANSPARENT,
                22,
            );
            draw_vertical_cylinder(
                painter,
                origin,
                unit,
                0.0,
                0.0,
                1.18,
                0.15,
                1.55,
                pal,
                Some((0.58, phase)),
            );
            // Conical upper shroud + top fan ring
            let top_orig = pos2(origin.x, origin.y - unit * 1.55);
            draw_vertical_cylinder(
                painter, top_orig, unit, 0.0, 0.0, 0.86, 0.0, 0.38, pal, None,
            );
            let fan_c = iso_pt(top_orig, 0.0, 0.0, 0.39, unit);
            draw_spinning_impeller(
                painter,
                fan_c,
                unit * 0.82 * COS_30 * 1.25,
                unit * 0.82 * SIN_30 * 1.25,
                6,
                spin * 1.15,
                pal,
            );
        }

        Equipment25dKind::DosingTank => {
            // Vertical translucent cylindrical chemical tank + top agitator + sloshing cyan liquid + nozzle jet
            draw_ellipse_filled(
                painter,
                pos2(origin.x, origin.y + unit * 0.35),
                unit * 1.22,
                unit * 0.58,
                pal.shadow,
                Color32::TRANSPARENT,
                20,
            );
            draw_vertical_cylinder(
                painter,
                origin,
                unit,
                0.0,
                0.0,
                0.96,
                0.16,
                1.85,
                pal,
                Some((ratio, phase)),
            );
            // Top agitator motor
            let ag_orig = pos2(origin.x, origin.y - unit * 1.85);
            draw_vertical_cylinder(painter, ag_orig, unit, 0.0, 0.0, 0.22, 0.0, 0.46, pal, None);
            // Rising chemical bubbles
            if animate {
                for b in 0..4 {
                    let bt = ((phase * 0.55) + b as f32 * 0.25).fract();
                    let bx = origin.x + ((b as f32 - 1.5) * unit * 0.24);
                    let by = origin.y - unit * (0.28 + bt * 0.85);
                    painter.circle_filled(pos2(bx, by), (unit * 0.07).max(1.0), pal.aqua_core);
                }
            }
            // Bottom-left dosing outlet nozzle + animated cyan stream
            let noz = pos2(origin.x - unit * 0.88, origin.y - unit * 0.08);
            painter.circle_filled(noz, unit * 0.20, pal.top_hi);
            if animate {
                let land = pos2(noz.x - unit * 0.42, noz.y + unit * 0.45);
                draw_water_jet(painter, noz, land, (unit * 0.13).max(1.2), phase, pal);
            }
        }

        Equipment25dKind::PipeFlow => {
            let p0 = pos2(
                model_rect.left() + model_rect.width() * 0.08,
                model_rect.center().y,
            );
            let p1 = pos2(
                model_rect.right() - model_rect.width() * 0.10,
                model_rect.center().y,
            );
            let pw = (model_rect.height() * 0.24).clamp(4.0, 26.0);
            draw_pipe_25d(painter, &[p0, p1], pw, phase, animate, pal);
            // Glowing cyan arrowhead at outlet
            let tip = pos2(
                model_rect.right() - model_rect.width() * 0.03,
                model_rect.center().y,
            );
            let ah = pw * 1.05;
            let mut arrow = Mesh::default();
            push_quad(
                &mut arrow,
                [
                    pos2(p1.x - ah * 0.3, tip.y - ah),
                    tip,
                    pos2(p1.x - ah * 0.3, tip.y + ah),
                    pos2(p1.x + ah * 0.15, tip.y),
                ],
                [pal.aqua_mid, pal.aqua_core, pal.aqua_mid, pal.aqua_core],
            );
            painter.add(Shape::mesh(arrow));
        }

        Equipment25dKind::IsoGridFloor => {
            draw_iso_grid_backdrop(
                painter,
                model_rect,
                (min_dim / 320.0).max(0.5),
                1.0,
                phase,
                animate,
                pal,
            );
        }
    }
}

/// Returns `(from_layer_id, to_layer_id)` if `kit` is a `PipeFlow` layer bound between two
/// distinct components on the same 2D board.
#[must_use]
pub fn connected_pipe_endpoints(kit: &KitVisual) -> Option<(&str, &str)> {
    if kit.kind != KitKind::ProcessEquipment25d {
        return None;
    }
    if Equipment25dKind::from_slug_or_index(&kit.subtext, kit.active_index)
        != Equipment25dKind::PipeFlow
    {
        return None;
    }
    let from = kit.weather_city.trim();
    let to = kit.weather_condition.trim();
    if from.is_empty() || to.is_empty() || from == to {
        return None;
    }
    Some((from, to))
}

/// Returns `true` when `kit` renders a standalone 2.5D equipment model (excluding pipe & grid
/// backdrop layers) whose irregular isometric silhouette sits inside the layer rect.
#[must_use]
pub fn is_25d_equipment_body(kit: &KitVisual) -> bool {
    if kit.kind != KitKind::ProcessEquipment25d {
        return false;
    }
    let kind = Equipment25dKind::from_slug_or_index(&kit.subtext, kit.active_index);
    !matches!(
        kind,
        Equipment25dKind::PipeFlow | Equipment25dKind::IsoGridFloor
    )
}

/// Returns `true` when a 2.5D equipment layer reserves a bottom caption band for its label.
#[must_use]
pub fn has_equipment_label_band(kit: &KitVisual) -> bool {
    if !is_25d_equipment_body(kit) {
        return false;
    }
    let kind = Equipment25dKind::from_slug_or_index(&kit.subtext, kit.active_index);
    let show_label = (kit.control_flags & FLAG_SHOW_LABELS) != 0 || !kit.text.trim().is_empty();
    let label_text = if !kit.text.trim().is_empty() {
        kit.text.as_str()
    } else {
        kind.default_label()
    };
    show_label && !label_text.is_empty()
}

/// Computes the visual connection port on `rect` for a flowing pipeline.
///
/// For 2.5D equipment models, `"auto"` anchors slightly inside the equipment body silhouette
/// (above the bottom caption band when present) so pipelines emerging from underneath equipment
/// layers have zero visual gap regardless of the isometric model shape. For rectangular cards,
/// panels, or charts, `"auto"` intersects the ray toward `toward` with the widget border.
#[must_use]
fn resolve_pipe_anchor(
    rect: Rect,
    anchor: &str,
    toward: Pos2,
    is_equipment: bool,
    has_label_band: bool,
) -> Pos2 {
    let body_rect = if is_equipment && has_label_band {
        Rect::from_min_max(
            rect.min,
            pos2(rect.max.x, rect.min.y + rect.height() * 0.82),
        )
    } else {
        rect
    };
    let center = if is_equipment {
        pos2(
            body_rect.center().x,
            body_rect.top() + body_rect.height() * 0.56,
        )
    } else {
        body_rect.center()
    };
    let inset_x = if is_equipment {
        body_rect.width() * 0.16
    } else {
        2.0
    };
    let inset_y = if is_equipment {
        body_rect.height() * 0.16
    } else {
        2.0
    };

    match anchor.trim().to_ascii_lowercase().as_str() {
        "center" => center,
        "left" => pos2(body_rect.left() + inset_x, center.y),
        "right" => pos2(body_rect.right() - inset_x, center.y),
        "top" => pos2(center.x, body_rect.top() + inset_y),
        "bottom" => pos2(center.x, body_rect.bottom() - inset_y),
        "top-left" | "iso-nw" => pos2(
            body_rect.left() + body_rect.width() * 0.26,
            body_rect.top() + body_rect.height() * 0.30,
        ),
        "top-right" | "iso-ne" => pos2(
            body_rect.right() - body_rect.width() * 0.26,
            body_rect.top() + body_rect.height() * 0.30,
        ),
        "bottom-left" | "iso-sw" => pos2(
            body_rect.left() + body_rect.width() * 0.26,
            body_rect.bottom() - body_rect.height() * 0.26,
        ),
        "bottom-right" | "iso-se" => pos2(
            body_rect.right() - body_rect.width() * 0.26,
            body_rect.bottom() - body_rect.height() * 0.26,
        ),
        _ => {
            // "auto": project smoothly toward the peer component
            let dir = toward - center;
            let len = dir.length();
            if len < 1.0 {
                return center;
            }
            if is_equipment {
                let u = dir / len;
                let rx = body_rect.width() * 0.14;
                let ry = body_rect.height() * 0.14;
                pos2(center.x + u.x * rx, center.y + u.y * ry)
            } else {
                let hw = (body_rect.width() * 0.5 - 2.0).max(1.0);
                let hh = (body_rect.height() * 0.5 - 2.0).max(1.0);
                let sx = if dir.x.abs() > 1e-4 {
                    hw / dir.x.abs()
                } else {
                    f32::INFINITY
                };
                let sy = if dir.y.abs() > 1e-4 {
                    hh / dir.y.abs()
                } else {
                    f32::INFINITY
                };
                let t = sx.min(sy).min(1.0);
                center + dir * t
            }
        }
    }
}

/// Builds a polyline route between `p0` and `p1` for the requested routing mode.
#[must_use]
pub fn build_pipe_route(p0: Pos2, p1: Pos2, route_mode: &str) -> Vec<Pos2> {
    let d = p1 - p0;
    if d.length() < 1.0 {
        return vec![p0, p1];
    }
    match route_mode.trim().to_ascii_lowercase().as_str() {
        "iso" | "iso-alt" => {
            // Solve d = a * (COS_30, SIN_30) + b * (-COS_30, SIN_30)
            let a = 0.5 * (d.y / SIN_30 + d.x / COS_30);
            let b = 0.5 * (d.y / SIN_30 - d.x / COS_30);
            if a.abs() > 8.0 && b.abs() > 8.0 {
                let alt = route_mode.trim().eq_ignore_ascii_case("iso-alt");
                let elbow = if alt {
                    p0 + vec2(-COS_30, SIN_30) * b
                } else {
                    p0 + vec2(COS_30, SIN_30) * a
                };
                vec![p0, elbow, p1]
            } else {
                vec![p0, p1]
            }
        }
        "ortho-h" => {
            if d.x.abs() > 6.0 && d.y.abs() > 6.0 {
                vec![p0, pos2(p1.x, p0.y), p1]
            } else {
                vec![p0, p1]
            }
        }
        "ortho-v" => {
            if d.x.abs() > 6.0 && d.y.abs() > 6.0 {
                vec![p0, pos2(p0.x, p1.y), p1]
            } else {
                vec![p0, p1]
            }
        }
        "curve" => {
            let (c1, c2) = if d.x.abs() >= d.y.abs() {
                let k = d.x * 0.46;
                (pos2(p0.x + k, p0.y), pos2(p1.x - k, p1.y))
            } else {
                let k = d.y * 0.46;
                (pos2(p0.x, p0.y + k), pos2(p1.x, p1.y - k))
            };
            let steps = 24_usize;
            let mut pts = Vec::with_capacity(steps + 1);
            for i in 0..=steps {
                let t = i as f32 / steps as f32;
                let u = 1.0 - t;
                let x = u * u * u * p0.x
                    + 3.0 * u * u * t * c1.x
                    + 3.0 * u * t * t * c2.x
                    + t * t * t * p1.x;
                let y = u * u * u * p0.y
                    + 3.0 * u * u * t * c1.y
                    + 3.0 * u * t * t * c2.y
                    + t * t * t * p1.y;
                pts.push(pos2(x, y));
            }
            pts
        }
        _ => vec![p0, p1],
    }
}

fn polyline_metrics(points: &[Pos2]) -> (Vec<f32>, f32) {
    let mut lens = Vec::with_capacity(points.len().saturating_sub(1));
    let mut total = 0.0_f32;
    for pair in points.windows(2) {
        let l = (pair[1] - pair[0]).length();
        lens.push(l);
        total += l;
    }
    (lens, total)
}

fn sample_polyline_with_dir(points: &[Pos2], frac: f32) -> Option<(Pos2, Vec2)> {
    if points.len() < 2 {
        return None;
    }
    let (lens, total) = polyline_metrics(points);
    if total <= 1e-3 {
        return None;
    }
    let mut rem = frac.clamp(0.0, 1.0) * total;
    for (idx, &seg_l) in lens.iter().enumerate() {
        if rem <= seg_l || idx + 1 == lens.len() {
            let t = if seg_l > 1e-4 {
                (rem / seg_l).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let p0 = points[idx];
            let p1 = points[idx + 1];
            let d = p1 - p0;
            let dir = if d.length() > 1e-4 {
                d / d.length()
            } else {
                vec2(1.0, 0.0)
            };
            return Some((p0.lerp(p1, t), dir));
        }
        rem -= seg_l;
    }
    None
}

fn offset_polyline(points: &[Pos2], offset_px: f32) -> Vec<Pos2> {
    if points.len() < 2 {
        return points.to_vec();
    }
    let mut out = Vec::with_capacity(points.len());
    for i in 0..points.len() {
        let prev_dir = if i > 0 {
            let d = points[i] - points[i - 1];
            let l = d.length();
            if l > 1e-4 { Some(d / l) } else { None }
        } else {
            None
        };
        let next_dir = if i + 1 < points.len() {
            let d = points[i + 1] - points[i];
            let l = d.length();
            if l > 1e-4 { Some(d / l) } else { None }
        } else {
            None
        };
        let n = match (prev_dir, next_dir) {
            (Some(a), Some(b)) => {
                let na = vec2(-a.y, a.x);
                let nb = vec2(-b.y, b.x);
                let sum = na + nb;
                let sl = sum.length();
                if sl > 1e-4 { sum / sl } else { na }
            }
            (Some(a), None) => vec2(-a.y, a.x),
            (None, Some(b)) => vec2(-b.y, b.x),
            (None, None) => vec2(0.0, -1.0),
        };
        out.push(points[i] + n * offset_px);
    }
    out
}

fn draw_flow_arrow(painter: &Painter, center: Pos2, dir: Vec2, size: f32, pal: &Palette25d) {
    let u = if dir.length() > 1e-4 {
        dir / dir.length()
    } else {
        vec2(1.0, 0.0)
    };
    let n = vec2(-u.y, u.x);
    let tip = center + u * (size * 0.72);
    let back = center - u * (size * 0.56);
    let notch = center - u * (size * 0.16);
    let wing_l = back + n * (size * 0.78);
    let wing_r = back - n * (size * 0.78);

    // Subtle outer glow
    let mut glow = Mesh::default();
    let g_tip = center + u * (size * 0.92);
    let g_wl = back + n * (size * 0.98);
    let g_wr = back - n * (size * 0.98);
    push_quad(
        &mut glow,
        [g_wl, g_tip, g_wr, notch],
        [pal.aqua_glow, pal.aqua_glow, pal.aqua_glow, pal.aqua_glow],
    );
    painter.add(Shape::mesh(glow));

    let mut arrow = Mesh::default();
    push_quad(
        &mut arrow,
        [wing_l, tip, wing_r, notch],
        [pal.aqua_mid, pal.aqua_core, pal.aqua_mid, pal.aqua_core],
    );
    painter.add(Shape::mesh(arrow));
}

fn point_to_polyline_dist(p: Pos2, points: &[Pos2]) -> f32 {
    let mut best = f32::INFINITY;
    for pair in points.windows(2) {
        let a = pair[0];
        let b = pair[1];
        let ab = b - a;
        let len_sq = ab.length_sq();
        let proj = if len_sq > 1e-5 {
            ((p - a).dot(ab) / len_sq).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let closest = a + ab * proj;
        best = best.min((p - closest).length());
    }
    best
}

/// Geometry and layout metadata for one endpoint of a component-bound 2.5D pipeline.
#[derive(Debug, Clone, Copy)]
pub struct PipeEndpointRect {
    /// Viewport-space bounding rectangle of the connected layer.
    pub rect: Rect,
    /// `true` when the endpoint is a 2.5D equipment model whose visual silhouette sits inside `rect`.
    pub is_equipment: bool,
    /// `true` when the endpoint reserves a bottom caption band inside `rect`.
    pub has_label_band: bool,
}

#[derive(Debug, Clone, Copy)]
struct PipeDrawOptions {
    animate: bool,
    show_arrow: bool,
    arrow_at_end: bool,
    hovered: bool,
}

#[allow(clippy::too_many_arguments)]
fn draw_styled_pipe_polyline(
    painter: &Painter,
    pts: &[Pos2],
    pipe_style: &str,
    pipe_w: f32,
    scale: f32,
    phase: f32,
    opts: PipeDrawOptions,
    pal: &Palette25d,
) {
    if pts.len() < 2
        || !scale.is_finite()
        || scale <= 0.0
        || !pipe_w.is_finite()
        || pipe_w <= 0.0
        || !phase.is_finite()
        || !pts.iter().all(|p| p.is_finite())
    {
        return;
    }
    if opts.hovered {
        painter.add(Shape::line(
            pts.to_vec(),
            Stroke::new((pipe_w * 1.9).max(6.0 * scale), pal.aqua_glow),
        ));
    }

    match pipe_style.trim().to_ascii_lowercase().as_str() {
        "power" => {
            let conduit_scale = (pipe_w / 6.0).clamp(0.75 * scale, 2.6 * scale);
            draw_power_conduit_25d(painter, pts, conduit_scale, phase, opts.animate, pal);
        }
        "dual" => {
            let off = (pipe_w * 0.62).max(2.5 * scale);
            let sub_w = (pipe_w * 0.66).max(2.2 * scale);
            let upper = offset_polyline(pts, off);
            let lower = offset_polyline(pts, -off);
            draw_pipe_25d(painter, &upper, sub_w, phase, opts.animate, pal);
            draw_pipe_25d(painter, &lower, sub_w, phase + 0.45, opts.animate, pal);
        }
        _ => {
            draw_pipe_25d(painter, pts, pipe_w, phase, opts.animate, pal);
        }
    }

    if opts.show_arrow {
        let arrow_size = (pipe_w * 1.15).clamp(6.0 * scale, 22.0 * scale);
        if opts.arrow_at_end {
            if let Some((pos, dir)) = sample_polyline_with_dir(pts, 0.96) {
                draw_flow_arrow(painter, pos, dir, arrow_size, pal);
            }
        } else {
            let (_, total_len) = polyline_metrics(pts);
            if let Some((pos, dir)) = sample_polyline_with_dir(pts, 0.54) {
                draw_flow_arrow(painter, pos, dir, arrow_size, pal);
            }
            if total_len > 260.0 * scale
                && let Some((pos2_a, dir2)) = sample_polyline_with_dir(pts, 0.78)
            {
                draw_flow_arrow(painter, pos2_a, dir2, arrow_size * 0.85, pal);
            }
        }
    }
}

/// Renders a live component-to-component 2.5D animated flowing pipeline directly between two
/// resolved board layer endpoints (`from` -> `to`), tracking moves and resizes at 60fps
/// with zero visual gaps.
#[allow(clippy::too_many_arguments)]
pub fn draw_connected_pipe_25d(
    painter: &Painter,
    kit: &KitVisual,
    from: PipeEndpointRect,
    to: PipeEndpointRect,
    scale: f32,
    alpha: f32,
    pointer: Option<KitPointer>,
    elapsed_sec: f64,
) -> Option<String> {
    if !scale.is_finite() || scale <= 0.0 || !from.rect.is_finite() || !to.rect.is_finite() {
        return None;
    }
    let safe_alpha = if alpha.is_finite() {
        alpha.clamp(0.0, 1.0)
    } else {
        1.0
    };
    let pal = Palette25d::new(kit.mask_color, safe_alpha);
    let anim_speed = if kit.animation_speed.is_finite() {
        kit.animation_speed
    } else {
        15.0
    };
    let speed = (anim_speed.max(1.0) / 15.0).clamp(0.1, 6.0);
    let safe_elapsed = if elapsed_sec.is_finite() {
        elapsed_sec
    } else {
        0.0
    };
    let phase = (safe_elapsed as f32) * speed;

    let from_center = from.rect.center();
    let to_center = to.rect.center();
    let p0 = resolve_pipe_anchor(
        from.rect,
        &kit.weather_temp,
        to_center,
        from.is_equipment,
        from.has_label_band,
    );
    let p1 = resolve_pipe_anchor(
        to.rect,
        &kit.weather_wind,
        from_center,
        to.is_equipment,
        to.has_label_band,
    );

    let mut pts = build_pipe_route(p0, p1, &kit.value);
    if (kit.control_flags & FLAG_REVERSE_FLOW) != 0 {
        pts.reverse();
    }

    let base_w = if kit.control_size.is_finite() && kit.control_size > 0.5 {
        kit.control_size
    } else {
        8.0
    };
    let pipe_w = (base_w * scale).clamp(2.2, 32.0);
    let hit_radius = (pipe_w * 1.6).max(10.0 * scale);
    let hovered = pointer
        .and_then(|p| p.position)
        .filter(|pos| pos.is_finite())
        .is_some_and(|pos| point_to_polyline_dist(pos, &pts) <= hit_radius);
    let clicked = hovered && pointer.is_some_and(|p| p.clicked);
    let show_arrow = (kit.control_flags & FLAG_SHOW_ARROW) != 0;

    draw_styled_pipe_polyline(
        painter,
        &pts,
        &kit.unit,
        pipe_w,
        scale,
        phase,
        PipeDrawOptions {
            animate: kit.animate_enabled,
            show_arrow,
            arrow_at_end: false,
            hovered: hovered || kit.checked,
        },
        &pal,
    );

    // Optional midpoint flow badge when label text is supplied
    let label_text = kit.text.trim();
    if (kit.control_flags & FLAG_SHOW_LABELS) != 0
        && !label_text.is_empty()
        && let Some((mid, _)) = sample_polyline_with_dir(&pts, 0.5)
    {
        let mut caption_style = kit.text_style;
        if !caption_style.size.is_finite() || caption_style.size <= 0.0 {
            caption_style.size = 12.0;
        }
        let badge_w =
            ((caption_style.size * 0.95 * label_text.chars().count().max(3) as f32 + 26.0) * scale)
                .clamp(48.0 * scale, 220.0 * scale);
        let badge_h = (caption_style.size * 1.65 * scale).clamp(18.0 * scale, 34.0 * scale);
        let badge_center = pos2(mid.x, mid.y - pipe_w * 1.15 - badge_h * 0.55);
        let badge_rect = Rect::from_center_size(badge_center, vec2(badge_w, badge_h));
        draw_node_caption(
            painter,
            badge_rect,
            label_text,
            &caption_style,
            true,
            hovered || kit.checked,
            scale,
            safe_alpha,
            &pal,
        );
    }

    clicked.then(|| "click".to_owned())
}

/// Paints a standalone 2.5D animated equipment layer (`KitKind::ProcessEquipment25d`).
#[allow(clippy::too_many_arguments)]
pub(crate) fn draw_process_equipment_25d(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    pointer: Option<KitPointer>,
    elapsed_sec: f64,
    clicked_self: bool,
) -> Option<String> {
    draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);

    let kind = Equipment25dKind::from_slug_or_index(&kit.subtext, kit.active_index);
    let pal = Palette25d::new(kit.mask_color, alpha);
    let speed = (kit.animation_speed.max(1.0) / 15.0).clamp(0.1, 6.0);
    let phase = (elapsed_sec as f32) * speed;

    if kind == Equipment25dKind::IsoGridFloor {
        draw_iso_grid_backdrop(
            painter,
            rect,
            scale,
            alpha,
            phase.abs(),
            kit.animate_enabled,
            &pal,
        );
        return clicked_self.then(|| "click".to_owned());
    }

    if (kit.control_flags & FLAG_SHOW_GRID) != 0 {
        draw_iso_grid_backdrop(
            painter,
            rect,
            scale,
            alpha * 0.7,
            phase.abs(),
            kit.animate_enabled,
            &pal,
        );
    }

    let show_label = (kit.control_flags & FLAG_SHOW_LABELS) != 0 || !kit.text.trim().is_empty();
    let label_text = if !kit.text.trim().is_empty() {
        kit.text.as_str()
    } else if kind == Equipment25dKind::PipeFlow {
        ""
    } else {
        kind.default_label()
    };
    let label_h = if show_label && !label_text.is_empty() {
        (kit.text_style.size * 1.65 * scale).clamp(16.0 * scale, rect.height() * 0.24)
    } else {
        0.0
    };

    let model_rect = Rect::from_min_max(
        rect.min + vec2(4.0 * scale, 4.0 * scale),
        pos2(
            rect.max.x - 4.0 * scale,
            (rect.max.y - label_h).max(rect.min.y + 8.0),
        ),
    );

    let hovered = pointer
        .and_then(|p| p.position)
        .is_some_and(|pos| rect.contains(pos));

    if kind == Equipment25dKind::PipeFlow {
        let route_key = kit.value.trim().to_ascii_lowercase();
        let (p0, p1) = match route_key.as_str() {
            "iso" | "iso-alt" | "ortho-h" | "ortho-v" | "curve" => (
                pos2(
                    model_rect.left() + model_rect.width() * 0.08,
                    model_rect.top() + model_rect.height() * 0.22,
                ),
                pos2(
                    model_rect.right() - model_rect.width() * 0.08,
                    model_rect.bottom() - model_rect.height() * 0.22,
                ),
            ),
            _ => (
                pos2(
                    model_rect.left() + model_rect.width() * 0.06,
                    model_rect.center().y,
                ),
                pos2(
                    model_rect.right() - model_rect.width() * 0.06,
                    model_rect.center().y,
                ),
            ),
        };
        let mut pts = build_pipe_route(p0, p1, &kit.value);
        if (kit.control_flags & FLAG_REVERSE_FLOW) != 0 {
            pts.reverse();
        }
        let pipe_w = if kit.control_size > 0.5 {
            (kit.control_size * scale).clamp(3.0, 28.0)
        } else {
            (model_rect.height() * 0.22).clamp(4.0, 24.0)
        };
        // Standalone PipeFlow shows an outlet arrow unless explicitly disabled via a connected-style flag bit
        let show_arrow = (kit.control_flags & FLAG_SHOW_ARROW) != 0 || kit.control_flags == 0;
        draw_styled_pipe_polyline(
            painter,
            &pts,
            &kit.unit,
            pipe_w,
            scale,
            phase.abs(),
            PipeDrawOptions {
                animate: kit.animate_enabled,
                show_arrow,
                arrow_at_end: true,
                hovered: hovered || kit.checked,
            },
            &pal,
        );
    } else {
        if hovered || kit.checked {
            draw_ellipse_filled(
                painter,
                pos2(
                    model_rect.center().x,
                    model_rect.bottom() - model_rect.height() * 0.14,
                ),
                model_rect.width() * 0.38,
                model_rect.height() * 0.16,
                pal.aqua_glow,
                Color32::TRANSPARENT,
                24,
            );
        }

        draw_equipment_icon_25d(
            painter,
            kind,
            model_rect,
            phase.abs(),
            kit.control_ratio,
            kit.animate_enabled,
            &pal,
        );
    }

    if label_h > 0.0 && !label_text.is_empty() {
        let label_rect = Rect::from_min_max(pos2(rect.min.x, rect.max.y - label_h), rect.max);
        draw_node_caption(
            painter,
            label_rect,
            label_text,
            &kit.text_style,
            (kit.control_flags & FLAG_PILL_LABELS) != 0,
            hovered || kit.checked,
            scale,
            alpha,
            &pal,
        );
    }

    clicked_self.then(|| "click".to_owned())
}

#[allow(clippy::too_many_arguments)]
fn draw_node_caption(
    painter: &Painter,
    rect: Rect,
    text: &str,
    base_style: &KitTextStyle,
    pill: bool,
    highlighted: bool,
    scale: f32,
    alpha: f32,
    pal: &Palette25d,
) {
    if pill {
        let char_count = text.chars().count().max(3) as f32;
        let pw = ((base_style.size * 0.92 * char_count + 20.0) * scale).min(rect.width());
        let ph = (base_style.size * 1.55 * scale).min(rect.height());
        let pill_rect = Rect::from_center_size(rect.center(), vec2(pw, ph));
        let radius = ph * 0.48;
        painter.rect_filled(
            pill_rect,
            radius,
            Color32::from_rgba_unmultiplied(10, 26, 58, (205.0 * alpha) as u8),
        );
        painter.rect_stroke(
            pill_rect,
            radius,
            Stroke::new(
                (1.1 * scale).max(0.8),
                if highlighted {
                    pal.aqua_core
                } else {
                    with_alpha(pal.aqua_mid, 0.72)
                },
            ),
            StrokeKind::Inside,
        );
    }
    let mut style = *base_style;
    style.align = KitAlign::Center;
    style.v_align = KitVAlign::Middle;
    if highlighted {
        style.color = 0x7ef9_ffff;
        style.bold = true;
    }
    draw_styled_text_ex(painter, &style, rect, text, scale, alpha, true);
}

struct ChainNodeSpec {
    kind: Equipment25dKind,
    default_label: &'static str,
    pos: [f32; 2],
    size: [f32; 2],
    label_above: bool,
}

const FULL_PLANT_NODES: &[ChainNodeSpec] = &[
    ChainNodeSpec {
        kind: Equipment25dKind::InfluentTank,
        default_label: "进水池",
        pos: [0.145, 0.305],
        size: [0.125, 0.155],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::SubmersiblePump,
        default_label: "潜污泵",
        pos: [0.252, 0.422],
        size: [0.088, 0.165],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::Blower,
        default_label: "鼓风机",
        pos: [0.405, 0.215],
        size: [0.088, 0.135],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::SedimentationTank,
        default_label: "沉淀池",
        pos: [0.415, 0.495],
        size: [0.145, 0.145],
        label_above: true,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::ClarifierTank,
        default_label: "澄清池",
        pos: [0.552, 0.342],
        size: [0.148, 0.150],
        label_above: true,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::SubmersibleMixer,
        default_label: "潜水搅拌器",
        pos: [0.688, 0.268],
        size: [0.085, 0.155],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::GateValve,
        default_label: "闸阀",
        pos: [0.648, 0.448],
        size: [0.072, 0.115],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::MbrMembrane,
        default_label: "MBR膜组件",
        pos: [0.752, 0.495],
        size: [0.095, 0.195],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::Blower,
        default_label: "鼓风机",
        pos: [0.905, 0.388],
        size: [0.088, 0.135],
        label_above: true,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::CoolingTower,
        default_label: "冷却塔",
        pos: [0.588, 0.595],
        size: [0.118, 0.185],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::DosingTank,
        default_label: "加药罐",
        pos: [0.865, 0.598],
        size: [0.098, 0.185],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::MeteringPump,
        default_label: "计量泵",
        pos: [0.952, 0.518],
        size: [0.078, 0.125],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::UvDisinfection,
        default_label: "UV消毒器",
        pos: [0.718, 0.725],
        size: [0.135, 0.135],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::HorizontalTank,
        default_label: "储蓄罐",
        pos: [0.858, 0.835],
        size: [0.132, 0.145],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::EffluentTank,
        default_label: "出水口",
        pos: [0.585, 0.845],
        size: [0.138, 0.155],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::SolarPowerStation,
        default_label: "太阳能发电站",
        pos: [0.275, 0.648],
        size: [0.145, 0.165],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::PowerCabinet,
        default_label: "配电站",
        pos: [0.422, 0.752],
        size: [0.085, 0.175],
        label_above: false,
    },
];

const FULL_PLANT_PIPES: &[&[[f32; 2]]] = &[
    // 进水池 -> 潜污泵 -> 沉淀池 (exact node centers — zero gap)
    &[[0.145, 0.305], [0.252, 0.422], [0.415, 0.495]],
    // 沉淀池 -> 澄清池
    &[[0.415, 0.495], [0.552, 0.342]],
    // 鼓风机-1 -> 澄清池
    &[[0.405, 0.215], [0.552, 0.342]],
    // 澄清池 -> 潜水搅拌器
    &[[0.552, 0.342], [0.688, 0.268]],
    // 澄清池 -> 闸阀 -> MBR膜组件
    &[[0.552, 0.342], [0.648, 0.448], [0.752, 0.495]],
    // 鼓风机-2 -> MBR膜组件
    &[[0.905, 0.388], [0.752, 0.495]],
    // MBR膜组件 -> 加药罐
    &[[0.752, 0.495], [0.865, 0.598]],
    // 计量泵 -> 加药罐
    &[[0.952, 0.518], [0.865, 0.598]],
    // 加药罐 -> UV消毒器
    &[[0.865, 0.598], [0.718, 0.725]],
    // 冷却塔 -> UV消毒器
    &[[0.588, 0.595], [0.718, 0.725]],
    // UV消毒器 -> 储蓄罐
    &[[0.718, 0.725], [0.858, 0.835]],
    // UV消毒器 -> 出水口
    &[[0.718, 0.725], [0.585, 0.845]],
];

const COMPACT_CHAIN_NODES: &[ChainNodeSpec] = &[
    ChainNodeSpec {
        kind: Equipment25dKind::InfluentTank,
        default_label: "进水池",
        pos: [0.115, 0.615],
        size: [0.145, 0.195],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::SubmersiblePump,
        default_label: "潜污泵",
        pos: [0.248, 0.665],
        size: [0.095, 0.205],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::Blower,
        default_label: "鼓风机",
        pos: [0.342, 0.395],
        size: [0.098, 0.165],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::ClarifierTank,
        default_label: "曝气池",
        pos: [0.495, 0.455],
        size: [0.165, 0.185],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::SedimentationTank,
        default_label: "沉淀池",
        pos: [0.392, 0.692],
        size: [0.168, 0.185],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::MbrMembrane,
        default_label: "MBR膜组件",
        pos: [0.578, 0.675],
        size: [0.115, 0.245],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::DosingTank,
        default_label: "加药罐",
        pos: [0.805, 0.505],
        size: [0.112, 0.225],
        label_above: false,
    },
    ChainNodeSpec {
        kind: Equipment25dKind::UvDisinfection,
        default_label: "UV消毒器",
        pos: [0.752, 0.715],
        size: [0.155, 0.175],
        label_above: false,
    },
];

const COMPACT_CHAIN_PIPES: &[&[[f32; 2]]] = &[
    // 进水池 -> 潜污泵 -> 沉淀池 (exact node centers — zero gap)
    &[[0.115, 0.615], [0.248, 0.665], [0.392, 0.692]],
    // 鼓风机 -> 曝气池
    &[[0.342, 0.395], [0.495, 0.455]],
    // 曝气池 -> 沉淀池
    &[[0.495, 0.455], [0.392, 0.692]],
    // 沉淀池 -> MBR膜组件 -> UV消毒器
    &[[0.392, 0.692], [0.578, 0.675], [0.752, 0.715]],
    // 加药罐 -> UV消毒器
    &[[0.805, 0.505], [0.752, 0.585], [0.752, 0.715]],
    // UV消毒器 -> 达标排放出口
    &[[0.752, 0.715], [0.925, 0.718]],
];

/// Paints the full 2.5D animated wastewater process chain topology (`KitKind::ProcessChain25d`).
#[allow(clippy::too_many_arguments)]
pub(crate) fn draw_process_chain_25d(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    pointer: Option<KitPointer>,
    elapsed_sec: f64,
) -> Option<String> {
    draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);

    let pal = Palette25d::new(kit.mask_color, alpha);
    let speed = (kit.animation_speed.max(1.0) / 15.0).clamp(0.1, 6.0);
    let phase = (elapsed_sec as f32) * speed;
    let is_compact = kit.subtext.trim().eq_ignore_ascii_case("compact");

    let show_grid = (kit.control_flags & FLAG_SHOW_GRID) != 0;
    let show_labels = (kit.control_flags & FLAG_SHOW_LABELS) != 0;
    let show_callouts = (kit.control_flags & FLAG_SHOW_CALLOUTS) != 0 || !kit.kpi_items.is_empty();
    let show_power = (kit.control_flags & FLAG_SHOW_POWER_LINE) != 0 && !is_compact;
    let pill_labels = (kit.control_flags & FLAG_PILL_LABELS) != 0 || is_compact;

    if show_grid {
        draw_iso_grid_backdrop(
            painter,
            rect,
            scale,
            alpha,
            phase,
            kit.animate_enabled,
            &pal,
        );
    }

    let map_pt = |uv: [f32; 2]| -> Pos2 {
        pos2(
            rect.left() + rect.width() * uv[0],
            rect.top() + rect.height() * uv[1],
        )
    };

    // 1. Isometric Influent -> Solar -> Substation -> Effluent cyan power conduit (full mode)
    if show_power {
        let power_pts = [
            map_pt([0.145, 0.305]),
            map_pt([0.048, 0.448]),
            map_pt([0.275, 0.648]),
            map_pt([0.422, 0.752]),
            map_pt([0.502, 0.722]),
            map_pt([0.585, 0.845]),
        ];
        draw_power_conduit_25d(painter, &power_pts, scale, phase, kit.animate_enabled, &pal);
    }

    // 2. 3D-shaded process pipelines with animated cyan fluid slugs
    let pipes = if is_compact {
        COMPACT_CHAIN_PIPES
    } else {
        FULL_PLANT_PIPES
    };
    let pipe_w = (rect.width().min(rect.height()) * 0.012).clamp(3.0 * scale, 12.0 * scale);
    for (p_idx, seg) in pipes.iter().enumerate() {
        let pts: Vec<Pos2> = seg.iter().copied().map(map_pt).collect();
        draw_pipe_25d(
            painter,
            &pts,
            pipe_w,
            phase + p_idx as f32 * 0.21,
            kit.animate_enabled,
            &pal,
        );
    }

    // Outlet glowing cyan arrow in compact showcase mode
    if is_compact {
        let tip = map_pt([0.942, 0.716]);
        let base = map_pt([0.908, 0.718]);
        let ah = pipe_w * 1.35;
        let mut arrow = Mesh::default();
        push_quad(
            &mut arrow,
            [
                pos2(base.x, tip.y - ah),
                tip,
                pos2(base.x, tip.y + ah),
                pos2(base.x + ah * 0.35, tip.y),
            ],
            [pal.aqua_mid, pal.aqua_core, pal.aqua_mid, pal.aqua_core],
        );
        painter.add(Shape::mesh(arrow));
    }

    // 3. Equipment nodes sorted back-to-front by vertical screen coordinate
    let specs = if is_compact {
        COMPACT_CHAIN_NODES
    } else {
        FULL_PLANT_NODES
    };
    let mut order: Vec<usize> = (0..specs.len()).collect();
    order.sort_by(|&a, &b| specs[a].pos[1].total_cmp(&specs[b].pos[1]));

    let mut command = None;
    for idx in order {
        let spec = &specs[idx];
        let custom_item: Option<&KitItem> = kit.items.get(idx);
        let center = map_pt(spec.pos);
        let nw = (rect.width() * spec.size[0]).max(24.0 * scale);
        let nh = (rect.height() * spec.size[1]).max(24.0 * scale);
        let node_rect = Rect::from_center_size(center, vec2(nw, nh));

        let hovered = pointer
            .and_then(|p| p.position)
            .is_some_and(|pos| node_rect.contains(pos));
        let selected = custom_item.is_some_and(|it| it.selected)
            || (kit.show_selected && kit.active_index == idx);

        if hovered || selected {
            draw_ellipse_filled(
                painter,
                pos2(center.x, node_rect.bottom() - nh * 0.14),
                nw * 0.46,
                nh * 0.18,
                if selected {
                    with_alpha(pal.aqua_mid, 0.42)
                } else {
                    pal.aqua_glow
                },
                Color32::TRANSPARENT,
                24,
            );
            draw_ellipse_stroke(
                painter,
                pos2(center.x, node_rect.bottom() - nh * 0.14),
                nw * 0.42,
                nh * 0.16,
                Stroke::new((1.3 * scale).max(0.9), pal.aqua_core),
                24,
            );
        }

        let node_pal = if let Some(item) = custom_item
            && item.color != 0
        {
            Palette25d::new(item.color, alpha)
        } else {
            pal
        };
        let node_ratio = custom_item
            .filter(|it| it.ratio >= 0.0)
            .map_or(kit.control_ratio, |it| it.ratio);

        draw_equipment_icon_25d(
            painter,
            spec.kind,
            node_rect,
            phase + idx as f32 * 0.37,
            node_ratio,
            kit.animate_enabled,
            &node_pal,
        );

        if show_labels {
            let label = custom_item
                .map(|it| it.label.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(spec.default_label);
            let lh = (kit.text_style.size * 1.65 * scale).clamp(16.0 * scale, 32.0 * scale);
            let lw = nw.max(96.0 * scale);
            let label_center_y = if spec.label_above && !is_compact {
                node_rect.top() - lh * 0.35
            } else {
                node_rect.bottom() + lh * 0.38
            };
            let label_rect = Rect::from_center_size(pos2(center.x, label_center_y), vec2(lw, lh));
            draw_node_caption(
                painter,
                label_rect,
                label,
                &kit.text_style,
                pill_labels,
                hovered || selected,
                scale,
                alpha,
                &node_pal,
            );
        }

        if hovered && pointer.is_some_and(|p| p.clicked) {
            command = Some(format!("item:{idx}"));
        }
    }

    // 4. Floating 2.5D glass-neon HUD callout cards with glowing cyan leader lines
    if show_callouts {
        draw_floating_callouts_25d(painter, kit, rect, is_compact, scale, alpha, &pal);
    }

    if command.is_none()
        && pointer.is_some_and(|p| p.clicked && p.position.is_some_and(|pos| rect.contains(pos)))
    {
        return Some("click".to_owned());
    }
    command
}

#[allow(clippy::too_many_arguments)]
fn draw_floating_callouts_25d(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    is_compact: bool,
    scale: f32,
    alpha: f32,
    pal: &Palette25d,
) {
    const SLOTS_COMPACT: &[([f32; 2], [f32; 2])] = &[
        ([0.145, 0.235], [0.115, 0.525]),
        ([0.658, 0.215], [0.535, 0.415]),
        ([0.892, 0.215], [0.815, 0.425]),
    ];
    const SLOTS_FULL: &[([f32; 2], [f32; 2])] = &[
        ([0.145, 0.145], [0.145, 0.255]),
        ([0.552, 0.125], [0.552, 0.265]),
        ([0.855, 0.165], [0.752, 0.395]),
    ];
    const DEFAULTS: &[(&str, &str)] = &[
        ("进水流量", "860 m³/h"),
        ("COD出水", "42 mg/L"),
        ("设备在线率", "93%"),
    ];

    let slots = if is_compact {
        SLOTS_COMPACT
    } else {
        SLOTS_FULL
    };
    let count = if kit.kpi_items.is_empty() {
        DEFAULTS.len()
    } else {
        kit.kpi_items.len().min(slots.len())
    };

    let title_style = kit.kpi_title_style.unwrap_or(KitTextStyle {
        size: 13.0,
        color: 0xcbd5_e1ff,
        align: KitAlign::Left,
        v_align: KitVAlign::Middle,
        ..KitTextStyle::default()
    });
    let val_style = kit.kpi_value_style.unwrap_or(KitTextStyle {
        size: 24.0,
        color: 0xf8fa_fcff,
        bold: true,
        align: KitAlign::Left,
        v_align: KitVAlign::Middle,
        glow_color: 0x22d3_ee88,
        glow_blur: 6.0,
        ..KitTextStyle::default()
    });

    for i in 0..count {
        let (card_uv, target_uv) = slots[i];
        let (label, value) = if let Some(item) = kit.kpi_items.get(i) {
            (item.label.as_str(), item.value.as_str())
        } else {
            DEFAULTS[i]
        };
        let card_w = (196.0 * scale).min(rect.width() * 0.20).max(110.0 * scale);
        let card_h = (76.0 * scale).min(rect.height() * 0.14).max(46.0 * scale);
        let card_c = pos2(
            rect.left() + rect.width() * card_uv[0],
            rect.top() + rect.height() * card_uv[1],
        );
        let target_p = pos2(
            rect.left() + rect.width() * target_uv[0],
            rect.top() + rect.height() * target_uv[1],
        );
        let card_rect = Rect::from_center_size(card_c, vec2(card_w, card_h));

        // Leader line from card bottom to equipment anchor
        let anchor_start = pos2(card_rect.center().x, card_rect.bottom());
        let elbow = pos2(
            anchor_start.x,
            anchor_start.y + (target_p.y - anchor_start.y) * 0.45,
        );
        painter.add(Shape::line(
            vec![anchor_start, elbow, target_p],
            Stroke::new((1.3 * scale).max(0.9), with_alpha(pal.aqua_mid, 0.80)),
        ));
        painter.circle_filled(anchor_start, (3.2 * scale).max(1.8), pal.aqua_core);
        painter.circle_filled(target_p, (4.5 * scale).max(2.2), pal.aqua_glow);
        painter.circle_filled(target_p, (2.2 * scale).max(1.2), pal.aqua_core);

        // Glass-neon card body
        let r = (10.0 * scale).min(card_h * 0.24);
        painter.rect_filled(
            card_rect,
            r,
            Color32::from_rgba_unmultiplied(11, 28, 68, (218.0 * alpha) as u8),
        );
        painter.rect_stroke(
            card_rect,
            r,
            Stroke::new((1.4 * scale).max(1.0), pal.aqua_mid),
            StrokeKind::Inside,
        );
        // Corner neon flare highlight
        painter.line_segment(
            [
                pos2(card_rect.left() + r, card_rect.top()),
                pos2(card_rect.left() + card_w * 0.42, card_rect.top()),
            ],
            Stroke::new((2.2 * scale).max(1.2), pal.aqua_core),
        );

        // Left glowing icon badge
        let badge_s = (card_h * 0.56).max(22.0 * scale);
        let badge_rect = Rect::from_center_size(
            pos2(card_rect.left() + badge_s * 0.72, card_rect.center().y),
            vec2(badge_s, badge_s),
        );
        painter.rect_filled(
            badge_rect,
            (7.0 * scale).min(badge_s * 0.25),
            Color32::from_rgba_unmultiplied(20, 62, 136, (220.0 * alpha) as u8),
        );
        painter.circle_filled(badge_rect.center(), badge_s * 0.22, pal.aqua_core);

        // Right text column
        let text_left = badge_rect.right() + 10.0 * scale;
        let text_w = (card_rect.right() - text_left - 8.0 * scale).max(24.0);
        let t_rect = Rect::from_min_size(
            pos2(text_left, card_rect.top() + card_h * 0.14),
            vec2(text_w, card_h * 0.32),
        );
        let v_rect = Rect::from_min_size(
            pos2(text_left, card_rect.top() + card_h * 0.46),
            vec2(text_w, card_h * 0.42),
        );
        draw_styled_text_ex(painter, &title_style, t_rect, label, scale, alpha, true);
        draw_styled_text_ex(painter, &val_style, v_rect, value, scale, alpha, true);
    }
}

#[cfg(test)]
mod tests {
    use rustc_hash::FxHashMap;

    use bevy_egui::egui::{self, LayerId, Pos2, Rect, pos2, vec2};

    use super::{
        Equipment25dKind, FLAG_REVERSE_FLOW, FLAG_SHOW_ARROW, FLAG_SHOW_CALLOUTS, FLAG_SHOW_GRID,
        FLAG_SHOW_LABELS, FLAG_SHOW_POWER_LINE, PipeEndpointRect, build_pipe_route,
        connected_pipe_endpoints, draw_connected_pipe_25d, has_equipment_label_band,
        is_25d_equipment_body,
    };
    use crate::model::{KitItem, KitKind, KitVisual};
    use crate::paint::{KitPointer, draw_with_time};

    #[test]
    fn all_28_equipment_25d_variants_paint_and_animate_cleanly() {
        let ctx = egui::Context::default();
        let textures = FxHashMap::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(220.0, 220.0));

        ctx.begin_pass(egui::RawInput::default());
        let painter = ctx.layer_painter(LayerId::background());
        for idx in 0..28 {
            let kit = KitVisual {
                kind: KitKind::ProcessEquipment25d,
                active_index: idx,
                animate_enabled: true,
                animation_speed: 18.0,
                control_flags: FLAG_SHOW_LABELS,
                control_ratio: 0.65,
                ..KitVisual::default()
            };
            let cmd = draw_with_time(
                &painter,
                &kit,
                rect,
                1.0,
                1.0,
                &textures,
                Some(KitPointer {
                    position: Some(pos2(110.0, 110.0)),
                    clicked: true,
                }),
                2.5,
            );
            assert_eq!(cmd.as_deref(), Some("click"));
            assert_eq!(Equipment25dKind::from_index(idx) as usize, idx);
        }
        let mut output = ctx.end_pass();
        assert!(
            !output.shapes.is_empty(),
            "expected non-empty egui shapes for 28 2.5D equipment variants"
        );
        output.textures_delta.clear();
    }

    #[test]
    fn process_chain_25d_full_and_compact_emit_node_clicks_and_callouts() {
        let ctx = egui::Context::default();
        let textures = FxHashMap::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(1200.0, 720.0));

        ctx.begin_pass(egui::RawInput::default());
        let painter = ctx.layer_painter(LayerId::background());

        let full_kit = KitVisual {
            kind: KitKind::ProcessChain25d,
            subtext: "full".to_owned(),
            animate_enabled: true,
            control_flags: FLAG_SHOW_GRID | FLAG_SHOW_LABELS | FLAG_SHOW_POWER_LINE,
            ..KitVisual::default()
        };
        // Click directly over node 0 (`进水池` at [0.145, 0.305])
        let click_influent = KitPointer {
            position: Some(pos2(1200.0 * 0.145, 720.0 * 0.305)),
            clicked: true,
        };
        let cmd = draw_with_time(
            &painter,
            &full_kit,
            rect,
            1.0,
            1.0,
            &textures,
            Some(click_influent),
            1.75,
        );
        assert_eq!(cmd.as_deref(), Some("item:0"));

        let compact_kit = KitVisual {
            kind: KitKind::ProcessChain25d,
            subtext: "compact".to_owned(),
            animate_enabled: true,
            control_flags: FLAG_SHOW_GRID | FLAG_SHOW_LABELS | FLAG_SHOW_CALLOUTS,
            kpi_items: vec![
                KitItem {
                    label: "进水流量".to_owned(),
                    value: "860 m³/h".to_owned(),
                    ..KitItem::default()
                },
                KitItem {
                    label: "COD出水".to_owned(),
                    value: "42 mg/L".to_owned(),
                    ..KitItem::default()
                },
            ],
            ..KitVisual::default()
        };
        let _ = draw_with_time(&painter, &compact_kit, rect, 1.0, 1.0, &textures, None, 3.2);
        let mut output = ctx.end_pass();
        assert!(output.shapes.len() > 50);
        output.textures_delta.clear();
    }

    #[test]
    fn connected_pipe_25d_routes_styles_and_click_hit_testing() {
        let mut pipe = KitVisual {
            kind: KitKind::ProcessEquipment25d,
            subtext: "pipe-flow".to_owned(),
            weather_city: "eq-influent".to_owned(),
            weather_condition: "eq-pump".to_owned(),
            weather_temp: "auto".to_owned(),
            weather_wind: "auto".to_owned(),
            value: "iso".to_owned(),
            unit: "water".to_owned(),
            control_size: 10.0,
            animate_enabled: true,
            control_flags: FLAG_SHOW_ARROW | FLAG_SHOW_LABELS,
            text: "860 m³/h".to_owned(),
            ..KitVisual::default()
        };
        assert_eq!(
            connected_pipe_endpoints(&pipe),
            Some(("eq-influent", "eq-pump"))
        );
        assert!(!is_25d_equipment_body(&pipe));
        assert!(!has_equipment_label_band(&pipe));

        let pump = KitVisual {
            kind: KitKind::ProcessEquipment25d,
            subtext: "submersible-pump".to_owned(),
            control_flags: FLAG_SHOW_LABELS,
            ..KitVisual::default()
        };
        assert_eq!(connected_pipe_endpoints(&pump), None);
        assert!(is_25d_equipment_body(&pump));
        assert!(has_equipment_label_band(&pump));

        // Verify every route mode generates valid connected polylines
        let p0 = pos2(120.0, 200.0);
        let p1 = pos2(420.0, 360.0);
        assert_eq!(build_pipe_route(p0, p1, "straight").len(), 2);
        assert_eq!(build_pipe_route(p0, p1, "iso").len(), 3);
        assert_eq!(build_pipe_route(p0, p1, "iso-alt").len(), 3);
        assert_eq!(build_pipe_route(p0, p1, "ortho-h").len(), 3);
        assert_eq!(build_pipe_route(p0, p1, "ortho-v").len(), 3);
        assert_eq!(build_pipe_route(p0, p1, "curve").len(), 25);

        let ctx = egui::Context::default();
        let from_ep = PipeEndpointRect {
            rect: Rect::from_min_size(pos2(80.0, 140.0), vec2(140.0, 160.0)),
            is_equipment: true,
            has_label_band: true,
        };
        let to_ep = PipeEndpointRect {
            rect: Rect::from_min_size(pos2(380.0, 260.0), vec2(140.0, 160.0)),
            is_equipment: true,
            has_label_band: true,
        };
        ctx.begin_pass(egui::RawInput::default());
        let painter = ctx.layer_painter(LayerId::background());

        for style in ["water", "power", "dual"] {
            for mode in ["straight", "iso", "iso-alt", "ortho-h", "ortho-v", "curve"] {
                pipe.unit = style.to_owned();
                pipe.value = mode.to_owned();
                let _ =
                    draw_connected_pipe_25d(&painter, &pipe, from_ep, to_ep, 1.0, 1.0, None, 1.2);
            }
        }

        // Click directly on the midpoint of a straight reverse-flow pipe
        pipe.unit = "water".to_owned();
        pipe.value = "straight".to_owned();
        pipe.control_flags = FLAG_SHOW_ARROW | FLAG_REVERSE_FLOW;
        let mid_click = KitPointer {
            position: Some(pos2(300.0, 275.0)),
            clicked: true,
        };
        let hit = draw_connected_pipe_25d(
            &painter,
            &pipe,
            from_ep,
            to_ep,
            1.0,
            1.0,
            Some(mid_click),
            2.1,
        );
        assert_eq!(hit.as_deref(), Some("click"));

        let mut output = ctx.end_pass();
        assert!(output.shapes.len() > 20);
        output.textures_delta.clear();
    }

    #[test]
    fn connected_pipe_25d_guards_non_positive_and_non_finite_scale_without_panic_or_nan() {
        use bevy_egui::egui::Shape;

        let mut pipe = KitVisual {
            kind: KitKind::ProcessEquipment25d,
            subtext: "pipe-flow".to_owned(),
            weather_city: "eq-influent".to_owned(),
            weather_condition: "eq-pump".to_owned(),
            weather_temp: "auto".to_owned(),
            weather_wind: "auto".to_owned(),
            value: "iso".to_owned(),
            unit: "power".to_owned(),
            control_size: f32::NAN,
            animation_speed: f32::INFINITY,
            animate_enabled: true,
            control_flags: FLAG_SHOW_ARROW | FLAG_SHOW_LABELS,
            text: "860 m³/h".to_owned(),
            ..KitVisual::default()
        };
        pipe.text_style.size = f32::NAN;

        let from_ep = PipeEndpointRect {
            rect: Rect::from_min_size(pos2(80.0, 140.0), vec2(140.0, 160.0)),
            is_equipment: true,
            has_label_band: true,
        };
        let to_ep = PipeEndpointRect {
            rect: Rect::from_min_size(pos2(380.0, 260.0), vec2(140.0, 160.0)),
            is_equipment: true,
            has_label_band: true,
        };

        let ctx = egui::Context::default();
        ctx.begin_pass(egui::RawInput::default());
        let painter = ctx.layer_painter(LayerId::background());

        for scale in [f32::NAN, f32::INFINITY, 0.0, -1.5] {
            for style in ["water", "power", "dual"] {
                pipe.unit = style.to_owned();
                let hit = draw_connected_pipe_25d(
                    &painter,
                    &pipe,
                    from_ep,
                    to_ep,
                    scale,
                    f32::NAN,
                    None,
                    f64::NAN,
                );
                assert_eq!(hit, None);
            }
        }

        // Also verify valid positive scale with non-finite alpha/control_size/text_style.size/elapsed
        let hit = draw_connected_pipe_25d(
            &painter,
            &pipe,
            from_ep,
            to_ep,
            1.0,
            f32::NAN,
            None,
            f64::NAN,
        );
        assert_eq!(hit, None);

        let mut output = ctx.end_pass();
        for clipped in &output.shapes {
            assert!(clipped.clip_rect.is_finite());
            match &clipped.shape {
                Shape::Mesh(mesh) => {
                    assert!(mesh.vertices.iter().all(|v| v.pos.is_finite()));
                }
                Shape::Path(path) => {
                    assert!(path.points.iter().all(|p| p.is_finite()));
                    assert!(path.stroke.width.is_finite());
                }
                Shape::Text(text) => {
                    assert!(text.pos.is_finite());
                }
                other => {
                    assert!(other.visual_bounding_rect().is_finite());
                }
            }
        }
        output.textures_delta.clear();
    }
}
