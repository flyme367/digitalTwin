//! 3D Flylines and Electronic Fences (`F12.2`, `F12.3`, `P24`–`P27`).

use std::f32::consts::TAU;

use bevy::{
    asset::RenderAssetUsages,
    math::Affine2,
    mesh::{Indices, PrimitiveTopology},
    prelude::*,
};
use digitaltwin_scene::{TwinFlylinePair, TwinNodePayload, TwinSceneNode};
use lyon_tessellation::{
    BuffersBuilder, FillOptions, FillTessellator, FillVertex, VertexBuffers, path::Path,
};

use crate::{
    postfx::{enu_offset_vec3, parse_hex_color, resolve_world_origin_llh},
    scene3d::{NodeSpawnContext, TwinSceneEntity},
};

use super::{
    PendingPlottingMaterialTextures, PlottingLodCull, UvScrollAnim, apply_shadow_flags,
    compute_points_bounds, filter_finite_vec3, finite_clamp, prop_bool, prop_f32, prop_points_vec3,
    prop_str, queue_chinese_comma_diagnostics, resolve_color_with_alpha, spawn_plotting_root,
    transform_bounds_to_world,
};

/// Generates arc sample points for a flyline pair (`straight` or quadratic Bezier arc).
#[must_use]
pub fn sample_flyline_arc(
    start: Vec3,
    end: Vec3,
    straight: bool,
    curvature: f32,
    y_offset: f32,
    tessellation: usize,
) -> Vec<Vec3> {
    if !start.is_finite() || !end.is_finite() {
        return Vec::new();
    }
    let segs = tessellation.clamp(2, 64);
    let y_off = if y_offset.is_finite() { y_offset } else { 0.0 };
    let s = start + Vec3::new(0.0, y_off, 0.0);
    let e = end + Vec3::new(0.0, y_off, 0.0);
    if !s.is_finite() || !e.is_finite() || (e - s).length_squared() < 1e-8 {
        return Vec::new();
    }
    let curv = finite_clamp(curvature, 0.0, 0.0, 1.5);
    if straight || curv.abs() < 1e-4 {
        return (0..=segs)
            .map(|i| s.lerp(e, i as f32 / segs as f32))
            .collect();
    }
    let chord = s.distance(e);
    if !chord.is_finite() {
        return Vec::new();
    }
    let apex = (s + e) * 0.5 + Vec3::new(0.0, chord * curv * 0.65, 0.0);
    (0..=segs)
        .map(|i| {
            let t = i as f32 / segs as f32;
            let inv = 1.0 - t;
            s * (inv * inv) + apex * (2.0 * inv * t) + e * (t * t)
        })
        .collect()
}

/// Builds a double-ribbon / cross-fin 3D mesh along `points` so flylines remain visible from all angles.
#[must_use]
pub fn build_flyline_mesh(points: &[Vec3], thickness: f32) -> Option<Mesh> {
    let pts = filter_finite_vec3(points);
    if pts.len() < 2 {
        return None;
    }
    let half_w = finite_clamp(thickness * 0.5, 0.14, 0.02, 20.0);
    let mut positions: Vec<[f32; 3]> = Vec::with_capacity(pts.len() * 4);
    let mut normals: Vec<[f32; 3]> = Vec::with_capacity(pts.len() * 4);
    let mut uvs: Vec<[f32; 2]> = Vec::with_capacity(pts.len() * 4);
    let mut indices: Vec<u32> = Vec::with_capacity((pts.len() - 1) * 12);

    let mut total_len = 0.0_f32;
    let mut cum_lens = Vec::with_capacity(pts.len());
    cum_lens.push(0.0_f32);
    for pair in pts.windows(2) {
        total_len += pair[0].distance(pair[1]);
        cum_lens.push(total_len);
    }
    let norm_len = if total_len.is_finite() {
        total_len.max(1e-4)
    } else {
        1.0
    };
    let u_tiles = (total_len / (half_w * 10.0).max(1.2)).clamp(1.0, 12.0);

    // Emit crossed horizontal ribbon + vertical perpendicular fin so arcs look 3D from every pitch/yaw
    for fin in 0..2_u8 {
        for (idx, &p) in pts.iter().enumerate() {
            let tangent = if idx == 0 {
                (pts[1] - pts[0]).normalize_or(Vec3::X)
            } else if idx + 1 == pts.len() {
                (pts[idx] - pts[idx - 1]).normalize_or(Vec3::X)
            } else {
                (pts[idx + 1] - pts[idx - 1]).normalize_or(Vec3::X)
            };
            let side = tangent.cross(Vec3::Y).normalize_or(Vec3::Z);
            let up_perp = side.cross(tangent).normalize_or(Vec3::Y);
            let axis = if fin == 0 { side } else { up_perp };
            let nrm = if fin == 0 { up_perp } else { side };
            let t = cum_lens[idx] / norm_len;
            // Subtle end-taper at the very start & tip so arcs launch/land gracefully
            let end_taper = (t * 8.0).min((1.0 - t) * 8.0).clamp(0.35, 1.0);
            let hw = half_w * end_taper;
            let u = t * u_tiles;

            let base = positions.len() as u32;
            positions.push((p - axis * hw).into());
            positions.push((p + axis * hw).into());
            normals.push(nrm.into());
            normals.push(nrm.into());
            uvs.push([u, 0.0]);
            uvs.push([u, 1.0]);

            if idx > 0 {
                let prev = base - 2;
                indices.extend_from_slice(&[prev, base, prev + 1, prev + 1, base, base + 1]);
            }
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

/// Spawns a `TwinNodeKind::Flyline` plotting node.
pub fn spawn_flyline_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) {
    let root = spawn_plotting_root(ctx);
    let origin_llh = resolve_world_origin_llh(&ctx.twin_doc.scene_settings.world_origin);
    let mut chinese_comma_fields = Vec::new();

    let (
        pairs,
        straight,
        thickness,
        y_offset,
        base_texture_url,
        emissive_texture_url,
        uv_speed,
        payload_tessellation,
        payload_emissive_intensity,
        payload_emissive_at_night,
        payload_albedo_color,
        payload_emissive_color,
        payload_uv_direction,
    ) = match &ctx.node.payload {
        Some(TwinNodePayload::Flyline {
            pairs,
            straight,
            thickness,
            y_offset,
            base_texture_url,
            emissive_texture_url,
            uv_speed,
            tessellation,
            emissive_intensity,
            emissive_at_night,
            albedo_color,
            emissive_color,
            uv_direction,
        }) => (
            pairs.clone(),
            *straight,
            *thickness,
            *y_offset,
            base_texture_url.clone(),
            emissive_texture_url.clone(),
            *uv_speed,
            Some(*tessellation),
            Some(*emissive_intensity),
            Some(*emissive_at_night),
            albedo_color.clone(),
            emissive_color.clone(),
            uv_direction.clone(),
        ),
        _ => {
            let use_geo = prop_str(ctx.node, &["flyline-location-type"])
                .is_some_and(|s| s.eq_ignore_ascii_case("geo"));
            let (start_arr, cc_start) =
                prop_vec3_pair(ctx.node, &["start-position", "start"], [0.0, 0.0, 0.0]);
            if cc_start {
                chinese_comma_fields.push("start-position".to_owned());
            }
            let (end_arr, cc_end) =
                prop_vec3_pair(ctx.node, &["end-position", "end"], [10.0, 0.0, 0.0]);
            if cc_end {
                chinese_comma_fields.push("end-position".to_owned());
            }
            (
                vec![TwinFlylinePair {
                    id: ctx.node.id.clone(),
                    start: start_arr,
                    end: end_arr,
                    start_geo: [
                        f64::from(start_arr[0]),
                        f64::from(start_arr[1]),
                        f64::from(start_arr[2]),
                    ],
                    end_geo: [
                        f64::from(end_arr[0]),
                        f64::from(end_arr[1]),
                        f64::from(end_arr[2]),
                    ],
                    use_geo,
                    speed: prop_f32(ctx.node, &["animation-speed"], 1.0),
                    curvature: prop_f32(ctx.node, &["curvature", "flyine-curvature"], 0.35),
                }],
                prop_bool(ctx.node, &["straight-flyline"], false),
                prop_f32(ctx.node, &["flyline-size"], 0.25),
                prop_f32(ctx.node, &["flyline-y"], 0.0),
                prop_str(ctx.node, &["albedo-texture"]).map(str::to_owned),
                prop_str(ctx.node, &["emissive-texture"]).map(str::to_owned),
                prop_f32(ctx.node, &["animation-speed"], 1.0),
                None,
                None,
                None,
                None,
                None,
                None,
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

    let tessellation = finite_clamp(
        payload_tessellation
            .filter(|&v| v >= 2)
            .map(|v| v as f32)
            .unwrap_or_else(|| {
                prop_f32(ctx.node, &["flyline-tessellation", "tessellation"], 24.0).round()
            }),
        24.0,
        2.0,
        64.0,
    ) as usize;
    let albedo_hex = payload_albedo_color
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| prop_str(ctx.node, &["albedo-color", "color"]))
        .unwrap_or("#38bdf8");
    let albedo_color = resolve_color_with_alpha(
        albedo_hex,
        Color::srgba(0.22, 0.74, 0.97, 0.92),
        ctx.node.opacity,
    );
    let emissive_intensity = finite_clamp(
        payload_emissive_intensity
            .unwrap_or_else(|| prop_f32(ctx.node, &["emissive-intensity"], 2.0)),
        2.0,
        0.0,
        100.0,
    );
    let emissive_at_night = payload_emissive_at_night
        .unwrap_or_else(|| prop_bool(ctx.node, &["emissive-at-night"], false));
    let emissive_hex = payload_emissive_color
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| prop_str(ctx.node, &["emissive-color", "albedo-color"]))
        .unwrap_or(albedo_hex);
    let emissive_col = parse_hex_color(emissive_hex)
        .unwrap_or(Color::srgb(0.22, 0.74, 0.97))
        .to_linear();
    let base_emissive = LinearRgba::rgb(
        emissive_col.red * emissive_intensity,
        emissive_col.green * emissive_intensity,
        emissive_col.blue * emissive_intensity,
    );
    let dir_str = payload_uv_direction
        .as_deref()
        .or_else(|| prop_str(ctx.node, &["animation-direction"]));
    let v_scroll = dir_str.is_some_and(|d| d.eq_ignore_ascii_case("voffset"));
    let uv_sign = if dir_str.is_some_and(|d| {
        d.eq_ignore_ascii_case("reverse")
            || d.eq_ignore_ascii_case("down")
            || d.eq_ignore_ascii_case("right")
    }) {
        -1.0
    } else {
        1.0
    };
    let lod_dist = finite_clamp(
        prop_f32(ctx.node, &["display-distance-range"], 0.0),
        0.0,
        0.0,
        1_000_000.0,
    );

    let clean_base_url = base_texture_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .or_else(|| {
            emissive_texture_url
                .as_deref()
                .map(str::trim)
                .filter(|u| !u.is_empty())
        })
        .map(str::to_owned);
    let clean_emissive_url = emissive_texture_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(str::to_owned);

    let base_tex = clean_base_url
        .as_deref()
        .and_then(|u| ctx.binary_hub.and_then(|h| h.resolve_image(u, false)));
    let emissive_tex = clean_emissive_url
        .as_deref()
        .and_then(|u| ctx.binary_hub.and_then(|h| h.resolve_image(u, false)));
    let has_requested_tex = clean_base_url.is_some() || clean_emissive_url.is_some();
    let use_procedural_fallback =
        !has_requested_tex && base_tex.is_none() && emissive_tex.is_none();

    let mut repeat_textures = Vec::new();
    if let Some(h) = &base_tex {
        repeat_textures.push(h.clone());
    }
    if let Some(h) = &emissive_tex {
        repeat_textures.push(h.clone());
    }

    let mut all_points = Vec::new();
    let effective_thick = finite_clamp(thickness * ctx.plot_scale, 0.28, 0.06, 20.0);
    let safe_uv_speed = if uv_speed.is_finite() { uv_speed } else { 1.0 };

    let ring_mesh = ctx
        .meshes
        .add(Torus::new(effective_thick * 0.72, effective_thick * 0.92));
    let ring_mat = ctx.materials.add(StandardMaterial {
        base_color: Color::srgba(
            emissive_col.red,
            emissive_col.green,
            emissive_col.blue,
            0.85,
        ),
        emissive: base_emissive * 1.15,
        unlit: true,
        alpha_mode: AlphaMode::Blend,
        ..default()
    });

    for pair in &pairs {
        let s = if pair.use_geo {
            enu_offset_vec3(
                pair.start_geo[0],
                pair.start_geo[1],
                pair.start_geo[2],
                origin_llh[0],
                origin_llh[1],
                origin_llh[2],
            )
        } else {
            Vec3::from_array(pair.start)
        };
        let e = if pair.use_geo {
            enu_offset_vec3(
                pair.end_geo[0],
                pair.end_geo[1],
                pair.end_geo[2],
                origin_llh[0],
                origin_llh[1],
                origin_llh[2],
            )
        } else {
            Vec3::from_array(pair.end)
        };
        let arc = sample_flyline_arc(
            s,
            e,
            straight,
            pair.curvature,
            y_offset,
            tessellation.max(28),
        );
        let Some(mesh) = build_flyline_mesh(&arc, effective_thick) else {
            continue;
        };
        all_points.extend(arc);

        let active_emissive = if !emissive_at_night || ctx.is_night {
            base_emissive
        } else {
            base_emissive * 0.35
        };
        let mat = ctx.materials.add(StandardMaterial {
            base_color: if clean_base_url.is_some() && payload_albedo_color.is_none() {
                Color::srgba(
                    1.0,
                    1.0,
                    1.0,
                    finite_clamp(ctx.node.opacity, 1.0, 0.15, 1.0),
                )
            } else {
                albedo_color
            },
            base_color_texture: base_tex.clone(),
            emissive: active_emissive,
            emissive_texture: emissive_tex.clone(),
            unlit: true,
            double_sided: true,
            cull_mode: None,
            alpha_mode: AlphaMode::Blend,
            uv_transform: Affine2::IDENTITY,
            ..default()
        });
        let pair_speed = if pair.speed.is_finite() {
            pair.speed
        } else {
            1.0
        };
        let speed_val = safe_uv_speed * pair_speed * uv_sign;
        let scroll_vec = if v_scroll {
            Vec2::new(0.0, -speed_val)
        } else {
            Vec2::new(-speed_val, 0.0)
        };

        let mut ecmd = ctx.commands.spawn((
            Mesh3d(ctx.meshes.add(mesh)),
            MeshMaterial3d(mat.clone()),
            Transform::IDENTITY,
            Visibility::Inherited,
            ctx.render_layer.clone(),
            ChildOf(root),
            TwinSceneEntity {
                slot: ctx.slot,
                layer_id: ctx.node.id.clone(),
                is_root: false,
            },
            UvScrollAnim {
                slot: ctx.slot,
                speed: if super::prop_bool(ctx.node, &["play-animation", "playAnimation"], true) {
                    scroll_vec
                } else {
                    Vec2::ZERO
                },
                offset: Vec2::ZERO,
                material: mat.clone(),
                repeat_textures: repeat_textures.clone(),
                samplers_applied: false,
                emissive_at_night,
                base_emissive,
                use_procedural_fallback: false,
                pending_procedural_image: use_procedural_fallback
                    .then(build_procedural_flyline_comet_image),
            },
        ));
        if (clean_base_url.is_some() && base_tex.is_none())
            || (clean_emissive_url.is_some() && emissive_tex.is_none())
        {
            ecmd.insert(PendingPlottingMaterialTextures {
                material: mat.clone(),
                base_url: clean_base_url.clone(),
                emissive_url: clean_emissive_url.clone(),
                base_bound: base_tex.is_some() || clean_base_url.is_none(),
                emissive_bound: emissive_tex.is_some() || clean_emissive_url.is_none(),
                repeat_u: true,
                repeat_v: true,
                ..PendingPlottingMaterialTextures::default()
            });
        }
        apply_shadow_flags(&mut ecmd, ctx.node, true);
        if lod_dist > 0.0 {
            ecmd.insert(PlottingLodCull {
                slot: ctx.slot,
                min_distance: 0.0,
                max_distance: lod_dist,
                world_center: ctx.world_transform.translation,
            });
        }
        let child = ecmd.id();
        ctx.visual_registry
            .register_child(ctx.slot, &ctx.node.id, child);
        ctx.visual_registry
            .register_material(ctx.slot, &ctx.node.id, mat);

        // Animated glowing launch & landing radar ripple rings at start and end points
        for (ep_idx, endpoint) in [s, e].into_iter().enumerate() {
            let ring_child = ctx
                .commands
                .spawn((
                    Mesh3d(ring_mesh.clone()),
                    MeshMaterial3d(ring_mat.clone()),
                    Transform::from_xyz(endpoint.x, endpoint.y + y_offset + 0.03, endpoint.z),
                    Visibility::Inherited,
                    ctx.render_layer.clone(),
                    ChildOf(root),
                    TwinSceneEntity {
                        slot: ctx.slot,
                        layer_id: ctx.node.id.clone(),
                        is_root: false,
                    },
                    FlylineEndpointPulse {
                        phase: (ep_idx as f32) * 0.5,
                    },
                ))
                .id();
            ctx.visual_registry
                .register_child(ctx.slot, &ctx.node.id, ring_child);
        }
    }

    let local_bounds = compute_points_bounds(&all_points, effective_thick);
    ctx.visual_registry.set_world_bounds(
        ctx.slot,
        &ctx.node.id,
        transform_bounds_to_world(local_bounds, &ctx.world_transform),
    );
}

fn prop_vec3_pair(node: &TwinSceneNode, keys: &[&str], def: [f32; 3]) -> ([f32; 3], bool) {
    super::prop_vec3(node, keys, def)
}

/// Smooths a 3D polyline using Catmull-Rom subdivisions when `!straight`.
#[must_use]
pub fn smooth_polyline(points: &[Vec3], closed: bool, subdivisions: usize) -> Vec<Vec3> {
    let finite_pts = filter_finite_vec3(points);
    if finite_pts.len() < 3 || subdivisions <= 1 {
        return finite_pts;
    }
    let n = finite_pts.len();
    let seg_count = if closed { n } else { n - 1 };
    let mut out = Vec::with_capacity(seg_count * subdivisions + 1);
    for seg in 0..seg_count {
        let p0 = if seg == 0 {
            if closed {
                finite_pts[n - 1]
            } else {
                finite_pts[0]
            }
        } else {
            finite_pts[seg - 1]
        };
        let p1 = finite_pts[seg];
        let p2 = finite_pts[(seg + 1) % n];
        let p3 = if seg + 2 < n {
            finite_pts[seg + 2]
        } else if closed {
            finite_pts[(seg + 2) % n]
        } else {
            finite_pts[n - 1]
        };
        for step in 0..subdivisions {
            let t = step as f32 / subdivisions as f32;
            let t2 = t * t;
            let t3 = t2 * t;
            let pos = 0.5
                * ((2.0 * p1)
                    + (-p0 + p2) * t
                    + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
                    + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3);
            out.push(pos);
        }
    }
    if !closed && let Some(&last) = finite_pts.last() {
        out.push(last);
    }
    out
}

/// Builds a vertical extruded curtain wall mesh for an electronic fence (`open` or `closed`).
#[must_use]
pub fn build_fence_wall_mesh(
    points: &[Vec3],
    height: f32,
    y_offset: f32,
    closed: bool,
) -> Option<Mesh> {
    let mut ring = filter_finite_vec3(points);
    if ring.len() < 2 {
        return None;
    }
    let h = finite_clamp(height, 4.0, 0.05, 5_000.0);
    let y_off = if y_offset.is_finite() { y_offset } else { 0.0 };
    if closed && ring.len() >= 3 {
        ring.push(ring[0]);
    }
    let mut positions: Vec<[f32; 3]> = Vec::with_capacity(ring.len() * 2);
    let mut normals: Vec<[f32; 3]> = Vec::with_capacity(ring.len() * 2);
    let mut uvs: Vec<[f32; 2]> = Vec::with_capacity(ring.len() * 2);
    let mut indices: Vec<u32> = Vec::with_capacity((ring.len() - 1) * 6);

    let mut cum_u = 0.0_f32;
    for (idx, &p) in ring.iter().enumerate() {
        if idx > 0 {
            cum_u += p.distance(ring[idx - 1]) / h.max(1.0);
        }
        let tangent = if idx + 1 < ring.len() {
            (ring[idx + 1] - p).normalize_or(Vec3::X)
        } else {
            (p - ring[idx - 1]).normalize_or(Vec3::X)
        };
        let n = Vec3::new(-tangent.z, 0.0, tangent.x).normalize_or(Vec3::Z);
        let bottom = [p.x, p.y + y_off, p.z];
        let top = [p.x, p.y + y_off + h, p.z];

        let base = positions.len() as u32;
        positions.push(bottom);
        positions.push(top);
        normals.push(n.into());
        normals.push(n.into());
        uvs.push([cum_u, 1.0]);
        uvs.push([cum_u, 0.0]);

        if idx > 0 {
            let prev = base - 2;
            indices.extend_from_slice(&[prev, base, prev + 1, prev + 1, base, base + 1]);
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

/// Builds a cylindrical perimeter tube mesh along `points` at elevation `y_offset` (`fenceTube`).
#[must_use]
pub fn build_perimeter_tube_mesh(
    points: &[Vec3],
    radius: f32,
    y_offset: f32,
    closed: bool,
) -> Option<Mesh> {
    let mut ring = filter_finite_vec3(points);
    if ring.len() < 2 {
        return None;
    }
    if closed && ring.len() >= 3 {
        ring.push(ring[0]);
    }
    let rad = finite_clamp(radius, 0.15, 0.02, 10.0);
    let y_off = if y_offset.is_finite() { y_offset } else { 0.0 };
    let radial_segs = 8_usize;
    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut normals: Vec<[f32; 3]> = Vec::new();
    let mut uvs: Vec<[f32; 2]> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();

    for (i, &pt) in ring.iter().enumerate() {
        let center = Vec3::new(pt.x, pt.y + y_off, pt.z);
        let tangent = if i + 1 < ring.len() {
            (ring[i + 1] - pt).normalize_or(Vec3::X)
        } else {
            (pt - ring[i - 1]).normalize_or(Vec3::X)
        };
        let up = if tangent.dot(Vec3::Y).abs() > 0.95 {
            Vec3::Z
        } else {
            Vec3::Y
        };
        let side = tangent.cross(up).normalize_or(Vec3::X);
        let binorm = side.cross(tangent).normalize_or(Vec3::Y);
        let u = i as f32 / (ring.len() - 1).max(1) as f32;

        let ring_base = positions.len() as u32;
        for r in 0..=radial_segs {
            let theta = (r as f32 / radial_segs as f32) * TAU;
            let (s, c) = theta.sin_cos();
            let dir = side * c + binorm * s;
            positions.push((center + dir * rad).into());
            normals.push(dir.into());
            uvs.push([u, r as f32 / radial_segs as f32]);
        }

        if i > 0 {
            let prev_base = ring_base - (radial_segs as u32 + 1);
            for r in 0..radial_segs as u32 {
                let a = prev_base + r;
                let b = ring_base + r;
                indices.extend_from_slice(&[a, b, a + 1, a + 1, b, b + 1]);
            }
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

/// Validates and tessellates a closed fence footprint via `lyon_tessellation::FillTessellator`
/// for optional subtle ground border fill.
#[must_use]
pub fn build_closed_footprint_mesh(points: &[Vec3], y_offset: f32) -> Option<Mesh> {
    if points.len() < 3 || !points.iter().all(|p| p.is_finite()) {
        return None;
    }
    let y_off = if y_offset.is_finite() { y_offset } else { 0.0 };
    let mut builder = Path::builder();
    builder.begin(lyon_tessellation::math::point(points[0].x, points[0].z));
    for p in &points[1..] {
        builder.line_to(lyon_tessellation::math::point(p.x, p.z));
    }
    builder.close();
    let path = builder.build();
    let mut geometry: VertexBuffers<[f32; 2], u32> = VertexBuffers::new();
    let mut tess = FillTessellator::new();
    tess.tessellate_path(
        &path,
        &FillOptions::default(),
        &mut BuffersBuilder::new(&mut geometry, |v: FillVertex| v.position().to_array()),
    )
    .ok()?;
    if geometry.indices.len() < 3
        || !geometry
            .vertices
            .iter()
            .all(|[x, z]| x.is_finite() && z.is_finite())
    {
        return None;
    }
    let positions: Vec<[f32; 3]> = geometry
        .vertices
        .iter()
        .map(|[x, z]| [*x, y_off + 0.01, *z])
        .collect();
    let normals = vec![[0.0, 1.0, 0.0]; positions.len()];
    let uvs: Vec<[f32; 2]> = geometry.vertices.clone();
    Some(
        Mesh::new(
            PrimitiveTopology::TriangleList,
            RenderAssetUsages::default(),
        )
        .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, positions)
        .with_inserted_attribute(Mesh::ATTRIBUTE_NORMAL, normals)
        .with_inserted_attribute(Mesh::ATTRIBUTE_UV_0, uvs)
        .with_inserted_indices(Indices::U32(geometry.indices)),
    )
}

/// Spawns a `TwinNodeKind::Fence` electronic fence node.
pub fn spawn_fence_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) {
    let root = spawn_plotting_root(ctx);
    let use_geo =
        prop_str(ctx.node, &["fence-location-type"]).is_some_and(|s| s.eq_ignore_ascii_case("geo"));
    let mut chinese_comma_fields = Vec::new();

    let (
        raw_points,
        straight,
        height,
        y_offset,
        base_texture_url,
        emissive_texture_url,
        uv_speed,
        has_pipe,
        pipe_radius,
        fence_offset,
        payload_closed,
        payload_emissive_intensity,
        payload_emissive_at_night,
        payload_pipe_y_offset,
        payload_albedo_color,
        payload_emissive_color,
        payload_uv_direction,
    ) = match &ctx.node.payload {
        Some(TwinNodePayload::Fence {
            points,
            straight,
            height,
            y_offset,
            base_texture_url,
            emissive_texture_url,
            uv_speed,
            has_pipe,
            pipe_radius,
            offset,
            closed,
            emissive_intensity,
            emissive_at_night,
            pipe_y_offset,
            albedo_color,
            emissive_color,
            uv_direction,
        }) => (
            points
                .iter()
                .map(|p| Vec3::from_array(*p))
                .filter(|p| p.is_finite())
                .collect::<Vec<_>>(),
            *straight,
            *height,
            *y_offset,
            base_texture_url.clone(),
            emissive_texture_url.clone(),
            *uv_speed,
            *has_pipe,
            *pipe_radius,
            Vec3::from_array(*offset),
            Some(*closed),
            Some(*emissive_intensity),
            Some(*emissive_at_night),
            *pipe_y_offset,
            albedo_color.clone(),
            emissive_color.clone(),
            uv_direction.clone(),
        ),
        _ => {
            let (pts, had_cc) = prop_points_vec3(
                ctx.node,
                &["points", "fence-points"],
                &ctx.twin_doc.scene_settings.world_origin,
                use_geo,
            );
            if had_cc {
                chinese_comma_fields.push("points".to_owned());
            }
            (
                pts,
                prop_bool(ctx.node, &["straight-fence"], false),
                prop_f32(ctx.node, &["fence-height"], 4.0),
                prop_f32(ctx.node, &["fence-y", "fence-offset"], 0.0),
                prop_str(ctx.node, &["albedo-texture"]).map(str::to_owned),
                prop_str(ctx.node, &["emissive-texture"]).map(str::to_owned),
                prop_f32(
                    ctx.node,
                    &["animation-emissiveTexture-speed", "animation-speed"],
                    1.0,
                ),
                prop_bool(ctx.node, &["fenceTube"], false),
                prop_f32(ctx.node, &["tube-size"], 0.15),
                Vec3::ZERO,
                None,
                None,
                None,
                0.0,
                None,
                None,
                None,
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

    let closed = payload_closed
        .unwrap_or_else(|| prop_bool(ctx.node, &["close", "closed"], raw_points.len() >= 3));
    let safe_offset = if fence_offset.is_finite() {
        fence_offset
    } else {
        Vec3::ZERO
    };
    let shifted_raw: Vec<Vec3> = raw_points.into_iter().map(|p| p + safe_offset).collect();
    let points = if shifted_raw.len() >= 2 {
        if straight {
            shifted_raw
        } else {
            smooth_polyline(&shifted_raw, closed, 6)
        }
    } else {
        vec![
            safe_offset + Vec3::new(-4.0, 0.0, -4.0),
            safe_offset + Vec3::new(4.0, 0.0, -4.0),
            safe_offset + Vec3::new(4.0, 0.0, 4.0),
            safe_offset + Vec3::new(-4.0, 0.0, 4.0),
        ]
    };

    let wall_height = finite_clamp(height * ctx.plot_scale, 4.0, 0.1, 500.0);
    let safe_y_offset = if y_offset.is_finite() { y_offset } else { 0.0 };
    let safe_uv_speed = if uv_speed.is_finite() { uv_speed } else { 1.0 };
    let albedo_hex = payload_albedo_color
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| prop_str(ctx.node, &["albedo-color", "color"]))
        .unwrap_or("#22d3ee");
    let albedo_color = resolve_color_with_alpha(
        albedo_hex,
        Color::srgba(0.13, 0.83, 0.93, 0.58),
        finite_clamp(ctx.node.opacity, 0.85, 0.0, 0.85),
    );
    let emissive_intensity = finite_clamp(
        payload_emissive_intensity
            .unwrap_or_else(|| prop_f32(ctx.node, &["emissive-intensity"], 2.5)),
        2.5,
        0.0,
        100.0,
    );
    let emissive_at_night = payload_emissive_at_night
        .unwrap_or_else(|| prop_bool(ctx.node, &["emissive-at-night"], false));
    let emissive_hex = payload_emissive_color
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| prop_str(ctx.node, &["emissive-color", "albedo-color"]))
        .unwrap_or(albedo_hex);
    let emissive_col = parse_hex_color(emissive_hex)
        .unwrap_or(Color::srgb(0.13, 0.83, 0.93))
        .to_linear();
    let base_emissive = LinearRgba::rgb(
        emissive_col.red * emissive_intensity,
        emissive_col.green * emissive_intensity,
        emissive_col.blue * emissive_intensity,
    );
    let dir_str = payload_uv_direction
        .as_deref()
        .or_else(|| prop_str(ctx.node, &["animation-direction"]));
    let v_scroll = dir_str.is_none_or(|d| !d.eq_ignore_ascii_case("uoffset"));
    let uv_sign = if dir_str.is_some_and(|d| {
        d.eq_ignore_ascii_case("reverse")
            || d.eq_ignore_ascii_case("down")
            || d.eq_ignore_ascii_case("right")
    }) {
        -1.0
    } else {
        1.0
    };

    let clean_base_url = base_texture_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(str::to_owned);
    let clean_emissive_url = emissive_texture_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(str::to_owned);

    let base_tex = clean_base_url
        .as_deref()
        .and_then(|u| ctx.binary_hub.and_then(|h| h.resolve_image(u, false)));
    let emissive_tex = clean_emissive_url
        .as_deref()
        .and_then(|u| ctx.binary_hub.and_then(|h| h.resolve_image(u, false)));
    let has_requested_tex = clean_base_url.is_some() || clean_emissive_url.is_some();
    let use_procedural_fallback =
        !has_requested_tex && base_tex.is_none() && emissive_tex.is_none();

    let mut repeat_textures = Vec::new();
    if let Some(h) = &base_tex {
        repeat_textures.push(h.clone());
    }
    if let Some(h) = &emissive_tex {
        repeat_textures.push(h.clone());
    }

    if let Some(wall_mesh) = build_fence_wall_mesh(&points, wall_height, safe_y_offset, closed) {
        let active_emissive = if !emissive_at_night || ctx.is_night {
            base_emissive
        } else {
            LinearRgba::BLACK
        };
        let uv_sx =
            super::prop_f32(ctx.node, &["uvScaleX", "albedo-uvScaleX"], 1.0).clamp(0.05, 256.0);
        let uv_sy =
            super::prop_f32(ctx.node, &["uvScaleY", "albedo-uvScaleY"], 1.0).clamp(0.05, 256.0);
        let play_anim = super::prop_bool(ctx.node, &["play-animation", "playAnimation"], true);
        let wall_mat = ctx.materials.add(StandardMaterial {
            base_color: albedo_color,
            base_color_texture: base_tex.clone(),
            emissive: active_emissive,
            emissive_texture: emissive_tex.clone(),
            unlit: true,
            double_sided: true,
            cull_mode: None,
            alpha_mode: AlphaMode::Blend,
            uv_transform: Affine2::from_scale(Vec2::new(uv_sx, uv_sy)),
            ..default()
        });
        let scroll_vec = if !play_anim {
            Vec2::ZERO
        } else if v_scroll {
            Vec2::new(0.0, safe_uv_speed * 0.25 * uv_sign)
        } else {
            Vec2::new(safe_uv_speed * 0.25 * uv_sign, 0.0)
        };
        let mut ecmd = ctx.commands.spawn((
            Mesh3d(ctx.meshes.add(wall_mesh)),
            MeshMaterial3d(wall_mat.clone()),
            Transform::IDENTITY,
            Visibility::Inherited,
            ctx.render_layer.clone(),
            ChildOf(root),
            TwinSceneEntity {
                slot: ctx.slot,
                layer_id: ctx.node.id.clone(),
                is_root: false,
            },
            UvScrollAnim {
                slot: ctx.slot,
                speed: scroll_vec,
                offset: Vec2::ZERO,
                material: wall_mat.clone(),
                repeat_textures,
                samplers_applied: false,
                emissive_at_night,
                base_emissive,
                use_procedural_fallback: false,
                pending_procedural_image: use_procedural_fallback
                    .then(build_procedural_fence_energy_wall_image),
            },
        ));
        if (clean_base_url.is_some() && base_tex.is_none())
            || (clean_emissive_url.is_some() && emissive_tex.is_none())
        {
            ecmd.insert(PendingPlottingMaterialTextures {
                material: wall_mat.clone(),
                base_url: clean_base_url,
                emissive_url: clean_emissive_url,
                base_bound: base_tex.is_some(),
                emissive_bound: emissive_tex.is_some(),
                repeat_u: true,
                repeat_v: true,
                ..PendingPlottingMaterialTextures::default()
            });
        }
        apply_shadow_flags(&mut ecmd, ctx.node, true);
        let child = ecmd.id();
        ctx.visual_registry
            .register_child(ctx.slot, &ctx.node.id, child);
        ctx.visual_registry
            .register_material(ctx.slot, &ctx.node.id, wall_mat);
    }

    // Crisp glowing ground base rail along the fence perimeter
    if let Some(base_rail_mesh) =
        build_perimeter_tube_mesh(&points, 0.045, safe_y_offset + 0.03, closed)
    {
        let rail_mat = ctx.materials.add(StandardMaterial {
            base_color: Color::srgba(
                emissive_col.red,
                emissive_col.green,
                emissive_col.blue,
                0.92,
            ),
            emissive: base_emissive * 1.15,
            unlit: true,
            alpha_mode: AlphaMode::Blend,
            ..default()
        });
        let rail_child = ctx
            .commands
            .spawn((
                Mesh3d(ctx.meshes.add(base_rail_mesh)),
                MeshMaterial3d(rail_mat.clone()),
                Transform::IDENTITY,
                Visibility::Inherited,
                ctx.render_layer.clone(),
                ChildOf(root),
                TwinSceneEntity {
                    slot: ctx.slot,
                    layer_id: ctx.node.id.clone(),
                    is_root: false,
                },
            ))
            .id();
        ctx.visual_registry
            .register_child(ctx.slot, &ctx.node.id, rail_child);
        ctx.visual_registry
            .register_material(ctx.slot, &ctx.node.id, rail_mat);
    }

    if has_pipe {
        let raw_tube_y = if payload_pipe_y_offset.is_finite() && payload_pipe_y_offset.abs() > 1e-4
        {
            safe_y_offset + payload_pipe_y_offset
        } else {
            prop_f32(ctx.node, &["tube-y"], safe_y_offset + wall_height)
        };
        let tube_y = if raw_tube_y.is_finite() {
            raw_tube_y
        } else {
            safe_y_offset + wall_height
        };
        let tube_rad = finite_clamp(pipe_radius * ctx.plot_scale, 0.15, 0.03, 5.0);
        if let Some(tube_mesh) = build_perimeter_tube_mesh(&points, tube_rad, tube_y, closed) {
            let tube_em_col =
                parse_hex_color(prop_str(ctx.node, &["tube-emissive-color"]).unwrap_or("#38bdf8"))
                    .unwrap_or(Color::srgb(0.22, 0.74, 0.97))
                    .to_linear();
            let tube_em_int = finite_clamp(
                prop_f32(ctx.node, &["tube-emissive-intensity"], 4.0),
                4.0,
                0.0,
                100.0,
            );
            let tube_night_only =
                super::prop_bool(ctx.node, &["tube-emissive-at-night"], emissive_at_night);
            let tube_tex_url = prop_str(ctx.node, &["tube-emissive-texture"])
                .map(str::trim)
                .filter(|u| !u.is_empty())
                .map(str::to_owned);
            let tube_tex = tube_tex_url
                .as_deref()
                .and_then(|u| ctx.binary_hub.and_then(|hub| hub.resolve_image(u, false)));
            let tube_base_em = LinearRgba::rgb(
                tube_em_col.red * tube_em_int,
                tube_em_col.green * tube_em_int,
                tube_em_col.blue * tube_em_int,
            );
            let tube_mat = ctx.materials.add(StandardMaterial {
                base_color: Color::srgb(0.75, 0.94, 1.0),
                emissive: if !tube_night_only || ctx.is_night {
                    tube_base_em
                } else {
                    LinearRgba::BLACK
                },
                emissive_texture: tube_tex.clone(),
                unlit: false,
                ..default()
            });
            let mut ecmd = ctx.commands.spawn((
                Mesh3d(ctx.meshes.add(tube_mesh)),
                MeshMaterial3d(tube_mat.clone()),
                Transform::IDENTITY,
                Visibility::Inherited,
                ctx.render_layer.clone(),
                ChildOf(root),
                TwinSceneEntity {
                    slot: ctx.slot,
                    layer_id: ctx.node.id.clone(),
                    is_root: false,
                },
                UvScrollAnim {
                    slot: ctx.slot,
                    speed: Vec2::ZERO,
                    offset: Vec2::ZERO,
                    material: tube_mat.clone(),
                    repeat_textures: tube_tex.iter().cloned().collect(),
                    samplers_applied: false,
                    emissive_at_night: tube_night_only,
                    base_emissive: tube_base_em,
                    use_procedural_fallback: false,
                    pending_procedural_image: None,
                },
            ));
            if tube_tex_url.is_some() && tube_tex.is_none() {
                ecmd.insert(PendingPlottingMaterialTextures {
                    material: tube_mat.clone(),
                    base_url: None,
                    emissive_url: tube_tex_url,
                    base_bound: true,
                    emissive_bound: false,
                    repeat_u: true,
                    repeat_v: true,
                    ..PendingPlottingMaterialTextures::default()
                });
            }
            apply_shadow_flags(&mut ecmd, ctx.node, true);
            let child = ecmd.id();
            ctx.visual_registry
                .register_child(ctx.slot, &ctx.node.id, child);
            ctx.visual_registry
                .register_material(ctx.slot, &ctx.node.id, tube_mat);
        }
    }

    let mut bound_pts = points.clone();
    bound_pts.extend(
        points
            .iter()
            .map(|p| Vec3::new(p.x, p.y + safe_y_offset + wall_height, p.z)),
    );
    let local_bounds = compute_points_bounds(&bound_pts, 0.3);
    ctx.visual_registry.set_world_bounds(
        ctx.slot,
        &ctx.node.id,
        transform_bounds_to_world(local_bounds, &ctx.world_transform),
    );
}

/// Radar beacon scale pulse attached to flyline launch/landing ground rings.
#[derive(Component, Debug, Clone, Copy)]
pub struct FlylineEndpointPulse {
    /// Phase offset `[0..1]`.
    pub phase: f32,
}

/// Animates [`FlylineEndpointPulse`] ground rings with a smooth expanding radar beacon pulse.
pub fn step_flyline_endpoint_pulses(
    time: Res<Time>,
    mut rings: Query<(&FlylineEndpointPulse, &mut Transform)>,
) {
    let t = time.elapsed_secs();
    for (pulse, mut tf) in &mut rings {
        let wave = (t * 1.45 + pulse.phase).fract();
        let s = 0.72 + wave * 0.88;
        tf.scale = Vec3::new(s, 1.0, s);
    }
}

/// Synthesizes ShanHaiBi's 1:1 vertical gradient glowing electronic fence energy curtain texture
/// (`128x128`: intense glowing bottom energy base at `v = 1`, smooth exponential fade to `alpha = 0`
/// at `v = 0` top crest, plus horizontal scanlines & subtle vertical energy pillars).
#[must_use]
pub fn build_procedural_fence_energy_wall_image() -> Image {
    use bevy::{
        image::{ImageAddressMode, ImageFilterMode, ImageSampler, ImageSamplerDescriptor},
        render::render_resource::{Extent3d, TextureDimension, TextureFormat},
    };
    const W: u32 = 128;
    const H: u32 = 128;
    let mut data = Vec::with_capacity((W * H * 4) as usize);
    for y in 0..H {
        // `build_fence_wall_mesh` maps bottom -> v=1.0, top -> v=0.0
        let v = (y as f32 + 0.5) / H as f32;
        let vertical_fade = v.powf(1.75);
        let base_glow = ((v - 0.84) / 0.16).clamp(0.0, 1.0).powi(2);
        let scanline = ((v * 26.0 * std::f32::consts::PI).sin() * 0.5 + 0.5).powi(3) * 0.28;
        for x in 0..W {
            let u = (x as f32 + 0.5) / W as f32;
            let chevron =
                (((u * 3.0 + (1.0 - v) * 1.5) * std::f32::consts::TAU).sin() * 0.5 + 0.5).powi(2);
            let pillar = ((u * 8.0 * std::f32::consts::PI).cos().abs()).powi(10) * 0.25;
            let lum =
                (0.45 + 0.42 * chevron + scanline + pillar + 0.55 * base_glow).clamp(0.0, 1.0);
            let alpha = ((vertical_fade * (0.38 + 0.52 * chevron + pillar) + base_glow * 0.85)
                * (1.0 - (1.0 - v).powi(6)))
            .clamp(0.0, 1.0);
            let rgb = (lum * 255.0).round() as u8;
            let a = (alpha * 255.0).round() as u8;
            data.extend_from_slice(&[rgb, rgb, rgb, a]);
        }
    }
    let mut img = Image::new(
        Extent3d {
            width: W,
            height: H,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        data,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD,
    );
    img.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor {
        address_mode_u: ImageAddressMode::Repeat,
        address_mode_v: ImageAddressMode::Repeat,
        mag_filter: ImageFilterMode::Linear,
        min_filter: ImageFilterMode::Linear,
        mipmap_filter: ImageFilterMode::Linear,
        ..ImageSamplerDescriptor::linear()
    });
    img
}

/// Synthesizes a bright-head / smooth-exponential-tail `128x16` comet streak texture for untextured flylines.
#[must_use]
pub fn build_procedural_flyline_comet_image() -> Image {
    use bevy::{
        image::{ImageAddressMode, ImageFilterMode, ImageSampler, ImageSamplerDescriptor},
        render::render_resource::{Extent3d, TextureDimension, TextureFormat},
    };
    const W: u32 = 128;
    const H: u32 = 16;
    let mut data = Vec::with_capacity((W * H * 4) as usize);
    for y in 0..H {
        let v = (y as f32 + 0.5) / H as f32;
        let cross = (1.0 - (v * 2.0 - 1.0).abs()).clamp(0.0, 1.0).powf(0.55);
        for x in 0..W {
            let u = (x as f32 + 0.5) / W as f32;
            // Base ambient guide rail (0.14) + bright leading comet head near u = 0.85..0.98
            let tail = if u <= 0.92 {
                (u / 0.92).powf(3.4)
            } else {
                ((1.0 - u) / 0.08).clamp(0.0, 1.0)
            };
            let head = ((u - 0.80) / 0.14).clamp(0.0, 1.0).powi(3);
            let lum = (0.35 + 0.65 * (tail * 0.75 + head * 0.55)).clamp(0.0, 1.0);
            let alpha = ((0.14 + 0.86 * tail) * cross).clamp(0.0, 1.0);
            let rgb = (lum * 255.0).round() as u8;
            let a = (alpha * 255.0).round() as u8;
            data.extend_from_slice(&[rgb, rgb, rgb, a]);
        }
    }
    let mut img = Image::new(
        Extent3d {
            width: W,
            height: H,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        data,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD,
    );
    img.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor {
        address_mode_u: ImageAddressMode::Repeat,
        address_mode_v: ImageAddressMode::Repeat,
        mag_filter: ImageFilterMode::Linear,
        min_filter: ImageFilterMode::Linear,
        mipmap_filter: ImageFilterMode::Linear,
        ..ImageSamplerDescriptor::linear()
    });
    img
}
