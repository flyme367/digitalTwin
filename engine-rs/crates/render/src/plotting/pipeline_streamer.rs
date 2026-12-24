//! 3D Pipelines (parallel-transport Bishop sweep), Streamers, and Extruded Polygons (`F12.4`–`F12.6`, `P39`).

use std::f32::consts::TAU;

use bevy::{
    asset::RenderAssetUsages,
    image::{ImageAddressMode, ImageFilterMode, ImageSampler, ImageSamplerDescriptor},
    math::Affine2,
    mesh::{Indices, PrimitiveTopology},
    prelude::*,
    render::render_resource::{Extent3d, TextureDimension, TextureFormat},
};
use digitaltwin_scene::{TwinNodePayload, TwinStreamerDirection};
use lyon_tessellation::{
    BuffersBuilder, FillOptions, FillTessellator, FillVertex, VertexBuffers, path::Path,
};

use crate::{
    postfx::parse_hex_color,
    scene3d::{NodeSpawnContext, TwinSceneEntity},
};

use super::{
    PendingPlottingMaterialTextures, PlottingLodCull, UvScrollAnim, apply_shadow_flags,
    compute_points_bounds, filter_finite_vec3, finite_clamp, flyline_fence::smooth_polyline,
    parse_weighted_gradient_stops, prop_bool, prop_f32, prop_points_vec3, prop_str, prop_str_list,
    prop_vec3, queue_chinese_comma_diagnostics, resolve_color_with_alpha, sample_weighted_gradient,
    spawn_plotting_root, transform_bounds_to_world,
};

/// Builds a swept 3D cylindrical tube mesh using parallel-transport (Bishop) frames to prevent
/// Frenet frame twist flips along vertical/sharp bends.
#[must_use]
pub fn build_parallel_transport_pipeline_mesh(
    points: &[Vec3],
    radius: f32,
    radial_segs: usize,
    connect_segments: bool,
) -> Option<Mesh> {
    if points.len() < 2 {
        return None;
    }
    let rad = finite_clamp(radius, 0.25, 0.02, 20.0);
    let segs = radial_segs.clamp(6, 24);

    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut normals: Vec<[f32; 3]> = Vec::new();
    let mut uvs: Vec<[f32; 2]> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();

    // Filter non-finite points and clean consecutive duplicate points.
    let mut clean: Vec<Vec3> = Vec::with_capacity(points.len());
    for &p in points {
        if !p.is_finite() {
            continue;
        }
        if clean
            .last()
            .is_none_or(|prev| prev.distance_squared(p) > 1e-6)
        {
            clean.push(p);
        }
    }
    if clean.len() < 2 {
        return None;
    }

    if !connect_segments {
        for pair in clean.windows(2) {
            let a = pair[0];
            let b = pair[1];
            let tangent = (b - a).normalize_or(Vec3::X);
            let ref_up = if tangent.dot(Vec3::Y).abs() > 0.92 {
                Vec3::Z
            } else {
                Vec3::Y
            };
            let n0 = tangent.cross(ref_up).normalize_or(Vec3::X);
            let b0 = tangent.cross(n0).normalize_or(Vec3::Y);
            let len = a.distance(b).max(1e-3);
            for (end_idx, center) in [a, b].into_iter().enumerate() {
                let u = if end_idx == 0 { 0.0 } else { len / (rad * TAU) };
                let ring_base = positions.len() as u32;
                for r in 0..=segs {
                    let theta = (r as f32 / segs as f32) * TAU;
                    let (s, c) = theta.sin_cos();
                    let dir = n0 * c + b0 * s;
                    positions.push((center + dir * rad).into());
                    normals.push(dir.into());
                    uvs.push([u, r as f32 / segs as f32]);
                }
                if end_idx == 1 {
                    let prev_base = ring_base - (segs as u32 + 1);
                    for r in 0..segs as u32 {
                        let ia = prev_base + r;
                        let ib = ring_base + r;
                        indices.extend_from_slice(&[ia, ib, ia + 1, ia + 1, ib, ib + 1]);
                    }
                }
            }
        }
    } else {
        let mut tangents: Vec<Vec3> = Vec::with_capacity(clean.len());
        for i in 0..clean.len() {
            let t = if i == 0 {
                (clean[1] - clean[0]).normalize_or(Vec3::X)
            } else if i + 1 == clean.len() {
                (clean[i] - clean[i - 1]).normalize_or(Vec3::X)
            } else {
                let t_in = (clean[i] - clean[i - 1]).normalize_or(Vec3::X);
                let t_out = (clean[i + 1] - clean[i]).normalize_or(Vec3::X);
                (t_in + t_out).normalize_or(t_out)
            };
            tangents.push(t);
        }

        let first_t = tangents[0];
        let ref_up = if first_t.dot(Vec3::Y).abs() > 0.92 {
            Vec3::Z
        } else {
            Vec3::Y
        };
        let mut normal = first_t.cross(ref_up).normalize_or(Vec3::X);
        let mut cum_u = 0.0_f32;

        for (i, &center) in clean.iter().enumerate() {
            let t = tangents[i];
            if i > 0 {
                cum_u += center.distance(clean[i - 1]) / (rad * TAU).max(0.1);
                let prev_t = tangents[i - 1];
                let q = Quat::from_rotation_arc(prev_t, t);
                normal = (q * normal).normalize_or(normal);
                // Re-orthogonalize against tangent.
                normal = (normal - t * normal.dot(t)).normalize_or(normal);
            }
            let binormal = t.cross(normal).normalize_or(Vec3::Y);

            let ring_base = positions.len() as u32;
            for r in 0..=segs {
                let theta = (r as f32 / segs as f32) * TAU;
                let (s, c) = theta.sin_cos();
                let dir = normal * c + binormal * s;
                positions.push((center + dir * rad).into());
                normals.push(dir.into());
                uvs.push([cum_u, r as f32 / segs as f32]);
            }

            if i > 0 {
                let prev_base = ring_base - (segs as u32 + 1);
                for r in 0..segs as u32 {
                    let ia = prev_base + r;
                    let ib = ring_base + r;
                    indices.extend_from_slice(&[ia, ib, ia + 1, ia + 1, ib, ib + 1]);
                }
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

/// Spawns a `TwinNodeKind::Pipeline` node.
pub fn spawn_pipeline_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) {
    let root = spawn_plotting_root(ctx);
    let mut chinese_comma_fields = Vec::new();
    let (
        raw_points,
        offset,
        radius,
        lod_distance,
        connect_segments,
        base_texture_url,
        alpha_texture_url,
        emissive_texture_url,
        rough_metal_texture_url,
        uv_speed,
        payload_disable_lighting,
        payload_unlit,
        payload_emissive_intensity,
        payload_emissive_at_night,
        payload_metallic,
        payload_albedo_color,
        payload_emissive_color,
    ) = match &ctx.node.payload {
        Some(TwinNodePayload::Pipeline {
            points,
            radius,
            offset,
            lod_distance,
            connect_segments,
            base_texture_url,
            alpha_texture_url,
            emissive_texture_url,
            rough_metal_texture_url,
            uv_speed,
            disable_lighting,
            unlit,
            emissive_intensity,
            emissive_at_night,
            metallic,
            albedo_color,
            emissive_color,
        }) => (
            points
                .iter()
                .map(|p| Vec3::from_array(*p))
                .filter(|p| p.is_finite())
                .collect::<Vec<_>>(),
            Vec3::from_array(*offset),
            *radius,
            *lod_distance,
            *connect_segments,
            base_texture_url.clone(),
            alpha_texture_url.clone(),
            emissive_texture_url.clone(),
            rough_metal_texture_url.clone(),
            *uv_speed,
            Some(*disable_lighting),
            Some(*unlit),
            Some(*emissive_intensity),
            Some(*emissive_at_night),
            Some(*metallic),
            albedo_color.clone(),
            emissive_color.clone(),
        ),
        _ => {
            let (pts, cc_pts) = prop_points_vec3(
                ctx.node,
                &["points"],
                &ctx.twin_doc.scene_settings.world_origin,
                false,
            );
            if cc_pts {
                chinese_comma_fields.push("points".to_owned());
            }
            let (off, cc_off) = prop_vec3(ctx.node, &["offset"], [0.0, 0.0, 0.0]);
            if cc_off {
                chinese_comma_fields.push("offset".to_owned());
            }
            (
                pts,
                Vec3::from_array(off),
                prop_f32(ctx.node, &["radius"], 0.25),
                prop_f32(ctx.node, &["lodDistance", "lod-distance"], 10_000.0),
                prop_bool(ctx.node, &["connectSegments", "connect-segments"], true),
                prop_str(ctx.node, &["baseTextureUrl", "base-texture"]).map(str::to_owned),
                prop_str(ctx.node, &["alphaTextureUrl", "alpha-texture"]).map(str::to_owned),
                prop_str(ctx.node, &["emissiveTextureUrl", "emissive-texture"]).map(str::to_owned),
                prop_str(ctx.node, &["roughMetalTextureUrl", "rough-metal-texture"])
                    .map(str::to_owned),
                prop_f32(ctx.node, &["uvSpeed", "uv-speed"], 1.0),
                None,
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

    let safe_offset = if offset.is_finite() {
        offset
    } else {
        Vec3::ZERO
    };
    let mut pts: Vec<Vec3> = if raw_points.len() >= 2 {
        raw_points.into_iter().map(|p| p + safe_offset).collect()
    } else {
        vec![
            safe_offset + Vec3::new(-5.0, 0.5, 0.0),
            safe_offset + Vec3::new(0.0, 0.5, 0.0),
            safe_offset + Vec3::new(5.0, 0.5, 0.0),
        ]
    };
    if pts.len() < 2 {
        pts.push(Vec3::new(5.0, 0.5, 0.0));
    }

    let rad = finite_clamp(radius * ctx.plot_scale, 0.25, 0.02, 20.0);
    let safe_uv_speed = if uv_speed.is_finite() { uv_speed } else { 1.0 };
    let pipe_pts = if connect_segments && pts.len() >= 3 {
        bevel_polyline_corners(&pts, rad * 1.5, 4)
    } else {
        pts.clone()
    };
    let Some(mesh) = build_parallel_transport_pipeline_mesh(&pipe_pts, rad, 16, connect_segments)
    else {
        return;
    };

    let clean_base_url = base_texture_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(str::to_owned);
    let clean_alpha_url = alpha_texture_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(str::to_owned);
    let clean_emissive_url = emissive_texture_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(str::to_owned);
    let clean_rough_metal_url = rough_metal_texture_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(str::to_owned);

    let base_tex = clean_base_url
        .as_deref()
        .and_then(|u| ctx.binary_hub.and_then(|h| h.resolve_image(u, false)));
    let alpha_tex = clean_alpha_url
        .as_deref()
        .and_then(|u| ctx.binary_hub.and_then(|h| h.resolve_image(u, true)));
    let emissive_tex = clean_emissive_url
        .as_deref()
        .and_then(|u| ctx.binary_hub.and_then(|h| h.resolve_image(u, false)));
    let rough_metal_tex = clean_rough_metal_url
        .as_deref()
        .and_then(|u| ctx.binary_hub.and_then(|h| h.resolve_image(u, true)));
    let has_requested_tex = clean_base_url.is_some()
        || clean_emissive_url.is_some()
        || clean_alpha_url.is_some();
    let use_procedural_fallback = !has_requested_tex
        && base_tex.is_none()
        && emissive_tex.is_none()
        && alpha_tex.is_none();

    let mut repeat_textures = Vec::new();
    for h in [&base_tex, &alpha_tex, &emissive_tex, &rough_metal_tex]
        .into_iter()
        .flatten()
    {
        repeat_textures.push(h.clone());
    }

    let albedo_hex = payload_albedo_color
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| prop_str(ctx.node, &["color", "albedo-color"]))
        .unwrap_or("#38bdf8");
    let base_color = resolve_color_with_alpha(
        albedo_hex,
        Color::srgba(0.22, 0.74, 0.97, 1.0),
        ctx.node.opacity,
    );
    let emissive_intensity = finite_clamp(
        payload_emissive_intensity
            .unwrap_or_else(|| prop_f32(ctx.node, &["glow-intensity", "emissive-intensity"], 1.0)),
        1.0,
        0.0,
        100.0,
    );
    let emissive_at_night = payload_emissive_at_night
        .unwrap_or_else(|| prop_bool(ctx.node, &["emissive-at-night"], false));
    let emissive_col = parse_hex_color(
        payload_emissive_color
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("#38bdf8"),
    )
    .unwrap_or(Color::srgb(0.22, 0.74, 0.97))
    .to_linear();
    let base_emissive = if emissive_tex.is_some() || ctx.selected {
        LinearRgba::rgb(
            emissive_col.red * emissive_intensity.max(0.5),
            emissive_col.green * emissive_intensity.max(0.5),
            emissive_col.blue * emissive_intensity.max(0.5),
        )
    } else if payload_emissive_color.is_some() {
        LinearRgba::rgb(
            emissive_col.red * emissive_intensity,
            emissive_col.green * emissive_intensity,
            emissive_col.blue * emissive_intensity,
        )
    } else {
        LinearRgba::rgb(
            0.05 * emissive_intensity,
            0.25 * emissive_intensity,
            0.45 * emissive_intensity,
        )
    };
    let active_emissive = if !emissive_at_night || ctx.is_night {
        base_emissive
    } else {
        LinearRgba::BLACK
    };
    let is_unlit = payload_unlit.unwrap_or_else(|| prop_bool(ctx.node, &["unlit"], false))
        || payload_disable_lighting
            .unwrap_or_else(|| prop_bool(ctx.node, &["disableLighting"], false));
    let metallic = finite_clamp(
        payload_metallic.unwrap_or_else(|| prop_f32(ctx.node, &["metallic"], 0.35)),
        0.35,
        0.0,
        1.0,
    );
    let needs_alpha_composite = clean_alpha_url.is_some();
    let alpha_mode = if needs_alpha_composite || ctx.node.opacity < 0.99 {
        AlphaMode::Blend
    } else {
        AlphaMode::Opaque
    };

    let mat = ctx.materials.add(StandardMaterial {
        base_color,
        base_color_texture: base_tex.clone(),
        emissive: active_emissive,
        emissive_texture: emissive_tex.clone(),
        metallic_roughness_texture: rough_metal_tex.clone(),
        metallic,
        unlit: is_unlit,
        perceptual_roughness: 0.42,
        alpha_mode,
        uv_transform: Affine2::IDENTITY,
        ..default()
    });

    let clamped_lod = if lod_distance.is_finite() && lod_distance > 0.0 {
        lod_distance.clamp(5_000.0, 50_000.0)
    } else {
        0.0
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
            speed: Vec2::new(-safe_uv_speed * 0.5, 0.0),
            offset: Vec2::ZERO,
            material: mat.clone(),
            repeat_textures,
            samplers_applied: false,
            emissive_at_night,
            base_emissive,
            use_procedural_fallback,
            pending_procedural_image: None,
        },
    ));
    if (clean_base_url.is_some() && base_tex.is_none())
        || (clean_emissive_url.is_some() && emissive_tex.is_none())
        || needs_alpha_composite
        || (clean_rough_metal_url.is_some() && rough_metal_tex.is_none())
    {
        ecmd.insert(PendingPlottingMaterialTextures {
            material: mat.clone(),
            base_url: clean_base_url,
            emissive_url: clean_emissive_url,
            alpha_url: clean_alpha_url,
            rough_metal_url: clean_rough_metal_url,
            base_bound: base_tex.is_some(),
            emissive_bound: emissive_tex.is_some(),
            alpha_bound: !needs_alpha_composite,
            rough_metal_bound: rough_metal_tex.is_some(),
            repeat_u: true,
            repeat_v: true,
            ..PendingPlottingMaterialTextures::default()
        });
    }
    apply_shadow_flags(&mut ecmd, ctx.node, false);
    if clamped_lod > 0.0 {
        ecmd.insert(PlottingLodCull {
            slot: ctx.slot,
            min_distance: 0.0,
            max_distance: clamped_lod,
            world_center: ctx.world_transform.translation,
        });
    }
    let child = ecmd.id();
    ctx.visual_registry
        .register_child(ctx.slot, &ctx.node.id, child);
    ctx.visual_registry
        .register_material(ctx.slot, &ctx.node.id, mat);

    let local_bounds = compute_points_bounds(&pts, rad);
    ctx.visual_registry.set_world_bounds(
        ctx.slot,
        &ctx.node.id,
        transform_bounds_to_world(local_bounds, &ctx.world_transform),
    );
}

fn bevel_polyline_corners(points: &[Vec3], bevel_radius: f32, arc_steps: usize) -> Vec<Vec3> {
    if points.len() < 3 || bevel_radius <= 1e-3 {
        return points.to_vec();
    }
    let steps = arc_steps.clamp(2, 8);
    let mut out = Vec::with_capacity(points.len() + (points.len() - 2) * steps);
    out.push(points[0]);
    for i in 1..points.len() - 1 {
        let prev = points[i - 1];
        let curr = points[i];
        let next = points[i + 1];
        let d_in = curr.distance(prev);
        let d_out = next.distance(curr);
        let cut = bevel_radius.min(d_in * 0.38).min(d_out * 0.38);
        if cut <= 1e-3 {
            out.push(curr);
            continue;
        }
        let p_a = curr - (curr - prev).normalize_or(Vec3::X) * cut;
        let p_b = curr + (next - curr).normalize_or(Vec3::X) * cut;
        for s in 0..=steps {
            let t = s as f32 / steps as f32;
            let inv = 1.0 - t;
            let q = p_a * (inv * inv) + curr * (2.0 * inv * t) + p_b * (t * t);
            out.push(q);
        }
    }
    if let Some(&last) = points.last() {
        out.push(last);
    }
    out
}

fn default_streamer_stops() -> [(f32, LinearRgba); 3] {
    [
        (0.0, LinearRgba::new(1.0, 1.0, 1.0, 1.0)),
        (0.18, LinearRgba::new(0.0, 0.78, 1.0, 0.92)),
        (0.75, LinearRgba::new(0.0, 0.55, 1.0, 0.0)),
    ]
}

/// Builds a tileable `128x24` glowing comet-trail RGBA8 texture from `stops` (`"0.0|#ffffff"`,
/// `"0.15|#00e1ff"`, `"0.5|#00d9ff00"`) so UV scrolling animates luminous directional light trails.
#[must_use]
fn build_streamer_comet_image(stops: &[(f32, LinearRgba)]) -> Image {
    const W: u32 = 128;
    const H: u32 = 24;
    let accent = stops
        .get(1)
        .or_else(|| stops.first())
        .map_or(LinearRgba::rgb(0.12, 0.85, 1.0), |(_, c)| *c);
    let mut data = Vec::with_capacity((W * H * 4) as usize);
    for y in 0..H {
        let v = (y as f32 + 0.5) / H as f32;
        let lateral = (v * std::f32::consts::PI).sin().powf(0.65);
        let core_boost = (v * std::f32::consts::PI).sin().powi(4);
        let base_glow_alpha = 0.24 * lateral;
        for x in 0..W {
            // `u = 0` is trailing tail, `u -> 1` is leading bright comet head when scrolled forward
            let u = (x as f32 + 0.5) / W as f32;
            let stop_t = 1.0 - u;
            let rgba = sample_weighted_gradient(stops, stop_t);
            let w_comet = rgba[3].clamp(0.0, 1.0);
            let r = rgba[0] * w_comet + accent.red * (1.0 - w_comet) * 0.65;
            let g = rgba[1] * w_comet + accent.green * (1.0 - w_comet) * 0.65;
            let b = rgba[2] * w_comet + accent.blue * (1.0 - w_comet) * 0.65;
            let srgb = Color::linear_rgba(
                (r + core_boost * 0.35 * w_comet).clamp(0.0, 1.0),
                (g + core_boost * 0.35 * w_comet).clamp(0.0, 1.0),
                (b + core_boost * 0.35 * w_comet).clamp(0.0, 1.0),
                (w_comet * lateral).max(base_glow_alpha).clamp(0.0, 1.0),
            )
            .to_srgba();
            data.extend_from_slice(&[
                (srgb.red * 255.0).round().clamp(0.0, 255.0) as u8,
                (srgb.green * 255.0).round().clamp(0.0, 255.0) as u8,
                (srgb.blue * 255.0).round().clamp(0.0, 255.0) as u8,
                (srgb.alpha * 255.0).round().clamp(0.0, 255.0) as u8,
            ]);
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
        address_mode_v: ImageAddressMode::ClampToEdge,
        mag_filter: ImageFilterMode::Linear,
        min_filter: ImageFilterMode::Linear,
        mipmap_filter: ImageFilterMode::Linear,
        ..ImageSamplerDescriptor::linear()
    });
    img
}

/// Builds a smooth ribbon mesh with per-vertex gradient colors (`Mesh::ATTRIBUTE_COLOR`).
#[must_use]
pub fn build_streamer_ribbon_mesh(
    points: &[Vec3],
    width: f32,
    gradient_colors: &[String],
) -> Option<Mesh> {
    let pts = filter_finite_vec3(points);
    if pts.len() < 2 {
        return None;
    }
    let hw = finite_clamp(width * 0.5, 0.5, 0.02, 50.0);
    let has_weighted_prefix = gradient_colors.iter().any(|s| s.contains('|'));
    let stops = parse_weighted_gradient_stops(gradient_colors, &default_streamer_stops());

    let mut positions: Vec<[f32; 3]> = Vec::with_capacity(pts.len() * 2);
    let mut normals: Vec<[f32; 3]> = Vec::with_capacity(pts.len() * 2);
    let mut uvs: Vec<[f32; 2]> = Vec::with_capacity(pts.len() * 2);
    let mut colors: Vec<[f32; 4]> = Vec::with_capacity(pts.len() * 2);
    let mut indices: Vec<u32> = Vec::with_capacity((pts.len() - 1) * 6);

    let mut total_len = 0.0_f32;
    let mut cum_lens = Vec::with_capacity(pts.len());
    cum_lens.push(0.0_f32);
    for w in pts.windows(2) {
        total_len += w[0].distance(w[1]);
        cum_lens.push(total_len);
    }
    let denom = if total_len.is_finite() {
        total_len.max(1e-4)
    } else {
        1.0
    };
    let repeat_count = (total_len / (hw * 14.0).max(4.5)).clamp(1.0, 8.0);

    for (idx, &p) in pts.iter().enumerate() {
        let tangent = if idx == 0 {
            (pts[1] - pts[0]).normalize_or(Vec3::X)
        } else if idx + 1 == pts.len() {
            (pts[idx] - pts[idx - 1]).normalize_or(Vec3::X)
        } else {
            (pts[idx + 1] - pts[idx - 1]).normalize_or(Vec3::X)
        };
        let side = tangent.cross(Vec3::Y).normalize_or(Vec3::Z);
        let u = cum_lens[idx] / denom;
        // When stops carry comet alpha fade (`0.5|#...00`), bake color+alpha into the scrolling
        // comet texture and keep vertex colors white so repeating streaks stay bright along the whole path.
        let col = if has_weighted_prefix {
            [1.0, 1.0, 1.0, 1.0]
        } else {
            sample_weighted_gradient(&stops, u)
        };

        let base = positions.len() as u32;
        positions.push((p - side * hw).into());
        positions.push((p + side * hw).into());
        normals.push([0.0, 1.0, 0.0]);
        normals.push([0.0, 1.0, 0.0]);
        uvs.push([u * repeat_count, 0.0]);
        uvs.push([u * repeat_count, 1.0]);
        colors.push(col);
        colors.push(col);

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
        .with_inserted_attribute(Mesh::ATTRIBUTE_COLOR, colors)
        .with_inserted_indices(Indices::U32(indices)),
    )
}

/// Spawns a `TwinNodeKind::Streamer` directional glow-ribbon node.
pub fn spawn_streamer_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) {
    let root = spawn_plotting_root(ctx);
    let mut chinese_comma_fields = Vec::new();
    let (
        raw_points,
        width,
        offset,
        smoothness,
        speed,
        direction,
        texture_url,
        gradient_colors,
        emissive_intensity,
    ) = match &ctx.node.payload {
        Some(TwinNodePayload::Streamer {
            points,
            width,
            offset,
            smoothness,
            speed,
            direction,
            texture_url,
            gradient_colors,
            emissive_intensity,
        }) => (
            points
                .iter()
                .map(|p| Vec3::from_array(*p))
                .filter(|p| p.is_finite())
                .collect::<Vec<_>>(),
            *width,
            Vec3::from_array(*offset),
            *smoothness,
            *speed,
            *direction,
            texture_url.clone(),
            gradient_colors.clone(),
            *emissive_intensity,
        ),
        _ => {
            let (pts, cc_pts) = prop_points_vec3(
                ctx.node,
                &["points"],
                &ctx.twin_doc.scene_settings.world_origin,
                false,
            );
            if cc_pts {
                chinese_comma_fields.push("points".to_owned());
            }
            let (off, cc_off) = prop_vec3(ctx.node, &["offset"], [0.0, 0.0, 0.0]);
            if cc_off {
                chinese_comma_fields.push("offset".to_owned());
            }
            let dir = if prop_str(ctx.node, &["direction"])
                .is_some_and(|d| d.eq_ignore_ascii_case("reverse"))
            {
                TwinStreamerDirection::Reverse
            } else {
                TwinStreamerDirection::Forward
            };
            (
                pts,
                prop_f32(ctx.node, &["width"], 1.0),
                Vec3::from_array(off),
                prop_f32(ctx.node, &["smoothness"], 6.0),
                prop_f32(ctx.node, &["speed"], 1.0),
                dir,
                prop_str(ctx.node, &["textureUrl", "texture-url"]).map(str::to_owned),
                prop_str_list(ctx.node, &["gradientColors", "gradient-colors"]),
                prop_f32(ctx.node, &["emissiveIntensity", "emissive-intensity"], 2.0),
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

    let safe_offset = if offset.is_finite() {
        offset
    } else {
        Vec3::ZERO
    };
    let base_pts: Vec<Vec3> = if raw_points.len() >= 2 {
        raw_points.into_iter().map(|p| p + safe_offset).collect()
    } else {
        vec![
            safe_offset + Vec3::new(-6.0, 0.2, 0.0),
            safe_offset + Vec3::new(0.0, 0.2, 2.0),
            safe_offset + Vec3::new(6.0, 0.2, 0.0),
        ]
    };
    let subdiv = finite_clamp(smoothness.round(), 6.0, 1.0, 16.0) as usize;
    let smoothed = smooth_polyline(&base_pts, false, subdiv);
    let eff_width = finite_clamp(width * ctx.plot_scale, 1.0, 0.05, 50.0);
    let palette = if gradient_colors.is_empty() {
        vec!["#06b6d4".to_owned(), "#3b82f6".to_owned()]
    } else {
        gradient_colors
    };
    let Some(mesh) = build_streamer_ribbon_mesh(&smoothed, eff_width, &palette) else {
        return;
    };

    let clean_tex_url = texture_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(str::to_owned);
    let parsed_stops = parse_weighted_gradient_stops(&palette, &default_streamer_stops());
    let tex = clean_tex_url
        .as_deref()
        .and_then(|u| ctx.binary_hub.and_then(|h| h.resolve_image(u, false)));
    let pending_procedural_image = if tex.is_none() && clean_tex_url.is_none() {
        Some(build_streamer_comet_image(&parsed_stops))
    } else {
        None
    };
    let repeat_textures: Vec<Handle<Image>> = tex.iter().cloned().collect();
    let em_mul = finite_clamp(emissive_intensity, 2.0, 0.0, 100.0);
    // Pick the brightest chromatic stop (e.g. `0.15|#00e1ff` rather than `0.0|#ffffff`) for emissive glow tint
    let accent_col = parsed_stops
        .get(1)
        .or_else(|| parsed_stops.first())
        .map_or(LinearRgba::rgb(0.15, 0.85, 1.0), |(_, c)| *c);
    let base_emissive = LinearRgba::rgb(
        accent_col.red * em_mul,
        accent_col.green * em_mul,
        accent_col.blue * em_mul,
    );
    let mat = ctx.materials.add(StandardMaterial {
        base_color: Color::srgba(1.0, 1.0, 1.0, finite_clamp(ctx.node.opacity, 1.0, 0.1, 1.0)),
        base_color_texture: tex.clone(),
        emissive: base_emissive,
        emissive_texture: tex.clone(),
        unlit: true,
        double_sided: true,
        cull_mode: None,
        alpha_mode: AlphaMode::Blend,
        uv_transform: Affine2::IDENTITY,
        ..default()
    });
    let safe_speed = if speed.is_finite() {
        if speed > 8.0 {
            (speed * 0.015).clamp(0.6, 3.2)
        } else {
            speed
        }
    } else {
        1.2
    };
    let signed_speed = match direction {
        TwinStreamerDirection::Forward => -safe_speed,
        TwinStreamerDirection::Reverse => safe_speed,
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
            speed: Vec2::new(signed_speed, 0.0),
            offset: Vec2::ZERO,
            material: mat.clone(),
            repeat_textures,
            samplers_applied: false,
            emissive_at_night: false,
            base_emissive,
            use_procedural_fallback: false,
            pending_procedural_image,
        },
    ));
    if clean_tex_url.is_some() && tex.is_none() {
        ecmd.insert(PendingPlottingMaterialTextures {
            material: mat.clone(),
            base_url: clean_tex_url.clone(),
            emissive_url: clean_tex_url,
            base_bound: false,
            emissive_bound: false,
            repeat_u: true,
            repeat_v: false,
            ..PendingPlottingMaterialTextures::default()
        });
    }
    apply_shadow_flags(&mut ecmd, ctx.node, true);
    let child = ecmd.id();
    ctx.visual_registry
        .register_child(ctx.slot, &ctx.node.id, child);
    ctx.visual_registry
        .register_material(ctx.slot, &ctx.node.id, mat);

    let local_bounds = compute_points_bounds(&smoothed, eff_width * 0.5);
    ctx.visual_registry.set_world_bounds(
        ctx.slot,
        &ctx.node.id,
        transform_bounds_to_world(local_bounds, &ctx.world_transform),
    );
}

/// Triangulates a 2D XZ contour via `lyon_tessellation::FillTessellator` with `earcutr::earcut`
/// fallback, and extrudes top/bottom caps + side walls when `thickness > 0`.
#[must_use]
pub fn build_extruded_polygon_mesh(points: &[Vec3], thickness: f32) -> Option<Mesh> {
    if points.len() < 3 || !points.iter().all(|p| p.is_finite()) {
        return None;
    }
    let avg_y = points.iter().map(|p| p.y).sum::<f32>() / points.len() as f32;
    let h = finite_clamp(thickness, 0.0, 0.0, 5_000.0);

    let (cap_verts, cap_indices) = tessellate_xz_contour(points)?;
    let mut min_x = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut min_z = f32::INFINITY;
    let mut max_z = f32::NEG_INFINITY;
    for &[x, z] in &cap_verts {
        min_x = min_x.min(x);
        max_x = max_x.max(x);
        min_z = min_z.min(z);
        max_z = max_z.max(z);
    }
    let span_x = (max_x - min_x).max(1e-3);
    let span_z = (max_z - min_z).max(1e-3);

    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut normals: Vec<[f32; 3]> = Vec::new();
    let mut uvs: Vec<[f32; 2]> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();

    // Top cap at avg_y + h.
    let top_y = avg_y + h;
    for &[x, z] in &cap_verts {
        positions.push([x, top_y, z]);
        normals.push([0.0, 1.0, 0.0]);
        uvs.push([(x - min_x) / span_x, (z - min_z) / span_z]);
    }
    for tri in cap_indices.as_chunks::<3>().0 {
        let a = positions[tri[0] as usize];
        let b = positions[tri[1] as usize];
        let c = positions[tri[2] as usize];
        let cross_y = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
        if cross_y >= 0.0 {
            indices.extend_from_slice(&[tri[0], tri[1], tri[2]]);
        } else {
            indices.extend_from_slice(&[tri[0], tri[2], tri[1]]);
        }
    }

    if h > 1e-4 {
        // Bottom cap at avg_y.
        let bot_base = positions.len() as u32;
        for &[x, z] in &cap_verts {
            positions.push([x, avg_y, z]);
            normals.push([0.0, -1.0, 0.0]);
            uvs.push([(x - min_x) / span_x, (z - min_z) / span_z]);
        }
        for tri in cap_indices.as_chunks::<3>().0 {
            let a = positions[tri[0] as usize];
            let b = positions[tri[1] as usize];
            let c = positions[tri[2] as usize];
            let cross_y = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
            if cross_y >= 0.0 {
                indices.extend_from_slice(&[
                    bot_base + tri[0],
                    bot_base + tri[2],
                    bot_base + tri[1],
                ]);
            } else {
                indices.extend_from_slice(&[
                    bot_base + tri[0],
                    bot_base + tri[1],
                    bot_base + tri[2],
                ]);
            }
        }

        // Normalize contour orientation consistently to CCW in XZ (`signed_area < 0` when +X right,
        // +Z down, +Y up) so outward normal `(-edge.z, 0, edge.x)` and front-facing winding agree
        // under `cull_mode: Some(Face::Back)` for both CW and CCW input contours.
        let mut ring: Vec<Vec3> = Vec::with_capacity(points.len());
        for &p in points {
            if ring.last().is_none_or(|prev| {
                let dx = p.x - prev.x;
                let dz = p.z - prev.z;
                dx * dx + dz * dz > 1e-10
            }) {
                ring.push(p);
            }
        }
        if ring.len() > 2
            && let (Some(first), Some(last)) = (ring.first(), ring.last())
        {
            let dx = last.x - first.x;
            let dz = last.z - first.z;
            if dx * dx + dz * dz <= 1e-10 {
                ring.pop();
            }
        }
        if ring.len() >= 3 {
            let mut signed_area = 0.0_f32;
            for i in 0..ring.len() {
                let a = ring[i];
                let b = ring[(i + 1) % ring.len()];
                signed_area += a.x * b.z - b.x * a.z;
            }
            if signed_area > 0.0 {
                ring.reverse();
            }

            for i in 0..ring.len() {
                let p0 = ring[i];
                let p1 = ring[(i + 1) % ring.len()];
                let edge = Vec3::new(p1.x - p0.x, 0.0, p1.z - p0.z);
                if edge.length_squared() <= 1e-10 {
                    continue;
                }
                let n = Vec3::new(-edge.z, 0.0, edge.x).normalize_or(Vec3::Z);
                let base = positions.len() as u32;
                positions.extend_from_slice(&[
                    [p0.x, avg_y, p0.z],
                    [p1.x, avg_y, p1.z],
                    [p1.x, top_y, p1.z],
                    [p0.x, top_y, p0.z],
                ]);
                normals.extend_from_slice(&[n.into(); 4]);
                uvs.extend_from_slice(&[[0.0, 1.0], [1.0, 1.0], [1.0, 0.0], [0.0, 0.0]]);
                indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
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

pub(crate) fn tessellate_xz_contour(points: &[Vec3]) -> Option<(Vec<[f32; 2]>, Vec<u32>)> {
    if points.len() < 3 || !points.iter().all(|p| p.is_finite()) {
        return None;
    }
    let mut builder = Path::builder();
    builder.begin(lyon_tessellation::math::point(points[0].x, points[0].z));
    for p in &points[1..] {
        builder.line_to(lyon_tessellation::math::point(p.x, p.z));
    }
    builder.close();
    let path = builder.build();

    let mut geometry: VertexBuffers<[f32; 2], u32> = VertexBuffers::new();
    let mut tess = FillTessellator::new();
    if tess
        .tessellate_path(
            &path,
            &FillOptions::default(),
            &mut BuffersBuilder::new(&mut geometry, |v: FillVertex| v.position().to_array()),
        )
        .is_ok()
        && geometry.indices.len() >= 3
        && geometry
            .vertices
            .iter()
            .all(|[x, z]| x.is_finite() && z.is_finite())
    {
        return Some((geometry.vertices, geometry.indices));
    }

    // Fallback to `earcutr::earcut` if Lyon encounters collinear/degenerate segments.
    let mut coords_xy = Vec::with_capacity(points.len() * 2);
    let mut verts = Vec::with_capacity(points.len());
    for p in points {
        coords_xy.push(f64::from(p.x));
        coords_xy.push(f64::from(p.z));
        verts.push([p.x, p.z]);
    }
    let tris = earcutr::earcut(&coords_xy, &[], 2).ok()?;
    if tris.len() < 3 {
        return None;
    }
    let indices = tris
        .into_iter()
        .filter_map(|i| u32::try_from(i).ok())
        .collect();
    Some((verts, indices))
}

/// Spawns a `TwinNodeKind::Polygon` node.
pub fn spawn_polygon_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) {
    let root = spawn_plotting_root(ctx);
    let mut chinese_comma_fields = Vec::new();
    let (
        raw_points,
        curved,
        thickness,
        color_hex,
        texture_url,
        poly_offset,
        outline_color,
        disable_lighting,
        unlit,
    ) = match &ctx.node.payload {
        Some(TwinNodePayload::Polygon {
            points,
            curved,
            thickness,
            color,
            texture_url,
            offset,
            outline_color,
            disable_lighting,
            unlit,
        }) => (
            points
                .iter()
                .map(|p| Vec3::from_array(*p))
                .filter(|p| p.is_finite())
                .collect::<Vec<_>>(),
            *curved,
            *thickness,
            color.clone(),
            texture_url.clone(),
            Vec3::from_array(*offset),
            outline_color.clone(),
            *disable_lighting,
            *unlit,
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
                pts,
                prop_bool(ctx.node, &["curved"], false),
                prop_f32(ctx.node, &["thickness"], 0.2),
                prop_str(ctx.node, &["color"])
                    .unwrap_or("#38bdf8")
                    .to_owned(),
                prop_str(ctx.node, &["textureUrl", "texture-url"]).map(str::to_owned),
                Vec3::ZERO,
                prop_str(ctx.node, &["outline-color", "outlineColor"]).map(str::to_owned),
                prop_bool(ctx.node, &["disableLighting"], false),
                prop_bool(ctx.node, &["unlit"], false),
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

    let mut safe_offset = if poly_offset.is_finite() {
        poly_offset
    } else {
        Vec3::ZERO
    };
    if safe_offset.y.abs() < 0.025 {
        safe_offset.y = 0.025;
    }
    let base_pts: Vec<Vec3> = if raw_points.len() >= 3 {
        raw_points.into_iter().map(|p| p + safe_offset).collect()
    } else {
        vec![
            safe_offset + Vec3::new(-3.0, 0.0, -3.0),
            safe_offset + Vec3::new(3.0, 0.0, -3.0),
            safe_offset + Vec3::new(3.0, 0.0, 3.0),
            safe_offset + Vec3::new(-3.0, 0.0, 3.0),
        ]
    };
    let contour = if curved {
        smooth_polyline(&base_pts, true, 5)
    } else {
        base_pts
    };
    let eff_thick = finite_clamp(thickness * ctx.plot_scale, 0.16, 0.0, 5_000.0);
    let Some(mesh) = build_extruded_polygon_mesh(&contour, eff_thick) else {
        return;
    };

    let clean_tex_url = texture_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(str::to_owned);
    let tex = clean_tex_url
        .as_deref()
        .and_then(|u| ctx.binary_hub.and_then(|h| h.resolve_image(u, false)));
    let raw_base_color = resolve_color_with_alpha(
        &color_hex,
        Color::srgba(0.22, 0.74, 0.97, 0.78),
        ctx.node.opacity,
    );
    let base_color = if clean_tex_url.is_some() {
        raw_base_color
    } else {
        let s = raw_base_color.to_srgba();
        Color::srgba(s.red, s.green, s.blue, s.alpha.min(0.76))
    };
    let mat = ctx.materials.add(StandardMaterial {
        base_color,
        base_color_texture: tex.clone(),
        unlit: unlit || disable_lighting || clean_tex_url.is_some(),
        double_sided: true,
        cull_mode: None,
        alpha_mode: if clean_tex_url.is_some() || base_color.alpha() < 0.99 {
            AlphaMode::Blend
        } else {
            AlphaMode::Opaque
        },
        ..default()
    });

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
    ));
    if clean_tex_url.is_some() && tex.is_none() {
        ecmd.insert(PendingPlottingMaterialTextures {
            material: mat.clone(),
            base_url: clean_tex_url.clone(),
            emissive_url: None,
            base_bound: false,
            emissive_bound: true,
            repeat_u: true,
            repeat_v: true,
            ..PendingPlottingMaterialTextures::default()
        });
    }
    apply_shadow_flags(&mut ecmd, ctx.node, false);
    let child = ecmd.id();
    ctx.visual_registry
        .register_child(ctx.slot, &ctx.node.id, child);
    ctx.visual_registry
        .register_material(ctx.slot, &ctx.node.id, mat);

    let show_outline = prop_bool(ctx.node, &["showOutline", "show-outline"], true);
    let outline_width_scale = finite_clamp(
        prop_f32(
            ctx.node,
            &["outlineWidth", "outline-width", "dataLineWidth"],
            1.0,
        ),
        1.0,
        0.2,
        12.0,
    );
    let glow_blur = finite_clamp(
        prop_f32(ctx.node, &["outlineGlowBlur", "outline-glow-blur"], 0.0),
        0.0,
        0.0,
        50.0,
    );
    let glow_color_hex = prop_str(ctx.node, &["outlineGlowColor", "outline-glow-color"]);
    let effective_outline = outline_color
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            if ctx.selected {
                Some("#facc15")
            } else if clean_tex_url.is_none() {
                Some(color_hex.as_str())
            } else {
                Some("#7dd3fc")
            }
        });
    if show_outline
        && let Some(out_hex) = effective_outline
        && let Some(stroke_mesh) = super::military_plot::build_outline_stroke_mesh(
            &contour,
            0.09 * outline_width_scale * ctx.plot_scale,
            eff_thick + 0.015,
        )
    {
        let out_col = resolve_color_with_alpha(
            out_hex,
            Color::srgba(0.73, 0.9, 0.99, 0.95),
            ctx.node.opacity,
        );
        let emissive = if glow_blur > 0.0 {
            let glow_col = glow_color_hex
                .and_then(parse_hex_color)
                .unwrap_or(out_col)
                .to_linear();
            let boost = (glow_blur * 0.25).clamp(0.15, 6.0);
            LinearRgba::rgb(
                glow_col.red * boost,
                glow_col.green * boost,
                glow_col.blue * boost,
            )
        } else {
            LinearRgba::BLACK
        };
        let out_mat = ctx.materials.add(StandardMaterial {
            base_color: out_col,
            emissive,
            unlit: true,
            double_sided: true,
            cull_mode: None,
            alpha_mode: AlphaMode::Blend,
            ..default()
        });
        let stroke_e = ctx
            .commands
            .spawn((
                Mesh3d(ctx.meshes.add(stroke_mesh)),
                MeshMaterial3d(out_mat.clone()),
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
            .register_child(ctx.slot, &ctx.node.id, stroke_e);
        ctx.visual_registry
            .register_material(ctx.slot, &ctx.node.id, out_mat);
    }

    let local_bounds = compute_points_bounds(&contour, eff_thick.max(0.2));
    ctx.visual_registry.set_world_bounds(
        ctx.slot,
        &ctx.node.id,
        transform_bounds_to_world(local_bounds, &ctx.world_transform),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use bevy::mesh::VertexAttributeValues;

    #[test]
    fn extruded_polygon_side_walls_have_outward_normals_and_winding_for_cw_and_ccw() {
        let ccw_square = [
            Vec3::new(0.0, 0.0, 0.0),
            Vec3::new(0.0, 0.0, 2.0),
            Vec3::new(2.0, 0.0, 2.0),
            Vec3::new(2.0, 0.0, 0.0),
        ];
        let cw_square = [
            Vec3::new(0.0, 0.0, 0.0),
            Vec3::new(2.0, 0.0, 0.0),
            Vec3::new(2.0, 0.0, 2.0),
            Vec3::new(0.0, 0.0, 2.0),
        ];
        let centroid = Vec3::new(1.0, 0.5, 1.0);

        for (label, contour) in [("CCW", ccw_square), ("CW", cw_square)] {
            let mesh = build_extruded_polygon_mesh(&contour, 1.0).expect("extruded mesh");
            let Some(VertexAttributeValues::Float32x3(pos)) =
                mesh.attribute(Mesh::ATTRIBUTE_POSITION)
            else {
                panic!("{label}: missing positions");
            };
            let Some(VertexAttributeValues::Float32x3(nrm)) =
                mesh.attribute(Mesh::ATTRIBUTE_NORMAL)
            else {
                panic!("{label}: missing normals");
            };
            let Some(Indices::U32(idx)) = mesh.indices() else {
                panic!("{label}: missing u32 indices");
            };

            let mut side_tris = 0_usize;
            for tri in idx.as_chunks::<3>().0 {
                let n0 = Vec3::from_array(nrm[tri[0] as usize]);
                if n0.y.abs() > 0.5 {
                    continue; // skip top/bottom caps
                }
                side_tris += 1;
                let p0 = Vec3::from_array(pos[tri[0] as usize]);
                let p1 = Vec3::from_array(pos[tri[1] as usize]);
                let p2 = Vec3::from_array(pos[tri[2] as usize]);
                let tri_center = (p0 + p1 + p2) / 3.0;
                let outward = tri_center - centroid;
                let geo_normal = (p1 - p0).cross(p2 - p0);
                assert!(
                    n0.dot(outward) > 0.0,
                    "{label}: vertex normal {n0:?} points inward for outward {outward:?}"
                );
                assert!(
                    geo_normal.dot(n0) > 0.0,
                    "{label}: triangle winding {geo_normal:?} disagrees with outward normal {n0:?}"
                );
            }
            assert_eq!(side_tris, 8, "{label}: expected 8 side-wall triangles");
        }
    }
}
