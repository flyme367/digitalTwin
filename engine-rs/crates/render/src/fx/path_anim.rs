//! Waypoint / spline path animation & passed/unpassed trail mesh (`F14.2`).

use bevy::{
    asset::RenderAssetUsages,
    light::{NotShadowCaster, NotShadowReceiver},
    math::Affine2,
    mesh::{Indices, PrimitiveTopology},
    prelude::*,
};
use digitaltwin_scene::{TwinNodePayload, TwinPathTrailKind, TwinPropValue};

use crate::{
    registry::{NodeVisualRegistry, NodeWorldBounds},
    scene3d::{NodeSpawnContext, NodeSpawnOutcome, TwinSceneEntity},
};

use super::{
    FxDiagnosticCode, FxDiagnostics, gltf_anim::GltfAnimConfig, prop_bool, prop_f32, prop_str,
};

/// Active path animation component mutating a target node along waypoints and updating passed/unpassed trails.
#[derive(Component, Debug, Clone)]
pub struct PathAnimationRunner {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Path animation node ID.
    pub node_id: String,
    /// Target scene node ID moved along the path.
    pub target_node_id: String,
    /// Ordered waypoints in local/ENU coordinates.
    pub waypoints: Vec<Vec3>,
    /// Cumulative arc length per waypoint (`waypoints.len()` items).
    pub cum_lengths: Vec<f32>,
    /// Total polyline arc length in meters.
    pub total_length: f32,
    /// Trail geometry style (`Pipe` vs `Plane`).
    pub trail_kind: TwinPathTrailKind,
    /// Trail width / radius in meters.
    pub trail_size: f32,
    /// Legacy/uniform trail UV repeat factor per meter.
    pub uv_scale: f32,
    /// Passed trail UV repeat factor along path length (`passedUvScale[0]`).
    pub passed_uv_scale: f32,
    /// Passed trail UV repeat factor across trail width (`passedUvScale[1]`).
    pub passed_uv_scale_v: f32,
    /// Unpassed trail UV repeat factor along path length (`unpassedUvScale[0]`).
    pub unpassed_uv_scale: f32,
    /// Unpassed trail UV repeat factor across trail width (`unpassedUvScale[1]`).
    pub unpassed_uv_scale_v: f32,
    /// Trail opacity (`0..1`).
    pub trail_alpha: f32,
    /// Whether the path trail meshes are visible (`showTrail` / `travel`).
    pub show_trail: bool,
    /// Whether passed segment mesh is hidden (`hidePassed`).
    pub hide_passed: bool,
    /// Whether unpassed segment mesh is hidden (`hideUnpassed`).
    pub hide_unpassed: bool,
    /// Whether playback and transform driving are enabled.
    pub enable: bool,
    /// Whether playback is active.
    pub playing: bool,
    /// Whether playback loops (`loop_anim`).
    pub loop_anim: bool,
    /// Playback speed factor.
    pub speed: f32,
    /// Whether subframe start/end clamping is enabled (`subframes`).
    pub subframes: bool,
    /// Total animation frames (`totalFrames`, `0.0` falls back to legacy `end_frame` span).
    pub total_frames: f32,
    /// Subframe start index.
    pub start_frame: f32,
    /// Subframe end index.
    pub end_frame: f32,
    /// Rotate target node to align with path tangent (`sync-rotation` / `followPathRotation`).
    pub follow_rotation: bool,
    /// Local translation offset applied on top of sampled path coordinates (`offset`).
    pub offset: Vec3,
    /// Additional pitch angle in degrees (`upDownAngle`).
    pub up_down_angle_deg: f32,
    /// Stack the target node's initial rotation onto path orientation (`useNodeRotation`).
    pub use_node_rotation: bool,
    /// Captured initial target rotation for `use_node_rotation`.
    pub base_rotation: Option<Quat>,
    /// Normalized progress within `[0.0, 1.0]`.
    pub progress: f32,
    /// Child entity holding passed trail mesh (`0..progress`).
    pub passed_entity: Option<Entity>,
    /// Child entity holding unpassed trail mesh (`progress..1`).
    pub unpassed_entity: Option<Entity>,
    /// Last progress value baked into the split trail meshes.
    pub last_baked_progress: f32,
    /// True when node uses `walk-animation` preset/blending semantics.
    pub is_walk_animation: bool,
    /// Enables clip speed blending metadata.
    pub enable_animation_blending: bool,
    /// Clip name for idle phase.
    pub idle_animation: String,
    /// Clip name for walk phase.
    pub walk_animation: String,
    /// Speed threshold for walk blend.
    pub walk_speed_threshold: f32,
    /// Clip name for run phase.
    pub run_animation: String,
    /// Speed threshold for run blend.
    pub run_speed_threshold: f32,
    /// True when node is a `camera-path` controller driving a 3D camera pose directly.
    pub is_camera_path: bool,
    /// True when bound to live streaming coordinates (`movement_tracks_type == "realtime"` / `realtimePos`).
    pub is_realtime: bool,
    /// Cached unrotated target local AABB size (meters) captured once so rotated picking AABB
    /// stays accurate without growing frame-over-frame.
    pub target_local_size: Option<[f32; 3]>,
}

impl Default for PathAnimationRunner {
    fn default() -> Self {
        Self {
            slot: 0,
            node_id: String::new(),
            target_node_id: String::new(),
            waypoints: Vec::new(),
            cum_lengths: Vec::new(),
            total_length: 0.0,
            trail_kind: TwinPathTrailKind::Pipe,
            trail_size: 1.0,
            uv_scale: 1.0,
            passed_uv_scale: 1.0,
            passed_uv_scale_v: 1.0,
            unpassed_uv_scale: 1.0,
            unpassed_uv_scale_v: 1.0,
            trail_alpha: 1.0,
            show_trail: false,
            hide_passed: false,
            hide_unpassed: false,
            enable: true,
            playing: true,
            loop_anim: true,
            speed: 1.0,
            subframes: true,
            total_frames: 0.0,
            start_frame: 0.0,
            end_frame: 0.0,
            follow_rotation: true,
            offset: Vec3::ZERO,
            up_down_angle_deg: 0.0,
            use_node_rotation: false,
            base_rotation: None,
            progress: 0.0,
            passed_entity: None,
            unpassed_entity: None,
            last_baked_progress: 0.0,
            is_walk_animation: false,
            enable_animation_blending: false,
            idle_animation: String::new(),
            walk_animation: String::new(),
            walk_speed_threshold: 2.0,
            run_animation: String::new(),
            run_speed_threshold: 5.0,
            is_camera_path: false,
            is_realtime: false,
            target_local_size: None,
        }
    }
}

fn catmull_rom_point(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, t: f32) -> Vec3 {
    let t2 = t * t;
    let t3 = t2 * t;
    0.5 * ((2.0 * p1)
        + (-p0 + p2) * t
        + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
        + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3)
}

/// Closes loops when `closed` is true and applies blended Catmull-Rom smoothing for >= 3 waypoints.
#[must_use]
pub fn smooth_path_waypoints(raw_pts: &[Vec3], curve_smooth: f32, closed: bool) -> Vec<Vec3> {
    let mut base: Vec<Vec3> = raw_pts.iter().copied().filter(|v| v.is_finite()).collect();
    if base.len() < 2 {
        return base;
    }
    if closed && base.first() == base.last() {
        base.pop();
    }
    if base.len() < 2 {
        return base;
    }
    let smooth = if curve_smooth.is_finite() {
        curve_smooth.clamp(0.0, 1.0)
    } else {
        0.0
    };
    if smooth <= 0.01 || base.len() < 3 {
        if closed {
            base.push(base[0]);
        }
        return base;
    }

    const SUBDIVISIONS: usize = 12;
    let n = base.len();
    let seg_count = if closed { n } else { n - 1 };
    let mut out = Vec::with_capacity(seg_count * SUBDIVISIONS + 1);
    for seg in 0..seg_count {
        let p1 = base[seg];
        let p2 = base[(seg + 1) % n];
        let p0 = if closed {
            base[(seg + n - 1) % n]
        } else if seg == 0 {
            p1 + (p1 - p2)
        } else {
            base[seg - 1]
        };
        let p3 = if closed {
            base[(seg + 2) % n]
        } else if seg + 2 >= n {
            p2 + (p2 - p1)
        } else {
            base[seg + 2]
        };

        out.push(p1);
        for step in 1..SUBDIVISIONS {
            let u = step as f32 / SUBDIVISIONS as f32;
            let linear = p1.lerp(p2, u);
            let spline = catmull_rom_point(p0, p1, p2, p3, u);
            let pt = linear.lerp(spline, smooth);
            if pt.is_finite() {
                out.push(pt);
            }
        }
    }
    out.push(if closed { base[0] } else { base[n - 1] });
    out
}

fn resolve_trail_alpha_mode(
    transparency_mode: u8,
    alpha_mode_name: &str,
    trail_alpha: f32,
) -> AlphaMode {
    let norm = alpha_mode_name.trim().to_ascii_lowercase();
    if norm == "add" || norm == "additive" {
        return AlphaMode::Add;
    }
    if norm == "multiply" {
        return AlphaMode::Multiply;
    }
    match transparency_mode {
        0 => AlphaMode::Opaque,
        1 => AlphaMode::Mask(0.5),
        _ => {
            if trail_alpha < 0.99 || transparency_mode == 2 || transparency_mode == 3 {
                AlphaMode::Blend
            } else {
                AlphaMode::Opaque
            }
        }
    }
}

/// Computes cumulative arc lengths for a waypoint list.
#[must_use]
pub fn compute_arc_lengths(waypoints: &[Vec3]) -> (Vec<f32>, f32) {
    if waypoints.is_empty() {
        return (Vec::new(), 0.0);
    }
    let mut cum = Vec::with_capacity(waypoints.len());
    cum.push(0.0);
    let mut total = 0.0_f32;
    for pair in waypoints.windows(2) {
        total += pair[0].distance(pair[1]);
        cum.push(total);
    }
    (cum, total)
}

/// Evaluates world/local position and unit forward tangent at normalized progress `t` in `[0, 1]`.
#[must_use]
pub fn sample_polyline(
    waypoints: &[Vec3],
    cum_lengths: &[f32],
    total_length: f32,
    t: f32,
) -> (Vec3, Vec3) {
    if waypoints.is_empty() {
        return (Vec3::ZERO, Vec3::NEG_Z);
    }
    if waypoints.len() == 1 || total_length <= 1e-6 {
        return (waypoints[0], Vec3::NEG_Z);
    }
    let target_len = t.clamp(0.0, 1.0) * total_length;
    for idx in 0..(waypoints.len() - 1) {
        let l0 = cum_lengths[idx];
        let l1 = cum_lengths[idx + 1];
        if target_len <= l1 || idx + 2 == waypoints.len() {
            let span = (l1 - l0).max(1e-6);
            let local_t = ((target_len - l0) / span).clamp(0.0, 1.0);
            let p0 = waypoints[idx];
            let p1 = waypoints[idx + 1];
            let pos = p0.lerp(p1, local_t);
            let dir = (p1 - p0).normalize_or(Vec3::NEG_Z);
            return (pos, dir);
        }
    }
    let last = waypoints.len() - 1;
    let dir = (waypoints[last] - waypoints[last - 1]).normalize_or(Vec3::NEG_Z);
    (waypoints[last], dir)
}

fn split_polyline_at(
    waypoints: &[Vec3],
    cum_lengths: &[f32],
    total_length: f32,
    t: f32,
) -> (Vec<Vec3>, Vec<Vec3>) {
    if waypoints.len() < 2 || total_length <= 1e-6 {
        return (Vec::new(), Vec::new());
    }
    let tc = t.clamp(0.0, 1.0);
    let (split_pos, _) = sample_polyline(waypoints, cum_lengths, total_length, tc);
    let target_len = tc * total_length;

    let mut passed = Vec::new();
    let mut unpassed = Vec::new();
    if tc > 1e-4 {
        passed.push(waypoints[0]);
        for idx in 1..waypoints.len() {
            if cum_lengths[idx] <= target_len {
                passed.push(waypoints[idx]);
            } else {
                break;
            }
        }
        if passed
            .last()
            .is_some_and(|last| last.distance_squared(split_pos) > 1e-6)
        {
            passed.push(split_pos);
        }
    }

    if tc < 1.0 - 1e-4 {
        unpassed.push(split_pos);
        for idx in 1..waypoints.len() {
            if cum_lengths[idx] >= target_len
                && unpassed
                    .last()
                    .is_some_and(|last| last.distance_squared(waypoints[idx]) > 1e-6)
            {
                unpassed.push(waypoints[idx]);
            }
        }
    }
    (passed, unpassed)
}

#[must_use]
fn build_hidden_placeholder_mesh() -> Mesh {
    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(
        Mesh::ATTRIBUTE_POSITION,
        vec![[0.0, 0.0, 0.0], [1e-4, 0.0, 0.0], [0.0, 0.0, 1e-4]],
    );
    mesh.insert_attribute(
        Mesh::ATTRIBUTE_NORMAL,
        vec![[0.0, 1.0, 0.0], [0.0, 1.0, 0.0], [0.0, 1.0, 0.0]],
    );
    mesh.insert_attribute(
        Mesh::ATTRIBUTE_UV_0,
        vec![[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]],
    );
    mesh.insert_indices(Indices::U32(vec![0, 1, 2]));
    mesh
}

#[must_use]
fn build_trail_mesh(
    points: &[Vec3],
    trail_kind: TwinPathTrailKind,
    trail_size: f32,
    uv_scale_u: f32,
    uv_scale_v: f32,
) -> Mesh {
    if points.len() < 2 {
        return build_hidden_placeholder_mesh();
    }

    let size = if trail_size.is_finite() {
        trail_size.clamp(0.05, 500.0)
    } else {
        0.5
    };
    let safe_uv_u = if uv_scale_u.is_finite() {
        uv_scale_u.clamp(0.02, 100.0)
    } else {
        0.25
    };
    let safe_uv_v = if uv_scale_v.is_finite() {
        uv_scale_v.clamp(0.02, 100.0)
    } else {
        1.0
    };
    let sides: usize = match trail_kind {
        TwinPathTrailKind::Plane => 2,
        TwinPathTrailKind::Pipe => 10,
    };

    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut normals: Vec<[f32; 3]> = Vec::new();
    let mut uvs: Vec<[f32; 2]> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    let mut arc = 0.0_f32;

    for (i, &pt) in points.iter().enumerate() {
        if i > 0 {
            arc += points[i - 1].distance(pt);
        }
        let tangent = if i == 0 {
            (points[1] - pt).normalize_or(Vec3::Z)
        } else if i + 1 == points.len() {
            (pt - points[i - 1]).normalize_or(Vec3::Z)
        } else {
            (points[i + 1] - points[i - 1]).normalize_or(Vec3::Z)
        };
        let up_ref = if tangent.dot(Vec3::Y).abs() > 0.99 {
            Vec3::X
        } else {
            Vec3::Y
        };
        let right = tangent.cross(up_ref).normalize_or(Vec3::X);
        let up = right.cross(tangent).normalize_or(Vec3::Y);
        let u = arc * safe_uv_u.max(0.05);

        if trail_kind == TwinPathTrailKind::Plane {
            let half = size * 0.5;
            positions.push((pt - right * half + Vec3::Y * 0.02).into());
            positions.push((pt + right * half + Vec3::Y * 0.02).into());
            normals.push([0.0, 1.0, 0.0]);
            normals.push([0.0, 1.0, 0.0]);
            uvs.push([u, 0.0]);
            uvs.push([u, safe_uv_v]);
        } else {
            let r = size.clamp(0.05, 250.0);
            let center_lift = if pt.y.abs() < 0.05 {
                Vec3::Y * (r * 0.35).min(0.25)
            } else {
                Vec3::ZERO
            };
            for s in 0..sides {
                let ang = (s as f32 / sides as f32) * std::f32::consts::TAU;
                let radial = right * ang.cos() + up * ang.sin();
                positions.push((pt + center_lift + radial * r).into());
                normals.push(radial.normalize_or(Vec3::Y).into());
                uvs.push([u, (s as f32 / sides as f32) * safe_uv_v]);
            }
        }
    }

    if trail_kind == TwinPathTrailKind::Plane {
        for i in 0..(points.len() - 1) {
            let base = (i * 2) as u32;
            indices.extend_from_slice(&[base, base + 2, base + 1, base + 1, base + 2, base + 3]);
        }
    } else {
        for i in 0..(points.len() - 1) {
            let ring0 = (i * sides) as u32;
            let ring1 = ((i + 1) * sides) as u32;
            for s in 0..sides {
                let s_next = (s + 1) % sides;
                let a = ring0 + s as u32;
                let b = ring0 + s_next as u32;
                let c = ring1 + s as u32;
                let d = ring1 + s_next as u32;
                indices.extend_from_slice(&[a, c, b, b, c, d]);
            }
        }
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

/// Spawns a `PathAnimation` runner entity and its passed/unpassed trail child meshes (`F14.2`).
pub fn spawn_path_animation_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    let Some(TwinNodePayload::PathAnimation {
        target_node_id,
        waypoints,
        trail_kind,
        trail_size,
        passed_texture_url,
        unpassed_texture_url,
        playing,
        loop_anim,
        speed,
        start_frame,
        end_frame,
        ext,
    }) = &ctx.node.payload
    else {
        return NodeSpawnOutcome::FallbackProxy;
    };

    let raw_pts: Vec<Vec3> = waypoints
        .iter()
        .copied()
        .map(Vec3::from_array)
        .filter(|v| v.is_finite())
        .collect();
    let resolve_ext_bool = |keys: &[&str], ext_val: bool| -> bool {
        if keys.iter().any(|k| ctx.node.extra_props.contains_key(*k)) {
            prop_bool(ctx.node, keys, ext_val)
        } else {
            ext_val
        }
    };
    let closed = resolve_ext_bool(
        &["closed", "closedLoop", "closed-loop", "path-close-data"],
        ext.closed,
    );
    let curve_smooth = if ctx.node.extra_props.contains_key("curveSmooth")
        || ctx.node.extra_props.contains_key("curve-smooth")
    {
        prop_f32(ctx.node, &["curveSmooth", "curve-smooth"], ext.curve_smooth)
    } else {
        ext.curve_smooth
    };
    let pts = smooth_path_waypoints(&raw_pts, curve_smooth, closed);
    let (cum_lengths, total_length) = compute_arc_lengths(&pts);

    let enable = prop_bool(ctx.node, &["enable", "enabled"], true);
    let follow_rot_keys = [
        "sync-rotation",
        "syncRotation",
        "followPathRotation",
        "follow-path-rotation",
    ];
    let follow_rotation = if follow_rot_keys
        .iter()
        .any(|k| ctx.node.extra_props.contains_key(*k))
    {
        prop_bool(ctx.node, &follow_rot_keys, true)
    } else if let Some(target_node) = ctx
        .twin_doc
        .nodes
        .iter()
        .find(|n| !target_node_id.is_empty() && n.id == *target_node_id)
    {
        if follow_rot_keys
            .iter()
            .any(|k| target_node.extra_props.contains_key(*k))
        {
            prop_bool(target_node, &follow_rot_keys, true)
        } else if let Some(TwinNodePayload::Primitive {
            follow_path_rotation,
            ..
        }) = &target_node.payload
        {
            *follow_path_rotation
        } else {
            true
        }
    } else {
        true
    };
    let use_node_rotation = resolve_ext_bool(
        &["useNodeRotation", "use-node-rotation"],
        ext.use_node_rotation,
    );
    let show_trail = resolve_ext_bool(&["showTrail", "show-trail", "travel"], ext.show_trail);
    let hide_passed = resolve_ext_bool(&["hidePassed", "hide-passed"], ext.hide_passed);
    let hide_unpassed = resolve_ext_bool(&["hideUnpassed", "hide-unpassed"], ext.hide_unpassed);

    let raw_alpha = if ctx.node.extra_props.contains_key("trailAlpha")
        || ctx.node.extra_props.contains_key("trail-alpha")
        || ctx.node.extra_props.contains_key("alpha")
        || ctx.node.extra_props.contains_key("opacity")
    {
        prop_f32(
            ctx.node,
            &["trailAlpha", "trail-alpha", "alpha", "opacity"],
            ext.trail_alpha,
        )
    } else {
        ext.trail_alpha
    };
    let trail_alpha = if raw_alpha.is_finite() {
        raw_alpha.clamp(0.0, 1.0)
    } else {
        1.0
    };

    let sanitize_uv = |v: f32, fallback: f32| {
        if v.is_finite() {
            v.clamp(0.02, 100.0)
        } else {
            fallback
        }
    };
    let extract_uv_v = |keys: &[&str], fallback: f32| -> f32 {
        for key in keys {
            match ctx.node.extra_props.get(*key) {
                Some(TwinPropValue::FloatList(items))
                    if items.len() >= 2 && items[1].is_finite() =>
                {
                    return sanitize_uv(items[1] as f32, fallback);
                }
                Some(TwinPropValue::Vec3(v)) if v[1].is_finite() => {
                    return sanitize_uv(v[1], fallback);
                }
                _ => {}
            }
        }
        fallback
    };
    let legacy_uv = prop_f32(ctx.node, &["trail-uv-scale", "uvScale"], 0.25);
    let has_legacy_uv = ctx.node.extra_props.contains_key("trail-uv-scale")
        || ctx.node.extra_props.contains_key("uvScale");
    let passed_uv_scale = sanitize_uv(
        if ctx.node.extra_props.contains_key("passedUvScale")
            || ctx.node.extra_props.contains_key("passed-uv-scale")
        {
            prop_f32(
                ctx.node,
                &["passedUvScale", "passed-uv-scale"],
                ext.passed_uv_scale,
            )
        } else if has_legacy_uv {
            legacy_uv
        } else {
            ext.passed_uv_scale
        },
        1.0,
    );
    let passed_uv_scale_v = extract_uv_v(&["passedUvScale", "passed-uv-scale"], 1.0);
    let unpassed_uv_scale = sanitize_uv(
        if ctx.node.extra_props.contains_key("unpassedUvScale")
            || ctx.node.extra_props.contains_key("unpassed-uv-scale")
        {
            prop_f32(
                ctx.node,
                &["unpassedUvScale", "unpassed-uv-scale"],
                ext.unpassed_uv_scale,
            )
        } else if has_legacy_uv {
            legacy_uv
        } else {
            ext.unpassed_uv_scale
        },
        1.0,
    );
    let unpassed_uv_scale_v = extract_uv_v(&["unpassedUvScale", "unpassed-uv-scale"], 1.0);
    let uv_scale = passed_uv_scale;

    let safe_trail_size = if trail_size.is_finite() {
        trail_size.clamp(0.05, 500.0)
    } else {
        0.5
    };
    let safe_speed = if speed.is_finite() {
        speed.clamp(0.0, 10_000.0)
    } else {
        0.0
    };
    let safe_start = if start_frame.is_finite() {
        *start_frame
    } else {
        0.0
    };
    let safe_end = if end_frame.is_finite() {
        *end_frame
    } else {
        0.0
    };
    let subframes = prop_bool(ctx.node, &["subframes", "animation-subframes"], true);
    let raw_total_frames = prop_f32(
        ctx.node,
        &["totalFrames", "total-frames", "animation-count-frame"],
        0.0,
    );
    let total_frames = if raw_total_frames.is_finite() && raw_total_frames > 0.0 {
        raw_total_frames
    } else {
        0.0
    };

    let is_realtime = ext.movement_tracks_type.eq_ignore_ascii_case("realtime")
        || prop_str(ctx.node, &["pathDataKind", "movementTracksType"]).is_some_and(|k| {
            k.eq_ignore_ascii_case("realtimepos") || k.eq_ignore_ascii_case("realtime")
        });
    let (min_frac, max_frac) =
        frame_window_with_total(subframes, safe_start, safe_end, total_frames);
    let initial_progress = if ctx.node.extra_props.contains_key("previewProgress") {
        let p = prop_f32(ctx.node, &["previewProgress"], 0.0).clamp(0.0, 1.0);
        (min_frac + (max_frac - min_frac) * p).clamp(min_frac, max_frac)
    } else if ctx.node.extra_props.contains_key("animation-go-frame")
        || ctx.node.extra_props.contains_key("animationGoFrame")
        || ctx.node.extra_props.contains_key("goFrame")
    {
        let raw_frame = prop_f32(
            ctx.node,
            &["animation-go-frame", "animationGoFrame", "goFrame"],
            safe_start,
        );
        let span = if total_frames > 0.0 {
            total_frames.max(safe_end).max(1.0)
        } else if safe_end > safe_start {
            if safe_end <= 1.0 && safe_start >= 0.0 {
                1.0
            } else {
                safe_end.max(100.0)
            }
        } else {
            100.0
        };
        (raw_frame / span).clamp(min_frac, max_frac)
    } else if is_realtime {
        max_frac
    } else {
        min_frac
    };
    let (passed_pts, unpassed_pts) =
        split_polyline_at(&pts, &cum_lengths, total_length, initial_progress);
    let passed_mesh = ctx.meshes.add(build_trail_mesh(
        &passed_pts,
        *trail_kind,
        safe_trail_size,
        passed_uv_scale,
        passed_uv_scale_v,
    ));
    let unpassed_mesh = ctx.meshes.add(build_trail_mesh(
        &unpassed_pts,
        *trail_kind,
        safe_trail_size,
        unpassed_uv_scale,
        unpassed_uv_scale_v,
    ));

    let resolve_tex = |url: &Option<String>| {
        url.as_deref()
            .filter(|u| !u.is_empty())
            .and_then(|u| ctx.binary_hub.and_then(|hub| hub.resolve_image(u, false)))
    };
    let passed_tex = resolve_tex(passed_texture_url);
    let unpassed_tex = resolve_tex(unpassed_texture_url);

    let trail_alpha_mode =
        resolve_trail_alpha_mode(ext.transparency_mode, &ext.alpha_mode_name, trail_alpha);
    let passed_has_tex = passed_tex.is_some();
    let unpassed_has_tex = unpassed_tex.is_some();
    let passed_mat = ctx.materials.add(StandardMaterial {
        base_color: if passed_has_tex {
            Color::srgba(1.0, 1.0, 1.0, trail_alpha)
        } else {
            Color::srgba(176.0 / 255.0, 188.0 / 255.0, 210.0 / 255.0, trail_alpha)
        },
        emissive: LinearRgba::BLACK,
        base_color_texture: passed_tex,
        unlit: true,
        cull_mode: None,
        alpha_mode: trail_alpha_mode,
        uv_transform: Affine2::IDENTITY,
        ..default()
    });
    let unpassed_mat = ctx.materials.add(StandardMaterial {
        base_color: if unpassed_has_tex {
            Color::srgba(1.0, 1.0, 1.0, trail_alpha)
        } else {
            Color::srgba(22.0 / 255.0, 97.0 / 255.0, 242.0 / 255.0, trail_alpha)
        },
        emissive: LinearRgba::BLACK,
        base_color_texture: unpassed_tex,
        unlit: true,
        cull_mode: None,
        alpha_mode: if ext.transparency_mode == 0 {
            AlphaMode::Opaque
        } else {
            trail_alpha_mode
        },
        uv_transform: Affine2::IDENTITY,
        ..default()
    });

    let raw_offset = Vec3::from_array(ext.offset);
    let offset = if raw_offset.is_finite() {
        raw_offset
    } else {
        Vec3::ZERO
    };
    let up_down_angle_deg = if ext.up_down_angle.is_finite() {
        ext.up_down_angle
    } else {
        0.0
    };

    let runner_entity = ctx
        .commands
        .spawn((
            Transform::from_translation(offset),
            Visibility::Inherited,
            ctx.render_layer.clone(),
            TwinSceneEntity {
                slot: ctx.slot,
                layer_id: ctx.node.id.clone(),
                is_root: true,
            },
        ))
        .id();
    // Path waypoints live in world space; when the path node is nested under its own
    // animated target in the Layer Tree (e.g. `俩厢车白1 -> 路径动画1`), do NOT parent the
    // trail runner under the moving target entity, or the trail meshes would move/rotate
    // with the vehicle instead of staying anchored to the ground.
    let parented_under_target = !target_node_id.is_empty()
        && ctx.node.parent_id.as_deref() == Some(target_node_id.as_str());
    if !parented_under_target && let Some(parent) = ctx.parent_entity {
        ctx.commands.entity(runner_entity).insert(ChildOf(parent));
    }

    let passed_vis = if show_trail && !hide_passed && passed_pts.len() >= 2 {
        Visibility::Inherited
    } else {
        Visibility::Hidden
    };
    let passed_entity = ctx
        .commands
        .spawn((
            Mesh3d(passed_mesh),
            MeshMaterial3d(passed_mat),
            Transform::IDENTITY,
            passed_vis,
            ctx.render_layer.clone(),
            NotShadowCaster,
            NotShadowReceiver,
            TwinSceneEntity {
                slot: ctx.slot,
                layer_id: ctx.node.id.clone(),
                is_root: false,
            },
            ChildOf(runner_entity),
        ))
        .id();
    let unpassed_vis = if show_trail && !hide_unpassed && unpassed_pts.len() >= 2 {
        Visibility::Inherited
    } else {
        Visibility::Hidden
    };
    let unpassed_entity = ctx
        .commands
        .spawn((
            Mesh3d(unpassed_mesh),
            MeshMaterial3d(unpassed_mat),
            Transform::IDENTITY,
            unpassed_vis,
            ctx.render_layer.clone(),
            NotShadowCaster,
            NotShadowReceiver,
            TwinSceneEntity {
                slot: ctx.slot,
                layer_id: ctx.node.id.clone(),
                is_root: false,
            },
            ChildOf(runner_entity),
        ))
        .id();

    ctx.commands
        .entity(runner_entity)
        .insert(PathAnimationRunner {
            slot: ctx.slot,
            node_id: ctx.node.id.clone(),
            target_node_id: target_node_id.clone(),
            waypoints: pts,
            cum_lengths,
            total_length,
            trail_kind: *trail_kind,
            trail_size: safe_trail_size,
            uv_scale,
            passed_uv_scale,
            passed_uv_scale_v,
            unpassed_uv_scale,
            unpassed_uv_scale_v,
            trail_alpha,
            show_trail,
            hide_passed,
            hide_unpassed,
            enable,
            playing: prop_bool(
                ctx.node,
                &["play-animation", "playAnimation", "playing"],
                *playing,
            ),
            loop_anim: *loop_anim,
            speed: safe_speed,
            subframes,
            total_frames,
            start_frame: safe_start,
            end_frame: safe_end,
            follow_rotation,
            offset,
            up_down_angle_deg,
            use_node_rotation,
            base_rotation: None,
            progress: initial_progress,
            passed_entity: Some(passed_entity),
            unpassed_entity: Some(unpassed_entity),
            last_baked_progress: initial_progress,
            is_walk_animation: ext.is_walk_animation,
            enable_animation_blending: ext.enable_animation_blending,
            idle_animation: ext.idle_animation.clone(),
            walk_animation: ext.walk_animation.clone(),
            walk_speed_threshold: ext.walk_speed_threshold,
            run_animation: ext.run_animation.clone(),
            run_speed_threshold: ext.run_speed_threshold,
            is_camera_path: prop_str(ctx.node, &["kitPieceType", "pieceType"])
                .is_some_and(|k| k.eq_ignore_ascii_case("camera-path")),
            is_realtime,
            target_local_size: None,
        });

    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, runner_entity);
    ctx.visual_registry
        .register_child(ctx.slot, &ctx.node.id, passed_entity);
    ctx.visual_registry
        .register_child(ctx.slot, &ctx.node.id, unpassed_entity);

    NodeSpawnOutcome::Handled
}

fn frame_window_with_total(
    subframes: bool,
    start_frame: f32,
    end_frame: f32,
    total_frames: f32,
) -> (f32, f32) {
    if !subframes {
        return (0.0, 1.0);
    }
    if !start_frame.is_finite() || !end_frame.is_finite() || end_frame <= start_frame {
        return (0.0, 1.0);
    }
    if total_frames.is_finite() && total_frames > 0.0 {
        let span = total_frames.max(end_frame).max(1.0);
        return (
            (start_frame / span).clamp(0.0, 1.0),
            (end_frame / span).clamp(0.0, 1.0),
        );
    }
    if end_frame <= 1.0 && start_frame >= 0.0 {
        return (start_frame.clamp(0.0, 1.0), end_frame.clamp(0.0, 1.0));
    }
    let span = end_frame.max(100.0);
    (
        (start_frame / span).clamp(0.0, 1.0),
        (end_frame / span).clamp(0.0, 1.0),
    )
}

fn update_target_world_bounds(
    runner: &mut PathAnimationRunner,
    registry: &mut NodeVisualRegistry,
    world_pos: Vec3,
    rotation: Quat,
) {
    if runner.target_node_id.is_empty() {
        return;
    }
    let local_size = if let Some(sz) = runner.target_local_size {
        sz
    } else {
        let sz = registry
            .get(runner.slot, &runner.target_node_id)
            .and_then(|r| r.world_bounds)
            .map_or([1.84, 1.44, 4.36], |b| b.size);
        runner.target_local_size = Some(sz);
        sz
    };
    let rot_x = (rotation * Vec3::X).abs() * local_size[0];
    let rot_y = (rotation * Vec3::Y).abs() * local_size[1];
    let rot_z = (rotation * Vec3::Z).abs() * local_size[2];
    let rotated_size = (rot_x + rot_y + rot_z).max(Vec3::splat(0.1)).to_array();
    registry.set_world_bounds(
        runner.slot,
        &runner.target_node_id,
        NodeWorldBounds {
            center: [
                world_pos.x,
                world_pos.y + rotated_size[1] * 0.5,
                world_pos.z,
            ],
            size: rotated_size,
        },
    );
}

/// Steps all active [`PathAnimationRunner`] entities in `PostUpdate`, mutating target node
/// `Transform`s, updating `NodeWorldBounds`, and rebuilding split trail meshes as progress moves.
#[allow(clippy::too_many_arguments)]
pub fn step_path_animations(
    time: Res<Time>,
    mut registry: ResMut<NodeVisualRegistry>,
    mut diagnostics: Option<ResMut<FxDiagnostics>>,
    mut meshes: ResMut<Assets<Mesh>>,
    mesh3d_q: Query<&Mesh3d>,
    mut vis_q: Query<&mut Visibility, Without<PathAnimationRunner>>,
    mut runners_q: Query<&mut PathAnimationRunner>,
    mut transforms_q: Query<&mut Transform>,
    mut gltf_anims_q: Query<&mut GltfAnimConfig>,
) {
    let dt = time.delta_secs().min(0.1);
    for mut runner in &mut runners_q {
        if !runner.enable {
            continue;
        }
        if runner.waypoints.len() < 2 || runner.total_length <= 1e-6 {
            if runner.is_realtime && !runner.waypoints.is_empty() {
                let live_pos = if runner.offset.is_finite() {
                    runner.waypoints[runner.waypoints.len() - 1] + runner.offset
                } else {
                    runner.waypoints[runner.waypoints.len() - 1]
                };
                if live_pos.is_finite() {
                    if !runner.target_node_id.is_empty() {
                        registry.set_live_node_pose(
                            runner.slot,
                            &runner.target_node_id,
                            live_pos.into(),
                            0.0,
                        );
                    }
                    if let Some(target_entity) = registry
                        .get(runner.slot, &runner.target_node_id)
                        .and_then(|rec| rec.root_entity)
                        && let Ok(mut tf) = transforms_q.get_mut(target_entity)
                    {
                        tf.translation = live_pos;
                        update_target_world_bounds(
                            &mut runner,
                            &mut registry,
                            live_pos,
                            tf.rotation,
                        );
                    }
                }
                continue;
            }
            if let Some(diag) = diagnostics.as_deref_mut()
                && !diag.entries.iter().any(|d| {
                    d.node_id == runner.node_id
                        && d.code == FxDiagnosticCode::PathAnimInsufficientWaypoints
                })
            {
                diag.record(
                    runner.slot,
                    &runner.node_id,
                    FxDiagnosticCode::PathAnimInsufficientWaypoints,
                    format!(
                        "PathAnimation '{}' requires >= 2 distinct waypoints",
                        runner.node_id
                    ),
                );
            }
            continue;
        }

        let (min_frac, max_frac) = frame_window_with_total(
            runner.subframes,
            runner.start_frame,
            runner.end_frame,
            runner.total_frames,
        );
        let span = (max_frac - min_frac).max(1e-4);
        if !runner.progress.is_finite() {
            runner.progress = if runner.is_realtime {
                max_frac
            } else {
                min_frac
            };
        }
        let speed = if runner.speed.is_finite() {
            runner.speed.clamp(0.0, 10_000.0)
        } else {
            0.0
        };
        if runner.is_realtime {
            runner.progress = max_frac;
        } else if runner.playing && dt > 0.0 && speed.abs() > 1e-6 {
            // Distance-normalized progression so `speed` meters/sec or normalized units advance smoothly.
            let step = (dt * speed.max(0.01)) / runner.total_length.max(1.0);
            let mut next = runner.progress + step;
            if !next.is_finite() {
                next = min_frac;
            } else if next > max_frac {
                if runner.loop_anim {
                    let wrapped = min_frac + ((next - min_frac).rem_euclid(span));
                    next = if wrapped.is_finite() {
                        wrapped.clamp(min_frac, max_frac)
                    } else {
                        min_frac
                    };
                } else {
                    next = max_frac;
                    runner.playing = false;
                }
            } else if next < min_frac {
                next = min_frac;
            }
            runner.progress = next;
        }

        let (pos, tangent) = sample_polyline(
            &runner.waypoints,
            &runner.cum_lengths,
            runner.total_length,
            runner.progress,
        );

        let safe_pos = if runner.offset.is_finite() {
            pos + runner.offset
        } else {
            pos
        };
        let yaw_rad = if tangent.x.abs() + tangent.z.abs() > 1e-4 {
            tangent.x.atan2(tangent.z)
        } else {
            0.0
        };
        if safe_pos.is_finite() {
            if !runner.target_node_id.is_empty() {
                registry.set_live_node_pose(
                    runner.slot,
                    &runner.target_node_id,
                    safe_pos.into(),
                    yaw_rad,
                );
            }
            let matched_cam_id = registry.slot_cameras(runner.slot).and_then(|(_, cams)| {
                cams.iter()
                    .find(|c| {
                        !runner.target_node_id.is_empty()
                            && (c.id == runner.target_node_id || c.name == runner.target_node_id)
                    })
                    .map(|c| c.id.clone())
            });
            if runner.is_camera_path || matched_cam_id.is_some() {
                let cam_key =
                    matched_cam_id.unwrap_or_else(|| runner.target_node_id.trim().to_owned());
                let look_dir = if runner.follow_rotation && tangent.length_squared() > 1e-6 {
                    let fwd = tangent.normalize_or(Vec3::NEG_Z);
                    let pitch_rad = if runner.up_down_angle_deg.is_finite() {
                        runner.up_down_angle_deg.to_radians()
                    } else {
                        0.0
                    };
                    let right = fwd.cross(Vec3::Y).normalize_or(Vec3::X);
                    (Quat::from_axis_angle(right, pitch_rad) * fwd).normalize_or(Vec3::NEG_Z)
                } else {
                    Vec3::NEG_Z
                };
                let cam_target = safe_pos + look_dir * 10.0;
                registry.set_live_camera_pose(
                    runner.slot,
                    &cam_key,
                    safe_pos.into(),
                    cam_target.into(),
                );
            }

            if let Some(target_entity) = registry
                .get(runner.slot, &runner.target_node_id)
                .and_then(|rec| rec.root_entity)
            {
                if let Ok(mut tf) = transforms_q.get_mut(target_entity) {
                    tf.translation = safe_pos;
                    if runner.follow_rotation && tangent.length_squared() > 1e-6 {
                        let up = if tangent.dot(Vec3::Y).abs() > 0.999 {
                            Vec3::Z
                        } else {
                            Vec3::Y
                        };
                        let pitch = if runner.up_down_angle_deg.is_finite() {
                            Quat::from_rotation_x(runner.up_down_angle_deg.to_radians())
                        } else {
                            Quat::IDENTITY
                        };
                        let path_rot = Transform::from_translation(Vec3::ZERO)
                            .looking_at(tangent, up)
                            .rotation
                            * pitch;
                        if runner.use_node_rotation {
                            let base_rot = *runner.base_rotation.get_or_insert(tf.rotation);
                            tf.rotation = path_rot * base_rot;
                        } else {
                            tf.rotation = path_rot;
                        }
                    }
                    update_target_world_bounds(&mut runner, &mut registry, safe_pos, tf.rotation);
                }

                if runner.is_walk_animation
                    && runner.enable_animation_blending
                    && let Ok(mut anim_cfg) = gltf_anims_q.get_mut(target_entity)
                {
                    let loco_spd = if runner.playing { speed } else { 0.0 };
                    let desired = if loco_spd <= 1e-4 {
                        runner.idle_animation.trim()
                    } else if runner.run_speed_threshold > 0.0
                        && loco_spd >= runner.run_speed_threshold
                        && !runner.run_animation.trim().is_empty()
                    {
                        runner.run_animation.trim()
                    } else if !runner.walk_animation.trim().is_empty() {
                        runner.walk_animation.trim()
                    } else {
                        runner.idle_animation.trim()
                    };
                    if !desired.is_empty() && anim_cfg.active_clip.as_deref() != Some(desired) {
                        anim_cfg.active_clip = Some(desired.to_owned());
                    }
                }
            }
        }

        let crossed_start_edge =
            runner.progress <= min_frac + 1e-4 && runner.last_baked_progress > min_frac + 1e-4;
        let crossed_end_edge =
            runner.progress >= max_frac - 1e-4 && runner.last_baked_progress < max_frac - 1e-4;
        if runner.show_trail
            && (!runner.hide_passed || !runner.hide_unpassed)
            && ((runner.progress - runner.last_baked_progress).abs() >= 0.004
                || crossed_start_edge
                || crossed_end_edge)
        {
            let (passed_pts, unpassed_pts) = split_polyline_at(
                &runner.waypoints,
                &runner.cum_lengths,
                runner.total_length,
                runner.progress,
            );
            if !runner.hide_passed
                && let Some(pe) = runner.passed_entity
            {
                if passed_pts.len() >= 2 {
                    if let Ok(m3d) = mesh3d_q.get(pe)
                        && let Some(mut m) = meshes.get_mut(&m3d.0)
                    {
                        *m = build_trail_mesh(
                            &passed_pts,
                            runner.trail_kind,
                            runner.trail_size,
                            runner.passed_uv_scale,
                            runner.passed_uv_scale_v,
                        );
                    }
                    if let Ok(mut vis) = vis_q.get_mut(pe) {
                        *vis = Visibility::Inherited;
                    }
                } else if let Ok(mut vis) = vis_q.get_mut(pe) {
                    *vis = Visibility::Hidden;
                }
            }
            if !runner.hide_unpassed
                && let Some(ue) = runner.unpassed_entity
            {
                if unpassed_pts.len() >= 2 {
                    if let Ok(m3d) = mesh3d_q.get(ue)
                        && let Some(mut m) = meshes.get_mut(&m3d.0)
                    {
                        *m = build_trail_mesh(
                            &unpassed_pts,
                            runner.trail_kind,
                            runner.trail_size,
                            runner.unpassed_uv_scale,
                            runner.unpassed_uv_scale_v,
                        );
                    }
                    if let Ok(mut vis) = vis_q.get_mut(ue) {
                        *vis = Visibility::Inherited;
                    }
                } else if let Ok(mut vis) = vis_q.get_mut(ue) {
                    *vis = Visibility::Hidden;
                }
            }
            runner.last_baked_progress = runner.progress;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{PathAnimationRunner, compute_arc_lengths, sample_polyline, step_path_animations};
    use crate::fx::FxDiagnostics;
    use crate::registry::NodeVisualRegistry;
    use bevy::prelude::*;
    use digitaltwin_scene::TwinPathTrailKind;
    use std::time::Duration;

    #[test]
    fn path_animation_advances_target_transform_and_rotation_along_waypoints() {
        let pts = vec![
            Vec3::new(0.0, 0.0, 0.0),
            Vec3::new(10.0, 0.0, 0.0),
            Vec3::new(10.0, 0.0, 10.0),
        ];
        let (cum, total) = compute_arc_lengths(&pts);
        assert!((total - 20.0).abs() < 1e-4);
        let (mid, tangent) = sample_polyline(&pts, &cum, total, 0.75);
        assert!((mid.x - 10.0).abs() < 1e-4);
        assert!((mid.z - 5.0).abs() < 1e-4);
        assert!((tangent.z - 1.0).abs() < 1e-4);

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.05),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxDiagnostics>();
        app.add_systems(Update, step_path_animations);

        let target_e = app.world_mut().spawn(Transform::default()).id();
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .register_root(0, "truck-1", target_e);

        app.world_mut().spawn(PathAnimationRunner {
            slot: 0,
            node_id: "path-1".to_owned(),
            target_node_id: "truck-1".to_owned(),
            waypoints: pts,
            cum_lengths: cum,
            total_length: total,
            trail_kind: TwinPathTrailKind::Plane,
            trail_size: 1.0,
            uv_scale: 0.25,
            passed_uv_scale: 0.25,
            unpassed_uv_scale: 0.25,
            trail_alpha: 1.0,
            playing: true,
            loop_anim: true,
            speed: 100.0,
            start_frame: 0.0,
            end_frame: 0.0,
            follow_rotation: true,
            progress: 0.0,
            ..Default::default()
        });

        // First frame initializes Time; second frame advances by ManualDuration(0.05).
        app.update();
        app.update();

        let tf = app
            .world()
            .entity(target_e)
            .get::<Transform>()
            .expect("target transform");
        assert!(
            tf.translation.x > 0.1,
            "expected target moved along +X, got {:?}",
            tf.translation
        );
    }

    #[test]
    fn path_animation_sanitizes_non_finite_speed_and_frames() {
        let pts = vec![Vec3::ZERO, Vec3::new(10.0, 0.0, 0.0)];
        let (cum, total) = compute_arc_lengths(&pts);

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.05),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxDiagnostics>();
        app.add_systems(Update, step_path_animations);

        let target_e = app.world_mut().spawn(Transform::default()).id();
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .register_root(0, "truck-inf", target_e);

        let runner_e = app
            .world_mut()
            .spawn(PathAnimationRunner {
                slot: 0,
                node_id: "path-inf".to_owned(),
                target_node_id: "truck-inf".to_owned(),
                waypoints: pts,
                cum_lengths: cum,
                total_length: total,
                trail_kind: TwinPathTrailKind::Plane,
                trail_size: f32::NAN,
                uv_scale: f32::INFINITY,
                passed_uv_scale: f32::INFINITY,
                unpassed_uv_scale: f32::INFINITY,
                trail_alpha: 1.0,
                playing: true,
                loop_anim: true,
                speed: f32::INFINITY,
                start_frame: f32::NAN,
                end_frame: f32::INFINITY,
                follow_rotation: true,
                progress: f32::NAN,
                ..Default::default()
            })
            .id();

        app.update();
        app.update();

        let runner = app
            .world()
            .entity(runner_e)
            .get::<PathAnimationRunner>()
            .expect("runner");
        assert!(runner.progress.is_finite());
        let tf = app
            .world()
            .entity(target_e)
            .get::<Transform>()
            .expect("target transform");
        assert!(tf.translation.is_finite());
    }

    #[test]
    fn smooth_path_closes_loop_and_ext_fields_control_trails_offset_and_rotation() {
        use crate::env::SlotSurfaceModifiers;
        use crate::scene3d::{NodeSpawnContext, NodeSpawnOutcome};
        use bevy::camera::visibility::RenderLayers;
        use digitaltwin_scene::{
            TwinNodeKind, TwinNodePayload, TwinPathAnimationExt, TwinSceneDocument, TwinSceneNode,
        };
        use std::collections::HashMap;

        let raw = vec![
            Vec3::new(0.0, 0.0, 0.0),
            Vec3::new(10.0, 0.0, 0.0),
            Vec3::new(10.0, 0.0, 10.0),
        ];
        let smoothed_closed = super::smooth_path_waypoints(&raw, 1.0, true);
        assert!(smoothed_closed.len() > raw.len());
        assert!(
            smoothed_closed
                .first()
                .unwrap()
                .distance(*smoothed_closed.last().unwrap())
                < 1e-4
        );

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.05),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxDiagnostics>();
        app.add_systems(Update, step_path_animations);

        let initial_rot = Quat::from_rotation_y(std::f32::consts::FRAC_PI_4);
        let target_e = app
            .world_mut()
            .spawn(Transform::from_rotation(initial_rot))
            .id();
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .register_root(0, "car-1", target_e);

        let path_node = TwinSceneNode {
            id: "path-ext".to_owned(),
            name: "path-ext".to_owned(),
            kind: TwinNodeKind::PathAnimation,
            payload: Some(TwinNodePayload::PathAnimation {
                target_node_id: "car-1".into(),
                waypoints: vec![[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 0.0, 10.0]],
                trail_kind: TwinPathTrailKind::Plane,
                trail_size: 1.0,
                passed_texture_url: None,
                unpassed_texture_url: None,
                playing: true,
                loop_anim: true,
                speed: 2.0,
                start_frame: 0.0,
                end_frame: 100.0,
                ext: Box::new(TwinPathAnimationExt {
                    show_trail: true,
                    hide_passed: true,
                    hide_unpassed: false,
                    passed_uv_scale: 2.5,
                    unpassed_uv_scale: 0.5,
                    curve_smooth: 0.0,
                    offset: [0.0, 3.0, 0.0],
                    use_node_rotation: true,
                    closed: true,
                    ..TwinPathAnimationExt::default()
                }),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![path_node.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &path_node,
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
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            super::spawn_path_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
        app.world_mut().flush();
        app.update();
        app.update();

        let runner_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "path-ext")
            .unwrap()
            .root_entity
            .unwrap();
        let runner = app
            .world()
            .entity(runner_e)
            .get::<PathAnimationRunner>()
            .unwrap();
        assert!(runner.show_trail);
        assert!(runner.hide_passed);
        assert!(!runner.hide_unpassed);
        assert_eq!(runner.passed_uv_scale, 2.5);
        assert_eq!(runner.unpassed_uv_scale, 0.5);
        assert!(runner.use_node_rotation);
        assert_eq!(runner.base_rotation, Some(initial_rot));
        assert_eq!(
            *app.world()
                .entity(runner.passed_entity.unwrap())
                .get::<Visibility>()
                .unwrap(),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world()
                .entity(runner.unpassed_entity.unwrap())
                .get::<Visibility>()
                .unwrap(),
            Visibility::Inherited
        );

        let tf = *app.world().entity(target_e).get::<Transform>().unwrap();
        assert!((tf.translation.y - 3.0).abs() < 1e-4);
        // Tangent along +X gives path_rot = RotY(-PI/2); stacked with initial_rot = RotY(+PI/4) yields RotY(-PI/4).
        let expected_fwd = Quat::from_rotation_y(-std::f32::consts::FRAC_PI_4) * Vec3::NEG_Z;
        let actual_fwd = tf.rotation * Vec3::NEG_Z;
        assert!(
            actual_fwd.distance(expected_fwd) < 1e-3,
            "expected stacked forward {expected_fwd:?}, got {actual_fwd:?}"
        );
    }

    #[test]
    fn camera_path_publishes_live_camera_and_node_poses_and_skips_hidden_trail_rebuilds() {
        let pts = vec![Vec3::new(0.0, 5.0, 0.0), Vec3::new(20.0, 5.0, 0.0)];
        let (cum, total) = compute_arc_lengths(&pts);

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.05),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxDiagnostics>();
        app.add_systems(Update, step_path_animations);

        let runner_e = app
            .world_mut()
            .spawn(PathAnimationRunner {
                slot: 0,
                node_id: "cam-path-1".to_owned(),
                target_node_id: "cam-main".to_owned(),
                waypoints: pts,
                cum_lengths: cum,
                total_length: total,
                show_trail: false,
                playing: true,
                loop_anim: true,
                speed: 40.0,
                follow_rotation: true,
                is_camera_path: true,
                ..Default::default()
            })
            .id();

        app.update();
        app.update();

        let reg = app.world().resource::<NodeVisualRegistry>();
        let cam_poses = reg.slot_live_camera_poses_snapshot(0);
        let (cam_pos, cam_target) = cam_poses
            .get("cam-main")
            .copied()
            .expect("live camera-path pose published");
        assert!(
            cam_pos[0] > 0.5,
            "expected camera moved along +X, got {cam_pos:?}"
        );
        assert!(
            cam_target[0] > cam_pos[0] + 5.0,
            "expected camera look target ahead along +X tangent, got {cam_target:?}"
        );
        let node_poses = reg.slot_live_node_poses_snapshot(0);
        assert!(node_poses.contains_key("cam-main"));

        let runner = app
            .world()
            .entity(runner_e)
            .get::<PathAnimationRunner>()
            .expect("runner");
        assert_eq!(
            runner.last_baked_progress, 0.0,
            "hidden trail (show_trail == false) must perform zero trail mesh rebuilds"
        );
    }

    #[test]
    fn path_animation_nested_under_target_keeps_trail_runner_in_world_space() {
        use crate::{NodeSpawnContext, NodeSpawnOutcome, env::SlotSurfaceModifiers};
        use bevy::camera::visibility::RenderLayers;
        use digitaltwin_scene::{
            TwinNodeKind, TwinNodePayload, TwinPathAnimationExt, TwinSceneDocument, TwinSceneNode,
        };
        use std::collections::HashMap;

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();

        let car_e = app
            .world_mut()
            .spawn((Transform::from_xyz(10.0, 0.0, -20.0), Visibility::Inherited))
            .id();
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .register_root(0, "car-1", car_e);

        let path_node = TwinSceneNode {
            id: "path-child".to_owned(),
            name: "路径动画1".to_owned(),
            parent_id: Some("car-1".to_owned()),
            kind: TwinNodeKind::PathAnimation,
            payload: Some(TwinNodePayload::PathAnimation {
                target_node_id: "car-1".to_owned(),
                waypoints: vec![[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 0.0, 10.0]],
                trail_kind: TwinPathTrailKind::Pipe,
                trail_size: 0.4,
                passed_texture_url: None,
                unpassed_texture_url: None,
                playing: true,
                loop_anim: true,
                speed: 4.0,
                start_frame: 0.0,
                end_frame: 100.0,
                ext: Box::new(TwinPathAnimationExt {
                    show_trail: true,
                    closed: true,
                    ..TwinPathAnimationExt::default()
                }),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![path_node.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &path_node,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: Some(car_e),
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            is_night: false,
                            plot_scale: 1.0,
                            weather_mods: SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            super::spawn_path_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
        app.world_mut().flush();

        let runner_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "path-child")
            .and_then(|r| r.root_entity)
            .expect("path runner spawned");
        assert!(
            app.world().entity(runner_e).get::<ChildOf>().is_none(),
            "PathAnimation runner nested under its own animated target must NOT inherit target's Transform via ChildOf"
        );
    }

    #[test]
    fn path_animation_rotates_picking_aabb_along_x_without_runaway_growth() {
        let pts = vec![Vec3::new(0.0, 0.0, 0.0), Vec3::new(20.0, 0.0, 0.0)];
        let (cum, total) = compute_arc_lengths(&pts);

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.05),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxDiagnostics>();
        app.add_systems(Update, step_path_animations);

        let target_e = app.world_mut().spawn(Transform::default()).id();
        {
            let mut reg = app.world_mut().resource_mut::<NodeVisualRegistry>();
            reg.register_root(0, "car-1", target_e);
            reg.set_world_bounds(
                0,
                "car-1",
                crate::registry::NodeWorldBounds {
                    center: [0.0, 0.72, 0.0],
                    size: [1.84, 1.44, 4.36],
                },
            );
        }

        app.world_mut().spawn(PathAnimationRunner {
            slot: 0,
            node_id: "path-x".to_owned(),
            target_node_id: "car-1".to_owned(),
            waypoints: pts,
            cum_lengths: cum,
            total_length: total,
            playing: true,
            loop_anim: true,
            speed: 4.0,
            follow_rotation: true,
            ..Default::default()
        });

        for _ in 0..8 {
            app.update();
        }
        let bounds = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "car-1")
            .and_then(|r| r.world_bounds)
            .expect("updated bounds");
        assert!(
            (bounds.size[0] - 4.36).abs() < 0.05 && (bounds.size[2] - 1.84).abs() < 0.05,
            "moving along +X must rotate local [1.84, 1.44, 4.36] AABB to [4.36, 1.44, 1.84] without growing, got {:?}",
            bounds.size
        );
    }

    #[test]
    fn path_animation_offset_translates_trail_runner_and_realtime_holds_head() {
        use crate::{NodeSpawnContext, NodeSpawnOutcome, env::SlotSurfaceModifiers};
        use bevy::camera::visibility::RenderLayers;
        use digitaltwin_scene::{
            TwinNodeKind, TwinNodePayload, TwinPathAnimationExt, TwinSceneDocument, TwinSceneNode,
        };
        use std::collections::HashMap;

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.05),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxDiagnostics>();
        app.add_systems(Update, step_path_animations);

        let target_single = app.world_mut().spawn(Transform::IDENTITY).id();
        let target_multi = app.world_mut().spawn(Transform::IDENTITY).id();
        {
            let mut reg = app.world_mut().resource_mut::<NodeVisualRegistry>();
            reg.register_root(0, "rt-1", target_single);
            reg.register_root(0, "rt-2", target_multi);
        }

        let single_node = TwinSceneNode {
            id: "path-rt-1".to_owned(),
            name: "实时路径单点".to_owned(),
            kind: TwinNodeKind::PathAnimation,
            payload: Some(TwinNodePayload::PathAnimation {
                target_node_id: "rt-1".to_owned(),
                waypoints: vec![[3.0, 1.0, 4.0]],
                trail_kind: TwinPathTrailKind::Pipe,
                trail_size: 0.4,
                passed_texture_url: None,
                unpassed_texture_url: None,
                playing: true,
                loop_anim: true,
                speed: 4.0,
                start_frame: 0.0,
                end_frame: 100.0,
                ext: Box::new(TwinPathAnimationExt {
                    offset: [2.0, 0.5, -1.0],
                    movement_tracks_type: "realtime".to_owned(),
                    show_trail: true,
                    ..TwinPathAnimationExt::default()
                }),
            }),
            ..TwinSceneNode::default()
        };
        let multi_node = TwinSceneNode {
            id: "path-rt-2".to_owned(),
            name: "实时路径多点".to_owned(),
            kind: TwinNodeKind::PathAnimation,
            payload: Some(TwinNodePayload::PathAnimation {
                target_node_id: "rt-2".to_owned(),
                waypoints: vec![[0.0, 0.0, 0.0], [10.0, 0.0, 0.0]],
                trail_kind: TwinPathTrailKind::Pipe,
                trail_size: 0.4,
                passed_texture_url: None,
                unpassed_texture_url: None,
                playing: true,
                loop_anim: true,
                speed: 4.0,
                start_frame: 0.0,
                end_frame: 100.0,
                ext: Box::new(TwinPathAnimationExt {
                    offset: [1.5, 2.0, -3.0],
                    movement_tracks_type: "realtime".to_owned(),
                    show_trail: true,
                    ..TwinPathAnimationExt::default()
                }),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![single_node.clone(), multi_node.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        for node in [&single_node, &multi_node] {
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
                                commands: &mut cmds,
                                meshes: &mut meshes,
                                materials: &mut materials,
                                binary_hub: None,
                                visual_registry: &mut reg,
                                fx_diagnostics: None,
                            };
                            assert_eq!(
                                super::spawn_path_animation_node(&mut ctx),
                                NodeSpawnOutcome::Handled
                            );
                        }
                    });
                });
            });
        app.world_mut().flush();

        let multi_runner_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "path-rt-2")
            .and_then(|r| r.root_entity)
            .expect("multi runner");
        let runner_tf = *app
            .world()
            .entity(multi_runner_e)
            .get::<Transform>()
            .unwrap();
        assert!(
            runner_tf.translation.distance(Vec3::new(1.5, 2.0, -3.0)) < 1e-4,
            "trail runner entity must carry path offset translation, got {:?}",
            runner_tf.translation
        );

        for _ in 0..4 {
            app.update();
        }
        let tf1 = *app
            .world()
            .entity(target_single)
            .get::<Transform>()
            .unwrap();
        assert!(
            tf1.translation.distance(Vec3::new(5.0, 1.5, 3.0)) < 1e-4,
            "single-point realtime path must place target at waypoint + offset, got {:?}",
            tf1.translation
        );
        let rt1_bounds = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "rt-1")
            .and_then(|r| r.world_bounds)
            .expect("single-point realtime target world_bounds must be updated");
        assert!(
            (rt1_bounds.center[0] - 5.0).abs() < 1e-3 && (rt1_bounds.center[2] - 3.0).abs() < 1e-3,
            "single-point realtime world_bounds center must track live_pos, got {:?}",
            rt1_bounds.center
        );
        let tf2 = *app.world().entity(target_multi).get::<Transform>().unwrap();
        assert!(
            tf2.translation.distance(Vec3::new(11.5, 2.0, -3.0)) < 1e-4,
            "multi-point realtime path must hold target at latest waypoint + offset without looping, got {:?}",
            tf2.translation
        );
        assert!(
            app.world().resource::<FxDiagnostics>().entries.is_empty(),
            "single-point realtime path must not emit PathAnimInsufficientWaypoints"
        );
    }

    #[test]
    fn path_animation_respects_target_sync_rotation_subframe_total_and_hides_empty_trail() {
        use crate::env::SlotSurfaceModifiers;
        use crate::scene3d::{NodeSpawnContext, NodeSpawnOutcome};
        use bevy::camera::visibility::RenderLayers;
        use digitaltwin_scene::{
            TwinFaceCameraMode, TwinNodeKind, TwinNodePayload, TwinPathAnimationExt,
            TwinPrimitiveShape, TwinPropValue, TwinSceneDocument, TwinSceneNode,
        };
        use std::collections::HashMap;

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.05),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxDiagnostics>();
        app.add_systems(Update, step_path_animations);

        let initial_rot = Quat::IDENTITY;
        let target_e = app
            .world_mut()
            .spawn(Transform::from_rotation(initial_rot))
            .id();
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .register_root(0, "plane-1", target_e);

        let plane_node = TwinSceneNode {
            id: "plane-1".to_owned(),
            name: "平面".to_owned(),
            kind: TwinNodeKind::Primitive,
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Plane,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: 10.0,
                height: 1.0,
                depth: 10.0,
                subdivisions: 4,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 10.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: None,
            }),
            ..TwinSceneNode::default()
        };

        let mut extra_props = std::collections::BTreeMap::new();
        extra_props.insert("subframes".to_owned(), TwinPropValue::Bool(true));
        extra_props.insert("totalFrames".to_owned(), TwinPropValue::Float(200.0));
        extra_props.insert(
            "passedUvScale".to_owned(),
            TwinPropValue::FloatList(vec![1.0, 2.5]),
        );
        extra_props.insert(
            "unpassedUvScale".to_owned(),
            TwinPropValue::FloatList(vec![1.0, 3.0]),
        );
        let path_node = TwinSceneNode {
            id: "path-plane".to_owned(),
            name: "路径动画1".to_owned(),
            parent_id: Some("plane-1".to_owned()),
            kind: TwinNodeKind::PathAnimation,
            payload: Some(TwinNodePayload::PathAnimation {
                target_node_id: "plane-1".to_owned(),
                waypoints: vec![[0.0, 0.0, 0.0], [10.0, 0.0, 0.0]],
                trail_kind: TwinPathTrailKind::Plane,
                trail_size: 1.0,
                passed_texture_url: None,
                unpassed_texture_url: None,
                playing: true,
                loop_anim: false,
                speed: 100.0,
                start_frame: 0.0,
                end_frame: 100.0,
                ext: Box::new(TwinPathAnimationExt {
                    show_trail: true,
                    ..Default::default()
                }),
            }),
            extra_props,
            ..TwinSceneNode::default()
        };

        let doc = TwinSceneDocument {
            nodes: vec![plane_node, path_node.clone()],
            ..TwinSceneDocument::default()
        };
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &path_node,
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
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            super::spawn_path_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
            app.world_mut().flush();
        }

        let runner_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "path-plane")
            .unwrap()
            .root_entity
            .unwrap();
        let runner = app
            .world()
            .entity(runner_e)
            .get::<PathAnimationRunner>()
            .unwrap();
        assert!(
            !runner.follow_rotation,
            "target Primitive with follow_path_rotation=false must disable path rotation"
        );
        assert!((runner.passed_uv_scale_v - 2.5).abs() < 1e-4);
        assert!((runner.unpassed_uv_scale_v - 3.0).abs() < 1e-4);
        let passed_e = runner.passed_entity.unwrap();
        let unpassed_e = runner.unpassed_entity.unwrap();
        // At initial progress=0.0, passed trail has <2 points: must be Hidden AND have a valid non-empty mesh!
        assert_eq!(
            *app.world().entity(passed_e).get::<Visibility>().unwrap(),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world().entity(unpassed_e).get::<Visibility>().unwrap(),
            Visibility::Inherited
        );
        let passed_mesh_handle = app
            .world()
            .entity(passed_e)
            .get::<Mesh3d>()
            .unwrap()
            .0
            .clone();
        let passed_mesh = app
            .world()
            .resource::<Assets<Mesh>>()
            .get(&passed_mesh_handle)
            .unwrap();
        assert!(
            passed_mesh.count_vertices() > 0,
            "placeholder mesh must never have 0 vertices"
        );

        // Advance past the 100/200 subframe end -> should stop at 0.5 (x == 5.0) and NOT rotate plane!
        for _ in 0..6 {
            app.update();
        }
        let tf = *app.world().entity(target_e).get::<Transform>().unwrap();
        assert!(
            (tf.translation.x - 5.0).abs() < 0.05,
            "subframes 0..100 out of totalFrames=200 must clamp at midpoint x=5.0, got {:?}",
            tf.translation
        );
        assert!(
            tf.rotation.angle_between(initial_rot) < 1e-4,
            "plane with follow_path_rotation=false must preserve initial rotation, got {:?}",
            tf.rotation
        );
        // After advancing to 0.5, both passed & unpassed segments have >= 2 points -> both visible!
        assert_eq!(
            *app.world().entity(passed_e).get::<Visibility>().unwrap(),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world().entity(unpassed_e).get::<Visibility>().unwrap(),
            Visibility::Inherited
        );
    }

    #[test]
    fn path_animation_subframes_disabled_runs_full_closed_loop_and_endpoint_hides_unpassed_trail() {
        use crate::env::SlotSurfaceModifiers;
        use crate::scene3d::{NodeSpawnContext, NodeSpawnOutcome};
        use bevy::camera::visibility::RenderLayers;
        use digitaltwin_scene::{
            TwinFaceCameraMode, TwinNodeKind, TwinNodePayload, TwinPathAnimationExt,
            TwinPrimitiveShape, TwinPropValue, TwinSceneDocument, TwinSceneNode,
        };
        use std::collections::HashMap;

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.05),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.add_systems(Update, step_path_animations);

        let initial_rot = Quat::from_rotation_y(0.4);
        let target_e = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 0.0, 0.0).with_rotation(initial_rot))
            .id();
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .register_root(0, "car-closed", target_e);

        let car_node = TwinSceneNode {
            id: "car-closed".to_owned(),
            name: "车".to_owned(),
            kind: TwinNodeKind::Primitive,
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Box,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: 1.0,
                height: 1.0,
                depth: 1.0,
                subdivisions: 4,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 10.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: None,
            }),
            ..TwinSceneNode::default()
        };

        let mut extra_props = std::collections::BTreeMap::new();
        // subframes=false must IGNORE start_frame=20..end_frame=40 and traverse the full 0..1 closed loop!
        extra_props.insert("subframes".to_owned(), TwinPropValue::Bool(false));
        extra_props.insert("totalFrames".to_owned(), TwinPropValue::Float(200.0));
        let path_node = TwinSceneNode {
            id: "path-closed".to_owned(),
            name: "闭合路径".to_owned(),
            parent_id: Some("car-closed".to_owned()),
            kind: TwinNodeKind::PathAnimation,
            payload: Some(TwinNodePayload::PathAnimation {
                target_node_id: "car-closed".to_owned(),
                waypoints: vec![[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 0.0, 10.0]],
                trail_kind: TwinPathTrailKind::Pipe,
                trail_size: 0.5,
                passed_texture_url: None,
                unpassed_texture_url: None,
                playing: true,
                loop_anim: false,
                // Small step near end so final frame crosses 1.0 with delta < 0.004
                speed: 0.1,
                start_frame: 20.0,
                end_frame: 40.0,
                ext: Box::new(TwinPathAnimationExt {
                    show_trail: true,
                    closed: true,
                    curve_smooth: 0.0,
                    ..Default::default()
                }),
            }),
            extra_props,
            ..TwinSceneNode::default()
        };

        let doc = TwinSceneDocument {
            nodes: vec![car_node, path_node.clone()],
            ..TwinSceneDocument::default()
        };
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &path_node,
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
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            super::spawn_path_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
            app.world_mut().flush();
        }

        let runner_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "path-closed")
            .unwrap()
            .root_entity
            .unwrap();
        let (passed_e, unpassed_e) = {
            let mut ent = app.world_mut().entity_mut(runner_e);
            let mut r = ent.get_mut::<PathAnimationRunner>().unwrap();
            assert!(!r.subframes);
            assert!(!r.follow_rotation);
            // Position progress at 0.998 (within < 0.004 of 1.0) so a single tiny step arrives at exact 1.0
            r.progress = 0.998;
            r.last_baked_progress = 0.998;
            (r.passed_entity.unwrap(), r.unpassed_entity.unwrap())
        };

        // Run tiny steps (each step ~0.00015 < 0.004) until playback finishes at exact 1.0
        for _ in 0..20 {
            app.update();
        }
        let runner = app
            .world()
            .entity(runner_e)
            .get::<PathAnimationRunner>()
            .unwrap();
        assert!(
            (runner.progress - 1.0).abs() < 1e-4,
            "subframes=false must run all the way to 1.0, got {}",
            runner.progress
        );
        assert_eq!(
            *app.world().entity(passed_e).get::<Visibility>().unwrap(),
            Visibility::Inherited,
            "passed trail must be visible at 1.0"
        );
        assert_eq!(
            *app.world().entity(unpassed_e).get::<Visibility>().unwrap(),
            Visibility::Hidden,
            "unpassed trail must be hidden upon reaching 1.0 even when final delta < 0.004"
        );
        let tf = *app.world().entity(target_e).get::<Transform>().unwrap();
        assert!(
            tf.translation.distance(Vec3::ZERO) < 0.05,
            "closed loop at progress=1.0 must return to origin, got {:?}",
            tf.translation
        );
        assert!(
            tf.rotation.angle_between(initial_rot) < 1e-4,
            "closed loop with follow_rotation=false must preserve initial rotation"
        );
    }
}
