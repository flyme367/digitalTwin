//! 3D Military Plotting procedural tactical symbology (`F12.9`, `P39`).

use bevy::{
    asset::RenderAssetUsages,
    mesh::{Indices, PrimitiveTopology},
    prelude::*,
};
use digitaltwin_scene::TwinNodePayload;

use crate::{
    postfx::parse_hex_color,
    scene3d::{NodeSpawnContext, TwinSceneEntity},
};

use std::f32::consts::PI;

use super::{
    apply_shadow_flags, compute_points_bounds, filter_finite_vec3, finite_clamp,
    flyline_fence::smooth_polyline, pipeline_streamer::build_extruded_polygon_mesh, prop_bool,
    prop_f32, prop_points_vec3, prop_str, queue_chinese_comma_diagnostics,
    resolve_color_with_alpha, spawn_plotting_root, transform_bounds_to_world,
};

/// Pulse/growth animation component attached to animated `MilitaryPlot` symbols.
#[derive(Component, Debug, Clone)]
pub struct MilitaryPlotAnim {
    /// Elapsed animation phase in seconds.
    pub phase: f32,
    /// Fill material handle for subtle pulse modulation.
    pub material: Handle<StandardMaterial>,
    /// Base linear emissive color.
    pub base_emissive: LinearRgba,
}

fn dir_perp_xz(from: Vec3, to: Vec3) -> (Vec3, Vec3) {
    let dir = Vec3::new(to.x - from.x, 0.0, to.z - from.z).normalize_or(Vec3::X);
    let perp = Vec3::new(-dir.z, 0.0, dir.x);
    (dir, perp)
}

fn third_point(start: Vec3, end: Vec3, angle: f32, distance: f32, clock_wise: bool) -> Vec3 {
    let (dir, _) = dir_perp_xz(start, end);
    let signed = if clock_wise { -angle } else { angle };
    let (s, c) = signed.sin_cos();
    let rotated = Vec3::new(dir.x * c - dir.z * s, 0.0, dir.x * s + dir.z * c);
    end + rotated * distance
}

fn two_point_arrow_contour(
    pts: &[Vec3],
    tail_factor: f32,
    neck_factor: f32,
    head_factor: f32,
    head_angle: f32,
    neck_angle: f32,
    swallow_tail: bool,
) -> Vec<Vec3> {
    let p0 = pts[0];
    let p1 = pts[pts.len() - 1];
    let len = Vec2::new(p1.x - p0.x, p1.z - p0.z).length().max(1.0);
    let tail_w = len * tail_factor;
    let neck_w = len * neck_factor;
    let head_w = len * head_factor;
    let right_tail = third_point(p1, p0, PI * 0.5, tail_w, true);
    let left_tail = third_point(p1, p0, PI * 0.5, tail_w, false);
    let head_r = third_point(p0, p1, head_angle, head_w, false);
    let head_l = third_point(p0, p1, head_angle, head_w, true);
    let neck_r = third_point(p0, p1, neck_angle, neck_w, false);
    let neck_l = third_point(p0, p1, neck_angle, neck_w, true);
    if swallow_tail {
        let dir = Vec3::new(p1.x - p0.x, 0.0, p1.z - p0.z).normalize_or(Vec3::X);
        let notch = p0 + dir * tail_w;
        vec![
            right_tail, neck_r, head_r, p1, head_l, neck_l, left_tail, notch,
        ]
    } else {
        vec![right_tail, neck_r, head_r, p1, head_l, neck_l, left_tail]
    }
}

fn attack_arrow_contour(pts: &[Vec3], swallow_tail: bool, plain_tail: bool) -> Vec<Vec3> {
    if pts.len() < 2 {
        return Vec::new();
    }
    if pts.len() == 2 {
        return two_point_arrow_contour(
            pts,
            0.1,
            0.15,
            0.3,
            PI / 7.5,
            PI / 11.0,
            swallow_tail && !plain_tail,
        );
    }
    let tail_l = pts[0];
    let tail_r = pts[1];
    let mid_tail = (tail_l + tail_r) * 0.5;
    let mut spine = Vec::with_capacity(pts.len() + 1);
    spine.push(mid_tail);
    if pts.len() == 3 {
        // Replicate ShanHaiBi's 3-point `x85` curved tactical spine when only 1 tip point is supplied
        let tip = pts[2];
        let chord = mid_tail.distance(tip).max(1.0);
        let (_, perp) = dir_perp_xz(tail_l, tail_r);
        let side_sign = if (tip - mid_tail).dot(perp) >= 0.0 {
            1.0
        } else {
            -1.0
        };
        let bend = mid_tail.lerp(tip, 0.48) + perp * (side_sign * chord * 0.14);
        spine.push(bend);
        spine.push(tip);
    } else {
        spine.extend_from_slice(&pts[2..]);
    }
    let smoothed = smooth_polyline(&spine, false, 12);
    if smoothed.len() < 2 {
        return two_point_arrow_contour(pts, 0.1, 0.18, 0.28, PI / 8.0, PI / 12.0, swallow_tail);
    }
    let len: f32 = smoothed.windows(2).map(|w| w[0].distance(w[1])).sum();
    let base_hw = tail_l.distance(tail_r).max(len * 0.16) * 0.5;
    let tip = smoothed[smoothed.len() - 1];
    let prev = smoothed[smoothed.len() - 2];
    let (tip_dir, tip_perp) = dir_perp_xz(prev, tip);
    let head_len = (len * 0.22).clamp(0.7, 10.0);
    let head_base = tip - tip_dir * head_len;
    let neck_hw = base_hw * 0.48;
    let head_hw = base_hw * 1.35;

    let mut left_side = Vec::with_capacity(smoothed.len());
    let mut right_side = Vec::with_capacity(smoothed.len());
    left_side.push(tail_l);
    right_side.push(tail_r);

    let mut acc = 0.0_f32;
    for i in 1..smoothed.len() - 1 {
        acc += smoothed[i].distance(smoothed[i - 1]);
        let t = (acc / len.max(1e-3)).clamp(0.0, 1.0);
        let (_, perp) = dir_perp_xz(smoothed[i - 1], smoothed[i + 1]);
        let hw = base_hw * (1.0 - 0.52 * t);
        left_side.push(smoothed[i] + perp * hw);
        right_side.push(smoothed[i] - perp * hw);
    }

    let mut contour = Vec::with_capacity(left_side.len() + right_side.len() + 6);
    contour.extend(left_side);
    contour.push(head_base + tip_perp * neck_hw);
    contour.push(head_base + tip_perp * head_hw);
    contour.push(tip);
    contour.push(head_base - tip_perp * head_hw);
    contour.push(head_base - tip_perp * neck_hw);
    for p in right_side.into_iter().rev() {
        contour.push(p);
    }
    if swallow_tail {
        let (dir0, _) = dir_perp_xz(mid_tail, smoothed[1]);
        contour.push(mid_tail + dir0 * (base_hw * 0.65));
    }
    contour
}

fn double_arrow_contour(pts: &[Vec3]) -> Vec<Vec3> {
    if pts.len() >= 4 {
        let p0 = pts[0];
        let p1 = pts[1];
        let p2 = pts[2];
        let p3 = pts[3];
        let p4 = pts.get(4).copied().unwrap_or_else(|| {
            let base_mid = (p0 + p1) * 0.5;
            let tip_mid = (p2 + p3) * 0.5;
            base_mid.lerp(tip_mid, 0.35)
        });
        let left_arm = build_arrow_ribbon_contour(&smooth_polyline(&[p0, p2], false, 4));
        let right_arm = build_arrow_ribbon_contour(&smooth_polyline(&[p1, p3], false, 4));
        let mid_base = (p0 + p1) * 0.5;
        let span = p0.distance(p1).max(2.0);
        let (_, perp) = dir_perp_xz(mid_base, p4);
        let mut combined = Vec::with_capacity(left_arm.len() + right_arm.len() + 4);
        combined.push(p0 - perp * (span * 0.08));
        combined.extend(left_arm.into_iter().take(7));
        combined.push(p4);
        combined.extend(right_arm.into_iter().take(7));
        combined.push(p1 + perp * (span * 0.08));
        return combined;
    }
    let p0 = pts[0];
    let p1 = *pts.last().unwrap_or(&pts[0]);
    let mid = (p0 + p1) * 0.5;
    let (dir, perp) = dir_perp_xz(p0, p1);
    let span = p0.distance(p1).max(2.0);
    let wing = span * 0.32;
    let head_len = span * 0.22;
    let upper_tip = p1 + perp * (wing * 0.65);
    let lower_tip = p1 - perp * (wing * 0.65);
    vec![
        p0 - perp * (wing * 0.22),
        mid - perp * (wing * 0.45),
        lower_tip - dir * head_len - perp * (wing * 0.25),
        lower_tip,
        lower_tip - dir * head_len + perp * (wing * 0.15),
        mid + dir * (span * 0.1),
        upper_tip - dir * head_len - perp * (wing * 0.15),
        upper_tip,
        upper_tip - dir * head_len + perp * (wing * 0.25),
        mid + perp * (wing * 0.45),
        p0 + perp * (wing * 0.22),
    ]
}

fn gathering_place_contour(pts: &[Vec3]) -> Vec<Vec3> {
    let base = if pts.len() >= 3 {
        pts[..3].to_vec()
    } else {
        let p0 = pts[0];
        let p1 = pts[1];
        let mid = (p0 + p1) * 0.5;
        let (_, perp) = dir_perp_xz(p0, p1);
        let r = p0.distance(p1).max(2.0) * 0.45;
        vec![p0, p1, mid + perp * r]
    };
    let mut ring = Vec::with_capacity(base.len() + 1);
    ring.extend_from_slice(&base);
    // Insert midpoint lobes to mimic rounded kidney gathering perimeter.
    let mut expanded = Vec::with_capacity(base.len() * 2);
    let c = (base[0] + base[1] + base[2]) / 3.0;
    for i in 0..base.len() {
        let a = base[i];
        let b = base[(i + 1) % base.len()];
        let mid = (a + b) * 0.5;
        let outward = Vec3::new(mid.x - c.x, 0.0, mid.z - c.z).normalize_or(Vec3::Z);
        let bulge = a.distance(b) * 0.18;
        expanded.push(a);
        expanded.push(mid + outward * bulge);
    }
    smooth_polyline(&expanded, true, 5)
}

/// Generates a 2D/3D XZ tactical polygon contour for a military symbol kind.
#[must_use]
pub fn build_military_symbol_contour(symbol_kind: &str, control_points: &[Vec3]) -> Vec<Vec3> {
    let kind = symbol_kind.trim().to_ascii_lowercase();
    let finite_pts = filter_finite_vec3(control_points);
    let pts: Vec<Vec3> = if finite_pts.len() >= 2 {
        finite_pts
    } else {
        vec![Vec3::new(-4.0, 0.0, 0.0), Vec3::new(4.0, 0.0, 0.0)]
    };

    match kind.as_str() {
        "military-gathering-place" | "assembly-area" => gathering_place_contour(&pts),
        "military-close-curve" | "defense-zone" => {
            if pts.len() >= 3 {
                return smooth_polyline(&pts, true, 5);
            }
            let c = (pts[0] + pts[1]) * 0.5;
            let r = (pts[0].distance(pts[1]) * 0.5).max(1.5);
            (0..16)
                .map(|i| {
                    let a = (i as f32 / 16.0) * std::f32::consts::TAU;
                    let (s, cs) = a.sin_cos();
                    Vec3::new(c.x + cs * r, c.y, c.z + s * r * 0.75)
                })
                .collect()
        }
        "military-double-arrow" | "pincer-arrow" => double_arrow_contour(&pts),
        "military-attack-arrow" | "curved-arrow" | "attack-arrow" => {
            attack_arrow_contour(&pts, false, false)
        }
        "military-attack-arrow-yw" => attack_arrow_contour(&pts, true, false),
        "military-attack-arrow-pw" => attack_arrow_contour(&pts, false, true),
        "military-fine-arrow" => {
            two_point_arrow_contour(&pts, 0.1, 0.2, 0.25, PI / 8.5, PI / 13.0, false)
        }
        "military-fine-arrow-yw" => {
            two_point_arrow_contour(&pts, 0.1, 0.2, 0.25, PI / 8.5, PI / 13.0, true)
        }
        "military-straight-arrow" => {
            two_point_arrow_contour(&pts, 0.05, 0.1, 0.15, PI * 0.25, PI * 0.17741, false)
        }
        _ => build_arrow_ribbon_contour(&pts),
    }
}

fn build_arrow_ribbon_contour(spine: &[Vec3]) -> Vec<Vec3> {
    if spine.len() < 2 || !spine.iter().all(|p| p.is_finite()) {
        return Vec::new();
    }
    let raw_len: f32 = spine.windows(2).map(|w| w[0].distance(w[1])).sum();
    let total_len = if raw_len.is_finite() {
        raw_len
    } else {
        return Vec::new();
    };
    let shaft_hw = (total_len * 0.08).clamp(0.25, 3.0);
    let head_hw = shaft_hw * 2.2;
    let head_len = (total_len * 0.24).clamp(0.6, 8.0);

    let tip = *spine.last().unwrap_or(&spine[0]);
    let prev_tip = spine[spine.len() - 2];
    let tip_dir = (tip - prev_tip).normalize_or(Vec3::X);
    let head_base = tip - tip_dir * head_len;

    let mut left_side = Vec::with_capacity(spine.len());
    let mut right_side = Vec::with_capacity(spine.len());

    let mut acc = 0.0_f32;
    for (i, &p) in spine.iter().enumerate() {
        if i > 0 {
            acc += p.distance(spine[i - 1]);
        }
        if i + 1 == spine.len() {
            break;
        }
        let dir = (spine[i + 1] - p).normalize_or(Vec3::X);
        let perp = Vec3::new(-dir.z, 0.0, dir.x);
        let taper = 1.0 - 0.35 * (acc / total_len.max(1e-3));
        let hw = shaft_hw * taper;
        left_side.push(p + perp * hw);
        right_side.push(p - perp * hw);
    }

    let tip_perp = Vec3::new(-tip_dir.z, 0.0, tip_dir.x);
    let mut contour = Vec::with_capacity(left_side.len() + right_side.len() + 5);
    contour.extend(left_side);
    contour.push(head_base + tip_perp * shaft_hw * 0.75);
    contour.push(head_base + tip_perp * head_hw);
    contour.push(tip);
    contour.push(head_base - tip_perp * head_hw);
    contour.push(head_base - tip_perp * shaft_hw * 0.75);
    for p in right_side.into_iter().rev() {
        contour.push(p);
    }
    contour
}

/// Builds a closed perimeter stroke ribbon mesh around `contour` at elevation `y_offset`.
#[must_use]
pub fn build_outline_stroke_mesh(
    contour: &[Vec3],
    stroke_width: f32,
    y_offset: f32,
) -> Option<Mesh> {
    if contour.len() < 3 || !contour.iter().all(|p| p.is_finite()) {
        return None;
    }
    let hw = finite_clamp(stroke_width * 0.5, 0.125, 0.02, 2.0);
    let y_off = if y_offset.is_finite() { y_offset } else { 0.0 };
    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut normals: Vec<[f32; 3]> = Vec::new();
    let mut uvs: Vec<[f32; 2]> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();

    let n = contour.len();
    for i in 0..=n {
        let curr = contour[i % n];
        let next = contour[(i + 1) % n];
        let prev = contour[(i + n - 1) % n];
        let d0 = (curr - prev).normalize_or(Vec3::X);
        let d1 = (next - curr).normalize_or(Vec3::X);
        let tangent = (d0 + d1).normalize_or(d1);
        let out_n = Vec3::new(-tangent.z, 0.0, tangent.x).normalize_or(Vec3::Z);
        let c = Vec3::new(curr.x, curr.y + y_off, curr.z);
        let base = positions.len() as u32;
        positions.push((c - out_n * hw).into());
        positions.push((c + out_n * hw).into());
        normals.push([0.0, 1.0, 0.0]);
        normals.push([0.0, 1.0, 0.0]);
        let u = i as f32 / n as f32;
        uvs.push([u, 0.0]);
        uvs.push([u, 1.0]);
        if i > 0 {
            let p_base = base - 2;
            indices.extend_from_slice(&[p_base, base, p_base + 1, p_base + 1, base, base + 1]);
        }
    }

    Some(
        Mesh::new(
            PrimitiveTopology::TriangleList,
            RenderAssetUsages::default(),
        )
        .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, positions)
        .with_inserted_attribute(Mesh::ATTRIBUTE_NORMAL, normals)
        .with_inserted_attribute(Mesh::ATTRIBUTE_UV_0, uvs)
        .with_inserted_indices(Indices::U32(indices)),
    )
}

/// Spawns a `TwinNodeKind::MilitaryPlot` procedural tactical symbol node.
pub fn spawn_military_plot_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) {
    let root = spawn_plotting_root(ctx);
    let mut chinese_comma_fields = Vec::new();
    let (
        symbol_kind,
        raw_points,
        color_hex,
        fill_hex,
        stroke_width,
        animated,
        clamp_to_ground,
        solid_height,
        active_outline_color,
    ) = match &ctx.node.payload {
        Some(TwinNodePayload::MilitaryPlot {
            symbol_kind,
            points,
            color,
            fill_color,
            stroke_width,
            animated,
            clamp_to_ground,
            solid_height,
            active_outline_color,
        }) => (
            symbol_kind.clone(),
            points
                .iter()
                .map(|p| Vec3::from_array(*p))
                .filter(|p| p.is_finite())
                .collect::<Vec<_>>(),
            color.clone(),
            fill_color.clone(),
            *stroke_width,
            *animated,
            *clamp_to_ground,
            *solid_height,
            active_outline_color.clone(),
        ),
        _ => {
            let (pts, had_cc) = prop_points_vec3(
                ctx.node,
                &["points"],
                &ctx.twin_doc.scene_settings.world_origin,
                false,
            );
            if had_cc {
                chinese_comma_fields.push("points".to_owned());
            }
            (
                prop_str(ctx.node, &["symbolKind", "symbol-kind"])
                    .unwrap_or("straight-arrow")
                    .to_owned(),
                pts,
                prop_str(ctx.node, &["color", "outline-color"])
                    .unwrap_or("#ef4444")
                    .to_owned(),
                prop_str(ctx.node, &["fillColor", "fill-color"])
                    .unwrap_or("#ef444466")
                    .to_owned(),
                prop_f32(
                    ctx.node,
                    &["strokeWidth", "stroke-width", "outline-width"],
                    0.25,
                ),
                prop_bool(ctx.node, &["animated"], false),
                prop_bool(ctx.node, &["clampToGround", "clamp-to-ground"], true),
                prop_f32(ctx.node, &["solidHeight", "solid-height"], 0.0),
                prop_str(ctx.node, &["activeOutlineColor", "active-outline-color"])
                    .map(str::to_owned),
            )
        }
    };

    queue_chinese_comma_diagnostics(
        ctx.commands,
        root,
        ctx.slot,
        &ctx.node.id,
        chinese_comma_fields,
    );

    let raw_contour = build_military_symbol_contour(&symbol_kind, &raw_points);
    if raw_contour.len() < 3 {
        return;
    }
    let y_lift = if clamp_to_ground { 0.035 } else { 0.01 };
    let contour: Vec<Vec3> = raw_contour
        .into_iter()
        .map(|p| Vec3::new(p.x, p.y + y_lift, p.z))
        .collect();

    let eff_height = if !clamp_to_ground && solid_height.is_finite() && solid_height > 0.01 {
        finite_clamp(solid_height * ctx.plot_scale, 1.0, 0.04, 5_000.0)
    } else {
        0.025
    };
    let effective_outline_hex = if ctx.selected {
        active_outline_color
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("#facc15")
    } else {
        color_hex.as_str()
    };

    let fill_color = resolve_color_with_alpha(
        &fill_hex,
        Color::srgba(0.94, 0.27, 0.27, 0.45),
        ctx.node.opacity,
    );
    let stroke_color = resolve_color_with_alpha(
        effective_outline_hex,
        Color::srgba(0.94, 0.27, 0.27, 0.95),
        ctx.node.opacity,
    );
    let stroke_lin = parse_hex_color(effective_outline_hex)
        .unwrap_or(Color::srgb(0.94, 0.27, 0.27))
        .to_linear();
    let base_emissive = LinearRgba::rgb(
        stroke_lin.red * 0.72,
        stroke_lin.green * 0.72,
        stroke_lin.blue * 0.72,
    );

    if let Some(fill_mesh) = build_extruded_polygon_mesh(&contour, eff_height) {
        let fill_mat = ctx.materials.add(StandardMaterial {
            base_color: fill_color,
            emissive: base_emissive * 0.45,
            double_sided: true,
            cull_mode: None,
            unlit: clamp_to_ground,
            alpha_mode: AlphaMode::Blend,
            depth_bias: 2.0,
            ..default()
        });
        let mut ecmd = ctx.commands.spawn((
            Mesh3d(ctx.meshes.add(fill_mesh)),
            MeshMaterial3d(fill_mat.clone()),
            Transform::IDENTITY,
            Visibility::Inherited,
            ctx.render_layer.clone(),
            ChildOf(root),
            TwinSceneEntity {
                slot: ctx.slot,
                layer_id: ctx.node.id.clone(),
                is_root: false,
            },
        ));
        if animated {
            ecmd.insert(MilitaryPlotAnim {
                phase: 0.0,
                material: fill_mat.clone(),
                base_emissive: base_emissive * 0.45,
            });
        }
        apply_shadow_flags(&mut ecmd, ctx.node, true);
        let child = ecmd.id();
        ctx.visual_registry
            .register_child(ctx.slot, &ctx.node.id, child);
        ctx.visual_registry
            .register_material(ctx.slot, &ctx.node.id, fill_mat);
    }

    let eff_stroke = finite_clamp(stroke_width * 0.08 * ctx.plot_scale, 0.18, 0.05, 1.5);
    let stroke_y = eff_height + 0.015;
    if let Some(stroke_mesh) = build_outline_stroke_mesh(&contour, eff_stroke, stroke_y) {
        let stroke_mat = ctx.materials.add(StandardMaterial {
            base_color: stroke_color,
            emissive: base_emissive,
            double_sided: true,
            cull_mode: None,
            unlit: true,
            alpha_mode: AlphaMode::Blend,
            depth_bias: 5.0,
            ..default()
        });
        let mut ecmd = ctx.commands.spawn((
            Mesh3d(ctx.meshes.add(stroke_mesh)),
            MeshMaterial3d(stroke_mat.clone()),
            Transform::IDENTITY,
            Visibility::Inherited,
            ctx.render_layer.clone(),
            ChildOf(root),
            TwinSceneEntity {
                slot: ctx.slot,
                layer_id: ctx.node.id.clone(),
                is_root: false,
            },
        ));
        apply_shadow_flags(&mut ecmd, ctx.node, true);
        let child = ecmd.id();
        ctx.visual_registry
            .register_child(ctx.slot, &ctx.node.id, child);
        ctx.visual_registry
            .register_material(ctx.slot, &ctx.node.id, stroke_mat);
    }

    let local_bounds = compute_points_bounds(&contour, eff_height.max(0.3));
    ctx.visual_registry.set_world_bounds(
        ctx.slot,
        &ctx.node.id,
        transform_bounds_to_world(local_bounds, &ctx.world_transform),
    );
}

/// Pulses animated `MilitaryPlot` symbols cleanly in `Update`.
pub fn step_military_plot_animations(
    time: Res<Time>,
    mut materials: Option<ResMut<Assets<StandardMaterial>>>,
    mut anims: Query<&mut MilitaryPlotAnim>,
) {
    let dt = time.delta_secs();
    if !dt.is_finite() || dt <= 0.0 {
        return;
    }
    let Some(mats) = materials.as_deref_mut() else {
        return;
    };
    for mut anim in &mut anims {
        anim.phase = (anim.phase + dt * 2.5) % std::f32::consts::TAU;
        let pulse = 0.65 + 0.55 * (0.5 + 0.5 * anim.phase.sin());
        if let Some(mut mat) = mats.get_mut(&anim.material) {
            mat.emissive = LinearRgba::rgb(
                anim.base_emissive.red * pulse,
                anim.base_emissive.green * pulse,
                anim.base_emissive.blue * pulse,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_nine_shanhaibi_military_contours_are_valid_and_finite() {
        let kinds_2pt = [
            "military-attack-arrow-pw",
            "military-fine-arrow",
            "military-fine-arrow-yw",
            "military-straight-arrow",
        ];
        let pts_2 = [Vec3::new(-4.0, 0.0, 0.0), Vec3::new(4.0, 0.0, 2.0)];
        for k in kinds_2pt {
            let contour = build_military_symbol_contour(k, &pts_2);
            assert!(
                contour.len() >= 3 && contour.iter().all(|v| v.is_finite()),
                "2pt symbol {k} produced invalid contour"
            );
        }

        let kinds_3pt = [
            "military-attack-arrow",
            "military-attack-arrow-yw",
            "military-double-arrow",
            "military-close-curve",
            "military-gathering-place",
        ];
        let pts_3 = [
            Vec3::new(-4.0, 0.0, -2.0),
            Vec3::new(-4.0, 0.0, 2.0),
            Vec3::new(4.0, 0.0, 0.5),
            Vec3::new(8.0, 0.0, 1.5),
        ];
        for k in kinds_3pt {
            let contour = build_military_symbol_contour(k, &pts_3);
            assert!(
                contour.len() >= 3 && contour.iter().all(|v| v.is_finite()),
                "3pt+ symbol {k} produced invalid contour"
            );
        }
    }

    #[test]
    fn extruded_solid_height_mesh_spans_expected_vertical_range() {
        let contour = build_military_symbol_contour(
            "military-attack-arrow",
            &[
                Vec3::new(-3.0, 0.0, -1.0),
                Vec3::new(-3.0, 0.0, 1.0),
                Vec3::new(5.0, 0.0, 0.0),
            ],
        );
        let mesh = build_extruded_polygon_mesh(&contour, 2.5).expect("extruded military mesh");
        let positions = mesh
            .attribute(Mesh::ATTRIBUTE_POSITION)
            .and_then(|v| v.as_float3())
            .expect("float3 positions");
        let max_y = positions
            .iter()
            .map(|p| p[1])
            .fold(f32::NEG_INFINITY, f32::max);
        assert!(
            (max_y - 2.5).abs() < 1e-3,
            "expected solid top at y=2.5, got {max_y}"
        );
    }
}
