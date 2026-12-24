//! 3D Heatmaps (Gaussian KDE heightfield + `LineList` wireframe) & 3D Bar Heatmaps (`F12.7`, `P28`).

use bevy::{
    asset::RenderAssetUsages,
    mesh::{Indices, PrimitiveTopology},
    prelude::*,
};
use digitaltwin_scene::{TwinAlphaBlendMode, TwinHeatmapMode, TwinHeatmapPoint, TwinNodePayload};

use crate::{
    materials::AlphaIndexSortOrder,
    postfx::{enu_offset_vec3, resolve_world_origin_llh},
    scene3d::{NodeSpawnContext, TwinSceneEntity},
};

use super::{
    apply_shadow_flags, compute_points_bounds, finite_clamp, parse_weighted_gradient_stops,
    prop_bool, prop_f32, prop_points_vec3, prop_str, prop_str_list,
    queue_chinese_comma_diagnostics, sample_weighted_gradient, spawn_plotting_root,
    transform_bounds_to_world,
};

fn default_heatmap_stops() -> [(f32, LinearRgba); 5] {
    [
        (0.0, LinearRgba::new(0.05, 0.25, 0.85, 0.0)),
        (0.22, LinearRgba::new(0.06, 0.82, 0.85, 0.58)),
        (0.45, LinearRgba::new(0.12, 0.92, 0.35, 0.76)),
        (0.72, LinearRgba::new(0.96, 0.78, 0.08, 0.88)),
        (1.0, LinearRgba::new(0.98, 0.12, 0.08, 0.98)),
    ]
}

fn parse_palette(colors: &[String]) -> Vec<(f32, LinearRgba)> {
    parse_weighted_gradient_stops(colors, &default_heatmap_stops())
}

fn sample_palette(palette: &[(f32, LinearRgba)], t: f32) -> [f32; 4] {
    let clamped = finite_clamp(t, 0.0, 0.0, 1.0);
    let mut rgba = sample_weighted_gradient(palette, clamped);
    let edge_fade = (clamped / 0.045).clamp(0.0, 1.0);
    rgba[3] = (rgba[3].max(clamped * 0.88) * edge_fade).clamp(0.0, 1.0);
    rgba
}

type BatchedGradientBarSpec = (Vec3, f32, f32, [f32; 4], [f32; 4]);

fn build_batched_gradient_bars_mesh(bars: &[BatchedGradientBarSpec]) -> Option<Mesh> {
    let template = Mesh::from(Cuboid::new(1.0, 1.0, 1.0));
    let Some(bevy::mesh::VertexAttributeValues::Float32x3(tpl_pos)) =
        template.attribute(Mesh::ATTRIBUTE_POSITION)
    else {
        return None;
    };
    let Some(bevy::mesh::VertexAttributeValues::Float32x3(tpl_norm)) =
        template.attribute(Mesh::ATTRIBUTE_NORMAL)
    else {
        return None;
    };
    let Some(bevy::mesh::VertexAttributeValues::Float32x2(tpl_uv)) =
        template.attribute(Mesh::ATTRIBUTE_UV_0)
    else {
        return None;
    };
    let tpl_indices: Vec<u32> = match template.indices() {
        Some(Indices::U32(v)) => v.clone(),
        Some(Indices::U16(v)) => v.iter().map(|&i| u32::from(i)).collect(),
        None => return None,
    };

    let v_per = tpl_pos.len();
    let mut positions = Vec::with_capacity(bars.len() * v_per);
    let mut normals = Vec::with_capacity(bars.len() * v_per);
    let mut uvs = Vec::with_capacity(bars.len() * v_per);
    let mut colors = Vec::with_capacity(bars.len() * v_per);
    let mut indices = Vec::with_capacity(bars.len() * tpl_indices.len());

    for &(center, width, height, bot_rgba, top_rgba) in bars {
        let base = positions.len() as u32;
        for ((p, n), uv) in tpl_pos.iter().zip(tpl_norm.iter()).zip(tpl_uv.iter()) {
            let vy = (p[1] + 0.5).clamp(0.0, 1.0);
            positions.push([
                center.x + p[0] * width,
                center.y + p[1] * height,
                center.z + p[2] * width,
            ]);
            normals.push(*n);
            uvs.push(*uv);
            colors.push([
                bot_rgba[0] + (top_rgba[0] - bot_rgba[0]) * vy,
                bot_rgba[1] + (top_rgba[1] - bot_rgba[1]) * vy,
                bot_rgba[2] + (top_rgba[2] - bot_rgba[2]) * vy,
                bot_rgba[3] + (top_rgba[3] - bot_rgba[3]) * vy,
            ]);
        }
        for &idx in &tpl_indices {
            indices.push(base + idx);
        }
    }
    if positions.is_empty() {
        return None;
    }
    let tangents: Vec<[f32; 4]> = normals
        .iter()
        .map(|n| {
            let nv = Vec3::from_array(*n);
            let axis = if nv.y.abs() > 0.9 { Vec3::X } else { Vec3::Y };
            let t = axis.cross(nv).normalize_or(Vec3::X);
            [t.x, t.y, t.z, 1.0]
        })
        .collect();
    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    )
    .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, positions)
    .with_inserted_attribute(Mesh::ATTRIBUTE_NORMAL, normals)
    .with_inserted_attribute(Mesh::ATTRIBUTE_UV_0, uvs)
    .with_inserted_attribute(Mesh::ATTRIBUTE_COLOR, colors)
    .with_inserted_indices(Indices::U32(indices));
    if mesh.generate_tangents().is_err() {
        mesh.insert_attribute(Mesh::ATTRIBUTE_TANGENT, tangents);
    }
    Some(mesh)
}

fn build_batched_dots_mesh(dots: &[(Vec3, [f32; 4])], radius: f32) -> Option<Mesh> {
    let template = Mesh::from(Cylinder::new(radius, 0.04));
    let Some(bevy::mesh::VertexAttributeValues::Float32x3(tpl_pos)) =
        template.attribute(Mesh::ATTRIBUTE_POSITION)
    else {
        return None;
    };
    let Some(bevy::mesh::VertexAttributeValues::Float32x3(tpl_norm)) =
        template.attribute(Mesh::ATTRIBUTE_NORMAL)
    else {
        return None;
    };
    let Some(bevy::mesh::VertexAttributeValues::Float32x2(tpl_uv)) =
        template.attribute(Mesh::ATTRIBUTE_UV_0)
    else {
        return None;
    };
    let tpl_indices: Vec<u32> = match template.indices() {
        Some(Indices::U32(v)) => v.clone(),
        Some(Indices::U16(v)) => v.iter().map(|&i| u32::from(i)).collect(),
        None => return None,
    };

    let v_per = tpl_pos.len();
    let mut positions = Vec::with_capacity(dots.len() * v_per);
    let mut normals = Vec::with_capacity(dots.len() * v_per);
    let mut uvs = Vec::with_capacity(dots.len() * v_per);
    let mut colors = Vec::with_capacity(dots.len() * v_per);
    let mut indices = Vec::with_capacity(dots.len() * tpl_indices.len());

    for &(center, rgba) in dots {
        let base = positions.len() as u32;
        for ((p, n), uv) in tpl_pos.iter().zip(tpl_norm.iter()).zip(tpl_uv.iter()) {
            positions.push([center.x + p[0], center.y + 0.04 + p[1], center.z + p[2]]);
            normals.push(*n);
            uvs.push(*uv);
            colors.push(rgba);
        }
        for &idx in &tpl_indices {
            indices.push(base + idx);
        }
    }
    if positions.is_empty() {
        return None;
    }
    let tangents: Vec<[f32; 4]> = normals
        .iter()
        .map(|n| {
            let nv = Vec3::from_array(*n);
            let axis = if nv.y.abs() > 0.9 { Vec3::X } else { Vec3::Y };
            let t = axis.cross(nv).normalize_or(Vec3::X);
            [t.x, t.y, t.z, 1.0]
        })
        .collect();
    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    )
    .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, positions)
    .with_inserted_attribute(Mesh::ATTRIBUTE_NORMAL, normals)
    .with_inserted_attribute(Mesh::ATTRIBUTE_UV_0, uvs)
    .with_inserted_attribute(Mesh::ATTRIBUTE_COLOR, colors)
    .with_inserted_indices(Indices::U32(indices));
    if mesh.generate_tangents().is_err() {
        mesh.insert_attribute(Mesh::ATTRIBUTE_TANGENT, tangents);
    }
    Some(mesh)
}

fn map_heatmap_alpha_mode(mode: TwinAlphaBlendMode, alpha_index: i32) -> AlphaMode {
    match mode {
        TwinAlphaBlendMode::Disable => {
            if alpha_index > 0 {
                AlphaMode::Blend
            } else {
                AlphaMode::Opaque
            }
        }
        TwinAlphaBlendMode::Add | TwinAlphaBlendMode::OneOne => AlphaMode::Add,
        TwinAlphaBlendMode::Multiply => AlphaMode::Multiply,
        TwinAlphaBlendMode::PreMultiplied => AlphaMode::Premultiplied,
        TwinAlphaBlendMode::Combine
        | TwinAlphaBlendMode::Subtract
        | TwinAlphaBlendMode::Maximized
        | TwinAlphaBlendMode::ScreenMode
        | TwinAlphaBlendMode::Interpolate => AlphaMode::Blend,
    }
}

/// Evaluates Gaussian KDE density at `(x, z)` from sample points `(px, pz, weight)`.
#[must_use]
pub fn evaluate_gaussian_kde(
    x: f32,
    z: f32,
    samples: &[(Vec3, f32)],
    radius: f32,
    intensity: f32,
    max_threshold: f32,
) -> f32 {
    if samples.is_empty() || !x.is_finite() || !z.is_finite() {
        return 0.0;
    }
    let rad = finite_clamp(radius, 5.0, 0.5, 50_000.0);
    let inten = finite_clamp(intensity, 1.0, 0.05, 1_000.0);
    let denom = finite_clamp(max_threshold, 100.0, 1e-4, 1e9);
    let sigma = rad * 0.45;
    let two_sigma_sq = 2.0 * sigma * sigma;
    let mut sum = 0.0_f32;
    for &(pos, val) in samples {
        if !pos.is_finite() || !val.is_finite() {
            continue;
        }
        let dx = x - pos.x;
        let dz = z - pos.z;
        let d2 = dx * dx + dz * dz;
        if d2 <= rad * rad * 2.5 {
            sum += val * (-d2 / two_sigma_sq).exp();
        }
    }
    finite_clamp((sum * inten) / denom, 0.0, 0.0, 1.0)
}

/// Builds a 3D Heatmap mesh (`TriangleList` or WebGPU/WebGL2-safe `LineList` wireframe).
#[allow(clippy::too_many_arguments)]
#[must_use]
pub fn build_heatmap_grid_mesh(
    samples: &[(Vec3, f32)],
    radius: f32,
    intensity: f32,
    subdivisions: usize,
    gradient_colors: &[String],
    max_threshold: f32,
    max_height: f32,
    wireframe: bool,
) -> Mesh {
    let grid_n = subdivisions.clamp(6, 72);
    let palette = parse_palette(gradient_colors);
    let safe_radius = finite_clamp(radius, 5.0, 0.5, 50_000.0);
    let safe_max_height = finite_clamp(max_height, 4.0, 0.0, 5_000.0);

    let finite_samples: Vec<(Vec3, f32)> = samples
        .iter()
        .copied()
        .filter(|(p, v)| p.is_finite() && v.is_finite())
        .collect();

    let mut min_x = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut min_z = f32::INFINITY;
    let mut max_z = f32::NEG_INFINITY;
    let mut base_y = 0.0_f32;

    if finite_samples.is_empty() {
        min_x = -10.0;
        max_x = 10.0;
        min_z = -10.0;
        max_z = 10.0;
    } else {
        for &(p, _) in &finite_samples {
            min_x = min_x.min(p.x);
            max_x = max_x.max(p.x);
            min_z = min_z.min(p.z);
            max_z = max_z.max(p.z);
            base_y += p.y;
        }
        base_y /= finite_samples.len() as f32;
        let pad = safe_radius.max(2.0);
        min_x -= pad;
        max_x += pad;
        min_z -= pad;
        max_z += pad;
    }

    let cols = grid_n + 1;
    let span_x = (max_x - min_x).max(1.0);
    let span_z = (max_z - min_z).max(1.0);
    let step_x = span_x / grid_n as f32;
    let step_z = span_z / grid_n as f32;

    let mut heights = vec![0.0_f32; cols * cols];
    let mut positions: Vec<[f32; 3]> = Vec::with_capacity(cols * cols);
    let mut normals: Vec<[f32; 3]> = vec![[0.0, 1.0, 0.0]; cols * cols];
    let mut uvs: Vec<[f32; 2]> = Vec::with_capacity(cols * cols);
    let mut colors: Vec<[f32; 4]> = Vec::with_capacity(cols * cols);

    for gz in 0..cols {
        let v = gz as f32 / grid_n as f32;
        let z = min_z + v * span_z;
        for gx in 0..cols {
            let u = gx as f32 / grid_n as f32;
            let x = min_x + u * span_x;
            let norm_val =
                evaluate_gaussian_kde(x, z, &finite_samples, safe_radius, intensity, max_threshold);
            let h = norm_val * safe_max_height;
            heights[gz * cols + gx] = h;
            positions.push([x, base_y + 0.03 + h, z]);
            uvs.push([u, v]);
            colors.push(sample_palette(&palette, norm_val));
        }
    }

    // Central finite-difference normals.
    for gz in 0..cols {
        for gx in 0..cols {
            let xl = heights[gz * cols + gx.saturating_sub(1)];
            let xr = heights[gz * cols + (gx + 1).min(grid_n)];
            let zd = heights[gz.saturating_sub(1) * cols + gx];
            let zu = heights[(gz + 1).min(grid_n) * cols + gx];
            let dx = (xr - xl) / (2.0 * step_x).max(1e-3);
            let dz = (zu - zd) / (2.0 * step_z).max(1e-3);
            let n = Vec3::new(-dx, 1.0, -dz).normalize_or(Vec3::Y);
            normals[gz * cols + gx] = n.into();
        }
    }

    if wireframe {
        // WebGPU & WebGL2 safe: emit explicit `LineList` segments (no native-only `Wireframe`).
        let mut line_indices: Vec<u32> = Vec::with_capacity(grid_n * grid_n * 4);
        for gz in 0..cols {
            for gx in 0..cols {
                let idx = (gz * cols + gx) as u32;
                if gx < grid_n {
                    line_indices.extend_from_slice(&[idx, idx + 1]);
                }
                if gz < grid_n {
                    line_indices.extend_from_slice(&[idx, idx + cols as u32]);
                }
            }
        }
        Mesh::new(PrimitiveTopology::LineList, RenderAssetUsages::default())
            .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, positions)
            .with_inserted_attribute(Mesh::ATTRIBUTE_NORMAL, normals)
            .with_inserted_attribute(Mesh::ATTRIBUTE_UV_0, uvs)
            .with_inserted_attribute(Mesh::ATTRIBUTE_COLOR, colors)
            .with_inserted_indices(Indices::U32(line_indices))
    } else {
        let mut tri_indices: Vec<u32> = Vec::with_capacity(grid_n * grid_n * 6);
        for gz in 0..grid_n {
            for gx in 0..grid_n {
                let a = (gz * cols + gx) as u32;
                let b = a + 1;
                let c = a + cols as u32;
                let d = c + 1;
                tri_indices.extend_from_slice(&[a, c, b, b, c, d]);
            }
        }
        Mesh::new(
            PrimitiveTopology::TriangleList,
            RenderAssetUsages::default(),
        )
        .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, positions)
        .with_inserted_attribute(Mesh::ATTRIBUTE_NORMAL, normals)
        .with_inserted_attribute(Mesh::ATTRIBUTE_UV_0, uvs)
        .with_inserted_attribute(Mesh::ATTRIBUTE_COLOR, colors)
        .with_inserted_indices(Indices::U32(tri_indices))
    }
}

fn resolve_heatmap_samples(points: &[TwinHeatmapPoint], origin_llh: [f64; 3]) -> Vec<(Vec3, f32)> {
    points
        .iter()
        .map(|pt| {
            let pos = if pt.use_geo {
                enu_offset_vec3(
                    pt.lon_lat_alt[0],
                    pt.lon_lat_alt[1],
                    pt.lon_lat_alt[2],
                    origin_llh[0],
                    origin_llh[1],
                    origin_llh[2],
                )
            } else {
                Vec3::from_array(pt.position)
            };
            let val = if pt.value.is_finite() {
                pt.value.max(0.0) as f32
            } else {
                0.0
            };
            (pos, val)
        })
        .collect()
}

/// Spawns a `TwinNodeKind::Heatmap` (`Heatmap` KDE grid or `Bar3d` vertical bar chart).
pub fn spawn_heatmap_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) {
    let root = spawn_plotting_root(ctx);
    let origin_llh = resolve_world_origin_llh(&ctx.twin_doc.scene_settings.world_origin);
    let mut chinese_comma_fields = Vec::new();

    let (
        mode,
        radius,
        intensity,
        precision,
        gradient_colors,
        max_threshold,
        max_height,
        wireframe,
        alpha_index,
        alpha_mode,
        points,
        payload_render_mode,
        payload_blur,
        payload_divisions,
        payload_bar_size,
        payload_bar_min_height,
        payload_bar_bloom_weight,
        payload_bar_gradient_weight,
        payload_pos_offset,
        payload_rot_y_deg,
        payload_bump_texture_url,
        payload_opacity_texture_url,
    ) = match &ctx.node.payload {
        Some(TwinNodePayload::Heatmap {
            mode,
            radius,
            intensity,
            precision,
            gradient_colors,
            max_threshold,
            max_height,
            wireframe,
            alpha_index,
            alpha_mode,
            points,
            render_mode,
            blur,
            divisions,
            bar_size,
            bar_min_height,
            bar_bloom_weight,
            bar_gradient_weight,
            position_offset,
            rotation_y_offset,
            bump_texture_url,
            opacity_texture_url,
        }) => (
            *mode,
            *radius,
            *intensity,
            *precision,
            gradient_colors.clone(),
            *max_threshold as f32,
            *max_height,
            *wireframe,
            *alpha_index,
            *alpha_mode,
            points.clone(),
            render_mode.clone(),
            *blur,
            *divisions,
            *bar_size,
            *bar_min_height,
            *bar_bloom_weight,
            *bar_gradient_weight,
            Vec3::from_array(*position_offset),
            *rotation_y_offset,
            bump_texture_url.clone(),
            opacity_texture_url.clone(),
        ),
        _ => {
            let mode = if prop_str(ctx.node, &["render-mode"])
                .is_some_and(|s| s.eq_ignore_ascii_case("bar3d") || s.eq_ignore_ascii_case("bar"))
            {
                TwinHeatmapMode::Bar3d
            } else {
                TwinHeatmapMode::Heatmap
            };
            let use_geo = prop_str(ctx.node, &["heatmap-location-type"])
                .is_some_and(|s| s.eq_ignore_ascii_case("geo"));
            let (pts, had_cc) = prop_points_vec3(
                ctx.node,
                &["points", "heatmap-points"],
                &ctx.twin_doc.scene_settings.world_origin,
                use_geo,
            );
            if had_cc {
                chinese_comma_fields.push("points".to_owned());
            }
            let fallback_val = finite_clamp(
                prop_f32(ctx.node, &["max-value-multiplier", "maxThreshold"], 100.0),
                100.0,
                1.0,
                1e9,
            );
            let mapped_points: Vec<TwinHeatmapPoint> = pts
                .into_iter()
                .map(|p| TwinHeatmapPoint {
                    position: p.into(),
                    lon_lat_alt: [0.0, 0.0, 0.0],
                    use_geo: false,
                    value: f64::from(fallback_val * 0.75),
                })
                .collect();
            let (pos_off, _) = super::prop_vec3(ctx.node, &["position-offset"], [0.0, 0.0, 0.0]);
            (
                mode,
                prop_f32(ctx.node, &["heatmap-circle-size", "radius"], 10.0),
                prop_f32(ctx.node, &["heatmap-level", "intensity"], 1.0),
                prop_f32(ctx.node, &["heatmap-scale", "precision"], 1.0),
                prop_str_list(ctx.node, &["gradientColors", "heatmap-circle-color"]),
                prop_f32(ctx.node, &["max-value-multiplier", "maxThreshold"], 100.0),
                prop_f32(
                    ctx.node,
                    &["heatmap-max-height", "heatmap-bar-max-height"],
                    10.0,
                ),
                prop_bool(ctx.node, &["heatmap-wireframe", "wireframe"], false),
                prop_f32(ctx.node, &["alphaIndex"], 0.0) as i32,
                TwinAlphaBlendMode::Combine,
                mapped_points,
                prop_str(ctx.node, &["render-mode"]).map(str::to_owned),
                prop_f32(ctx.node, &["heatmap-circle-blur"], 0.85),
                prop_f32(ctx.node, &["heatmap-divisions"], 32.0) as i32,
                prop_f32(ctx.node, &["heatmap-bar-size"], 0.8),
                prop_f32(ctx.node, &["heatmap-bar-min-height"], 0.2),
                prop_f32(ctx.node, &["heatmap-bar-bloom-weight"], 0.4),
                prop_f32(
                    ctx.node,
                    &["heatmap-bar-gradient-weight", "barGradientWeight"],
                    1.0,
                ),
                Vec3::from_array(pos_off),
                prop_f32(ctx.node, &["rotation-y-offset"], 0.0),
                prop_str(ctx.node, &["bump-texture", "bumpTextureUrl"]).map(str::to_owned),
                prop_str(ctx.node, &["opacity-texture", "opacityTextureUrl"]).map(str::to_owned),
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

    let safe_blur = finite_clamp(payload_blur, 0.85, 0.25, 2.0);
    let safe_radius = finite_clamp(radius * safe_blur, 10.0, 0.5, 50_000.0);
    let safe_intensity = finite_clamp(intensity, 1.0, 0.05, 1_000.0);
    let safe_precision = finite_clamp(precision, 24.0, 0.2, 72.0);
    let safe_max_threshold = finite_clamp(max_threshold, 100.0, 1e-4, 1e9);
    let child_offset_tf = Transform::from_translation(if payload_pos_offset.is_finite() {
        payload_pos_offset
    } else {
        Vec3::ZERO
    })
    .with_rotation(Quat::from_rotation_y(if payload_rot_y_deg.is_finite() {
        payload_rot_y_deg.to_radians()
    } else {
        0.0
    }));

    let mut samples: Vec<(Vec3, f32)> = resolve_heatmap_samples(&points, origin_llh)
        .into_iter()
        .filter(|(p, v)| p.is_finite() && v.is_finite())
        .collect();
    if samples.is_empty() {
        samples = vec![
            (Vec3::new(-4.0, 0.0, -4.0), safe_max_threshold * 0.45),
            (Vec3::new(0.0, 0.0, 0.0), safe_max_threshold * 0.95),
            (Vec3::new(4.0, 0.0, 3.0), safe_max_threshold * 0.70),
        ];
    }

    let palette = parse_palette(&gradient_colors);
    let eff_max_height = finite_clamp(max_height * ctx.plot_scale, 10.0, 0.1, 500.0);
    let mode_tag = payload_render_mode
        .as_deref()
        .unwrap_or("")
        .to_ascii_lowercase();

    match mode {
        TwinHeatmapMode::Heatmap => {
            let grid_sub = if payload_divisions >= 8 {
                (payload_divisions as usize).clamp(8, 128)
            } else if safe_precision <= 4.0 {
                ((safe_precision * 16.0).round() as usize).clamp(8, 72)
            } else {
                (safe_precision.round() as usize).clamp(8, 72)
            };
            let is_wireframe = wireframe || mode_tag == "grid";
            if mode_tag == "dot" {
                let dot_rad = finite_clamp(safe_radius * 0.22, 0.55, 0.18, 8.0);
                let safe_opacity = finite_clamp(ctx.node.opacity, 1.0, 0.05, 1.0);
                let dot_specs: Vec<(Vec3, [f32; 4])> = samples
                    .iter()
                    .map(|(pos, val)| {
                        let norm =
                            finite_clamp(*val * safe_intensity / safe_max_threshold, 0.0, 0.0, 1.0);
                        let col_arr = sample_palette(&palette, norm.max(0.12));
                        (
                            *pos,
                            [
                                col_arr[0],
                                col_arr[1],
                                col_arr[2],
                                finite_clamp(col_arr[3] * safe_opacity, 1.0, 0.35, 1.0),
                            ],
                        )
                    })
                    .collect();
                if let Some(merged_dots) = build_batched_dots_mesh(&dot_specs, dot_rad) {
                    let dot_mat = ctx.materials.add(StandardMaterial {
                        base_color: Color::WHITE,
                        unlit: true,
                        alpha_mode: AlphaMode::Blend,
                        ..default()
                    });
                    let mut ecmd = ctx.commands.spawn((
                        Mesh3d(ctx.meshes.add(merged_dots)),
                        MeshMaterial3d(dot_mat.clone()),
                        child_offset_tf,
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
                    if alpha_index != 0 {
                        ecmd.insert(AlphaIndexSortOrder(alpha_index));
                    }
                    let child = ecmd.id();
                    ctx.visual_registry
                        .register_child(ctx.slot, &ctx.node.id, child);
                    ctx.visual_registry
                        .register_material(ctx.slot, &ctx.node.id, dot_mat);
                }
            } else {
                let hi_sub = if is_wireframe {
                    grid_sub
                } else {
                    grid_sub.max(72)
                };
                let mesh = build_heatmap_grid_mesh(
                    &samples,
                    safe_radius,
                    safe_intensity,
                    hi_sub,
                    &gradient_colors,
                    safe_max_threshold,
                    eff_max_height,
                    is_wireframe,
                );
                let resolved_alpha = match map_heatmap_alpha_mode(alpha_mode, alpha_index) {
                    AlphaMode::Opaque => AlphaMode::Blend,
                    other => other,
                };
                let mat = if is_wireframe {
                    ctx.materials.add(StandardMaterial {
                        base_color: Color::srgba(
                            1.0,
                            1.0,
                            1.0,
                            finite_clamp(ctx.node.opacity, 1.0, 0.15, 1.0),
                        ),
                        unlit: true,
                        alpha_mode: resolved_alpha,
                        ..default()
                    })
                } else {
                    ctx.materials.add(StandardMaterial {
                        base_color: Color::srgba(
                            1.0,
                            1.0,
                            1.0,
                            finite_clamp(ctx.node.opacity, 1.0, 0.15, 1.0),
                        ),
                        unlit: true,
                        double_sided: true,
                        cull_mode: None,
                        alpha_mode: resolved_alpha,
                        depth_bias: 2.0,
                        ..default()
                    })
                };
                let mut ecmd = ctx.commands.spawn((
                    Mesh3d(ctx.meshes.add(mesh)),
                    MeshMaterial3d(mat.clone()),
                    child_offset_tf,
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
                if alpha_index != 0 {
                    ecmd.insert(AlphaIndexSortOrder(alpha_index));
                }
                let child = ecmd.id();
                ctx.visual_registry
                    .register_child(ctx.slot, &ctx.node.id, child);
                ctx.visual_registry
                    .register_material(ctx.slot, &ctx.node.id, mat);
            }
        }
        TwinHeatmapMode::Bar3d => {
            let bar_width = finite_clamp(
                (if payload_bar_size.is_finite() && payload_bar_size > 0.0 {
                    payload_bar_size
                } else {
                    prop_f32(ctx.node, &["heatmap-bar-size"], 0.6)
                }) * ctx.plot_scale,
                0.6,
                0.1,
                50.0,
            );
            let min_h = finite_clamp(
                (if payload_bar_min_height.is_finite() && payload_bar_min_height > 0.0 {
                    payload_bar_min_height
                } else {
                    prop_f32(ctx.node, &["heatmap-bar-min-height"], 0.25)
                }) * ctx.plot_scale,
                0.25,
                0.05,
                500.0,
            );
            let bloom_weight = finite_clamp(
                if payload_bar_bloom_weight.is_finite() {
                    payload_bar_bloom_weight
                } else {
                    prop_f32(ctx.node, &["heatmap-bar-bloom-weight"], 0.8)
                },
                0.8,
                0.0,
                50.0,
            );
            let denom = safe_max_threshold;
            let safe_opacity = finite_clamp(ctx.node.opacity, 1.0, 0.1, 1.0);
            let grad_weight = finite_clamp(
                if payload_bar_gradient_weight.is_finite() {
                    payload_bar_gradient_weight
                } else {
                    prop_f32(
                        ctx.node,
                        &["heatmap-bar-gradient-weight", "barGradientWeight"],
                        1.0,
                    )
                },
                1.0,
                0.0,
                1.0,
            );
            let clean_bump_url = payload_bump_texture_url
                .as_deref()
                .map(str::trim)
                .filter(|u| !u.is_empty())
                .map(str::to_owned);
            let clean_opacity_url = payload_opacity_texture_url
                .as_deref()
                .map(str::trim)
                .filter(|u| !u.is_empty())
                .map(str::to_owned);
            // DEF-TWIN-21: match asset_hub.rs linear_keys registration (`linear = true`).
            let bump_tex = clean_bump_url
                .as_deref()
                .and_then(|u| ctx.binary_hub.and_then(|h| h.resolve_image(u, true)));
            let needs_opacity_composite = clean_opacity_url.is_some();
            let base_cool = sample_palette(&palette, 0.14);

            let mut bar_specs = Vec::with_capacity(samples.len());
            let mut avg_emissive = Vec3::ZERO;
            for (pos, val) in &samples {
                let norm = finite_clamp(*val * safe_intensity / denom, 0.0, 0.0, 1.0);
                let h = min_h + (eff_max_height - min_h).max(0.2) * norm;
                let top_arr = sample_palette(&palette, norm.max(0.16));
                let bot_rgb = [
                    top_arr[0] + (base_cool[0] - top_arr[0]) * grad_weight,
                    top_arr[1] + (base_cool[1] - top_arr[1]) * grad_weight,
                    top_arr[2] + (base_cool[2] - top_arr[2]) * grad_weight,
                ];
                let bot_rgba = [
                    bot_rgb[0],
                    bot_rgb[1],
                    bot_rgb[2],
                    (0.58 * safe_opacity).clamp(0.15, 0.95),
                ];
                let top_rgba = [
                    top_arr[0],
                    top_arr[1],
                    top_arr[2],
                    (0.94 * safe_opacity).clamp(0.2, 1.0),
                ];
                avg_emissive += Vec3::new(top_arr[0], top_arr[1], top_arr[2]);
                bar_specs.push((
                    Vec3::new(pos.x, pos.y + h * 0.5, pos.z),
                    bar_width,
                    h,
                    bot_rgba,
                    top_rgba,
                ));
            }

            if let Some(merged_bars) = build_batched_gradient_bars_mesh(&bar_specs) {
                let em = if bar_specs.is_empty() {
                    Vec3::ZERO
                } else {
                    (avg_emissive / bar_specs.len() as f32) * (bloom_weight * 0.35)
                };
                let bar_mat = ctx.materials.add(StandardMaterial {
                    base_color: Color::WHITE,
                    base_color_texture: None,
                    normal_map_texture: bump_tex.clone(),
                    emissive: LinearRgba::rgb(em.x, em.y, em.z),
                    perceptual_roughness: 0.28,
                    alpha_mode: AlphaMode::Blend,
                    ..default()
                });
                let mut ecmd = ctx.commands.spawn((
                    Mesh3d(ctx.meshes.add(merged_bars)),
                    MeshMaterial3d(bar_mat.clone()),
                    child_offset_tf,
                    Visibility::Inherited,
                    ctx.render_layer.clone(),
                    ChildOf(root),
                    TwinSceneEntity {
                        slot: ctx.slot,
                        layer_id: ctx.node.id.clone(),
                        is_root: false,
                    },
                ));
                if (clean_bump_url.is_some() && bump_tex.is_none()) || needs_opacity_composite {
                    ecmd.insert(super::PendingPlottingMaterialTextures {
                        material: bar_mat.clone(),
                        normal_url: clean_bump_url,
                        alpha_url: clean_opacity_url,
                        normal_bound: bump_tex.is_some(),
                        alpha_bound: !needs_opacity_composite,
                        repeat_u: true,
                        repeat_v: true,
                        ..super::PendingPlottingMaterialTextures::default()
                    });
                }
                apply_shadow_flags(&mut ecmd, ctx.node, false);
                if alpha_index != 0 {
                    ecmd.insert(AlphaIndexSortOrder(alpha_index));
                }
                let child = ecmd.id();
                ctx.visual_registry
                    .register_child(ctx.slot, &ctx.node.id, child);
                ctx.visual_registry
                    .register_material(ctx.slot, &ctx.node.id, bar_mat);
            }
        }
    }

    let mut bound_pts: Vec<Vec3> = samples.iter().map(|(p, _)| *p).collect();
    if let Some(first) = bound_pts.first().copied() {
        bound_pts.push(first + Vec3::new(0.0, eff_max_height, 0.0));
    }
    let local_bounds = compute_points_bounds(&bound_pts, safe_radius.max(1.0));
    ctx.visual_registry.set_world_bounds(
        ctx.slot,
        &ctx.node.id,
        transform_bounds_to_world(local_bounds, &ctx.world_transform),
    );
}

#[cfg(test)]
mod tests {
    use bevy::platform::collections::HashMap;

    use bevy::{camera::visibility::RenderLayers, prelude::*};
    use digitaltwin_scene::{
        TwinAlphaBlendMode, TwinHeatmapMode, TwinHeatmapPoint, TwinNodeKind, TwinNodePayload,
        TwinSceneDocument, TwinSceneNode,
    };

    use crate::{
        env::SlotSurfaceModifiers, materials::AlphaIndexSortOrder, registry::NodeVisualRegistry,
        scene3d::NodeSpawnContext,
    };

    use super::spawn_heatmap_node;

    #[test]
    fn heatmap_and_bar3d_attach_alpha_index_sort_order_only_when_nonzero() {
        let mut world = World::new();
        let mut meshes = Assets::<Mesh>::default();
        let mut materials = Assets::<StandardMaterial>::default();
        let mut reg = NodeVisualRegistry::default();
        let doc = TwinSceneDocument::default();
        let mat_map = HashMap::new();

        let mk_node = |id: &str, mode: TwinHeatmapMode, alpha_index: i32| TwinSceneNode {
            id: id.to_owned(),
            kind: TwinNodeKind::Heatmap,
            opacity: 0.7,
            payload: Some(TwinNodePayload::Heatmap {
                mode,
                radius: 5.0,
                intensity: 1.0,
                precision: 8.0,
                gradient_colors: vec!["#00ff00".to_owned(), "#ff0000".to_owned()],
                max_threshold: 100.0,
                max_height: 4.0,
                wireframe: false,
                alpha_index,
                alpha_mode: TwinAlphaBlendMode::Combine,
                points: vec![TwinHeatmapPoint {
                    position: [0.0, 0.0, 0.0],
                    lon_lat_alt: [0.0, 0.0, 0.0],
                    use_geo: false,
                    value: 60.0,
                }],
                render_mode: None,
                blur: 0.85,
                divisions: 32,
                bar_size: 1.0,
                bar_min_height: 0.2,
                bar_bloom_weight: 1.0,
                bar_gradient_weight: 0.5,
                position_offset: [0.0, 0.0, 0.0],
                rotation_y_offset: 0.0,
                bump_texture_url: None,
                opacity_texture_url: None,
            }),
            ..TwinSceneNode::default()
        };

        let hm_zero = mk_node("hm-0", TwinHeatmapMode::Heatmap, 0);
        let bar_four = mk_node("bar-4", TwinHeatmapMode::Bar3d, 4);

        let mut queue = bevy::ecs::world::CommandQueue::default();
        {
            let mut commands = Commands::new(&mut queue, &world);
            for node in [&hm_zero, &bar_four] {
                let mut ctx = NodeSpawnContext {
                    slot: 0,
                    render_layer: RenderLayers::layer(0),
                    node,
                    twin_doc: &doc,
                    material_map: &mat_map,
                    parent_entity: None,
                    local_transform: Transform::IDENTITY,
                    world_transform: Transform::IDENTITY,
                    is_night: false,
                    plot_scale: 1.0,
                    weather_mods: SlotSurfaceModifiers::default(),
                    selected: false,
                    hovered: false,
                    commands: &mut commands,
                    meshes: &mut meshes,
                    materials: &mut materials,
                    binary_hub: None,
                    visual_registry: &mut reg,
                    fx_diagnostics: None,
                };
                spawn_heatmap_node(&mut ctx);
            }
        }
        queue.apply(&mut world);

        let hm_child = reg
            .get(0, "hm-0")
            .and_then(|r| r.child_entities.first().copied())
            .expect("hm child");
        assert!(
            world
                .entity(hm_child)
                .get::<AlphaIndexSortOrder>()
                .is_none()
        );

        let bar_child = reg
            .get(0, "bar-4")
            .and_then(|r| r.child_entities.first().copied())
            .expect("bar child");
        assert_eq!(
            world.entity(bar_child).get::<AlphaIndexSortOrder>(),
            Some(&AlphaIndexSortOrder(4))
        );
    }
}
