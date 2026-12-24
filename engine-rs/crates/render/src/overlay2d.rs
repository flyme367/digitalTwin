//! Manual Bevy `EguiContext` 2D dashboard & HUD overlay pass plus 3D bounding-box,
//! marker label, leader-line, and linked popup anchor projection.

use std::fmt::Write as _;

use rustc_hash::{FxBuildHasher, FxHashMap};

use bevy::{
    camera::CameraOutputMode,
    platform::collections::{HashMap, HashSet},
    prelude::*,
    render::render_resource::BlendState,
};
use bevy_egui::{EguiContext, EguiFullOutput, egui};
use digitaltwin_scene::{
    BoardLayerStack, CameraPose, CameraProjectionParams, CanvasDocument, GizmoHandle, GizmoMode,
    LayerNode, RenderMode, SceneView, TwinCameraKind, TwinNodeKind, TwinNodePayload, TwinNodePopup,
    TwinPopupMode, TwinPropValue, TwinSceneDocument, TwinSceneNode, compute_artboard_viewport,
    default_third_person_initial_y, layer_rect_on_board, parse_third_person_avatar,
    project_world_to_viewport, resolve_active_camera, resolve_editor_camera_world_pose_with_live,
    resolve_projection_params,
};
use digitaltwin_widgets::{
    BoardPaintPass, Projected3DGizmo, RenderContextData, artboard::find_embedded_twin,
    components::draw_layer_widget, draw_document_with_pass,
};
use egui::{
    Align2, Color32, CornerRadius, FontId, LayerId, Pos2, Rect, Stroke, StrokeKind, TextureOptions,
    pos2, vec2,
};

use crate::{
    asset_hub::{
        BUILTIN_VEHICLE_POPUP_BG_ALIAS, BUILTIN_VEHICLE_POPUP_BG_URI,
        BUILTIN_VEHICLE_POPUP_ICON_ALIAS, BUILTIN_VEHICLE_POPUP_ICON_URI,
        build_builtin_vehicle_popup_bg_rgba, build_builtin_vehicle_popup_icon_rgba,
    },
    gizmo::{ROTATE_RING_RATIO, TRANSLATE_ROTATE_Y_ARC_RATIO},
    node_props::{
        prop_bool as node_extra_bool, prop_f32 as node_extra_f32, prop_str as node_extra_str,
    },
    plotting::{
        markers::{
            MarkerBillboardMode, deduplicate_marker_keys, orientation_towards_earth,
            resolve_effective_marker_items, resolve_marker_billboard_size, resolve_marker_config,
            resolve_marker_item_local_pos, resolve_marker_popup,
        },
        triggers::{
            OverlayInteractionSnapshot, OverlayMarkerHitCandidate, SurfaceTriggerInput,
            is_popup_visible_for_item, resolve_node_world_anchor,
            step_surface_triggers_and_markers,
        },
    },
    postfx::{effective_plot_scale, parse_hex_color},
    surface::{MarkerBillboards, MarkerLabelHit, PopupCloseHitRect, TwinSurfaceState},
};

/// Returns `true` when `key` belongs strictly to a 3D map/kit texture that `egui` never draws.
#[must_use]
pub fn is_3d_only_map_rgba_key(key: &str) -> bool {
    key.contains("/kits/map3d/textures/")
        || key.contains("/kits/whaletwin/assets/map-realistic-")
        || key.contains("/kits/whaletwin/assets/map-tech-")
}

/// Projects selected 3D layer bounding boxes to viewport coordinates for the 2D HUD pass.
#[must_use]
pub fn project_selected_3d_boxes(
    state: &TwinSurfaceState,
    camera: &Camera,
    cam_transform: &GlobalTransform,
) -> Vec<(String, [Pos2; 8], bool)> {
    if state.doc.active_board.view != SceneView::Scene
        || (state.doc.selected_ids.is_empty() && state.scene_selected_node_ids.is_empty())
    {
        return Vec::new();
    }
    let signs = [
        [-1.0, -1.0, -1.0],
        [1.0, -1.0, -1.0],
        [1.0, 1.0, -1.0],
        [-1.0, 1.0, -1.0],
        [-1.0, -1.0, 1.0],
        [1.0, -1.0, 1.0],
        [1.0, 1.0, 1.0],
        [-1.0, 1.0, 1.0],
    ];
    let mut visited = HashSet::new();
    let mut boxes = Vec::new();
    for id in state
        .doc
        .selected_ids
        .iter()
        .chain(state.scene_selected_node_ids.iter())
    {
        if !visited.insert(id.as_str()) {
            continue;
        }
        let resolved =
            if let Some(layer) = state.doc.active_board.layers.iter().find(|l| &l.id == id) {
                if layer.hidden
                    || state
                        .find_paired_twin_node(&layer.id)
                        .is_some_and(|n| n.kind == TwinNodeKind::Panorama)
                {
                    continue;
                }
                let c = Vec3::from_array(layer.center);
                let h = Vec3::from_array(layer.size) * 0.5;
                let rot = Quat::from_rotation_y(-layer.style.rotation_deg.to_radians());
                Some((layer.name.clone(), c, h, rot, layer.locked))
            } else if let Some(bounds) = state.node_world_bounds.get(id)
                && let Some(node) = state
                    .doc
                    .active_board
                    .twin_scene_doc
                    .as_ref()
                    .and_then(|d| d.nodes.iter().find(|n| &n.id == id))
            {
                if !node.visible || node.kind == TwinNodeKind::Panorama {
                    continue;
                }
                let c = Vec3::from_array(bounds.center);
                let h = Vec3::from_array(bounds.size).abs() * 0.5;
                let locked = matches!(
                    node.extra_props.get("locked"),
                    Some(digitaltwin_scene::TwinPropValue::Bool(true))
                );
                Some((node.name.clone(), c, h, Quat::IDENTITY, locked))
            } else {
                None
            };
        let Some((label, c, h, rot, locked)) = resolved else {
            continue;
        };
        let mut corners = [Pos2::ZERO; 8];
        let mut ok = true;
        for (i, s) in signs.iter().enumerate() {
            let world = c + rot * Vec3::new(s[0] * h.x, s[1] * h.y, s[2] * h.z);
            match camera.world_to_viewport(cam_transform, world) {
                Ok(vp) => corners[i] = pos2(vp.x, vp.y),
                Err(_) => {
                    ok = false;
                    break;
                }
            }
        }
        if ok {
            boxes.push((label, corners, locked));
        }
    }
    boxes
}

/// Clips a world-space 3D line segment against the camera's near plane (`depth >= near`)
/// so long axis guide lines remain visible even when one endpoint lies behind the camera.
#[must_use]
pub fn clip_segment_to_camera_near(
    mut a: Vec3,
    mut b: Vec3,
    cam_pos: Vec3,
    cam_forward: Vec3,
    near: f32,
) -> Option<(Vec3, Vec3)> {
    let near_dist = near.max(1e-3);
    let da = (a - cam_pos).dot(cam_forward) - near_dist;
    let db = (b - cam_pos).dot(cam_forward) - near_dist;
    if da <= 0.0 && db <= 0.0 {
        return None;
    }
    if da < 0.0 {
        let denom = db - da;
        if denom.abs() < 1e-6 {
            return None;
        }
        let t = (-da / denom).clamp(0.0, 1.0);
        a = a.lerp(b, t);
    } else if db < 0.0 {
        let denom = da - db;
        if denom.abs() < 1e-6 {
            return None;
        }
        let t = (-db / denom).clamp(0.0, 1.0);
        b = b.lerp(a, t);
    }
    Some((a, b))
}

/// Projects the active 3D transform gizmo into viewport coordinates for the 2D HUD overlay pass.
#[must_use]
pub fn project_3d_gizmo(
    state: &TwinSurfaceState,
    camera: &Camera,
    cam_transform: &GlobalTransform,
) -> Option<Projected3DGizmo> {
    let (target_id, frame) = state.active_gizmo_frame()?;
    let allow_translate_y_arc = state
        .doc
        .active_board
        .twin_scene_doc
        .as_ref()
        .and_then(|td| {
            td.nodes.iter().find(|n| {
                n.id == target_id
                    || node_extra_str(n, &["sourceLayerId"]) == Some(target_id.as_str())
            })
        })
        .is_none_or(|node| {
            let piece = node_extra_str(node, &["kitPieceType", "pieceType"]);
            !matches!(node.kind, TwinNodeKind::MaterialBrush) && !matches!(piece, Some("ao-region"))
        });
    let project = |world: Vec3| -> Option<Pos2> {
        camera
            .world_to_viewport(cam_transform, world)
            .ok()
            .map(|vp| pos2(vp.x, vp.y))
    };
    let cam_pos = cam_transform.translation();
    let cam_forward = cam_transform.forward().as_vec3();
    let project_segment = |a: Vec3, b: Vec3| -> Option<[Pos2; 2]> {
        let (ca, cb) = clip_segment_to_camera_near(a, b, cam_pos, cam_forward, 0.15)?;
        Some([project(ca)?, project(cb)?])
    };

    let origin = project(frame.origin)?;
    let axis_starts = [
        project(frame.axis_inner_start(0)),
        project(frame.axis_inner_start(1)),
        project(frame.axis_inner_start(2)),
    ];
    let axis_tips = [
        project(frame.positive_tip(0)),
        project(frame.positive_tip(1)),
        project(frame.positive_tip(2)),
    ];
    let neg_tips = [
        project(frame.negative_tip(0)),
        project(frame.negative_tip(1)),
        project(frame.negative_tip(2)),
    ];
    let planes = [0_usize, 1_usize, 2_usize].map(|idx| {
        let quad = frame.plane_quad(idx);
        let mut out = [Pos2::ZERO; 4];
        for (i, corner) in quad.iter().enumerate() {
            out[i] = project(*corner)?;
        }
        Some(out)
    });

    let project_arc = |axis_idx: usize, ratio: f32, segments: usize, inset_rad: f32| -> Vec<Pos2> {
        frame
            .arc_points(axis_idx, ratio, segments, inset_rad)
            .into_iter()
            .filter_map(project)
            .collect()
    };

    let rotate_arcs = match state.gizmo_mode {
        GizmoMode::Translate => [
            Vec::new(),
            if allow_translate_y_arc {
                project_arc(1, TRANSLATE_ROTATE_Y_ARC_RATIO, 16, 0.08)
            } else {
                Vec::new()
            },
            Vec::new(),
        ],
        GizmoMode::Rotate => [0, 1, 2].map(|idx| project_arc(idx, ROTATE_RING_RATIO, 18, 0.08)),
        _ => [Vec::new(), Vec::new(), Vec::new()],
    };

    let show_full_rings =
        state.gizmo_mode == GizmoMode::Rotate || state.active_gizmo == Some(GizmoHandle::RotateY);
    let rotate_rings = if show_full_rings {
        [0_usize, 1_usize, 2_usize].map(|idx| {
            frame
                .ring_points(idx)
                .into_iter()
                .filter_map(project)
                .collect()
        })
    } else {
        [Vec::new(), Vec::new(), Vec::new()]
    };

    let rotate_ticks = if let Some(axis_idx) = state.active_gizmo.and_then(GizmoHandle::rotate_axis)
    {
        frame
            .ring_tick_segments(axis_idx)
            .into_iter()
            .filter_map(|(a, b)| Some([project(a)?, project(b)?]))
            .collect()
    } else {
        Vec::new()
    };

    let rotate_arc = if let Some((axis_idx, a0, a1)) = state.active_rotate_sweep {
        let (u, v, _) = frame.ring_basis(axis_idx);
        let radius = frame.length * ROTATE_RING_RATIO;
        let steps = 24_usize;
        (0..=steps)
            .filter_map(|i| {
                let t = i as f32 / steps as f32;
                let angle = a0 + (a1 - a0) * t;
                let (s, c) = angle.sin_cos();
                project(frame.origin + (u * c + v * s) * radius)
            })
            .collect()
    } else {
        Vec::new()
    };

    let guide_span = (frame.length * 16.0).clamp(16.0, 500.0);
    let mut active_guide_lines: Vec<([Pos2; 2], u8)> = Vec::new();
    match state.active_gizmo {
        Some(GizmoHandle::AxisX) => {
            let dir = state.active_axis_dir.unwrap_or(frame.axes[0]);
            if let Some(seg) = project_segment(
                frame.origin - dir * guide_span,
                frame.origin + dir * guide_span,
            ) {
                active_guide_lines.push((seg, 0));
            }
        }
        Some(GizmoHandle::AxisY) => {
            let dir = state.active_axis_dir.unwrap_or(frame.axes[1]);
            if let Some(seg) = project_segment(
                frame.origin - dir * guide_span,
                frame.origin + dir * guide_span,
            ) {
                active_guide_lines.push((seg, 1));
            }
        }
        Some(GizmoHandle::AxisZ) => {
            let dir = state.active_axis_dir.unwrap_or(frame.axes[2]);
            if let Some(seg) = project_segment(
                frame.origin - dir * guide_span,
                frame.origin + dir * guide_span,
            ) {
                active_guide_lines.push((seg, 2));
            }
        }
        Some(GizmoHandle::PlaneXY) => {
            for axis_idx in [0_usize, 1_usize] {
                let dir = frame.axes[axis_idx];
                if let Some(seg) = project_segment(
                    frame.origin - dir * guide_span,
                    frame.origin + dir * guide_span,
                ) {
                    active_guide_lines.push((seg, axis_idx as u8));
                }
            }
        }
        Some(GizmoHandle::PlaneXZ) => {
            for axis_idx in [0_usize, 2_usize] {
                let dir = frame.axes[axis_idx];
                if let Some(seg) = project_segment(
                    frame.origin - dir * guide_span,
                    frame.origin + dir * guide_span,
                ) {
                    active_guide_lines.push((seg, axis_idx as u8));
                }
            }
        }
        Some(GizmoHandle::PlaneYZ) => {
            for axis_idx in [1_usize, 2_usize] {
                let dir = frame.axes[axis_idx];
                if let Some(seg) = project_segment(
                    frame.origin - dir * guide_span,
                    frame.origin + dir * guide_span,
                ) {
                    active_guide_lines.push((seg, axis_idx as u8));
                }
            }
        }
        _ => {
            if let Some(dir) = state.active_axis_dir
                && let Some(seg) = project_segment(
                    frame.origin - dir * guide_span,
                    frame.origin + dir * guide_span,
                )
            {
                active_guide_lines.push((seg, 0));
            }
        }
    }
    let active_guide_line = active_guide_lines.first().map(|(seg, _)| *seg);

    let is_translate_dragging = state.gizmo_mode == GizmoMode::Translate
        && matches!(
            state.active_gizmo,
            Some(
                GizmoHandle::AxisX
                    | GizmoHandle::AxisY
                    | GizmoHandle::AxisZ
                    | GizmoHandle::PlaneXY
                    | GizmoHandle::PlaneXZ
                    | GizmoHandle::PlaneYZ
            )
        );
    let ground_drop_line = if is_translate_dragging && frame.origin.y.abs() > 0.05 {
        let ground_world = Vec3::new(frame.origin.x, 0.0, frame.origin.z);
        project_segment(frame.origin, ground_world)
            .and_then(|seg| Some((seg, project(ground_world)?)))
    } else {
        None
    };
    let ground_drop_label = ground_drop_line.and_then(|([d0, d1], _)| {
        if (d1 - d0).length() >= 24.0 {
            Some((
                pos2((d0.x + d1.x) * 0.5 + 8.0, (d0.y + d1.y) * 0.5 - 7.0),
                format!("Y {:+.2}m", frame.origin.y),
            ))
        } else {
            None
        }
    });
    let snap_guide_lines: Vec<([Pos2; 2], u8, bool)> = state
        .active_gizmo_snap_guides
        .iter()
        .filter_map(|g| {
            let seg = project_segment(
                Vec3::from_array(g.start_world),
                Vec3::from_array(g.end_world),
            )?;
            Some((seg, g.axis, g.is_ground))
        })
        .collect();

    Some(Projected3DGizmo {
        mode: state.gizmo_mode,
        space: state.gizmo_space,
        snap: state.gizmo_snap,
        origin,
        axis_starts,
        axis_tips,
        neg_tips,
        planes,
        rotate_arcs,
        rotate_rings,
        rotate_ticks,
        hovered: state.hovered_gizmo,
        active: state.active_gizmo,
        rotate_arc,
        active_guide_line,
        active_guide_lines,
        ground_drop_line,
        snap_guide_lines,
        ground_drop_label,
    })
}

/// Runs one frame of 2D/overlay painting on `egui_ctx` and updates camera transparency mode.
#[allow(clippy::too_many_arguments)]
pub fn paint_surface_2d(
    state: &mut TwinSurfaceState,
    window_width: f32,
    window_height: f32,
    scale_factor: f32,
    now_ms: f64,
    unix_time_sec: f64,
    projected_3d_boxes: &[(String, [Pos2; 8], bool)],
    projected_3d_gizmo: Option<&Projected3DGizmo>,
    cam2d: &mut Camera,
    egui_ctx: &mut EguiContext,
    egui_output: &mut EguiFullOutput,
) {
    paint_surface_2d_split(
        state,
        window_width,
        window_height,
        scale_factor,
        now_ms,
        unix_time_sec,
        projected_3d_boxes,
        projected_3d_gizmo,
        cam2d,
        egui_ctx,
        egui_output,
        None,
    );
}

/// Runs one frame of 2D/overlay painting, optionally splitting the `foreboard` onto a separate
/// `foreboard_target` `Camera2d` + `EguiContext` that composites on top of the WebGPU
/// foreground backdrop-blur render pass.
#[allow(clippy::too_many_arguments)]
pub fn paint_surface_2d_split(
    state: &mut TwinSurfaceState,
    window_width: f32,
    window_height: f32,
    scale_factor: f32,
    now_ms: f64,
    unix_time_sec: f64,
    projected_3d_boxes: &[(String, [Pos2; 8], bool)],
    projected_3d_gizmo: Option<&Projected3DGizmo>,
    cam2d: &mut Camera,
    egui_ctx: &mut EguiContext,
    egui_output: &mut EguiFullOutput,
    foreboard_target: Option<(&mut Camera, &mut EguiContext, &mut EguiFullOutput)>,
) {
    let rect = Rect::from_min_size(
        Pos2::ZERO,
        vec2(window_width.max(1.0), window_height.max(1.0)),
    );
    let is_3d = state.doc.active_board.view == SceneView::Scene;
    let has_embedded_3d = !is_3d && {
        let settings = &state.doc.active_board.settings;
        let transform = compute_artboard_viewport(
            [rect.width(), rect.height()],
            [settings.width_px, settings.height_px],
            state.doc.mode,
            settings.display_mode,
            state.doc.zoom,
            state.doc.pan_offset,
        );
        find_embedded_twin(&state.doc, rect, transform).is_some()
    };
    let has_3d_underlay = is_3d || has_embedded_3d;

    cam2d.output_mode = if has_3d_underlay {
        // `bevy_egui` paints premultiplied alpha into `cam2d`'s `Color::NONE` render target;
        // compositing with straight `ALPHA_BLENDING` multiplies RGB by alpha a second time
        // (`rgb * a^2 + dst * (1 - a)`), darkening translucent light HUD panels over 3D scenes.
        CameraOutputMode::Write {
            blend_state: Some(BlendState::PREMULTIPLIED_ALPHA_BLENDING),
            clear_color: ClearColorConfig::None,
        }
    } else {
        CameraOutputMode::Write {
            blend_state: Some(BlendState::ALPHA_BLENDING),
            clear_color: ClearColorConfig::Custom(Color::srgb(0.075, 0.078, 0.082)),
        }
    };
    cam2d.clear_color = if has_3d_underlay {
        ClearColorConfig::Custom(Color::NONE)
    } else {
        ClearColorConfig::Custom(Color::srgb(0.075, 0.078, 0.082))
    };

    state.sync_viewport_size(window_width, window_height);
    state.popup_close_hit_rects.clear();

    let ctx = egui_ctx.get_mut();
    ensure_builtin_popup_egui_textures(ctx, &mut state.textures, &mut state.owned_egui_textures);
    for (key, (w, h, rgba)) in state.pending_images.drain() {
        if is_3d_only_map_rgba_key(&key) {
            continue;
        }
        if w > 0 && h > 0 && rgba.len() == (w as usize) * (h as usize) * 4 {
            let image = egui::ColorImage::from_rgba_unmultiplied([w as usize, h as usize], &rgba);
            let is_map2d_tile = key.starts_with("map2d:") && !key.starts_with("map2d:icon:");
            let tex_options = if is_map2d_tile {
                TextureOptions {
                    magnification: egui::TextureFilter::Linear,
                    minification: egui::TextureFilter::Linear,
                    wrap_mode: egui::TextureWrapMode::ClampToEdge,
                    mipmap_mode: Some(egui::TextureFilter::Linear),
                }
            } else {
                TextureOptions::LINEAR
            };
            let img_arc = std::sync::Arc::new(image);
            let handle = ctx.load_texture(key.clone(), (*img_arc).clone(), tex_options);
            let tex_id = handle.id();
            state
                .textures
                .insert(key.clone(), (tex_id, [w as f32, h as f32]));
            state.owned_egui_textures.insert(key.clone(), handle);
            // Retain pixel source for non-tile Managed textures so the secondary WebGPU
            // foreboard `EguiContext` can mirror translucent PNGs/SVGs/icons cleanly.
            if !is_map2d_tile {
                state
                    .managed_egui_sources
                    .insert(key.clone(), (img_arc, tex_options));
                state.fore_owned_egui_textures.remove(&key);
            }
        }
    }
    if state.has_world_relief_layer()
        && !state
            .textures
            .contains_key(digitaltwin_media::world_relief::WORLD_CLOUD_ATLAS_KEY)
    {
        let (w, h, rgba) = digitaltwin_media::world_relief::generate_world_cloud_atlas_rgba();
        let img_arc = std::sync::Arc::new(egui::ColorImage::from_rgba_unmultiplied(
            [w as usize, h as usize],
            &rgba,
        ));
        let key = digitaltwin_media::world_relief::WORLD_CLOUD_ATLAS_KEY.to_owned();
        let handle = ctx.load_texture(key.clone(), (*img_arc).clone(), TextureOptions::LINEAR);
        let tex_id = handle.id();
        state
            .textures
            .insert(key.clone(), (tex_id, [w as f32, h as f32]));
        state.owned_egui_textures.insert(key.clone(), handle);
        state
            .managed_egui_sources
            .insert(key, (img_arc, TextureOptions::LINEAR));
    }
    let build_raw_input = || {
        let mut input = egui::RawInput {
            screen_rect: Some(rect),
            time: Some(now_ms / 1000.0),
            ..Default::default()
        };
        input
            .viewports
            .entry(egui::ViewportId::ROOT)
            .or_default()
            .native_pixels_per_point = Some(scale_factor);
        input
    };

    let pointer = state.pointer_pos2();
    let press = state.chart_pointer_press();
    let clicked = std::mem::take(&mut state.clicked_this_frame);
    let marker_click = state.marker_click_pos.take();
    let map2d_click = state.map2d_click_pos.take();
    let double_clicked = std::mem::take(&mut state.map2d_double_clicked_this_frame);
    let doc_pointer = map2d_click.filter(|_| clicked).map(Pos2::from).or(pointer);
    let map2d_click_moved_away = map2d_click.is_some() && clicked && doc_pointer != pointer;
    let elapsed_sec = ((now_ms - state.started_at_ms) / 1000.0).max(0.0);
    let hud_3d = state.hud_3d_state();
    let mut widget_events = Vec::new();
    let primary_pass = if foreboard_target.is_some() {
        BoardPaintPass::UNDERLAY_ONLY
    } else {
        BoardPaintPass::FULL
    };

    ctx.begin_pass(build_raw_input());
    #[cfg(feature = "map2d")]
    state.map2d.begin_frame();
    let transform = {
        let mut render_data = RenderContextData {
            charts: &state.charts,
            controls: &state.controls,
            media: &state.media,
            kits: &state.kits,
            media_runtimes: &state.media_runtimes,
            media_views: &mut state.media_views,
            textures: &state.textures,
            chart_interactions: &mut state.chart_interactions,
            pointer_press: press.as_ref().map(|(id, point)| (id.as_str(), *point)),
            pointer: doc_pointer,
            editor_hovered_layer: state.overlay.hovered_id.as_deref(),
            clicked,
            primary_down: state.primary_pointer_down,
            double_clicked,
            map2d_editing_layer_id: state.map2d_editing_layer_id.as_deref(),
            elapsed_sec,
            unix_time_sec,
            projected_3d_boxes,
            projected_3d_gizmo,
            hud_3d,
            widget_events: &mut widget_events,
            #[cfg(feature = "map2d")]
            map2d: Some(&mut state.map2d),
        };
        draw_document_with_pass(
            ctx,
            &state.doc,
            rect,
            &state.overlay,
            &mut render_data,
            primary_pass,
        )
    };

    if !has_3d_underlay {
        state.marker_label_hits.clear();
        state.marker_billboards = None;
    } else {
        // A board control also sets clicked_this_frame. Only a click released
        // inside the embedded scene can activate its markers, even if the
        // control disappears or the mouse moves before this frame is drawn.
        let scene_clicked = clicked && (!state.is_runtime_board() || marker_click.is_some());
        paint_plotting_2d_overlays_and_triggers(
            ctx,
            state,
            rect,
            transform,
            scene_clicked,
            now_ms,
            elapsed_sec,
            unix_time_sec,
            marker_click
                .filter(|_| scene_clicked)
                .map(Pos2::from)
                .or(pointer),
            press.as_ref().map(|(id, pt)| (id.as_str(), *pt)),
            &mut widget_events,
        );
    }

    let output = ctx.end_pass();
    egui_output.0 = Some(output);

    // Optional second pass: render crisp foreboard layers & editor overlays on top of the
    // WebGPU-blurred composited underlay texture. Share `User` textures directly via
    // `EguiUserTextures` and lazily mirror retained `Managed` translucent/SVG/desktop textures
    // onto `fore_ctx` so zero foreboard images disappear while GPU backdrop blur is active.
    if let Some((fore_cam, fore_egui_ctx, fore_egui_output)) = foreboard_target {
        fore_cam.output_mode = CameraOutputMode::Write {
            blend_state: Some(BlendState::PREMULTIPLIED_ALPHA_BLENDING),
            clear_color: ClearColorConfig::None,
        };
        fore_cam.clear_color = ClearColorConfig::Custom(Color::NONE);

        let fore_ctx = fore_egui_ctx.get_mut();
        let mut fore_textures: FxHashMap<String, (egui::TextureId, [f32; 2])> =
            FxHashMap::with_capacity_and_hasher(state.textures.len(), FxBuildHasher);
        state.fore_owned_egui_textures.retain(|k, _| {
            matches!(
                state.textures.get(k),
                Some((egui::TextureId::Managed(_), _))
            ) && state.managed_egui_sources.contains_key(k)
        });
        ensure_builtin_popup_egui_textures(
            fore_ctx,
            &mut fore_textures,
            &mut state.fore_owned_egui_textures,
        );
        for (key, (tid, size)) in &state.textures {
            match tid {
                egui::TextureId::User(_) => {
                    fore_textures.insert(key.clone(), (*tid, *size));
                }
                egui::TextureId::Managed(_) => {
                    if let Some((img_arc, opts)) = state.managed_egui_sources.get(key) {
                        let handle = state
                            .fore_owned_egui_textures
                            .entry(key.clone())
                            .or_insert_with(|| {
                                fore_ctx.load_texture(key.clone(), (**img_arc).clone(), *opts)
                            });
                        fore_textures.insert(key.clone(), (handle.id(), *size));
                    }
                }
            }
        }
        fore_ctx.begin_pass(build_raw_input());
        {
            let mut fore_render_data = RenderContextData {
                charts: &state.charts,
                controls: &state.controls,
                media: &state.media,
                kits: &state.kits,
                media_runtimes: &state.media_runtimes,
                media_views: &mut state.media_views,
                textures: &fore_textures,
                chart_interactions: &mut state.chart_interactions,
                pointer_press: press.as_ref().map(|(id, point)| (id.as_str(), *point)),
                pointer: doc_pointer,
                editor_hovered_layer: state.overlay.hovered_id.as_deref(),
                clicked,
                primary_down: state.primary_pointer_down,
                double_clicked,
                map2d_editing_layer_id: state.map2d_editing_layer_id.as_deref(),
                elapsed_sec,
                unix_time_sec,
                projected_3d_boxes,
                projected_3d_gizmo,
                hud_3d,
                widget_events: &mut widget_events,
                #[cfg(feature = "map2d")]
                map2d: Some(&mut state.map2d),
            };
            draw_document_with_pass(
                fore_ctx,
                &state.doc,
                rect,
                &state.overlay,
                &mut fore_render_data,
                BoardPaintPass::FOREBOARD_WITH_GPU_BLUR,
            );
        }
        fore_egui_output.0 = Some(fore_ctx.end_pass());
    } else if !state.fore_owned_egui_textures.is_empty() {
        state.fore_owned_egui_textures.clear();
    }

    #[cfg(feature = "map2d")]
    state.map2d.end_frame();

    state.last_transform = transform;
    #[cfg(feature = "map2d")]
    {
        state.dirty_draw = state.map2d.has_active_animation()
            || state.has_active_world_relief_animation()
            || map2d_click_moved_away;
        for evicted_key in state.map2d.drain_evicted_tile_keys() {
            state.pending_images.remove(&evicted_key);
            state.textures.remove(&evicted_key);
            state.owned_egui_textures.remove(&evicted_key);
            state.managed_egui_sources.remove(&evicted_key);
            state.fore_owned_egui_textures.remove(&evicted_key);
        }
    }
    #[cfg(not(feature = "map2d"))]
    {
        state.dirty_draw = state.has_active_world_relief_animation() || map2d_click_moved_away;
    }
    state.chart_hit_synced_pos = state.pointer_pos;
    #[cfg(feature = "map2d")]
    for map_ev in state.map2d.drain_events() {
        if let Some(json_val) = map_ev.to_json() {
            state
                .outgoing_events
                .push(digitaltwin_protocol::CanvasEvent::WidgetInteraction {
                    layer_id: map_ev.layer_id().to_owned(),
                    kind: "map2d".to_owned(),
                    value: json_val,
                });
        }
    }
    if !widget_events.is_empty() {
        state.push_widget_feedback(widget_events);
    }
}

#[derive(Clone, Copy)]
enum OverlayScopeKey<'a> {
    Scene {
        board_id: &'a str,
    },
    Board {
        board_id: &'a str,
        layer_id: &'a str,
    },
}

impl OverlayScopeKey<'_> {
    fn write_into(self, out: &mut String) {
        out.clear();
        match self {
            Self::Scene { board_id } => {
                out.reserve(6 + board_id.len());
                out.push_str("scene:");
                out.push_str(board_id);
            }
            Self::Board { board_id, layer_id } => {
                out.reserve(7 + board_id.len() + layer_id.len());
                out.push_str("board:");
                out.push_str(board_id);
                out.push(':');
                out.push_str(layer_id);
            }
        }
    }
}

struct Active3dOverlayTarget<'a> {
    scope_key: OverlayScopeKey<'a>,
    layer_id: &'a str,
    vp_rect: Rect,
    camera_pose: CameraPose,
    twin_doc: &'a TwinSceneDocument,
}

fn resolve_active_3d_overlay_target<'a>(
    state: &'a TwinSurfaceState,
    rect: Rect,
    transform: digitaltwin_scene::ArtboardTransform,
) -> Option<Active3dOverlayTarget<'a>> {
    if state.doc.active_board.view == SceneView::Scene {
        let twin_doc = state.doc.active_board.twin_scene_doc.as_ref()?;
        return Some(Active3dOverlayTarget {
            scope_key: OverlayScopeKey::Scene {
                board_id: &state.doc.active_board.id,
            },
            layer_id: "",
            vp_rect: rect,
            camera_pose: state.doc.active_board.camera,
            twin_doc,
        });
    }
    let (layer, twin_board, sub_rect) = find_embedded_twin(&state.doc, rect, transform)?;
    let board_ref: &BoardLayerStack = twin_board;
    let twin_doc = board_ref.twin_scene_doc.as_ref()?;
    Some(Active3dOverlayTarget {
        scope_key: OverlayScopeKey::Board {
            board_id: &state.doc.active_board.id,
            layer_id: &layer.id,
        },
        layer_id: &layer.id,
        vp_rect: sub_rect,
        camera_pose: board_ref.camera,
        twin_doc,
    })
}

fn ensure_builtin_popup_egui_textures(
    ctx: &egui::Context,
    textures: &mut FxHashMap<String, (egui::TextureId, [f32; 2])>,
    owned_textures: &mut HashMap<String, egui::TextureHandle>,
) {
    if !textures.contains_key(BUILTIN_VEHICLE_POPUP_BG_URI) {
        let (w, h, rgba) = build_builtin_vehicle_popup_bg_rgba();
        let img = egui::ColorImage::from_rgba_unmultiplied([w as usize, h as usize], &rgba);
        let handle = ctx.load_texture(
            BUILTIN_VEHICLE_POPUP_BG_URI.to_owned(),
            img,
            TextureOptions::LINEAR,
        );
        let tex_id = handle.id();
        let size = [w as f32, h as f32];
        textures.insert(BUILTIN_VEHICLE_POPUP_BG_URI.to_owned(), (tex_id, size));
        textures
            .entry(BUILTIN_VEHICLE_POPUP_BG_ALIAS.to_owned())
            .or_insert((tex_id, size));
        textures
            .entry("/kits/whaletwin/assets/vehicle-popup-bg.png".to_owned())
            .or_insert((tex_id, size));
        owned_textures.insert(BUILTIN_VEHICLE_POPUP_BG_URI.to_owned(), handle);
    }
    if !textures.contains_key(BUILTIN_VEHICLE_POPUP_ICON_URI) {
        let (w, h, rgba) = build_builtin_vehicle_popup_icon_rgba();
        let img = egui::ColorImage::from_rgba_unmultiplied([w as usize, h as usize], &rgba);
        let handle = ctx.load_texture(
            BUILTIN_VEHICLE_POPUP_ICON_URI.to_owned(),
            img,
            TextureOptions::LINEAR,
        );
        let tex_id = handle.id();
        let size = [w as f32, h as f32];
        textures.insert(BUILTIN_VEHICLE_POPUP_ICON_URI.to_owned(), (tex_id, size));
        textures
            .entry(BUILTIN_VEHICLE_POPUP_ICON_ALIAS.to_owned())
            .or_insert((tex_id, size));
        textures
            .entry("/kits/whaletwin/assets/vehicle-popup-icon.png".to_owned())
            .or_insert((tex_id, size));
        owned_textures.insert(BUILTIN_VEHICLE_POPUP_ICON_URI.to_owned(), handle);
    }
}

fn find_bound_popup_tree(
    doc: &CanvasDocument,
    raw_panel_uid: &str,
) -> Option<(f32, f32, LayerNode, Vec<LayerNode>)> {
    let trimmed = raw_panel_uid.trim();
    if trimmed.is_empty() {
        return None;
    }
    let tail = trimmed
        .rsplit(['/', ',', ':'])
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(trimmed);

    let boards = [
        Some(&doc.active_board),
        doc.foreboard.as_ref(),
        doc.backboard.as_ref(),
    ];
    for board in boards.into_iter().flatten() {
        let Some(root) = board
            .layers
            .iter()
            .find(|l| l.id == trimmed || l.id == tail)
        else {
            continue;
        };
        let mut owned_ids = HashSet::new();
        owned_ids.insert(root.id.as_str());
        let mut changed = true;
        while changed {
            changed = false;
            for l in &board.layers {
                if owned_ids.contains(l.id.as_str()) {
                    continue;
                }
                let under_parent = l
                    .parent_id
                    .as_deref()
                    .is_some_and(|pid| owned_ids.contains(pid));
                let under_group = l
                    .group_id
                    .as_deref()
                    .is_some_and(|gid| gid == root.id.as_str());
                if under_parent || under_group {
                    owned_ids.insert(l.id.as_str());
                    changed = true;
                }
            }
        }
        let descendants: Vec<LayerNode> = board
            .layers
            .iter()
            .filter(|l| l.id != root.id && owned_ids.contains(l.id.as_str()))
            .cloned()
            .collect();
        return Some((
            board.settings.width_px.max(1.0),
            board.settings.height_px.max(1.0),
            root.clone(),
            descendants,
        ));
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn compute_floating_popup_rect(
    popup: &TwinNodePopup,
    anchor: Pos2,
    vp_rect: Rect,
    proj_params: &CameraProjectionParams,
    depth_m: f32,
    popup_offset_2d: [f32; 2],
    has_panel_size_3d: bool,
    bound_orig_size: Option<[f32; 2]>,
) -> Rect {
    let vp_w = vp_rect.width().max(1.0);
    let vp_h = vp_rect.height().max(1.0);
    match popup.mode {
        TwinPopupMode::ThreeDFollow => {
            let is_world_meters =
                has_panel_size_3d || (popup.size[0] <= 100.0 && popup.size[1] <= 100.0);
            if is_world_meters {
                let fov_y_rad = proj_params.fov_deg.clamp(10.0, 140.0).to_radians();
                let focal_px = (vp_h * 0.5) / (fov_y_rad * 0.5).tan().max(1e-4);
                let safe_depth = depth_m.max(0.5);
                let pop_w =
                    (popup.size[0].max(0.2) * focal_px / safe_depth).clamp(72.0, vp_w * 0.92);
                let pop_h =
                    (popup.size[1].max(0.2) * focal_px / safe_depth).clamp(44.0, vp_h * 0.92);
                Rect::from_center_size(anchor, vec2(pop_w, pop_h))
            } else {
                let persp_scale = (28.0 / depth_m.max(4.0)).clamp(0.45, 1.45);
                let pop_w = popup.size[0].clamp(80.0, 640.0) * persp_scale;
                let pop_h = popup.size[1].clamp(40.0, 480.0) * persp_scale;
                let center = pos2(
                    anchor.x + popup_offset_2d[0],
                    anchor.y + popup_offset_2d[1] - pop_h * 0.5 - 14.0,
                );
                Rect::from_center_size(center, vec2(pop_w, pop_h))
            }
        }
        TwinPopupMode::TwoDFollow => {
            let (base_w, base_h) = match bound_orig_size {
                Some([bw, bh]) if popup.size[0] <= 40.0 && popup.size[1] <= 40.0 => (bw, bh),
                _ => (popup.size[0], popup.size[1]),
            };
            let pop_w = base_w.clamp(80.0, 640.0);
            let pop_h = base_h.clamp(40.0, 480.0);
            let center = pos2(
                anchor.x + popup_offset_2d[0],
                anchor.y + popup_offset_2d[1] - pop_h * 0.5 - 14.0,
            );
            Rect::from_center_size(center, vec2(pop_w, pop_h))
        }
        TwinPopupMode::TwoDFixed => {
            let (base_w, base_h) = match bound_orig_size {
                Some([bw, bh]) if popup.size[0] <= 40.0 && popup.size[1] <= 40.0 => (bw, bh),
                _ => (popup.size[0], popup.size[1]),
            };
            let pop_w = base_w.clamp(80.0, 640.0);
            let pop_h = base_h.clamp(40.0, 480.0);
            let min_x = (vp_rect.left() + 18.0 + popup_offset_2d[0]).clamp(
                vp_rect.left(),
                (vp_rect.right() - pop_w).max(vp_rect.left()),
            );
            let min_y = (vp_rect.top() + 18.0 + popup_offset_2d[1])
                .clamp(vp_rect.top(), (vp_rect.bottom() - pop_h).max(vp_rect.top()));
            Rect::from_min_size(pos2(min_x, min_y), vec2(pop_w, pop_h))
        }
    }
}

struct BoundPopupPaintJob {
    scope_key: String,
    node_id: String,
    item_key: Option<String>,
    anchor: Pos2,
    popup_rect: Rect,
    depth_m: f32,
    line_enabled: bool,
    line_color: Color32,
    line_pos: String,
    board_w: f32,
    board_h: f32,
    root_layer: LayerNode,
    descendants: Vec<LayerNode>,
    mode: TwinPopupMode,
}

struct FallbackPopupPaintJob {
    node_id: String,
    item_key: Option<String>,
    anchor: Pos2,
    popup_rect: Rect,
    depth_m: f32,
    line_enabled: bool,
    line_color: Color32,
    line_pos: String,
    mode: TwinPopupMode,
    size: [f32; 2],
    panel_uid: Option<String>,
    resolved_label: String,
    title: String,
    metric_line: Option<String>,
    summary_line: Option<String>,
}

struct LabelDrawItem {
    node_id: String,
    item_key: Option<String>,
    anchor_px: [f32; 2],
    text: String,
    text_color: Color32,
    font_size: f32,
    vertical: bool,
    bold: bool,
    offset_2d: [f32; 2],
    hide_unselected_on_select: bool,
    popup: Option<TwinNodePopup>,
    has_panel_size_3d: bool,
    line_enabled: bool,
    line_color: Color32,
    line_pos: String,
    popup_offset_2d: [f32; 2],
    cam_dist: f32,
    depth_m: f32,
    cluster_enabled: bool,
    avoid_text_overlap: bool,
}

/// Reserve space above an embedded scene for visible board controls, tables and media.
/// A pass-through frame with no panel fill must leave the scene available.
fn marker_board_obstacles(
    doc: &CanvasDocument,
    transform: digitaltwin_scene::ArtboardTransform,
    target: &Active3dOverlayTarget<'_>,
) -> Vec<Rect> {
    let mut rects = Vec::new();
    if target.layer_id.is_empty() {
        return rects;
    }
    for board in [
        doc.foreboard.as_ref(),
        Some(&doc.active_board),
        doc.backboard.as_ref(),
    ]
    .into_iter()
    .flatten()
    {
        for layer in board.layers.iter().rev() {
            if layer.id == target.layer_id {
                return rects;
            }
            if (layer.widget_config.mouse_through
                && !layer
                    .style
                    .panel_background
                    .is_some_and(|color| color[3] > 0))
                || layer.style.opacity <= 0.005
                || digitaltwin_scene::is_layer_effectively_hidden(layer, &board.layers)
            {
                continue;
            }
            let rect = transform.board_rect_to_viewport(layer_rect_on_board(
                layer,
                board.settings.width_px,
                board.settings.height_px,
            ));
            let (sin, cos) = layer.style.rotation_deg.to_radians().sin_cos();
            let size = vec2(
                rect.w * cos.abs() + rect.h * sin.abs(),
                rect.h * cos.abs() + rect.w * sin.abs(),
            );
            let area = Rect::from_center_size(pos2(rect.center_x(), rect.center_y()), size);
            if area.intersects(target.vp_rect) {
                rects.push(area);
            }
        }
    }
    rects
}

/// Embedded readouts use the board's design pixels. Keep text isotropic in stretch
/// mode and limit the scale for very small thumbnails and deep editor zooms.
fn marker_label_scale(transform: digitaltwin_scene::ArtboardTransform, embedded: bool) -> f32 {
    if !embedded {
        return 1.0;
    }
    transform.scale_x.min(transform.scale_y).clamp(0.5, 2.0)
}

/// A readout can move to avoid a panel or another label, but its measurement
/// point must still be visible. Off-screen points must not pile up on an edge.
fn marker_anchor_visible(anchor: Pos2, viewport: Rect, panels: &[Rect]) -> bool {
    viewport.contains(anchor) && !panels.iter().any(|r| r.contains(anchor))
}

/// Find a free label position without moving the measured point or its hit target.
/// Limit the search so a crowded view does not pull a label far from its anchor.
fn place_marker_label(preferred: Rect, viewport: Rect, occupied: &[Rect]) -> Option<Rect> {
    let bounds = viewport.shrink(3.0);
    if preferred.width() > bounds.width() || preferred.height() > bounds.height() {
        return None;
    }
    let step = preferred.height() + 5.0;
    let side = preferred.width() * 0.55;
    let centers = Rect::from_min_max(
        bounds.min + preferred.size() * 0.5,
        bounds.max - preferred.size() * 0.5,
    );
    let origin = centers.clamp(preferred.center());
    for offset in [
        vec2(0.0, 0.0),
        vec2(0.0, -step),
        vec2(0.0, step),
        vec2(side, -step),
        vec2(-side, -step),
        vec2(side, step),
        vec2(-side, step),
        vec2(0.0, -2.0 * step),
        vec2(0.0, 2.0 * step),
        vec2(0.0, -3.0 * step),
        vec2(0.0, 3.0 * step),
    ] {
        let center = centers.clamp(origin + offset);
        let rect = Rect::from_center_size(center, preferred.size());
        let padded = rect.expand(2.0);
        if !occupied.iter().any(|other| padded.intersects(*other)) {
            return Some(rect);
        }
    }
    None
}

fn node_extra_vec2(node: &TwinSceneNode, keys: &[&str], def: [f32; 2]) -> [f32; 2] {
    for k in keys {
        if let Some(val) = node.extra_props.get(*k) {
            match val {
                TwinPropValue::Vec3(v) if v[0].is_finite() && v[1].is_finite() => {
                    return [v[0], v[1]];
                }
                TwinPropValue::FloatList(v)
                    if v.len() >= 2 && v[0].is_finite() && v[1].is_finite() =>
                {
                    return [v[0] as f32, v[1] as f32];
                }
                _ => {}
            }
        }
    }
    def
}

fn color32_from_hex(hex: &str, fallback: Color32) -> Color32 {
    parse_hex_color(hex).map_or(fallback, |c| {
        let s = c.to_srgba();
        Color32::from_rgba_unmultiplied(
            (s.red.clamp(0.0, 1.0) * 255.0).round() as u8,
            (s.green.clamp(0.0, 1.0) * 255.0).round() as u8,
            (s.blue.clamp(0.0, 1.0) * 255.0).round() as u8,
            (s.alpha.clamp(0.0, 1.0) * 255.0).round() as u8,
        )
    })
}

fn node_extra_vec3(node: &TwinSceneNode, keys: &[&str]) -> Option<[f32; 3]> {
    for k in keys {
        match node.extra_props.get(*k) {
            Some(TwinPropValue::Vec3(v))
                if v[0].is_finite() && v[1].is_finite() && v[2].is_finite() =>
            {
                return Some(*v);
            }
            Some(TwinPropValue::FloatList(v))
                if v.len() >= 3 && v[0].is_finite() && v[1].is_finite() && v[2].is_finite() =>
            {
                return Some([v[0] as f32, v[1] as f32, v[2] as f32]);
            }
            _ => {}
        }
    }
    None
}

struct WireDrawCtx<'a> {
    painter: &'a egui::Painter,
    pose: CameraPose,
    proj: &'a CameraProjectionParams,
    vp_rect: Rect,
}

fn paint_wire_segment(ctx: &WireDrawCtx<'_>, a: Vec3, b: Vec3, stroke: Stroke) {
    let cam_pos = Vec3::from_array(ctx.pose.position);
    let cam_forward = (Vec3::from_array(ctx.pose.target) - cam_pos).normalize_or(Vec3::NEG_Z);
    let Some((ca, cb)) = clip_segment_to_camera_near(a, b, cam_pos, cam_forward, 0.15) else {
        return;
    };
    let vp_wh = [ctx.vp_rect.width().max(1.0), ctx.vp_rect.height().max(1.0)];
    if let (Some([ax, ay]), Some([bx, by])) = (
        project_world_to_viewport(ca.into(), ctx.pose, ctx.proj, vp_wh),
        project_world_to_viewport(cb.into(), ctx.pose, ctx.proj, vp_wh),
    ) {
        ctx.painter.line_segment(
            [
                pos2(ctx.vp_rect.left() + ax, ctx.vp_rect.top() + ay),
                pos2(ctx.vp_rect.left() + bx, ctx.vp_rect.top() + by),
            ],
            stroke,
        );
    }
}

fn paint_wire_box(ctx: &WireDrawCtx<'_>, center: Vec3, half: Vec3, rot: Quat, stroke: Stroke) {
    let signs = [
        [-1.0, -1.0, -1.0],
        [1.0, -1.0, -1.0],
        [1.0, -1.0, 1.0],
        [-1.0, -1.0, 1.0],
        [-1.0, 1.0, -1.0],
        [1.0, 1.0, -1.0],
        [1.0, 1.0, 1.0],
        [-1.0, 1.0, 1.0],
    ];
    let world_pts: [Vec3; 8] = std::array::from_fn(|idx| {
        let s = signs[idx];
        let local = Vec3::new(s[0] * half.x, s[1] * half.y, s[2] * half.z);
        center + rot * local
    });
    let edges = [
        (0, 1),
        (1, 2),
        (2, 3),
        (3, 0),
        (4, 5),
        (5, 6),
        (6, 7),
        (7, 4),
        (0, 4),
        (1, 5),
        (2, 6),
        (3, 7),
    ];
    for (a, b) in edges {
        paint_wire_segment(ctx, world_pts[a], world_pts[b], stroke);
    }
}

fn paint_wire_rect_xz(
    ctx: &WireDrawCtx<'_>,
    center: Vec3,
    half_w: f32,
    half_d: f32,
    stroke: Stroke,
) {
    let corners = [
        center + Vec3::new(-half_w, 0.0, -half_d),
        center + Vec3::new(half_w, 0.0, -half_d),
        center + Vec3::new(half_w, 0.0, half_d),
        center + Vec3::new(-half_w, 0.0, half_d),
    ];
    for i in 0..4 {
        paint_wire_segment(ctx, corners[i], corners[(i + 1) % 4], stroke);
    }
}

fn paint_wire_ring(
    ctx: &WireDrawCtx<'_>,
    center: Vec3,
    plane: [Vec3; 2],
    radius: f32,
    segments: usize,
    stroke: Stroke,
) {
    let mut prev: Option<Vec3> = None;
    let mut first: Option<Vec3> = None;
    for i in 0..segments {
        let theta = (i as f32 / segments as f32) * std::f32::consts::TAU;
        let world = center + plane[0] * (theta.cos() * radius) + plane[1] * (theta.sin() * radius);
        if i == 0 {
            first = Some(world);
        }
        if let Some(p0) = prev {
            paint_wire_segment(ctx, p0, world, stroke);
        }
        prev = Some(world);
    }
    if let (Some(p_last), Some(p_first)) = (prev, first) {
        paint_wire_segment(ctx, p_last, p_first, stroke);
    }
}

fn paint_3d_editor_scene_fx_helpers(
    painter: &egui::Painter,
    state: &TwinSurfaceState,
    target: &Active3dOverlayTarget<'_>,
    proj: &CameraProjectionParams,
) {
    if state.doc.mode != RenderMode::Editor || state.doc.active_board.view != SceneView::Scene {
        return;
    }
    let vp_rect = target.vp_rect;
    let wire_ctx = WireDrawCtx {
        painter,
        pose: target.camera_pose,
        proj,
        vp_rect,
    };
    let vp_wh = [vp_rect.width().max(1.0), vp_rect.height().max(1.0)];
    let project = |w: Vec3| -> Option<Pos2> {
        project_world_to_viewport(w.into(), target.camera_pose, proj, vp_wh)
            .map(|[x, y]| pos2(vp_rect.left() + x, vp_rect.top() + y))
    };
    let selected_ids = &state.doc.selected_ids;
    let main_cam_id = resolve_active_camera(
        Some(target.twin_doc),
        state
            .active_camera_id
            .as_deref()
            .or(state.camera_solver.active_camera_id.as_deref()),
    )
    .map(|c| c.id.as_str())
    .unwrap_or_else(|| {
        target
            .twin_doc
            .scene_settings
            .main_camera_id
            .as_deref()
            .unwrap_or("")
    });

    for cam in &target.twin_doc.cameras {
        if cam.kind == TwinCameraKind::Walk && cam.walk_path.len() >= 2 {
            let cam_selected = selected_ids.iter().any(|id| id == &cam.id);
            let walk_stroke = Stroke::new(
                if cam_selected { 2.2 } else { 1.5 },
                if cam_selected {
                    Color32::from_rgb(0x00, 0x89, 0xff)
                } else {
                    Color32::from_rgba_unmultiplied(34, 211, 238, 220)
                },
            );
            for pair in cam.walk_path.windows(2) {
                if let (Some(p0), Some(p1)) = (
                    project(Vec3::from_array(pair[0])),
                    project(Vec3::from_array(pair[1])),
                ) {
                    painter.line_segment([p0, p1], walk_stroke);
                }
            }
            for wp in &cam.walk_path {
                if let Some(p) = project(Vec3::from_array(*wp)) {
                    painter.circle_filled(
                        p,
                        if cam_selected { 4.2 } else { 3.5 },
                        if cam_selected {
                            Color32::from_rgb(0x00, 0x89, 0xff)
                        } else {
                            Color32::from_rgb(34, 211, 238)
                        },
                    );
                    painter.circle_stroke(
                        p,
                        if cam_selected { 4.2 } else { 3.5 },
                        Stroke::new(1.1, Color32::WHITE),
                    );
                }
            }
        }

        let cam_selected = selected_ids.iter().any(|id| id == &cam.id);
        if cam.kind == TwinCameraKind::ThirdPerson && (cam.spatial_detection || cam_selected) {
            let meta_node = target
                .twin_doc
                .nodes
                .iter()
                .find(|n| n.id.strip_prefix("__cam_meta_") == Some(cam.id.as_str()));
            let col_half = cam
                .collision
                .as_ref()
                .map_or(Vec3::new(0.45, 0.9, 0.45), |c| {
                    Vec3::from_array(c.size) * 0.5
                });
            let col_offset = meta_node
                .and_then(|n| node_extra_vec3(n, &["colliderOffset", "collider-offset"]))
                .map_or(Vec3::new(0.0, col_half.y, 0.0), Vec3::from_array);
            let meta_model_pos = meta_node
                .and_then(|n| node_extra_vec3(n, &["modelPosition", "model-position"]))
                .map(Vec3::from_array);
            let fallback_pos = Vec3::new(
                0.0,
                default_third_person_initial_y(parse_third_person_avatar(
                    cam.preset_avatar.as_deref(),
                )),
                0.0,
            );
            let base_pos = state
                .active_avatar_rig()
                .filter(|_| cam.id == main_cam_id)
                .map_or_else(
                    || meta_model_pos.unwrap_or(fallback_pos),
                    |av| Vec3::from_array(av.position),
                );
            if cam.spatial_detection {
                paint_wire_box(
                    &wire_ctx,
                    base_pos + col_offset,
                    col_half,
                    Quat::IDENTITY,
                    Stroke::new(1.2, Color32::from_rgba_unmultiplied(52, 211, 153, 220)),
                );
            }
        }

        if cam.id == main_cam_id
            || matches!(
                cam.kind,
                TwinCameraKind::ThirdPerson | TwinCameraKind::Cesium
            )
        {
            continue;
        }
        let cam_hidden = target
            .twin_doc
            .nodes
            .iter()
            .find(|n| n.id.strip_prefix("__cam_meta_") == Some(cam.id.as_str()))
            .is_some_and(|m| {
                matches!(
                    m.extra_props.get("cameraHidden"),
                    Some(TwinPropValue::Bool(true))
                )
            });
        if cam_hidden {
            continue;
        }

        let resolved_pose = resolve_editor_camera_world_pose_with_live(
            cam,
            &state.doc.active_board,
            Some(state.camera_solver.live_target_poses()),
        );
        let c_pos = Vec3::from_array(resolved_pose.position);
        let c_tgt = Vec3::from_array(resolved_pose.target);
        let fwd = (c_tgt - c_pos).normalize_or(Vec3::NEG_Z);
        let up_seed = if fwd.dot(Vec3::Y).abs() > 0.995 {
            Vec3::Z
        } else {
            Vec3::Y
        };
        let right = fwd.cross(up_seed).normalize_or(Vec3::X);
        let up = right.cross(fwd).normalize_or(Vec3::Y);

        if cam_selected {
            // ShanHaiBi v4.7.14 crisp white 3D viewing frustum pyramid (near quad + far quad + 4 corner rays)
            let focus_dist = c_pos.distance(c_tgt).max(1.0);
            let cam_proj = resolve_projection_params(Some(cam), None, focus_dist, vp_wh);
            let aspect = (vp_wh[0] / vp_wh[1]).clamp(0.5, 3.0);
            let d_near = cam_proj.near.clamp(0.6, 3.0);
            let d_far = if cam.kind == TwinCameraKind::Follow {
                (focus_dist * 1.38 + (cam_proj.far * 0.025).clamp(0.0, 28.0))
                    .clamp(d_near + 2.0, cam_proj.far.max(d_near + 2.0))
            } else {
                (cam_proj.far * 0.045)
                    .clamp(14.0, 120.0)
                    .min(cam_proj.far.max(d_near + 2.0))
            };
            let (near_hw, near_hh, far_hw, far_hh) = if cam_proj.is_ortho {
                let hw = (cam_proj.ortho_width * 0.5).max(0.5);
                let hh = hw / aspect;
                (hw, hh, hw, hh)
            } else {
                let tan_half = (cam_proj.fov_deg.clamp(2.0, 170.0).to_radians() * 0.5).tan();
                let nh = d_near * tan_half;
                let fh = d_far * tan_half;
                (nh * aspect, nh, fh * aspect, fh)
            };

            let near_c = c_pos + fwd * d_near;
            let far_c = c_pos + fwd * d_far;
            let near_corners = [
                near_c + right * near_hw + up * near_hh,
                near_c - right * near_hw + up * near_hh,
                near_c - right * near_hw - up * near_hh,
                near_c + right * near_hw - up * near_hh,
            ];
            let far_corners = [
                far_c + right * far_hw + up * far_hh,
                far_c - right * far_hw + up * far_hh,
                far_c - right * far_hw - up * far_hh,
                far_c + right * far_hw - up * far_hh,
            ];
            let frustum_stroke =
                Stroke::new(1.25, Color32::from_rgba_unmultiplied(255, 255, 255, 220));
            let near_stroke =
                Stroke::new(1.05, Color32::from_rgba_unmultiplied(255, 255, 255, 175));
            for i in 0..4 {
                paint_wire_segment(&wire_ctx, c_pos, far_corners[i], frustum_stroke);
                paint_wire_segment(
                    &wire_ctx,
                    near_corners[i],
                    near_corners[(i + 1) % 4],
                    near_stroke,
                );
                paint_wire_segment(
                    &wire_ctx,
                    far_corners[i],
                    far_corners[(i + 1) % 4],
                    frustum_stroke,
                );
            }
            if cam.kind == TwinCameraKind::Follow {
                paint_wire_segment(
                    &wire_ctx,
                    c_pos,
                    c_tgt,
                    Stroke::new(1.0, Color32::from_rgba_unmultiplied(255, 255, 255, 110)),
                );
            }
        }
    }

    for node in &target.twin_doc.nodes {
        if !node.visible {
            continue;
        }
        let world_anchor = resolve_node_world_anchor(node, target.twin_doc);
        let src_layer = node_extra_str(node, &["sourceLayerId"]);
        let is_selected = selected_ids
            .iter()
            .any(|id| id == &node.id || src_layer == Some(id.as_str()));

        match node.kind {
            TwinNodeKind::SpotLight => {
                let (layer_enabled, _, show_affected_area) =
                    crate::fx::resolve_volumetric_layer_settings(target.twin_doc, node);
                if !layer_enabled {
                    continue;
                }
                let sync_rot = node_extra_bool(node, &["sync-rotation", "syncRotation"], true);
                let node_rot = Quat::from_euler(
                    EulerRot::YXZ,
                    node.rotation_deg[1].to_radians(),
                    node.rotation_deg[0].to_radians(),
                    node.rotation_deg[2].to_radians(),
                );
                let (dir, cone_rad, range_m) = match &node.payload {
                    Some(TwinNodePayload::SpotLight {
                        direction,
                        cone_radius,
                        range_m,
                        ..
                    }) => {
                        let resolved_dir = if sync_rot {
                            (node_rot * Vec3::NEG_Y).normalize_or(Vec3::NEG_Y)
                        } else {
                            Vec3::from_array(*direction).normalize_or(Vec3::NEG_Y)
                        };
                        let disp_range = if show_affected_area {
                            (*range_m).clamp(1.0, 200.0)
                        } else {
                            (*range_m * 0.25).clamp(1.5, 10.0)
                        };
                        let disp_cone = if show_affected_area {
                            (*cone_radius).clamp(0.4, 50.0)
                        } else {
                            let ratio = disp_range / range_m.abs().max(0.01);
                            (*cone_radius * ratio).clamp(0.4, 8.0)
                        };
                        (resolved_dir, disp_cone, disp_range)
                    }
                    _ => ((node_rot * Vec3::NEG_Y).normalize_or(Vec3::NEG_Y), 2.0, 4.0),
                };
                let ortho_u = dir
                    .cross(if dir.y.abs() > 0.9 { Vec3::X } else { Vec3::Y })
                    .normalize_or(Vec3::X);
                let ortho_v = dir.cross(ortho_u).normalize_or(Vec3::Z);
                let base_center = world_anchor + dir * range_m;
                let emphasize = is_selected || show_affected_area;
                let col = if emphasize {
                    Color32::from_rgb(0xfb, 0xbf, 0x24)
                } else {
                    Color32::from_rgba_unmultiplied(253, 224, 71, 48)
                };
                let stroke = Stroke::new(if emphasize { 1.6 } else { 0.8 }, col);
                paint_wire_ring(
                    &wire_ctx,
                    base_center,
                    [ortho_u, ortho_v],
                    cone_rad,
                    28,
                    stroke,
                );
                if emphasize {
                    let mid_center = world_anchor + dir * (range_m * 0.5);
                    let mid_stroke =
                        Stroke::new(1.0, Color32::from_rgba_unmultiplied(251, 191, 36, 130));
                    paint_wire_ring(
                        &wire_ctx,
                        mid_center,
                        [ortho_u, ortho_v],
                        cone_rad * 0.5,
                        24,
                        mid_stroke,
                    );
                }
                for dir_vec in [ortho_u, -ortho_u, ortho_v, -ortho_v] {
                    paint_wire_segment(
                        &wire_ctx,
                        world_anchor,
                        base_center + dir_vec * cone_rad,
                        stroke,
                    );
                }
            }
            TwinNodeKind::PointLight => {
                let (layer_enabled, _, show_affected_area) =
                    crate::fx::resolve_volumetric_layer_settings(target.twin_doc, node);
                if !layer_enabled {
                    continue;
                }
                let r = match &node.payload {
                    Some(TwinNodePayload::PointLight { range_m, .. }) => {
                        if show_affected_area {
                            (*range_m).clamp(0.75, 200.0)
                        } else {
                            (*range_m * 0.15).clamp(0.75, 6.0)
                        }
                    }
                    _ => 1.5,
                };
                let emphasize = is_selected || show_affected_area;
                let col = if emphasize {
                    Color32::from_rgb(0xfb, 0xbf, 0x24)
                } else {
                    Color32::from_rgba_unmultiplied(251, 191, 36, 48)
                };
                let stroke = Stroke::new(if emphasize { 1.6 } else { 0.8 }, col);
                paint_wire_ring(&wire_ctx, world_anchor, [Vec3::X, Vec3::Z], r, 28, stroke);
                paint_wire_ring(&wire_ctx, world_anchor, [Vec3::X, Vec3::Y], r, 28, stroke);
                paint_wire_ring(&wire_ctx, world_anchor, [Vec3::Y, Vec3::Z], r, 28, stroke);
            }
            TwinNodeKind::ShallowWater if is_selected => {
                let (sim_w, sim_l) = match &node.payload {
                    Some(TwinNodePayload::ShallowWater {
                        sim_width,
                        sim_length,
                        ..
                    }) => (
                        sim_width.abs().clamp(2.0, 2000.0),
                        sim_length.abs().clamp(2.0, 2000.0),
                    ),
                    _ => (64.0, 64.0),
                };
                let half = Vec3::new(
                    sim_w * node.scale[0].abs().max(0.01) * 0.5,
                    (sim_w.min(sim_l) * 0.12).clamp(2.0, 12.0),
                    sim_l * node.scale[2].abs().max(0.01) * 0.5,
                );
                let box_center = world_anchor + Vec3::Y * half.y;
                let stroke = Stroke::new(1.6, Color32::from_rgb(0xe6, 0xb8, 0x6a));
                paint_wire_box(&wire_ctx, box_center, half, Quat::IDENTITY, stroke);
            }
            TwinNodeKind::MaterialBrush if is_selected => {
                let half = Vec3::new(
                    (node.scale[0].abs().max(1.0) * 16.0).clamp(4.0, 500.0),
                    2.5,
                    (node.scale[2].abs().max(1.0) * 16.0).clamp(4.0, 500.0),
                );
                let box_center = world_anchor + Vec3::Y * half.y;
                let stroke = Stroke::new(1.5, Color32::from_rgb(0xe6, 0xb8, 0x6a));
                paint_wire_box(&wire_ctx, box_center, half, Quat::IDENTITY, stroke);
            }
            TwinNodeKind::PathAnimation if is_selected => {
                if let Some(TwinNodePayload::PathAnimation { waypoints, ext, .. }) = &node.payload
                    && !waypoints.is_empty()
                {
                    let offset =
                        Vec3::from_array(node_extra_vec3(node, &["offset"]).unwrap_or(ext.offset));
                    let curve_smooth =
                        node_extra_f32(node, &["curveSmooth", "curve-smooth"], ext.curve_smooth);
                    let closed = node_extra_bool(
                        node,
                        &[
                            "closed",
                            "closedLoop",
                            "closed-loop",
                            "path-close-data",
                            "close",
                        ],
                        ext.closed,
                    );
                    let raw_pts: Vec<Vec3> = waypoints
                        .iter()
                        .map(|wp| Vec3::from_array(*wp) + offset)
                        .collect();
                    // Live ShanHaiBi v4.7.14 renders orange straight control polygon beneath
                    // the light-blue smooth Catmull-Rom curve.
                    if raw_pts.len() >= 2 && curve_smooth > 0.01 {
                        let poly_stroke =
                            Stroke::new(1.3, Color32::from_rgba_unmultiplied(245, 158, 11, 200));
                        for pair in raw_pts.windows(2) {
                            paint_wire_segment(&wire_ctx, pair[0], pair[1], poly_stroke);
                        }
                        if closed && raw_pts.len() >= 3 {
                            paint_wire_segment(
                                &wire_ctx,
                                raw_pts[raw_pts.len() - 1],
                                raw_pts[0],
                                poly_stroke,
                            );
                        }
                    }
                    let curve_pts =
                        crate::fx::path_anim::smooth_path_waypoints(&raw_pts, curve_smooth, closed);
                    let stroke =
                        Stroke::new(2.0, Color32::from_rgba_unmultiplied(56, 189, 248, 235));
                    for pair in curve_pts.windows(2) {
                        paint_wire_segment(&wire_ctx, pair[0], pair[1], stroke);
                    }
                    for (idx, wp) in raw_pts.iter().enumerate() {
                        if let Some(p) = project(*wp) {
                            let fill = if idx == 0 {
                                Color32::from_rgb(0x4a, 0xde, 0x80)
                            } else {
                                Color32::from_rgb(0x00, 0x89, 0xff)
                            };
                            painter.circle_filled(p, 4.2, fill);
                            painter.circle_stroke(p, 4.8, Stroke::new(1.3, Color32::WHITE));
                        }
                    }
                }
            }
            TwinNodeKind::ParticleSystem if is_selected => {
                let is_child_particle = matches!(
                    &node.payload,
                    Some(TwinNodePayload::ParticleSystem { ext, .. })
                        if ext.particle_role == 1 || ext.particle_role == 2
                ) || matches!(
                    node_extra_str(node, &["particleRole"]),
                    Some("particle" | "particle-data")
                );
                let has_child_particles = !is_child_particle
                    && target.twin_doc.nodes.iter().any(|cand| {
                        cand.parent_id.as_deref() == Some(node.id.as_str())
                            && cand.kind == TwinNodeKind::ParticleSystem
                    });
                if !has_child_particles {
                    let template_node = if is_child_particle {
                        node.parent_id
                            .as_deref()
                            .and_then(|pid| target.twin_doc.nodes.iter().find(|n| n.id == pid))
                            .unwrap_or(node)
                    } else {
                        node
                    };
                    let node_rot = Quat::from_euler(
                        EulerRot::YXZ,
                        node.rotation_deg[1].to_radians(),
                        node.rotation_deg[0].to_radians(),
                        node.rotation_deg[2].to_radians(),
                    );
                    let local_off = Vec3::from_array(
                        node_extra_vec3(
                            template_node,
                            &[
                                "body:1:emitterPosition",
                                "emitterPosition",
                                "emitter-position",
                            ],
                        )
                        .unwrap_or([0.0, 0.0, 0.0]),
                    );
                    let emitter_center = world_anchor + node_rot * local_off;
                    let stroke =
                        Stroke::new(1.5, Color32::from_rgba_unmultiplied(249, 115, 22, 220));
                    let shape = match node_extra_str(
                        template_node,
                        &["body:1:emitterShape", "emitterShape", "emitter-type"],
                    ) {
                        Some(s) if s.eq_ignore_ascii_case("point") => {
                            digitaltwin_scene::TwinEmitterShape::Point
                        }
                        Some(s) if s.eq_ignore_ascii_case("box") => {
                            digitaltwin_scene::TwinEmitterShape::Box
                        }
                        Some(s) if s.eq_ignore_ascii_case("cylinder") => {
                            digitaltwin_scene::TwinEmitterShape::Cylinder
                        }
                        Some(s) if s.eq_ignore_ascii_case("hemisphere") => {
                            digitaltwin_scene::TwinEmitterShape::Hemisphere
                        }
                        Some(s) if s.eq_ignore_ascii_case("sphere") => {
                            digitaltwin_scene::TwinEmitterShape::Sphere
                        }
                        Some(_) => digitaltwin_scene::TwinEmitterShape::Cone,
                        None => match &template_node.payload {
                            Some(TwinNodePayload::ParticleSystem { emitter_shape, .. }) => {
                                *emitter_shape
                            }
                            _ => digitaltwin_scene::TwinEmitterShape::Cone,
                        },
                    };
                    let u_x = node_rot * Vec3::X;
                    let u_y = node_rot * Vec3::Y;
                    let u_z = node_rot * Vec3::Z;
                    match shape {
                        digitaltwin_scene::TwinEmitterShape::Cone => {
                            let r = node_extra_f32(
                                template_node,
                                &["body:1:coneRadius", "coneRadius", "cone-radius"],
                                0.6,
                            )
                            .clamp(0.15, 25.0);
                            let angle_deg = node_extra_f32(
                                template_node,
                                &["body:1:coneAngle", "coneAngle", "cone-angle"],
                                45.0,
                            )
                            .clamp(5.0, 170.0);
                            let height = (r * 1.8).clamp(0.8, 12.0);
                            let top_r =
                                (r + height * (angle_deg * 0.5).to_radians().tan()).clamp(r, 30.0);
                            let top_c = emitter_center + u_y * height;
                            paint_wire_ring(&wire_ctx, emitter_center, [u_x, u_z], r, 24, stroke);
                            paint_wire_ring(&wire_ctx, top_c, [u_x, u_z], top_r, 24, stroke);
                            for axis in [u_x, -u_x, u_z, -u_z] {
                                paint_wire_segment(
                                    &wire_ctx,
                                    emitter_center + axis * r,
                                    top_c + axis * top_r,
                                    stroke,
                                );
                            }
                        }
                        digitaltwin_scene::TwinEmitterShape::Cylinder => {
                            let r = node_extra_f32(
                                template_node,
                                &["body:1:cylinderRadius", "cylinderRadius", "cylinder-radius"],
                                0.8,
                            )
                            .clamp(0.15, 25.0);
                            let half_h = (node_extra_f32(
                                template_node,
                                &["body:1:cylinderHeight", "cylinderHeight", "cylinder-height"],
                                1.2,
                            ) * 0.5)
                                .clamp(0.2, 20.0);
                            let bot_c = emitter_center - u_y * half_h;
                            let top_c = emitter_center + u_y * half_h;
                            paint_wire_ring(&wire_ctx, bot_c, [u_x, u_z], r, 24, stroke);
                            paint_wire_ring(&wire_ctx, top_c, [u_x, u_z], r, 24, stroke);
                            for axis in [u_x, -u_x, u_z, -u_z] {
                                paint_wire_segment(
                                    &wire_ctx,
                                    bot_c + axis * r,
                                    top_c + axis * r,
                                    stroke,
                                );
                            }
                        }
                        digitaltwin_scene::TwinEmitterShape::Sphere => {
                            let r = node_extra_f32(
                                template_node,
                                &["body:1:sphereRadius", "sphereRadius", "sphere-radius"],
                                0.9,
                            )
                            .clamp(0.15, 25.0);
                            paint_wire_ring(&wire_ctx, emitter_center, [u_x, u_z], r, 24, stroke);
                            paint_wire_ring(&wire_ctx, emitter_center, [u_x, u_y], r, 24, stroke);
                            paint_wire_ring(&wire_ctx, emitter_center, [u_y, u_z], r, 24, stroke);
                        }
                        digitaltwin_scene::TwinEmitterShape::Hemisphere => {
                            let r = node_extra_f32(
                                template_node,
                                &[
                                    "body:1:hemisphericRadius",
                                    "hemisphericRadius",
                                    "hemispheric-radius",
                                ],
                                0.9,
                            )
                            .clamp(0.15, 25.0);
                            paint_wire_ring(&wire_ctx, emitter_center, [u_x, u_z], r, 24, stroke);
                            for horiz in [u_x, u_z] {
                                let steps = 12;
                                for i in 0..steps {
                                    let a0 = std::f32::consts::PI * (i as f32 / steps as f32);
                                    let a1 = std::f32::consts::PI * ((i + 1) as f32 / steps as f32);
                                    let p0 =
                                        emitter_center + (horiz * a0.cos() + u_y * a0.sin()) * r;
                                    let p1 =
                                        emitter_center + (horiz * a1.cos() + u_y * a1.sin()) * r;
                                    paint_wire_segment(&wire_ctx, p0, p1, stroke);
                                }
                            }
                        }
                        digitaltwin_scene::TwinEmitterShape::Box => {
                            let lo = Vec3::from_array(
                                node_extra_vec3(
                                    template_node,
                                    &["body:1:minEmitBox", "minEmitBox", "box-min-pos"],
                                )
                                .unwrap_or([-0.5, 0.0, -0.5]),
                            );
                            let hi = Vec3::from_array(
                                node_extra_vec3(
                                    template_node,
                                    &["body:1:maxEmitBox", "maxEmitBox", "box-max-pos"],
                                )
                                .unwrap_or([0.5, 0.5, 0.5]),
                            );
                            let box_c = emitter_center + node_rot * ((lo + hi) * 0.5);
                            let half = ((hi - lo) * 0.5).abs().max(Vec3::splat(0.2));
                            paint_wire_box(&wire_ctx, box_c, half, node_rot, stroke);
                        }
                        digitaltwin_scene::TwinEmitterShape::Point => {
                            let arm = 0.55;
                            paint_wire_segment(
                                &wire_ctx,
                                emitter_center - u_x * arm,
                                emitter_center + u_x * arm,
                                stroke,
                            );
                            paint_wire_segment(
                                &wire_ctx,
                                emitter_center - u_y * arm,
                                emitter_center + u_y * arm,
                                stroke,
                            );
                            paint_wire_segment(
                                &wire_ctx,
                                emitter_center - u_z * arm,
                                emitter_center + u_z * arm,
                                stroke,
                            );
                        }
                    }
                }
            }
            TwinNodeKind::Primitive | TwinNodeKind::TransformGroup => {
                let piece = node_extra_str(node, &["kitPieceType", "pieceType"]);
                if piece == Some("ao-region") && is_selected {
                    let size = node_extra_vec3(node, &["size"]).unwrap_or([100.0, 100.0, 100.0]);
                    let half = Vec3::new(
                        (size[0].abs() * node.scale[0].abs().max(0.01)) * 0.5,
                        (size[1].abs() * node.scale[1].abs().max(0.01)) * 0.5,
                        (size[2].abs() * node.scale[2].abs().max(0.01)) * 0.5,
                    );
                    let stroke = Stroke::new(1.8, Color32::from_rgb(0xe6, 0xb8, 0x6a));
                    paint_wire_box(&wire_ctx, world_anchor, half, Quat::IDENTITY, stroke);
                } else if piece == Some("water-producer") && is_selected {
                    let range = node_extra_vec2(node, &["water-produce-range-size"], [10.0, 10.0]);
                    let half_w = (range[0].abs().max(0.25) * node.scale[0].abs().max(0.01)) * 0.5;
                    let half_d = (range[1].abs().max(0.25) * node.scale[2].abs().max(0.01)) * 0.5;
                    let stroke = Stroke::new(1.8, Color32::from_rgb(0xe6, 0xb8, 0x6a));
                    paint_wire_rect_xz(&wire_ctx, world_anchor, half_w, half_d, stroke);
                } else if piece == Some("decal") && is_selected {
                    let helper_col = color32_from_hex(
                        node_extra_str(node, &["helperColor"]).unwrap_or("#ffee00"),
                        Color32::from_rgb(0xff, 0xee, 0x00),
                    );
                    let show_side_stretch = node_extra_bool(node, &["showSideStretch"], true);
                    let local_rot = Quat::from_euler(
                        EulerRot::YXZ,
                        node.rotation_deg[1].to_radians(),
                        node.rotation_deg[0].to_radians(),
                        node.rotation_deg[2].to_radians(),
                    );
                    let (decal_anchor, decal_rot, eff_scale) = if let Some(target_id) =
                        node_extra_str(node, &["targetMeshId"])
                        && !target_id.trim().is_empty()
                        && let Some(target_node) =
                            target.twin_doc.nodes.iter().find(|n| n.id == target_id)
                    {
                        let t_anchor = resolve_node_world_anchor(target_node, target.twin_doc);
                        let t_rot = Quat::from_euler(
                            EulerRot::YXZ,
                            target_node.rotation_deg[1].to_radians(),
                            target_node.rotation_deg[0].to_radians(),
                            target_node.rotation_deg[2].to_radians(),
                        );
                        let t_scale = Vec3::new(
                            target_node.scale[0].abs().max(0.01),
                            target_node.scale[1].abs().max(0.01),
                            target_node.scale[2].abs().max(0.01),
                        );
                        let local_pos = Vec3::from_array(node.position) * t_scale;
                        (
                            t_anchor + (t_rot * local_pos),
                            t_rot * local_rot,
                            Vec3::new(
                                node.scale[0].abs().max(0.01) * t_scale.x,
                                node.scale[1].abs().max(0.01) * t_scale.y,
                                node.scale[2].abs().max(0.01) * t_scale.z,
                            ),
                        )
                    } else {
                        (
                            world_anchor,
                            local_rot,
                            Vec3::new(
                                node.scale[0].abs().max(0.01),
                                node.scale[1].abs().max(0.01),
                                node.scale[2].abs().max(0.01),
                            ),
                        )
                    };
                    let half_y = if show_side_stretch {
                        0.45 * eff_scale.y
                    } else {
                        0.03 * eff_scale.y
                    };
                    let half = Vec3::new(1.5 * eff_scale.x, half_y, 1.5 * eff_scale.z);
                    paint_wire_box(
                        &wire_ctx,
                        decal_anchor,
                        half,
                        decal_rot,
                        Stroke::new(1.8, helper_col),
                    );
                } else if piece == Some("physics-constraint") && is_selected {
                    let stroke =
                        Stroke::new(1.9, Color32::from_rgba_unmultiplied(96, 165, 250, 235));
                    let accent_stroke =
                        Stroke::new(1.6, Color32::from_rgba_unmultiplied(251, 191, 36, 225));
                    let c_rot = Quat::from_euler(
                        EulerRot::YXZ,
                        node.rotation_deg[1].to_radians(),
                        node.rotation_deg[0].to_radians(),
                        node.rotation_deg[2].to_radians(),
                    );
                    let avg_scale =
                        ((node.scale[0].abs() + node.scale[1].abs() + node.scale[2].abs()) / 3.0)
                            .clamp(0.3, 20.0);
                    let ax_x = c_rot * Vec3::X;
                    let ax_y = c_rot * Vec3::Y;
                    let ax_z = c_rot * Vec3::Z;
                    let c_type = node
                        .constraint
                        .as_ref()
                        .map(|c| c.constraint_type.as_str())
                        .filter(|s| !s.is_empty())
                        .or_else(|| node_extra_str(node, &["constraintType"]))
                        .unwrap_or("hinge");
                    let target_id = node
                        .constraint
                        .as_ref()
                        .map(|c| c.body_a_node_id.as_str())
                        .filter(|s| !s.is_empty())
                        .or_else(|| {
                            node_extra_str(
                                node,
                                &[
                                    "bodyANodeId",
                                    "body-a-id",
                                    "targetNodeId",
                                    "target-id",
                                    "targetId",
                                ],
                            )
                        });
                    let target_anchor = target_id.and_then(|tid| {
                        target
                            .twin_doc
                            .nodes
                            .iter()
                            .find(|n| n.id == tid)
                            .map(|tn| resolve_node_world_anchor(tn, target.twin_doc))
                    });

                    match c_type {
                        "ballAndSocket" | "ball-socket" | "ball_and_socket" => {
                            let r = 0.7 * avg_scale;
                            paint_wire_ring(&wire_ctx, world_anchor, [ax_x, ax_z], r, 24, stroke);
                            paint_wire_ring(&wire_ctx, world_anchor, [ax_x, ax_y], r, 24, stroke);
                            paint_wire_ring(&wire_ctx, world_anchor, [ax_y, ax_z], r, 24, stroke);
                        }
                        "distance" => {
                            let dist = node
                                .constraint
                                .as_ref()
                                .map(|c| c.distance)
                                .filter(|d| *d > 0.05)
                                .unwrap_or_else(|| {
                                    node_extra_f32(node, &["distance"], 2.0 * avg_scale)
                                })
                                .clamp(0.3, 200.0);
                            let end_pt =
                                target_anchor.unwrap_or_else(|| world_anchor + ax_x * dist);
                            paint_wire_segment(&wire_ctx, world_anchor, end_pt, accent_stroke);
                            let cap_r = 0.25 * avg_scale;
                            paint_wire_ring(
                                &wire_ctx,
                                world_anchor,
                                [ax_y, ax_z],
                                cap_r,
                                14,
                                stroke,
                            );
                            paint_wire_ring(&wire_ctx, end_pt, [ax_y, ax_z], cap_r, 14, stroke);
                        }
                        "prismatic" => {
                            let half =
                                Vec3::new(1.1 * avg_scale, 0.28 * avg_scale, 0.28 * avg_scale);
                            paint_wire_box(&wire_ctx, world_anchor, half, c_rot, stroke);
                            paint_wire_segment(
                                &wire_ctx,
                                world_anchor - ax_x * (1.5 * avg_scale),
                                world_anchor + ax_x * (1.5 * avg_scale),
                                accent_stroke,
                            );
                        }
                        "slider" => {
                            let r = 0.35 * avg_scale;
                            let half_l = 1.15 * avg_scale;
                            let a_end = world_anchor - ax_x * half_l;
                            let b_end = world_anchor + ax_x * half_l;
                            paint_wire_ring(&wire_ctx, a_end, [ax_y, ax_z], r, 18, stroke);
                            paint_wire_ring(&wire_ctx, b_end, [ax_y, ax_z], r, 18, stroke);
                            paint_wire_ring(
                                &wire_ctx,
                                world_anchor,
                                [ax_y, ax_z],
                                r * 1.35,
                                18,
                                accent_stroke,
                            );
                            for rad in [ax_y, -ax_y, ax_z, -ax_z] {
                                paint_wire_segment(
                                    &wire_ctx,
                                    a_end + rad * r,
                                    b_end + rad * r,
                                    stroke,
                                );
                            }
                        }
                        _ => {
                            // Hinge constraint: hinge axis + pivot ring + optional angle-limit rays
                            let r = 0.72 * avg_scale;
                            let axis_half = 1.15 * avg_scale;
                            paint_wire_ring(&wire_ctx, world_anchor, [ax_x, ax_z], r, 24, stroke);
                            paint_wire_segment(
                                &wire_ctx,
                                world_anchor - ax_y * axis_half,
                                world_anchor + ax_y * axis_half,
                                accent_stroke,
                            );
                            let min_deg = node
                                .constraint
                                .as_ref()
                                .map(|c| c.min_angle_deg)
                                .unwrap_or_else(|| node_extra_f32(node, &["minAngle"], 0.0));
                            let max_deg = node
                                .constraint
                                .as_ref()
                                .map(|c| c.max_angle_deg)
                                .unwrap_or_else(|| node_extra_f32(node, &["maxAngle"], 0.0));
                            if (max_deg - min_deg).abs() > 1.0 {
                                for deg in [min_deg, max_deg] {
                                    let rad = deg.to_radians();
                                    let dir = ax_x * rad.cos() + ax_z * rad.sin();
                                    paint_wire_segment(
                                        &wire_ctx,
                                        world_anchor,
                                        world_anchor + dir * (r * 1.25),
                                        accent_stroke,
                                    );
                                }
                            }
                        }
                    }

                    if let Some(p_anchor) = project(world_anchor) {
                        painter.circle_filled(p_anchor, 3.8, Color32::from_rgb(96, 165, 250));
                        painter.circle_stroke(p_anchor, 4.5, Stroke::new(1.2, Color32::WHITE));
                        if let Some(t_anchor) = target_anchor
                            && let Some(p_b) = project(t_anchor)
                        {
                            painter.line_segment([p_anchor, p_b], stroke);
                            painter.circle_filled(p_b, 4.0, Color32::from_rgb(96, 165, 250));
                        }
                    }
                }
            }
            TwinNodeKind::ParametricLine
                if is_selected
                    && node_extra_str(node, &["kitPieceType", "pieceType"])
                        == Some("model-path") =>
            {
                if let Some(TwinNodePayload::ParametricLine { points, .. }) = &node.payload
                    && !points.is_empty()
                {
                    let offset =
                        node_extra_vec3(node, &["pathOffset", "offset"]).unwrap_or([0.0, 0.0, 0.0]);
                    let off_v = Vec3::from_array(offset);
                    let closed = node_extra_bool(node, &["pathClosed", "closed"], false);
                    let stroke =
                        Stroke::new(2.0, Color32::from_rgba_unmultiplied(56, 189, 248, 225));
                    for pair in points.windows(2) {
                        if let (Some(p0), Some(p1)) = (
                            project(Vec3::from_array(pair[0]) + off_v),
                            project(Vec3::from_array(pair[1]) + off_v),
                        ) {
                            painter.line_segment([p0, p1], stroke);
                        }
                    }
                    if closed
                        && points.len() >= 3
                        && let (Some(p_last), Some(p_first)) = (
                            points
                                .last()
                                .and_then(|pt| project(Vec3::from_array(*pt) + off_v)),
                            points
                                .first()
                                .and_then(|pt| project(Vec3::from_array(*pt) + off_v)),
                        )
                    {
                        painter.line_segment([p_last, p_first], stroke);
                    }
                    for (idx, pt) in points.iter().enumerate() {
                        if let Some(p) = project(Vec3::from_array(*pt) + off_v) {
                            let fill = if idx == 0 {
                                Color32::from_rgb(52, 211, 153)
                            } else {
                                Color32::from_rgb(56, 189, 248)
                            };
                            painter.circle_filled(p, 4.0, fill);
                        }
                    }
                }
            }
            _ => {}
        }

        // Physics collider wireframe helper (`启用物理仿真`) when selected in editor.
        if is_selected
            && (node.physics.as_ref().is_some_and(|p| p.enabled)
                || node_extra_bool(node, &["enablePhysics", "enable-physics"], false))
        {
            let shape_raw = node
                .physics
                .as_ref()
                .map(|p| p.shape.as_str())
                .filter(|s| !s.is_empty())
                .or_else(|| node_extra_str(node, &["physicsShape", "physics-shape"]))
                .unwrap_or("box");
            let phys_shape = crate::models::ModelColliderShape::from_prop_str(shape_raw);
            let half = Vec3::new(
                (node.scale[0].abs().max(0.1)) * 0.5,
                (node.scale[1].abs().max(0.1)) * 0.5,
                (node.scale[2].abs().max(0.1)) * 0.5,
            );
            let phys_stroke = Stroke::new(1.4, Color32::from_rgba_unmultiplied(34, 211, 238, 190));
            match phys_shape {
                crate::models::ModelColliderShape::Sphere => {
                    let r = half.x.max(half.y).max(half.z);
                    paint_wire_ring(
                        &wire_ctx,
                        world_anchor,
                        [Vec3::X, Vec3::Z],
                        r,
                        16,
                        phys_stroke,
                    );
                    paint_wire_ring(
                        &wire_ctx,
                        world_anchor,
                        [Vec3::X, Vec3::Y],
                        r,
                        16,
                        phys_stroke,
                    );
                }
                crate::models::ModelColliderShape::Cylinder
                | crate::models::ModelColliderShape::Capsule => {
                    let r = half.x.max(half.z);
                    let top = world_anchor + Vec3::Y * half.y;
                    let bot = world_anchor - Vec3::Y * half.y;
                    paint_wire_ring(&wire_ctx, top, [Vec3::X, Vec3::Z], r, 16, phys_stroke);
                    paint_wire_ring(&wire_ctx, bot, [Vec3::X, Vec3::Z], r, 16, phys_stroke);
                }
                crate::models::ModelColliderShape::Box
                | crate::models::ModelColliderShape::ConvexHull
                | crate::models::ModelColliderShape::Mesh => {
                    let local_rot = Quat::from_euler(
                        EulerRot::YXZ,
                        node.rotation_deg[1].to_radians(),
                        node.rotation_deg[0].to_radians(),
                        node.rotation_deg[2].to_radians(),
                    );
                    paint_wire_box(&wire_ctx, world_anchor, half, local_rot, phys_stroke);
                }
            }
        }
    }
}

/// Greedy 2D overlap decluttering for 3D map persistent region labels.
/// Input items must already be sorted in descending priority order; `pinned` items (selected/hovered)
/// always display and reserve space against lower-priority neighbors.
#[must_use]
pub fn declutter_map3d_label_rects(
    rects: &[(Rect, bool)],
    enable_declutter: bool,
    padding_px: f32,
) -> Vec<bool> {
    if !enable_declutter {
        return vec![true; rects.len()];
    }
    let pad = padding_px.max(0.0);
    let mut kept = vec![false; rects.len()];
    let mut occupied: Vec<Rect> = Vec::with_capacity(rects.len());
    for (idx, (rect, pinned)) in rects.iter().enumerate() {
        let padded = rect.expand(pad);
        let overlaps = occupied.iter().any(|other| other.intersects(padded));
        if *pinned || !overlaps {
            kept[idx] = true;
            occupied.push(padded);
        }
    }
    kept
}

/// Cross-layer greedy decluttering across persistent region name/value pills and Geo POI chips.
/// Guarantees POI chips never collide with any visible region pill or higher-priority POI chip,
/// while still honoring `declutter_regions` for the region layer and keeping POIs visible even when
/// region labels are hidden.
fn declutter_map3d_layered_label_rects(
    region_rects: &[(Rect, bool)],
    declutter_regions: bool,
    poi_rects: &[(Rect, bool)],
    pad: f32,
) -> (Vec<bool>, Vec<bool>) {
    let kept_regions = declutter_map3d_label_rects(region_rects, declutter_regions, pad);
    if poi_rects.is_empty() {
        return (kept_regions, Vec::new());
    }
    let mut occupied: Vec<Rect> = Vec::with_capacity(region_rects.len() + poi_rects.len());
    for (idx, (rect, _)) in region_rects.iter().enumerate() {
        if kept_regions[idx] {
            occupied.push(rect.expand(pad));
        }
    }
    let mut kept_pois = vec![false; poi_rects.len()];
    for (idx, (rect, pinned)) in poi_rects.iter().enumerate() {
        let padded = rect.expand(pad);
        let overlaps = occupied.iter().any(|occ| occ.intersects(padded));
        if *pinned || !overlaps {
            kept_pois[idx] = true;
            occupied.push(padded);
        }
    }
    (kept_regions, kept_pois)
}

fn format_region_metric_value(val: &TwinPropValue) -> Option<(String, f64)> {
    match val {
        TwinPropValue::Float(v) if v.is_finite() => {
            let rounded = (*v * 100.0).round() / 100.0;
            let text = if (rounded - rounded.trunc()).abs() < 1e-6 {
                format!("{}", rounded as i64)
            } else {
                format!("{rounded:.2}")
                    .trim_end_matches('0')
                    .trim_end_matches('.')
                    .to_owned()
            };
            Some((text, *v))
        }
        TwinPropValue::Int(v) => Some((v.to_string(), *v as f64)),
        TwinPropValue::Str(s) if !s.trim().is_empty() => {
            let trimmed = s.trim();
            let num = trimmed.replace(',', "").parse::<f64>().unwrap_or(0.0);
            Some((trimmed.to_owned(), num))
        }
        _ => None,
    }
}

fn paint_map3d_persistent_region_labels(
    painter: &egui::Painter,
    state: &TwinSurfaceState,
    target: &Active3dOverlayTarget<'_>,
    proj_params: &CameraProjectionParams,
    interaction_snap: &OverlayInteractionSnapshot<'_>,
    clicked: bool,
) -> Option<(String, String, String)> {
    let nodes = &target.twin_doc.nodes;
    let map_roots: Vec<&TwinSceneNode> = nodes
        .iter()
        .filter(|n| {
            n.visible
                && matches!(
                    n.extra_props.get("isMap3d"),
                    Some(TwinPropValue::Bool(true))
                )
        })
        .collect();
    if map_roots.is_empty() {
        return None;
    }

    let node_by_id: HashMap<&str, &TwinSceneNode> = nodes
        .iter()
        .filter(|n| !n.id.is_empty())
        .map(|n| (n.id.as_str(), n))
        .collect();
    let vp_wh = [
        target.vp_rect.width().max(1.0),
        target.vp_rect.height().max(1.0),
    ];
    let cam_pos = Vec3::from_array(target.camera_pose.position);

    struct Candidate {
        name: String,
        metric: Option<String>,
        metric_val: f64,
        anchor: Pos2,
        cam_dist: f32,
        font_size: f32,
        text_color: Color32,
        metric_color: Color32,
        alpha: f32,
        selected: bool,
        hovered: bool,
        declutter: bool,
    }

    let mut candidates: Vec<Candidate> = Vec::new();
    for root in map_roots {
        let root_show = node_extra_bool(root, &["showRegionLabels", "show-region-labels"], false);
        let show_val = node_extra_bool(
            root,
            &["showRegionLabelValue", "show-region-label-value"],
            true,
        );
        let declutter = node_extra_bool(
            root,
            &["regionLabelDeclutter", "region-label-declutter"],
            true,
        );
        let font_size = node_extra_f32(
            root,
            &["regionLabelFontSize", "region-label-font-size"],
            12.0,
        )
        .clamp(9.0, 26.0);
        let text_color = node_extra_str(root, &["regionLabelColor", "region-label-color"])
            .map_or(Color32::from_rgb(0xf8, 0xfa, 0xfc), |h| {
                color32_from_hex(h, Color32::from_rgb(0xf8, 0xfa, 0xfc))
            });
        let metric_color = node_extra_str(
            root,
            &["regionLabelMetricColor", "region-label-metric-color"],
        )
        .map_or(Color32::from_rgb(0x38, 0xbd, 0xf8), |h| {
            color32_from_hex(h, Color32::from_rgb(0x38, 0xbd, 0xf8))
        });
        let offset_y = node_extra_f32(root, &["regionLabelOffsetY", "region-label-offset-y"], 0.18)
            .clamp(-2.0, 10.0);
        let max_dist = node_extra_f32(
            root,
            &["regionLabelMaxDistance", "region-label-max-distance"],
            0.0,
        )
        .max(0.0);

        for node in nodes {
            if !node.visible || node.kind != TwinNodeKind::TransformGroup {
                continue;
            }
            let Some(TwinPropValue::Str(sub_name)) = node.extra_props.get("mapSubRegionName")
            else {
                continue;
            };
            if sub_name.trim().is_empty() {
                continue;
            }
            let Some(parent_node) = node
                .parent_id
                .as_deref()
                .and_then(|pid| node_by_id.get(pid).copied())
            else {
                continue;
            };
            if !parent_node.extra_props.contains_key("mapSubRegionName") {
                continue;
            }
            let mut cur = node;
            let mut belongs = false;
            let mut hidden_ancestor = false;
            for _ in 0..12 {
                if !cur.visible {
                    hidden_ancestor = true;
                    break;
                }
                if cur.id == root.id {
                    belongs = true;
                    break;
                }
                let Some(pid) = cur.parent_id.as_deref().filter(|p| *p != cur.id) else {
                    break;
                };
                let Some(p) = node_by_id.get(pid).copied() else {
                    break;
                };
                cur = p;
            }
            if !belongs || hidden_ancestor {
                continue;
            }

            let region_override =
                node_extra_str(node, &["regionLabelVisible", "region-label-visible"]);
            let visible_flag = match region_override {
                Some("show") => true,
                Some("hide") => false,
                _ => root_show,
            };
            if !visible_flag {
                continue;
            }

            let base_anchor = state.node_world_bounds.get(&node.id).map_or_else(
                || resolve_node_world_anchor(node, target.twin_doc),
                |b| {
                    Vec3::new(
                        b.center[0],
                        b.center[1] + b.size[1].abs() * 0.5,
                        b.center[2],
                    )
                },
            );
            let world_pt = base_anchor + Vec3::new(0.0, offset_y, 0.0);
            let cam_dist = (world_pt - cam_pos).length();
            let alpha = if max_dist > 1e-3 {
                if cam_dist > max_dist * 1.15 {
                    continue;
                }
                ((max_dist * 1.15 - cam_dist) / (max_dist * 0.25)).clamp(0.0, 1.0)
            } else {
                1.0
            };
            if alpha <= 0.02 {
                continue;
            }
            let Some([lx, ly]) =
                project_world_to_viewport(world_pt.into(), target.camera_pose, proj_params, vp_wh)
            else {
                continue;
            };
            let anchor = pos2(target.vp_rect.left() + lx, target.vp_rect.top() + ly);
            if !target.vp_rect.expand(40.0).contains(anchor) {
                continue;
            }
            let (metric, metric_val) = if show_val {
                node.extra_props
                    .get("dataMetricValue")
                    .and_then(format_region_metric_value)
                    .map_or((None, f64::NEG_INFINITY), |(txt, v)| (Some(txt), v))
            } else {
                (None, f64::NEG_INFINITY)
            };
            let selected = interaction_snap
                .selected_node_ids
                .iter()
                .any(|id| id == &node.id);
            let hovered =
                !selected && interaction_snap.hovered_node_id.as_deref() == Some(node.id.as_str());
            candidates.push(Candidate {
                name: sub_name.trim().to_owned(),
                metric,
                metric_val,
                anchor,
                cam_dist,
                font_size,
                text_color,
                metric_color,
                alpha,
                selected,
                hovered,
                declutter,
            });
        }
    }

    // Collect compact 2D chips for top batched Geo POI beacons (`mapPoiLabels`) before decluttering
    // so region pills and POI chips share one unified cross-layer collision grid.
    struct PoiChipCandidate<'a> {
        priority: u8,
        selected: bool,
        node_id: &'a str,
        entry_idx: usize,
        name: &'a str,
        anchor: Pos2,
        galley: std::sync::Arc<egui::Galley>,
        accent: Color32,
        pill: Rect,
    }
    let mut poi_candidates: Vec<PoiChipCandidate<'_>> = Vec::new();
    let mut marker_id_buf = String::with_capacity(16);
    for node in nodes {
        if !node.visible || node_extra_str(node, &["mapVizPart"]) != Some("poi-batch") {
            continue;
        }
        let Some(TwinPropValue::StrList(entries)) = node.extra_props.get("mapPoiLabels") else {
            continue;
        };
        let node_sel_list = state.selected_markers.get(&node.id);
        for (entry_idx, raw) in entries.iter().enumerate().take(24) {
            let mut parts = raw.split('|');
            let (Some(name), Some(x_s), Some(y_s), Some(z_s), Some(hex)) = (
                parts.next(),
                parts.next(),
                parts.next(),
                parts.next(),
                parts.next(),
            ) else {
                continue;
            };
            let (Ok(wx), Ok(wy), Ok(wz)) =
                (x_s.parse::<f32>(), y_s.parse::<f32>(), z_s.parse::<f32>())
            else {
                continue;
            };
            let Some([lx, ly]) =
                project_world_to_viewport([wx, wy, wz], target.camera_pose, proj_params, vp_wh)
            else {
                continue;
            };
            let anchor = pos2(target.vp_rect.left() + lx, target.vp_rect.top() + ly);
            if !target.vp_rect.expand(40.0).contains(anchor) {
                continue;
            }
            let is_sel = node_sel_list.is_some_and(|list| {
                marker_id_buf.clear();
                let _ = write!(marker_id_buf, "poi:{entry_idx}");
                list.iter().any(|k| k == &marker_id_buf)
            });
            let accent = color32_from_hex(hex, Color32::from_rgb(0x22, 0xd3, 0xee));
            let priority = if is_sel {
                3
            } else if hex.eq_ignore_ascii_case("#ef4444") {
                2
            } else if hex.eq_ignore_ascii_case("#f59e0b") {
                1
            } else {
                0
            };
            let galley = painter.layout_no_wrap(
                name.to_owned(),
                FontId::proportional(10.5),
                Color32::from_rgb(0xf8, 0xfa, 0xfc),
            );
            let pad = vec2(6.0, 2.5);
            let sz = galley.size() + pad * 2.0 + vec2(8.0, 0.0);
            let pill = Rect::from_center_size(anchor - vec2(0.0, sz.y * 0.5 + 4.0), sz);
            poi_candidates.push(PoiChipCandidate {
                priority,
                selected: is_sel,
                node_id: &node.id,
                entry_idx,
                name,
                anchor,
                galley,
                accent,
                pill,
            });
        }
    }
    poi_candidates.sort_by_key(|a| std::cmp::Reverse(a.priority));

    if candidates.is_empty() && poi_candidates.is_empty() {
        return None;
    }

    candidates.sort_by(|a, b| {
        b.selected
            .cmp(&a.selected)
            .then_with(|| b.hovered.cmp(&a.hovered))
            .then_with(|| b.metric.is_some().cmp(&a.metric.is_some()))
            .then_with(|| {
                b.metric_val
                    .partial_cmp(&a.metric_val)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| {
                a.cam_dist
                    .partial_cmp(&b.cam_dist)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    });

    let use_declutter = candidates.iter().any(|c| c.declutter);
    let mut layouts = Vec::with_capacity(candidates.len());
    let mut rect_specs = Vec::with_capacity(candidates.len());

    for cand in &candidates {
        let name_col = cand.text_color.gamma_multiply(cand.alpha);
        let metric_col = cand.metric_color.gamma_multiply(cand.alpha);
        let name_galley = painter.layout_no_wrap(
            cand.name.clone(),
            FontId::proportional(cand.font_size),
            name_col,
        );
        let metric_galley = cand.metric.as_ref().map(|m| {
            painter.layout_no_wrap(
                m.clone(),
                FontId::proportional((cand.font_size - 0.5).max(9.0)),
                metric_col,
            )
        });
        let gap = if metric_galley.is_some() { 5.0 } else { 0.0 };
        let content_w =
            name_galley.size().x + gap + metric_galley.as_ref().map_or(0.0, |g| g.size().x);
        let content_h = name_galley
            .size()
            .y
            .max(metric_galley.as_ref().map_or(0.0, |g| g.size().y));
        let pad = vec2(7.0, 3.0);
        let pill_size = vec2(content_w, content_h) + pad * 2.0;
        let pill_center = pos2(cand.anchor.x, cand.anchor.y - pill_size.y * 0.5 - 8.0);
        let pill_rect = Rect::from_center_size(pill_center, pill_size);
        rect_specs.push((pill_rect, cand.selected || cand.hovered));
        layouts.push((
            name_galley,
            metric_galley,
            pill_rect,
            pad,
            gap,
            name_col,
            metric_col,
        ));
    }

    let poi_rects: Vec<(Rect, bool)> = poi_candidates
        .iter()
        .map(|c| (c.pill, c.selected))
        .collect();
    let (kept_regions, kept_pois) =
        declutter_map3d_layered_label_rects(&rect_specs, use_declutter, &poi_rects, 4.0);

    for (idx, (cand, (name_g, metric_g, pill, pad, gap, name_col, metric_col))) in
        candidates.iter().zip(layouts).enumerate()
    {
        if !kept_regions[idx] {
            continue;
        }
        let bg_alpha = (205.0 * cand.alpha).round() as u8;
        let bg = if cand.selected {
            Color32::from_rgba_unmultiplied(12, 34, 58, bg_alpha.max(220))
        } else {
            Color32::from_rgba_unmultiplied(15, 23, 42, bg_alpha)
        };
        let border_col = if cand.selected {
            Color32::from_rgba_unmultiplied(0xfb, 0xbf, 0x24, (240.0 * cand.alpha) as u8)
        } else if cand.hovered {
            Color32::from_rgba_unmultiplied(0x38, 0xbd, 0xf8, (230.0 * cand.alpha) as u8)
        } else {
            Color32::from_rgba_unmultiplied(148, 163, 184, (125.0 * cand.alpha) as u8)
        };
        let stroke_w = if cand.selected { 1.4 } else { 0.9 };
        let stem_top = pos2(pill.center().x, pill.bottom());
        painter.line_segment([cand.anchor, stem_top], Stroke::new(1.0, border_col));
        painter.circle_filled(cand.anchor, 2.3, border_col);
        painter.rect(
            pill,
            CornerRadius::same(4),
            bg,
            Stroke::new(stroke_w, border_col),
            StrokeKind::Inside,
        );
        let name_pos = pill.left_top() + pad;
        let name_w = name_g.size().x;
        painter.galley(name_pos, name_g, name_col);
        if let Some(mg) = metric_g {
            let m_pos = pos2(name_pos.x + name_w + gap, name_pos.y + 0.5);
            painter.galley(m_pos, mg, metric_col);
        }
    }

    let ptr_pos = state.pointer_pos.map(|[px, py]| pos2(px, py));
    let mut clicked_poi: Option<(String, String, String)> = None;
    for (idx, poi) in poi_candidates.into_iter().enumerate() {
        if !kept_pois[idx] {
            continue;
        }
        let is_hovered = ptr_pos.is_some_and(|p| poi.pill.expand(2.5).contains(p));
        let bg = if poi.selected {
            Color32::from_rgba_unmultiplied(12, 34, 58, 240)
        } else if is_hovered {
            Color32::from_rgba_unmultiplied(18, 38, 64, 232)
        } else {
            Color32::from_rgba_unmultiplied(15, 23, 42, 215)
        };
        let stroke = if poi.selected {
            Stroke::new(1.6, Color32::from_rgb(0xfb, 0xbf, 0x24))
        } else if is_hovered {
            Stroke::new(1.3, Color32::WHITE)
        } else {
            Stroke::new(1.0, poi.accent.gamma_multiply(0.9))
        };
        if poi.selected {
            painter.circle_stroke(
                poi.anchor,
                6.5,
                Stroke::new(1.3, Color32::from_rgb(0xfb, 0xbf, 0x24)),
            );
        }
        painter.rect(
            poi.pill,
            CornerRadius::same(4),
            bg,
            stroke,
            StrokeKind::Inside,
        );
        painter.circle_filled(
            pos2(poi.pill.left() + 6.5, poi.pill.center().y),
            2.5,
            poi.accent,
        );
        painter.galley(
            pos2(poi.pill.left() + 12.0, poi.pill.top() + 2.5),
            poi.galley,
            Color32::from_rgb(0xf8, 0xfa, 0xfc),
        );
        painter.line_segment(
            [poi.anchor, pos2(poi.pill.center().x, poi.pill.bottom())],
            Stroke::new(0.9, poi.accent.gamma_multiply(0.8)),
        );
        if clicked && is_hovered && clicked_poi.is_none() {
            marker_id_buf.clear();
            let _ = write!(marker_id_buf, "poi:{}", poi.entry_idx);
            clicked_poi = Some((
                poi.node_id.to_owned(),
                marker_id_buf.clone(),
                poi.name.to_owned(),
            ));
        }
    }
    clicked_poi
}

/// Interactive choropleth legend bucket computed from 3D map region data values.
#[derive(Debug, Clone, PartialEq)]
pub struct Map3dLegendBucket {
    pub min_val: f64,
    pub max_val: f64,
    pub color: Color32,
    pub node_ids: Vec<String>,
}

fn lerp_color32(a: Color32, b: Color32, t: f32) -> Color32 {
    let t = t.clamp(0.0, 1.0);
    let mix = |c0: u8, c1: u8| -> u8 {
        (f32::from(c0) + (f32::from(c1) - f32::from(c0)) * t)
            .round()
            .clamp(0.0, 255.0) as u8
    };
    Color32::from_rgb(mix(a.r(), b.r()), mix(a.g(), b.g()), mix(a.b(), b.b()))
}

fn sample_color32_ramp(palette: &[Color32], t: f32) -> Color32 {
    if palette.is_empty() {
        return Color32::from_rgb(0x38, 0xbd, 0xf8);
    }
    if palette.len() == 1 {
        return palette[0];
    }
    let scaled = t.clamp(0.0, 1.0) * (palette.len() - 1) as f32;
    let i0 = (scaled.floor() as usize).min(palette.len() - 1);
    let i1 = (i0 + 1).min(palette.len() - 1);
    lerp_color32(palette[i0], palette[i1], scaled - i0 as f32)
}

fn map3d_legend_palette(root: &TwinSceneNode) -> Vec<Color32> {
    let preset = node_extra_str(root, &["controlColorRampPreset"]).unwrap_or("ocean");
    match preset {
        "heat" => vec![
            Color32::from_rgb(0x1d, 0x4e, 0xd8),
            Color32::from_rgb(0x14, 0xb8, 0xa6),
            Color32::from_rgb(0xfa, 0xcc, 0x15),
            Color32::from_rgb(0xf9, 0x73, 0x16),
            Color32::from_rgb(0xef, 0x44, 0x44),
        ],
        "emerald" => vec![
            Color32::from_rgb(0x06, 0x4e, 0x3b),
            Color32::from_rgb(0x05, 0x96, 0x69),
            Color32::from_rgb(0x34, 0xd3, 0x99),
            Color32::from_rgb(0xa7, 0xf3, 0xd0),
        ],
        "gold" => vec![
            Color32::from_rgb(0x45, 0x1a, 0x03),
            Color32::from_rgb(0xb4, 0x53, 0x09),
            Color32::from_rgb(0xf5, 0x9e, 0x0b),
            Color32::from_rgb(0xfd, 0xe6, 0x8a),
        ],
        "custom" => {
            let low = node_extra_str(root, &["controlValueColorLow"])
                .map_or(Color32::from_rgb(0x0c, 0x4a, 0x6e), |h| {
                    color32_from_hex(h, Color32::from_rgb(0x0c, 0x4a, 0x6e))
                });
            let high = node_extra_str(root, &["controlValueColorHigh"])
                .map_or(Color32::from_rgb(0x38, 0xbd, 0xf8), |h| {
                    color32_from_hex(h, Color32::from_rgb(0x38, 0xbd, 0xf8))
                });
            if let Some(mid_hex) = node_extra_str(root, &["controlValueColorMid"])
                && mid_hex.starts_with('#')
            {
                vec![
                    low,
                    color32_from_hex(mid_hex, Color32::from_rgb(0x02, 0x84, 0xc7)),
                    high,
                ]
            } else {
                vec![low, high]
            }
        }
        _ => vec![
            Color32::from_rgb(0x0c, 0x4a, 0x6e),
            Color32::from_rgb(0x02, 0x84, 0xc7),
            Color32::from_rgb(0x38, 0xbd, 0xf8),
            Color32::from_rgb(0xa5, 0xf3, 0xfc),
        ],
    }
}

/// Computes `steps` evenly spaced choropleth legend buckets and assigns matching region node IDs.
#[must_use]
pub fn compute_map3d_legend_buckets(
    values: &[(String, f64)],
    palette: &[Color32],
    steps: usize,
) -> Vec<Map3dLegendBucket> {
    if values.is_empty() {
        return Vec::new();
    }
    let count = steps.clamp(2, 8);
    let mut min_v = f64::INFINITY;
    let mut max_v = f64::NEG_INFINITY;
    for &(_, v) in values {
        if v.is_finite() {
            if v < min_v {
                min_v = v;
            }
            if v > max_v {
                max_v = v;
            }
        }
    }
    if !min_v.is_finite() || !max_v.is_finite() {
        return Vec::new();
    }
    let span = (max_v - min_v).max(1e-9);
    let mut buckets: Vec<Map3dLegendBucket> = (0..count)
        .map(|i| {
            let t0 = i as f64 / count as f64;
            let t1 = (i + 1) as f64 / count as f64;
            let color_t = if count > 1 {
                i as f32 / (count - 1) as f32
            } else {
                1.0
            };
            Map3dLegendBucket {
                min_val: min_v + span * t0,
                max_val: min_v + span * t1,
                color: sample_color32_ramp(palette, color_t),
                node_ids: Vec::new(),
            }
        })
        .collect();

    for (id, v) in values {
        if !v.is_finite() {
            continue;
        }
        let norm = if max_v > min_v {
            ((v - min_v) / span).clamp(0.0, 1.0)
        } else {
            1.0
        };
        let idx = ((norm * count as f64).floor() as usize).min(count - 1);
        buckets[idx].node_ids.push(id.clone());
    }
    buckets
}

fn format_compact_legend_num(v: f64) -> String {
    if !v.is_finite() {
        return "0".to_owned();
    }
    let abs = v.abs();
    if abs >= 100_000_000.0 {
        format!("{:.1}亿", v / 100_000_000.0)
    } else if abs >= 10_000.0 {
        format!("{:.1}万", v / 10_000.0)
    } else if (v - v.round()).abs() < 1e-3 {
        format!("{}", v.round() as i64)
    } else {
        format!("{v:.1}")
    }
}

/// Paints an interactive dark-glass choropleth legend bar in the bottom-left corner of the 3D
/// viewport, returning `Some((root_id, bucket_idx, matching_node_ids))` when the user clicks a bucket.
fn paint_map3d_legend_hud(
    painter: &egui::Painter,
    state: &TwinSurfaceState,
    target: &Active3dOverlayTarget<'_>,
    clicked: bool,
) -> Option<(String, usize, Vec<String>)> {
    let nodes = &target.twin_doc.nodes;
    let node_by_id: HashMap<&str, &TwinSceneNode> = nodes
        .iter()
        .filter(|n| !n.id.is_empty())
        .map(|n| (n.id.as_str(), n))
        .collect();

    let root = nodes.iter().find(|n| {
        if !n.visible
            || !matches!(
                n.extra_props.get("isMap3d"),
                Some(TwinPropValue::Bool(true))
            )
        {
            return false;
        }
        let explicit = n
            .extra_props
            .get("showRegionLegend")
            .or_else(|| n.extra_props.get("show-region-legend"));
        match explicit {
            Some(TwinPropValue::Bool(b)) => *b,
            _ => node_extra_bool(n, &["controlValueChoroplethEnabled"], false),
        }
    })?;

    let mut region_vals: Vec<(String, f64)> = Vec::new();
    let mut metric_label = node_extra_str(root, &["controlValueLabel", "controlValueField"])
        .unwrap_or("区域指标")
        .to_owned();

    for node in nodes {
        if !node.visible || node.kind != TwinNodeKind::TransformGroup {
            continue;
        }
        if !node.extra_props.contains_key("mapSubRegionName") {
            continue;
        }
        let Some(parent) = node
            .parent_id
            .as_deref()
            .and_then(|pid| node_by_id.get(pid).copied())
        else {
            continue;
        };
        if !parent.extra_props.contains_key("mapSubRegionName") {
            continue;
        }
        let mut cur = node;
        let mut belongs = false;
        for _ in 0..12 {
            if cur.id == root.id {
                belongs = true;
                break;
            }
            let Some(pid) = cur.parent_id.as_deref().filter(|p| *p != cur.id) else {
                break;
            };
            let Some(p) = node_by_id.get(pid).copied() else {
                break;
            };
            cur = p;
        }
        if !belongs {
            continue;
        }
        if let Some(val_prop) = node.extra_props.get("dataMetricValue")
            && let Some((_, num)) = format_region_metric_value(val_prop)
            && num.is_finite()
        {
            if let Some(lbl) = node_extra_str(node, &["dataMetricLabel"])
                && !lbl.trim().is_empty()
            {
                metric_label = lbl.trim().to_owned();
            }
            region_vals.push((node.id.clone(), num));
        }
    }
    if region_vals.is_empty() {
        return None;
    }

    let raw_steps = node_extra_f32(root, &["controlColorSteps"], 0.0).round() as usize;
    let steps = if (2..=8).contains(&raw_steps) {
        raw_steps
    } else {
        5
    };
    let palette = map3d_legend_palette(root);
    let buckets = compute_map3d_legend_buckets(&region_vals, &palette, steps);
    if buckets.is_empty() {
        return None;
    }

    let card_w = (224.0_f32).min((target.vp_rect.width() - 32.0).max(160.0));
    let card_h = 62.0_f32;
    let bottom_margin = if state.doc.mode == RenderMode::Editor {
        16.0
    } else {
        22.0
    };
    let card_rect = Rect::from_min_size(
        pos2(
            target.vp_rect.left() + 14.0,
            target.vp_rect.bottom() - bottom_margin - card_h,
        ),
        vec2(card_w, card_h),
    );
    painter.rect(
        card_rect,
        CornerRadius::same(6),
        Color32::from_rgba_unmultiplied(15, 23, 42, 222),
        Stroke::new(1.0, Color32::from_rgba_unmultiplied(56, 189, 248, 125)),
        StrokeKind::Inside,
    );

    let active_idx = state
        .map3d_legend_bucket
        .as_ref()
        .filter(|(rid, _)| rid == &root.id)
        .map(|(_, idx)| *idx);
    let header_text = if let Some(idx) = active_idx
        && let Some(b) = buckets.get(idx)
    {
        format!(
            "{metric_label} · {}~{} ({}区)",
            format_compact_legend_num(b.min_val),
            format_compact_legend_num(b.max_val),
            b.node_ids.len()
        )
    } else {
        format!("{metric_label}（点击色段筛选）")
    };
    painter.text(
        card_rect.left_top() + vec2(10.0, 8.0),
        Align2::LEFT_TOP,
        header_text,
        FontId::proportional(11.0),
        Color32::from_rgb(0xe2, 0xe8, 0xf0),
    );

    let bar_left = card_rect.left() + 10.0;
    let bar_top = card_rect.top() + 26.0;
    let bar_w = card_w - 20.0;
    let bar_h = 12.0_f32;
    let seg_gap = 2.0_f32;
    let seg_w = ((bar_w - seg_gap * (buckets.len().saturating_sub(1)) as f32)
        / buckets.len() as f32)
        .max(8.0);

    let ptr_pos = state.pointer_pos.map(|[px, py]| pos2(px, py));
    let mut clicked_bucket: Option<(String, usize, Vec<String>)> = None;

    for (idx, bucket) in buckets.iter().enumerate() {
        let seg_rect = Rect::from_min_size(
            pos2(bar_left + idx as f32 * (seg_w + seg_gap), bar_top),
            vec2(seg_w, bar_h),
        );
        let is_active = active_idx == Some(idx);
        let is_hovered = ptr_pos.is_some_and(|p| seg_rect.expand(2.0).contains(p));
        let fill = if active_idx.is_some() && !is_active {
            bucket.color.gamma_multiply(0.45)
        } else {
            bucket.color
        };
        let stroke = if is_active {
            Stroke::new(1.8, Color32::from_rgb(0xfb, 0xbf, 0x24))
        } else if is_hovered {
            Stroke::new(1.2, Color32::WHITE)
        } else {
            Stroke::new(0.6, Color32::from_rgba_unmultiplied(15, 23, 42, 160))
        };
        painter.rect(
            seg_rect,
            CornerRadius::same(2),
            fill,
            stroke,
            StrokeKind::Inside,
        );
        if clicked && is_hovered {
            clicked_bucket = Some((root.id.clone(), idx, bucket.node_ids.clone()));
        }
    }

    let min_label = format_compact_legend_num(buckets.first().map_or(0.0, |b| b.min_val));
    let max_label = format_compact_legend_num(buckets.last().map_or(0.0, |b| b.max_val));
    painter.text(
        pos2(bar_left, bar_top + bar_h + 4.0),
        Align2::LEFT_TOP,
        min_label,
        FontId::proportional(10.0),
        Color32::from_rgb(0x94, 0xa3, 0xb8),
    );
    painter.text(
        pos2(bar_left + bar_w, bar_top + bar_h + 4.0),
        Align2::RIGHT_TOP,
        max_label,
        FontId::proportional(10.0),
        Color32::from_rgb(0x94, 0xa3, 0xb8),
    );

    clicked_bucket
}

#[allow(clippy::too_many_arguments)]
fn paint_plotting_2d_overlays_and_triggers(
    ctx: &egui::Context,
    state: &mut TwinSurfaceState,
    rect: Rect,
    transform: digitaltwin_scene::ArtboardTransform,
    clicked: bool,
    now_ms: f64,
    elapsed_sec: f64,
    unix_time_sec: f64,
    pointer: Option<Pos2>,
    pointer_press: Option<(&str, Pos2)>,
    widget_events: &mut Vec<digitaltwin_widgets::WidgetClickFeedback>,
) {
    let mut scope_key_buf = std::mem::take(&mut state.overlay_scope_key_buf);
    let Some(target) = resolve_active_3d_overlay_target(state, rect, transform) else {
        state.overlay_scope_key_buf = scope_key_buf;
        state.marker_label_hits.clear();
        state.marker_billboards = None;
        return;
    };
    target.scope_key.write_into(&mut scope_key_buf);
    let vp_wh = [
        target.vp_rect.width().max(1.0),
        target.vp_rect.height().max(1.0),
    ];
    let proj_params = state.active_projection_params([rect.width(), rect.height()]);
    let cam_pos = Vec3::from_array(target.camera_pose.position);
    let cam_fwd = (Vec3::from_array(target.camera_pose.target) - cam_pos).normalize_or(Vec3::NEG_Z);
    let cam_right = cam_fwd.cross(Vec3::Y).normalize_or(Vec3::X);
    let plot_scale = effective_plot_scale(&target.twin_doc.scene_settings);

    let mut hit_candidates: Vec<OverlayMarkerHitCandidate> = Vec::new();
    let mut draw_items: Vec<LabelDrawItem> = Vec::new();
    let delegated_children = crate::plotting::DelegatedPlottingMap::new(&target.twin_doc.nodes);
    let mut follow_mesh_lookup: Option<crate::plotting::markers::FollowMeshLookup<'_>> = None;

    for (node_idx, node) in target.twin_doc.nodes.iter().enumerate() {
        if !node.visible || delegated_children.get(node_idx).is_some() {
            continue;
        }
        let is_marker_node = node.kind == TwinNodeKind::Marker
            || matches!(node.payload, Some(TwinNodePayload::Marker { .. }));
        let has_enabled_popup = node.popup.as_ref().is_some_and(|p| p.enabled);
        if !is_marker_node && !has_enabled_popup {
            continue;
        }
        let line_enabled = node_extra_bool(node, &["marker-panel-line"], false);
        let line_color = color32_from_hex(
            node_extra_str(node, &["marker-panel-line-color"]).unwrap_or("#38bdf8"),
            Color32::from_rgb(0x38, 0xbd, 0xf8),
        );
        let line_pos = node_extra_str(node, &["marker-panel-line-position"]).unwrap_or("center");
        let popup_offset_2d = node_extra_vec2(
            node,
            &["panel-offset-2D", "mark-panel-offset-2D"],
            if is_marker_node {
                [0.0, -28.0]
            } else {
                [0.0, 0.0]
            },
        );

        if is_marker_node {
            let node_anchor = resolve_node_world_anchor(node, target.twin_doc);
            let vertical = node_extra_str(node, &["mark-text-arrangement"])
                .is_some_and(|s| s.eq_ignore_ascii_case("vertical"));
            let bold = node_extra_bool(node, &["mark-text-bold"], false);
            let text_offset = node_extra_vec2(node, &["mark-text-offset"], [0.0, -24.0]);
            let show_text =
                node_extra_bool(node, &["showText", "show-text", "mark-show-text"], true);
            let follow_text = show_text && node_extra_bool(node, &["mark-follow-text"], true);
            let avoid_text_overlap = node_extra_bool(node, &["mark-avoid-text-overlap"], false);
            let cfg = resolve_marker_config(node, &target.twin_doc.scene_settings.world_origin);
            let validated = deduplicate_marker_keys(&cfg.items, 0, &node.id);
            let items = resolve_effective_marker_items(node, &validated.items);
            let (eff_w, eff_h) = resolve_marker_billboard_size(node, &cfg, plot_scale);
            let item_rot = Quat::from_euler(
                EulerRot::YXZ,
                cfg.mark_rot_deg[1].to_radians(),
                cfg.mark_rot_deg[0].to_radians(),
                cfg.mark_rot_deg[2].to_radians(),
            );
            let default_state = cfg.states.first();

            let cluster_enabled = node_extra_bool(
                node,
                &["cluster-enable", "clusterEnable", "enableCluster"],
                false,
            ) || items.len() >= 12;

            let follow_lookup = follow_mesh_lookup.get_or_insert_with(|| {
                crate::plotting::markers::FollowMeshLookup::new(target.twin_doc)
            });

            for item in &items {
                let follow_off = follow_lookup.resolve_offset(node, &item.key, node_anchor);
                let world_pt = node_anchor
                    + resolve_marker_item_local_pos(
                        item,
                        &target.twin_doc.scene_settings.world_origin,
                        cfg.mark_offset + follow_off,
                    );
                if !world_pt.is_finite() {
                    continue;
                }
                let dist = cam_pos.distance(world_pt);
                if cfg.lod_distance > 0.0 && dist > cfg.lod_distance {
                    continue;
                }
                let Some([lx, ly]) = project_world_to_viewport(
                    world_pt.into(),
                    target.camera_pose,
                    &proj_params,
                    vp_wh,
                ) else {
                    // Behind camera / invalid clip plane: cleanly omit 2D label & TwoDFollow popup.
                    continue;
                };
                let up_vec = match cfg.billboard_mode {
                    MarkerBillboardMode::FaceSky => Vec3::new(0.0, 0.0, -eff_h),
                    MarkerBillboardMode::FaceCameraY | MarkerBillboardMode::FaceCameraAll => {
                        Vec3::new(0.0, eff_h, 0.0)
                    }
                    MarkerBillboardMode::Normal => {
                        let rot = if cfg.towards_to_earth {
                            orientation_towards_earth(world_pt, item_rot)
                        } else {
                            item_rot
                        };
                        rot * Vec3::new(0.0, eff_h, 0.0)
                    }
                };
                let screen_top_xy = project_world_to_viewport(
                    (world_pt + up_vec).into(),
                    target.camera_pose,
                    &proj_params,
                    vp_wh,
                );
                let hit_radius_px = project_world_to_viewport(
                    (world_pt + cam_right * (eff_w * 0.5)).into(),
                    target.camera_pose,
                    &proj_params,
                    vp_wh,
                )
                .map_or(18.0, |[rx, ry]| (rx - lx).hypot(ry - ly))
                .clamp(18.0, 120.0);

                hit_candidates.push(OverlayMarkerHitCandidate {
                    node_id: node.id.clone(),
                    item_key: item.key.clone(),
                    screen_xy: [lx, ly],
                    screen_top_xy,
                    hit_radius_px,
                    simultaneous_select: cfg.simultaneous_select,
                    click_to_deselect: cfg.click_to_deselect,
                    disable_click: cfg.disable_click,
                    popup_panel_uid: item.popup_panel_uid.clone(),
                });

                let st = cfg
                    .states
                    .iter()
                    .find(|s| s.state_id == item.state_id)
                    .or(default_state);
                let text = if !follow_text {
                    String::new()
                } else if !item.name.is_empty() {
                    item.name.clone()
                } else {
                    st.map(|s| s.label.clone()).unwrap_or_default()
                };
                let text_color = color32_from_hex(
                    st.map_or("#ffffff", |s| s.text_color.as_str()),
                    Color32::WHITE,
                );
                let font_size = st
                    .map(|s| s.text_size)
                    .unwrap_or_else(|| {
                        node_extra_f32(
                            node,
                            &["mark-text-font-size", "mark-text-font-size-v1"],
                            14.0,
                        )
                    })
                    .clamp(9.0, 48.0);

                let popup = resolve_marker_popup(node, item.popup_panel_uid.as_deref());

                draw_items.push(LabelDrawItem {
                    node_id: node.id.clone(),
                    item_key: Some(item.key.clone()),
                    anchor_px: [target.vp_rect.left() + lx, target.vp_rect.top() + ly],
                    text,
                    text_color,
                    font_size,
                    vertical,
                    bold,
                    offset_2d: text_offset,
                    hide_unselected_on_select: cfg.hide_unselected_on_select,
                    popup,
                    has_panel_size_3d: node.extra_props.contains_key("panel-size-3D")
                        || node.extra_props.contains_key("mark-panel-size-3D"),
                    line_enabled,
                    line_color,
                    line_pos: line_pos.to_owned(),
                    popup_offset_2d,
                    cam_dist: dist,
                    depth_m: (world_pt - cam_pos).dot(cam_fwd).max(0.1),
                    cluster_enabled,
                    avoid_text_overlap,
                });
            }
        } else if let Some(popup) = &node.popup
            && popup.enabled
        {
            let base_anchor = state
                .live_node_positions
                .get(&node.id)
                .copied()
                .map(Vec3::from_array)
                .or_else(|| {
                    state.node_world_bounds.get(&node.id).map(|b| {
                        Vec3::new(
                            b.center[0],
                            b.center[1] + b.size[1].abs() * 0.5,
                            b.center[2],
                        )
                    })
                })
                .unwrap_or_else(|| resolve_node_world_anchor(node, target.twin_doc));
            let world_pt = base_anchor + Vec3::from_array(popup.offset);
            let depth_m = (world_pt - cam_pos).dot(cam_fwd);
            let anchor_px = if popup.mode == TwinPopupMode::TwoDFixed {
                [
                    target.vp_rect.left() + 24.0 + popup_offset_2d[0],
                    target.vp_rect.top() + 24.0 + popup_offset_2d[1],
                ]
            } else {
                if depth_m <= 0.05 {
                    continue;
                }
                let Some([lx, ly]) = project_world_to_viewport(
                    world_pt.into(),
                    target.camera_pose,
                    &proj_params,
                    vp_wh,
                ) else {
                    continue;
                };
                [target.vp_rect.left() + lx, target.vp_rect.top() + ly]
            };
            draw_items.push(LabelDrawItem {
                node_id: node.id.clone(),
                item_key: None,
                anchor_px,
                text: node_extra_str(node, &["__lua_badge_text"])
                    .unwrap_or("")
                    .to_owned(),
                text_color: color32_from_hex(
                    node_extra_str(node, &["mark-text-color"]).unwrap_or("#ffffff"),
                    Color32::WHITE,
                ),
                font_size: node_extra_f32(
                    node,
                    &["mark-text-font-size", "mark-text-font-size-v1"],
                    13.0,
                )
                .clamp(9.0, 48.0),
                vertical: false,
                bold: false,
                offset_2d: [0.0, 0.0],
                hide_unselected_on_select: false,
                popup: Some(popup.clone()),
                has_panel_size_3d: node.extra_props.contains_key("panel-size-3D"),
                line_enabled,
                line_color,
                line_pos: line_pos.to_owned(),
                popup_offset_2d,
                cam_dist: cam_pos.distance(world_pt),
                depth_m: depth_m.max(0.1),
                cluster_enabled: false,
                avoid_text_overlap: false,
            });
        } else if let Some(badge_text) = node_extra_str(node, &["__lua_badge_text"])
            && !badge_text.is_empty()
        {
            let base_anchor = state
                .live_node_positions
                .get(&node.id)
                .copied()
                .map(Vec3::from_array)
                .or_else(|| {
                    state.node_world_bounds.get(&node.id).map(|b| {
                        Vec3::new(
                            b.center[0],
                            b.center[1] + b.size[1].abs() * 0.5,
                            b.center[2],
                        )
                    })
                })
                .unwrap_or_else(|| resolve_node_world_anchor(node, target.twin_doc));
            let depth_m = (base_anchor - cam_pos).dot(cam_fwd);
            if depth_m <= 0.05 {
                continue;
            }
            let Some([lx, ly]) = project_world_to_viewport(
                base_anchor.into(),
                target.camera_pose,
                &proj_params,
                vp_wh,
            ) else {
                continue;
            };
            let text_color = color32_from_hex(
                node_extra_str(node, &["mark-text-color"]).unwrap_or("#ffffff"),
                Color32::WHITE,
            );
            let font_size = node_extra_f32(
                node,
                &["mark-text-font-size", "mark-text-font-size-v1"],
                14.0,
            )
            .clamp(9.0, 48.0);
            let text_offset = node_extra_vec2(node, &["mark-text-offset"], [0.0, -24.0]);
            draw_items.push(LabelDrawItem {
                node_id: node.id.clone(),
                item_key: None,
                anchor_px: [target.vp_rect.left() + lx, target.vp_rect.top() + ly],
                text: badge_text.to_owned(),
                text_color,
                font_size,
                vertical: false,
                bold: node_extra_bool(node, &["mark-text-bold"], false),
                offset_2d: text_offset,
                hide_unselected_on_select: false,
                popup: None,
                has_panel_size_3d: false,
                line_enabled: false,
                line_color,
                line_pos: line_pos.to_owned(),
                popup_offset_2d,
                cam_dist: cam_pos.distance(base_anchor),
                depth_m: depth_m.max(0.1),
                cluster_enabled: false,
                avoid_text_overlap: false,
            });
        }
    }
    drop(follow_mesh_lookup);

    let mut occupied_label_rects = marker_board_obstacles(&state.doc, transform, &target);
    let panel_count = occupied_label_rects.len();
    let local_pointer = pointer.and_then(|pos| {
        (target.vp_rect.contains(pos) && !occupied_label_rects.iter().any(|r| r.contains(pos)))
            .then_some([pos.x - target.vp_rect.left(), pos.y - target.vp_rect.top()])
    });

    // Pressed labels and billboards may have moved before this pass. Keep the
    // item the user clicked if it still exists, without dropping other hit shapes.
    let previous_hit = pointer.and_then(|pos| {
        if clicked {
            state.marker_at(target.layer_id, pos.x, pos.y)
        } else {
            state
                .marker_label_at(target.layer_id, pos.x, pos.y)
                .map(|label| (label.node_id.as_str(), label.item_key.as_str()))
        }
    });
    let (candidates, marker_pointer) = match (previous_hit, local_pointer) {
        (Some((node_id, key)), Some(_)) => {
            let current = hit_candidates
                .iter()
                .find(|item| item.node_id == node_id && item.item_key == key);
            match current {
                Some(item) => (std::slice::from_ref(item), Some(item.screen_xy)),
                None => (&[][..], None),
            }
        }
        _ => (hit_candidates.as_slice(), local_pointer),
    };

    let mut emitted_events = Vec::new();
    let mut interaction_snap: OverlayInteractionSnapshot<'_> = step_surface_triggers_and_markers(
        &SurfaceTriggerInput {
            scope_key: &scope_key_buf,
            layer_id: target.layer_id,
            twin_doc: target.twin_doc,
            camera_pose: target.camera_pose,
            proj_params: &proj_params,
            viewport_wh: vp_wh,
            local_pointer: marker_pointer,
            clicked_this_frame: clicked && marker_pointer.is_some(),
            now_ms,
            marker_candidates: candidates,
            node_bounds: &state.node_world_bounds,
            selected_markers: &state.selected_markers,
        },
        &mut emitted_events,
    );
    let active_sel_nodes: Vec<String> = if target.layer_id.is_empty() {
        if state.doc.mode == RenderMode::Editor {
            state.doc.selected_ids.clone()
        } else {
            state.scene_selection_ids()
        }
    } else {
        state.embedded_selection_for(target.layer_id)
    };
    let active_hover_node: Option<String> = if target.layer_id.is_empty() {
        if state.doc.mode == RenderMode::Editor {
            state.overlay.hovered_id.clone()
        } else {
            state.scene_hover_id()
        }
    } else {
        state.embedded_hover_for(target.layer_id)
    };
    interaction_snap.selected_node_ids = active_sel_nodes;
    interaction_snap.hovered_node_id = active_hover_node;

    let painter = ctx
        .layer_painter(LayerId::new(
            egui::Order::Foreground,
            egui::Id::new("plotting-2d-overlay"),
        ))
        .with_clip_rect(target.vp_rect);

    paint_3d_editor_scene_fx_helpers(&painter, state, &target, &proj_params);
    let poi_click = paint_map3d_persistent_region_labels(
        &painter,
        state,
        &target,
        &proj_params,
        &interaction_snap,
        clicked,
    );
    let legend_click = paint_map3d_legend_hud(&painter, state, &target, clicked);
    let need_owned_layer_id = poi_click.is_some()
        || legend_click.is_some()
        || !hit_candidates.is_empty()
        || (clicked && local_pointer.is_some());
    let legend_target_layer_id = if need_owned_layer_id {
        target.layer_id.to_owned()
    } else {
        String::new()
    };

    let mut label_hits = Vec::new();
    let mut cluster_buckets: HashMap<(i32, i32), ([f32; 2], u32)> = HashMap::new();
    let mut bound_popup_jobs: Vec<BoundPopupPaintJob> = Vec::new();
    let mut fallback_popup_jobs: Vec<FallbackPopupPaintJob> = Vec::new();
    let target_vp_rect = target.vp_rect;
    let board_label_scale = marker_label_scale(transform, !target.layer_id.is_empty());

    for item in &draw_items {
        if item.hide_unselected_on_select
            && let Some(sel) = interaction_snap.selected_by_node.get(&item.node_id)
            && !sel.is_empty()
            && item
                .item_key
                .as_deref()
                .is_some_and(|k| !sel.iter().any(|s| s == k))
        {
            continue;
        }

        let anchor = pos2(item.anchor_px[0], item.anchor_px[1]);
        let panels = &occupied_label_rects[..panel_count];
        if item.avoid_text_overlap && !marker_anchor_visible(anchor, target_vp_rect, panels) {
            continue;
        }
        let is_selected = item.item_key.as_deref().is_some_and(|k| {
            interaction_snap
                .selected_by_node
                .get(&item.node_id)
                .is_some_and(|sel| sel.iter().any(|s| s == k))
        });

        if item.cluster_enabled && !is_selected && item.cam_dist > 35.0 {
            let cell_px = 72.0_f32;
            let gx = ((anchor.x - target.vp_rect.left()) / cell_px).floor() as i32;
            let gy = ((anchor.y - target.vp_rect.top()) / cell_px).floor() as i32;
            let entry = cluster_buckets.entry((gx, gy)).or_insert(([0.0, 0.0], 0));
            entry.0[0] += anchor.x;
            entry.0[1] += anchor.y;
            entry.1 += 1;
            if entry.1 >= 2 {
                continue;
            }
        }

        if is_selected && item.popup.is_none() {
            let sel_col = Color32::from_rgb(0xfb, 0xbf, 0x24);
            painter.circle_stroke(anchor, 16.0, Stroke::new(2.5, sel_col));
            painter.circle_stroke(
                anchor,
                22.0,
                Stroke::new(1.5, Color32::from_rgba_unmultiplied(0xfb, 0xbf, 0x24, 160)),
            );
        }

        if !item.text.is_empty() {
            let scale = if item.avoid_text_overlap {
                board_label_scale
            } else {
                1.0
            };
            let label_pos = anchor + vec2(item.offset_2d[0], item.offset_2d[1]) * scale;
            let rendered_text = if item.vertical {
                item.text
                    .chars()
                    .map(|ch| ch.to_string())
                    .collect::<Vec<_>>()
                    .join("\n")
            } else {
                item.text.clone()
            };
            let font = FontId::proportional(item.font_size * scale);
            let bg_pad = if item.avoid_text_overlap {
                9.0 * scale
            } else if item.bold {
                6.0
            } else {
                4.0
            };
            let galley =
                painter.layout_no_wrap(rendered_text.clone(), font.clone(), item.text_color);
            let vertical_pad = if item.avoid_text_overlap {
                10.0 * scale
            } else {
                4.0
            };
            let label_rect =
                Rect::from_center_size(label_pos, galley.size() + vec2(bg_pad * 2.0, vertical_pad));
            let placement = if item.avoid_text_overlap {
                place_marker_label(label_rect, target_vp_rect, &occupied_label_rects).or_else(
                    || {
                        (is_selected && !panels.iter().any(|r| r.intersects(label_rect)))
                            .then_some(label_rect)
                    },
                )
            } else {
                let overlaps = occupied_label_rects[panel_count..]
                    .iter()
                    .any(|r| r.expand(2.0).intersects(label_rect));
                (is_selected || !overlaps).then_some(label_rect)
            };
            if let Some(label_rect) = placement {
                let label_pos = label_rect.center();
                if item.avoid_text_overlap && !label_rect.contains(anchor) {
                    painter.line_segment(
                        [anchor, label_rect.clamp(anchor)],
                        Stroke::new(1.0, item.text_color),
                    );
                    painter.circle_filled(anchor, 2.5 * scale, item.text_color);
                }
                occupied_label_rects.push(label_rect);
                if item.avoid_text_overlap
                    && let Some(key) = &item.item_key
                {
                    label_hits.push(MarkerLabelHit {
                        layer_id: target.layer_id.to_owned(),
                        node_id: item.node_id.clone(),
                        item_key: key.clone(),
                        rect: label_rect,
                    });
                    let accent = if is_selected {
                        Color32::from_rgb(0xfb, 0xbf, 0x24)
                    } else {
                        item.text_color
                    };
                    painter.rect(
                        label_rect,
                        CornerRadius::same((4.0 * scale).round() as u8),
                        Color32::from_rgba_unmultiplied(4, 22, 37, 235),
                        Stroke::new(if is_selected { 1.5 } else { 0.75 }, accent),
                        StrokeKind::Inside,
                    );
                } else if is_selected && item.popup.is_none() {
                    painter.rect(
                        label_rect,
                        CornerRadius::same(3),
                        Color32::from_rgba_unmultiplied(15, 23, 42, 215),
                        Stroke::new(1.5, Color32::from_rgb(0xfb, 0xbf, 0x24)),
                        StrokeKind::Inside,
                    );
                } else {
                    painter.rect_filled(
                        label_rect,
                        CornerRadius::same(3),
                        Color32::from_rgba_unmultiplied(15, 23, 42, 185),
                    );
                }
                painter.text(
                    label_pos,
                    Align2::CENTER_CENTER,
                    rendered_text,
                    font,
                    item.text_color,
                );
            }
        }

        let editor_selected_for_panel_preview = state.doc.mode == RenderMode::Editor
            && item
                .popup
                .as_ref()
                .is_some_and(|p| p.enabled && p.panel_uid.is_some())
            && interaction_snap.selected_node_ids.iter().any(|sel_id| {
                sel_id == &item.node_id
                    || target.twin_doc.nodes.iter().any(|n| {
                        n.id == *sel_id && n.parent_id.as_deref() == Some(item.node_id.as_str())
                    })
            });

        if let Some(popup) = &item.popup
            && !state.is_popup_dismissed(&scope_key_buf, &item.node_id, item.item_key.as_deref())
            && (editor_selected_for_panel_preview
                || is_popup_visible_for_item(
                    popup,
                    &item.node_id,
                    item.item_key.as_deref(),
                    &interaction_snap,
                ))
        {
            let bound_tree = popup
                .panel_uid
                .as_deref()
                .and_then(|uid| find_bound_popup_tree(&state.doc, uid));
            let bound_orig_size = bound_tree.as_ref().map(|(bw, bh, root, _)| {
                let r = layer_rect_on_board(root, *bw, *bh);
                [r.w.max(1.0), r.h.max(1.0)]
            });
            let popup_rect = compute_floating_popup_rect(
                popup,
                anchor,
                target_vp_rect,
                &proj_params,
                item.depth_m,
                item.popup_offset_2d,
                item.has_panel_size_3d,
                bound_orig_size,
            );
            if let Some((board_w, board_h, root_layer, descendants)) = bound_tree {
                bound_popup_jobs.push(BoundPopupPaintJob {
                    scope_key: scope_key_buf.clone(),
                    node_id: item.node_id.clone(),
                    item_key: item.item_key.clone(),
                    anchor,
                    popup_rect,
                    depth_m: item.depth_m,
                    line_enabled: item.line_enabled,
                    line_color: item.line_color,
                    line_pos: item.line_pos.clone(),
                    board_w,
                    board_h,
                    root_layer,
                    descendants,
                    mode: popup.mode,
                });
            } else {
                let matched_node = target.twin_doc.nodes.iter().find(|n| n.id == item.node_id);
                let resolved_label = popup
                    .panel_uid
                    .as_deref()
                    .map(|uid| {
                        matched_node
                            .and_then(|n| {
                                node_extra_str(n, &["panelPreviewLabel", "mark-panel-label"])
                            })
                            .unwrap_or(uid)
                            .to_owned()
                    })
                    .unwrap_or_default();
                let title = item
                    .item_key
                    .as_deref()
                    .filter(|_| !item.text.is_empty())
                    .map(|_| item.text.as_str())
                    .or_else(|| {
                        matched_node.and_then(|n| match n.extra_props.get("mapSubRegionName") {
                            Some(TwinPropValue::Str(s)) if !s.trim().is_empty() => Some(s.as_str()),
                            _ => (!n.name.is_empty()).then_some(n.name.as_str()),
                        })
                    })
                    .unwrap_or(&item.node_id)
                    .to_owned();
                let metric_line: Option<String> = matched_node.and_then(|n| {
                    let val_str = match n.extra_props.get("dataMetricValue") {
                        Some(TwinPropValue::Float(v)) if v.is_finite() => Some(format!("{v:.2}")),
                        Some(TwinPropValue::Int(v)) => Some(v.to_string()),
                        Some(TwinPropValue::Str(s)) if !s.trim().is_empty() => Some(s.clone()),
                        _ => None,
                    }?;
                    let label = match n.extra_props.get("dataMetricLabel") {
                        Some(TwinPropValue::Str(s)) if !s.trim().is_empty() => s.as_str(),
                        _ => "指标",
                    };
                    Some(format!("{label}: {val_str}"))
                });
                let summary_line: Option<String> =
                    matched_node.and_then(|n| match n.extra_props.get("dataPopupSummary") {
                        Some(TwinPropValue::Str(s)) if !s.trim().is_empty() => Some(s.clone()),
                        _ => None,
                    });
                fallback_popup_jobs.push(FallbackPopupPaintJob {
                    node_id: item.node_id.clone(),
                    item_key: item.item_key.clone(),
                    anchor,
                    popup_rect,
                    depth_m: item.depth_m,
                    line_enabled: item.line_enabled || editor_selected_for_panel_preview,
                    line_color: item.line_color,
                    line_pos: item.line_pos.clone(),
                    mode: popup.mode,
                    size: popup.size,
                    panel_uid: popup.panel_uid.clone(),
                    resolved_label,
                    title,
                    metric_line,
                    summary_line,
                });
            }
        }
    }

    let next_hovered_marker = interaction_snap.hovered_marker.clone();

    // Distance-sort fallback popups back-to-front (farthest first, closest on top).
    fallback_popup_jobs.sort_by(|a, b| {
        b.depth_m
            .partial_cmp(&a.depth_m)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    for job in &fallback_popup_jobs {
        if job.line_enabled && job.mode != TwinPopupMode::TwoDFixed {
            let target_pt = match job.line_pos.as_str() {
                "leftBottom" => job.popup_rect.left_bottom(),
                "rightBottom" => job.popup_rect.right_bottom(),
                _ => pos2(job.popup_rect.center().x, job.popup_rect.bottom()),
            };
            painter.line_segment([job.anchor, target_pt], Stroke::new(1.5, job.line_color));
            painter.circle_filled(job.anchor, 3.0, job.line_color);
        }
        if let Some(panel_uid) = job.panel_uid.as_deref() {
            if state.doc.mode == RenderMode::Editor {
                let mode_tag = match job.mode {
                    TwinPopupMode::ThreeDFollow => "3D空间跟随",
                    TwinPopupMode::TwoDFixed => "2D屏幕固定",
                    TwinPopupMode::TwoDFollow => "2D屏幕跟随",
                };
                let cyan = Color32::from_rgb(0x22, 0xd3, 0xee);
                painter.rect(
                    job.popup_rect,
                    CornerRadius::same(5),
                    Color32::from_rgba_unmultiplied(12, 20, 36, 212),
                    Stroke::new(1.2, Color32::from_rgba_unmultiplied(34, 211, 238, 175)),
                    StrokeKind::Inside,
                );
                let header_h = (22.0_f32).min(job.popup_rect.height() * 0.45);
                let header_rect = Rect::from_min_size(
                    job.popup_rect.left_top(),
                    vec2(job.popup_rect.width(), header_h),
                );
                painter.rect_filled(
                    header_rect,
                    CornerRadius {
                        nw: 5,
                        ne: 5,
                        sw: 0,
                        se: 0,
                    },
                    Color32::from_rgba_unmultiplied(14, 165, 233, 52),
                );
                let brk = (9.0_f32)
                    .min(job.popup_rect.width() * 0.2)
                    .min(job.popup_rect.height() * 0.2);
                let bs = Stroke::new(1.8, cyan);
                let lt = job.popup_rect.left_top();
                let rt = job.popup_rect.right_top();
                let lb = job.popup_rect.left_bottom();
                let rb = job.popup_rect.right_bottom();
                painter.line_segment([lt, lt + vec2(brk, 0.0)], bs);
                painter.line_segment([lt, lt + vec2(0.0, brk)], bs);
                painter.line_segment([rt, rt + vec2(-brk, 0.0)], bs);
                painter.line_segment([rt, rt + vec2(0.0, brk)], bs);
                painter.line_segment([lb, lb + vec2(brk, 0.0)], bs);
                painter.line_segment([lb, lb + vec2(0.0, -brk)], bs);
                painter.line_segment([rb, rb + vec2(-brk, 0.0)], bs);
                painter.line_segment([rb, rb + vec2(0.0, -brk)], bs);

                painter.text(
                    job.popup_rect.left_top() + vec2(8.0, 4.0),
                    Align2::LEFT_TOP,
                    format!("2D弹窗预览 · {}", job.resolved_label),
                    FontId::proportional(11.5),
                    cyan,
                );
                if job.popup_rect.height() >= 44.0 {
                    painter.text(
                        job.popup_rect.center() + vec2(0.0, 4.0),
                        Align2::CENTER_CENTER,
                        format!("{:.0}×{:.0} · {mode_tag}", job.size[0], job.size[1]),
                        FontId::proportional(11.0),
                        Color32::from_rgb(0xe2, 0xe8, 0xf0),
                    );
                }
                if job.popup_rect.height() >= 68.0 {
                    painter.text(
                        pos2(job.popup_rect.center().x, job.popup_rect.bottom() - 8.0),
                        Align2::CENTER_BOTTOM,
                        format!("ID: {panel_uid}"),
                        FontId::monospace(9.5),
                        Color32::from_rgb(0x94, 0xa3, 0xb8),
                    );
                }
            }
        } else {
            let _ = (&job.node_id, &job.item_key);
            painter.rect(
                job.popup_rect,
                CornerRadius::same(6),
                Color32::from_rgba_unmultiplied(15, 23, 42, 228),
                Stroke::new(1.2, job.line_color),
                StrokeKind::Inside,
            );
            painter.text(
                job.popup_rect.left_top() + vec2(10.0, 9.0),
                Align2::LEFT_TOP,
                &job.title,
                FontId::proportional(13.5),
                Color32::WHITE,
            );
            if let Some(metric) = &job.metric_line {
                painter.text(
                    job.popup_rect.left_top() + vec2(10.0, 29.0),
                    Align2::LEFT_TOP,
                    metric,
                    FontId::proportional(12.0),
                    Color32::from_rgb(0x38, 0xbd, 0xf8),
                );
            }
            if let Some(summary) = &job.summary_line {
                painter.text(
                    job.popup_rect.left_top() + vec2(10.0, 48.0),
                    Align2::LEFT_TOP,
                    summary,
                    FontId::proportional(11.0),
                    Color32::from_rgb(0xcb, 0xd5, 0xe1),
                );
            }
        }
    }

    for &(sum_xy, count) in cluster_buckets.values() {
        if count < 2 {
            continue;
        }
        let center = pos2(sum_xy[0] / count as f32, sum_xy[1] / count as f32);
        let radius = (13.0 + (count as f32).ln() * 3.0).clamp(14.0, 24.0);
        painter.circle_filled(
            center,
            radius + 3.0,
            Color32::from_rgba_unmultiplied(14, 165, 233, 55),
        );
        painter.circle(
            center,
            radius,
            Color32::from_rgba_unmultiplied(15, 23, 42, 230),
            Stroke::new(1.8, Color32::from_rgb(56, 189, 248)),
        );
        painter.text(
            center,
            Align2::CENTER_CENTER,
            count.to_string(),
            FontId::proportional(11.5),
            Color32::WHITE,
        );
    }

    for entry in &state.gis_vector_labels {
        if entry.text.is_empty() {
            continue;
        }
        let proj =
            state.active_projection_params([target.vp_rect.width(), target.vp_rect.height()]);
        if let Some([lx, ly]) = project_world_to_viewport(
            [entry.world_pos.x, entry.world_pos.y, entry.world_pos.z],
            target.camera_pose,
            &proj,
            [target.vp_rect.width(), target.vp_rect.height()],
        ) {
            let anchor = pos2(target.vp_rect.left() + lx, target.vp_rect.top() + ly);
            let srgba = entry.color.to_srgba();
            let text_col = Color32::from_rgba_unmultiplied(
                (srgba.red * 255.0) as u8,
                (srgba.green * 255.0) as u8,
                (srgba.blue * 255.0) as u8,
                (srgba.alpha * 255.0) as u8,
            );
            let galley =
                painter.layout_no_wrap(entry.text.clone(), FontId::proportional(12.0), text_col);
            let pad = vec2(6.0, 3.0);
            let pill = Rect::from_center_size(anchor - vec2(0.0, 12.0), galley.size() + pad * 2.0);
            painter.rect(
                pill,
                CornerRadius::same(4),
                Color32::from_rgba_unmultiplied(15, 23, 42, 200),
                Stroke::new(1.0, text_col.gamma_multiply(0.75)),
                StrokeKind::Inside,
            );
            painter.galley(pill.left_top() + pad, galley, text_col);
        }
    }

    if state.hovered_marker != next_hovered_marker {
        state.hovered_marker = next_hovered_marker;
    }

    if !bound_popup_jobs.is_empty() {
        // Plan B: Painter's algorithm — draw farthest popups first, closest popups on top.
        bound_popup_jobs.sort_by(|a, b| {
            b.depth_m
                .partial_cmp(&a.depth_m)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        let popup_layer_id = LayerId::new(
            egui::Order::Foreground,
            egui::Id::new("plotting-2d-overlay"),
        );
        let unclipped_popup = ctx
            .layer_painter(popup_layer_id)
            .with_clip_rect(target_vp_rect);
        let allow_interact = state.doc.mode != RenderMode::Editor;
        let editor_hovered_layer_owned = state.overlay.hovered_id.clone();
        let mut close_hits: Vec<PopupCloseHitRect> = Vec::new();

        for job in &bound_popup_jobs {
            if !job.popup_rect.intersects(target_vp_rect) {
                continue;
            }
            if job.line_enabled && job.mode != TwinPopupMode::TwoDFixed {
                let target_pt = match job.line_pos.as_str() {
                    "leftBottom" => job.popup_rect.left_bottom(),
                    "rightBottom" => job.popup_rect.right_bottom(),
                    _ => pos2(job.popup_rect.center().x, job.popup_rect.bottom()),
                };
                unclipped_popup
                    .line_segment([job.anchor, target_pt], Stroke::new(1.5, job.line_color));
                unclipped_popup.circle_filled(job.anchor, 3.0, job.line_color);
            }

            let orig_rect = layer_rect_on_board(&job.root_layer, job.board_w, job.board_h);
            let orig_w = orig_rect.w.max(1.0);
            let orig_h = orig_rect.h.max(1.0);
            let sx = job.popup_rect.width() / orig_w;
            let sy = job.popup_rect.height() / orig_h;
            let scale = sx.min(sy).clamp(0.15, 4.0);
            let root_alpha = if job.root_layer.style.opacity.is_finite() {
                job.root_layer.style.opacity.clamp(0.0, 1.0)
            } else {
                1.0
            };

            let popup_clip = job.popup_rect.intersect(target_vp_rect);
            if !popup_clip.is_positive() {
                continue;
            }
            let popup_painter = ctx.layer_painter(popup_layer_id).with_clip_rect(popup_clip);

            {
                let mut render_data = RenderContextData {
                    charts: &state.charts,
                    controls: &state.controls,
                    media: &state.media,
                    kits: &state.kits,
                    media_runtimes: &state.media_runtimes,
                    media_views: &mut state.media_views,
                    textures: &state.textures,
                    chart_interactions: &mut state.chart_interactions,
                    pointer_press,
                    pointer,
                    editor_hovered_layer: editor_hovered_layer_owned.as_deref(),
                    clicked,
                    primary_down: state.primary_pointer_down,
                    double_clicked: false,
                    map2d_editing_layer_id: None,
                    elapsed_sec,
                    unix_time_sec,
                    projected_3d_boxes: &[],
                    projected_3d_gizmo: None,
                    hud_3d: None,
                    widget_events,
                    #[cfg(feature = "map2d")]
                    map2d: Some(&mut state.map2d),
                };
                let popup_click_outside =
                    allow_interact && clicked && pointer.is_some_and(|pt| !popup_clip.contains(pt));
                let popup_top_occluder: Option<usize> = if allow_interact
                    && clicked
                    && !popup_click_outside
                {
                    pointer.and_then(|pt| {
                        job.descendants
                            .iter()
                            .enumerate()
                            .rev()
                            .find_map(|(idx, child)| {
                                if child.hidden
                                    || child.widget_config.mouse_through
                                    || state.kits.get(&child.id).is_some_and(|k| k.pass_through)
                                {
                                    return None;
                                }
                                let child_alpha = if child.style.opacity.is_finite() {
                                    child.style.opacity.clamp(0.0, 1.0) * root_alpha
                                } else {
                                    root_alpha
                                };
                                if child_alpha <= 0.005 {
                                    return None;
                                }
                                let child_orig =
                                    layer_rect_on_board(child, job.board_w, job.board_h);
                                let child_rect = Rect::from_min_size(
                                    pos2(
                                        job.popup_rect.left() + (child_orig.x - orig_rect.x) * sx,
                                        job.popup_rect.top() + (child_orig.y - orig_rect.y) * sy,
                                    ),
                                    vec2(
                                        (child_orig.w * sx).max(1.0),
                                        (child_orig.h * sy).max(1.0),
                                    ),
                                );
                                let child_clip = child_rect.intersect(popup_clip);
                                if !child_clip.is_positive() {
                                    return None;
                                }
                                let rotation = egui::emath::Rot2::from_angle(
                                    -child.style.rotation_deg.to_radians(),
                                );
                                let local_pt =
                                    child_rect.center() + rotation * (pt - child_rect.center());
                                let hits = if let Some(media) = state.media.get(&child.id) {
                                    let draw_rect =
                                        digitaltwin_widgets::components::foreshorten_3d_rect(
                                            child_rect,
                                            child.style.rotate_x_deg,
                                            child.style.rotate_y_deg,
                                        );
                                    draw_rect.contains(local_pt)
                                        || digitaltwin_media::paint::hit_test_outside_controls(
                                            media, draw_rect, scale, local_pt,
                                        )
                                        || (state.kits.contains_key(&child.id)
                                            && child_rect.contains(local_pt))
                                } else {
                                    child_rect.contains(local_pt)
                                };
                                hits.then_some(idx)
                            })
                    })
                } else {
                    None
                };
                render_data.clicked =
                    clicked && !popup_click_outside && popup_top_occluder.is_none();
                draw_layer_widget(
                    &popup_painter,
                    &unclipped_popup,
                    &job.root_layer,
                    job.popup_rect,
                    scale,
                    root_alpha,
                    allow_interact,
                    &mut render_data,
                );
                for (child_idx, child) in job.descendants.iter().enumerate() {
                    if child.hidden {
                        continue;
                    }
                    let child_orig = layer_rect_on_board(child, job.board_w, job.board_h);
                    let child_rect = Rect::from_min_size(
                        pos2(
                            job.popup_rect.left() + (child_orig.x - orig_rect.x) * sx,
                            job.popup_rect.top() + (child_orig.y - orig_rect.y) * sy,
                        ),
                        vec2((child_orig.w * sx).max(1.0), (child_orig.h * sy).max(1.0)),
                    );
                    let child_clip = child_rect.intersect(popup_clip);
                    if !child_clip.is_positive() {
                        continue;
                    }
                    let child_alpha = if child.style.opacity.is_finite() {
                        child.style.opacity.clamp(0.0, 1.0) * root_alpha
                    } else {
                        root_alpha
                    };
                    let child_painter =
                        ctx.layer_painter(popup_layer_id).with_clip_rect(child_clip);
                    render_data.clicked = clicked
                        && !popup_click_outside
                        && !popup_top_occluder.is_some_and(|top_idx| child_idx < top_idx);
                    draw_layer_widget(
                        &child_painter,
                        &unclipped_popup,
                        child,
                        child_rect,
                        scale,
                        child_alpha,
                        allow_interact,
                        &mut render_data,
                    );
                }
            }

            let ext_props = job.root_layer.node_ext.as_ref().map(|e| &e.extra_props);
            let show_close = ext_props
                .and_then(|p| p.get("close-btn-visible"))
                .is_none_or(|v| !matches!(v, TwinPropValue::Bool(false)));
            if show_close && job.popup_rect.width() >= 56.0 && job.popup_rect.height() >= 36.0 {
                let raw_size = ext_props
                    .and_then(|p| p.get("close-btn-size"))
                    .and_then(|v| match v {
                        TwinPropValue::Float(f) if f.is_finite() => Some(*f as f32),
                        TwinPropValue::Int(i) => Some(*i as f32),
                        _ => None,
                    })
                    .unwrap_or(15.0);
                let raw_off_x = ext_props
                    .and_then(|p| p.get("close-btn-offsetX"))
                    .and_then(|v| match v {
                        TwinPropValue::Float(f) if f.is_finite() => Some(*f as f32),
                        TwinPropValue::Int(i) => Some(*i as f32),
                        _ => None,
                    })
                    .unwrap_or(12.0);
                let raw_off_y = ext_props
                    .and_then(|p| p.get("close-btn-offsetY"))
                    .and_then(|v| match v {
                        TwinPropValue::Float(f) if f.is_finite() => Some(*f as f32),
                        TwinPropValue::Int(i) => Some(*i as f32),
                        _ => None,
                    })
                    .unwrap_or(7.0);
                let base_close_color = ext_props
                    .and_then(|p| p.get("close-btn-color"))
                    .and_then(|v| match v {
                        TwinPropValue::Str(s) => Some(s.as_str()),
                        _ => None,
                    })
                    .map_or(
                        Color32::from_rgba_unmultiplied(0x5b, 0x9a, 0xcc, 0xff),
                        |s| {
                            color32_from_hex(
                                s,
                                Color32::from_rgba_unmultiplied(0x5b, 0x9a, 0xcc, 0xff),
                            )
                        },
                    );

                let close_size = (raw_size * scale).clamp(8.5, 22.0);
                let off_x = (raw_off_x * sx).clamp(4.0, 24.0);
                let off_y = (raw_off_y * sy).clamp(3.0, 20.0);
                let close_rect = Rect::from_min_size(
                    pos2(
                        job.popup_rect.right() - off_x - close_size,
                        job.popup_rect.top() + off_y,
                    ),
                    vec2(close_size, close_size),
                );
                let hit_size = close_size.max(18.0);
                let hit_rect =
                    Rect::from_center_size(close_rect.center(), vec2(hit_size, hit_size));
                let hovered_close = pointer.is_some_and(|p| hit_rect.contains(p));
                let close_color = if hovered_close {
                    Color32::from_rgb(0xb8, 0xe4, 0xff)
                } else {
                    base_close_color
                };
                if hovered_close {
                    popup_painter.circle_filled(
                        close_rect.center(),
                        close_size * 0.65,
                        Color32::from_rgba_unmultiplied(91, 154, 204, 42),
                    );
                }
                let inset = close_size * 0.22;
                let stroke = Stroke::new((1.5 * scale).clamp(1.1, 2.2), close_color);
                popup_painter.line_segment(
                    [
                        pos2(close_rect.left() + inset, close_rect.top() + inset),
                        pos2(close_rect.right() - inset, close_rect.bottom() - inset),
                    ],
                    stroke,
                );
                popup_painter.line_segment(
                    [
                        pos2(close_rect.right() - inset, close_rect.top() + inset),
                        pos2(close_rect.left() + inset, close_rect.bottom() - inset),
                    ],
                    stroke,
                );
                close_hits.push(PopupCloseHitRect {
                    scope_key: job.scope_key.clone(),
                    node_id: job.node_id.clone(),
                    item_key: job.item_key.clone(),
                    rect: [
                        hit_rect.left(),
                        hit_rect.top(),
                        hit_rect.right(),
                        hit_rect.bottom(),
                    ],
                });
            }
        }
        // Hit-test frontmost (closest) popup's close button first.
        close_hits.reverse();
        state.popup_close_hit_rects = close_hits;
    }

    state.marker_label_hits = label_hits;
    if let Some((poi_node_id, marker_id, poi_name)) = poi_click {
        let already_sel = state
            .selected_markers
            .get(&poi_node_id)
            .is_some_and(|list| list.iter().any(|k| k == &marker_id));
        if already_sel {
            emitted_events.push(digitaltwin_protocol::CanvasEvent::MarkerDeselected {
                layer_id: legend_target_layer_id.clone(),
                node_id: poi_node_id,
                marker_id,
                marker_key: Some(poi_name),
            });
        } else {
            for (nid, list) in &state.selected_markers {
                if nid.starts_with("__map3d_viz_") {
                    for old_m in list {
                        if old_m.starts_with("poi:")
                            && !(nid == &poi_node_id && old_m == &marker_id)
                        {
                            emitted_events.push(
                                digitaltwin_protocol::CanvasEvent::MarkerDeselected {
                                    layer_id: legend_target_layer_id.clone(),
                                    node_id: nid.clone(),
                                    marker_id: old_m.clone(),
                                    marker_key: None,
                                },
                            );
                        }
                    }
                }
            }
            emitted_events.push(digitaltwin_protocol::CanvasEvent::MarkerClicked {
                layer_id: legend_target_layer_id.clone(),
                node_id: poi_node_id.clone(),
                marker_id: marker_id.clone(),
                marker_key: Some(poi_name.clone()),
                marker_state: Some("click".to_owned()),
            });
            emitted_events.push(digitaltwin_protocol::CanvasEvent::MarkerSelected {
                layer_id: legend_target_layer_id.clone(),
                node_id: poi_node_id,
                marker_id,
                marker_key: Some(poi_name),
                marker_state: Some("select".to_owned()),
            });
        }
    } else if clicked && local_pointer.is_some() && legend_click.is_none() {
        for (nid, list) in &state.selected_markers {
            if nid.starts_with("__map3d_viz_") {
                for old_m in list {
                    if old_m.starts_with("poi:") {
                        emitted_events.push(digitaltwin_protocol::CanvasEvent::MarkerDeselected {
                            layer_id: legend_target_layer_id.clone(),
                            node_id: nid.clone(),
                            marker_id: old_m.clone(),
                            marker_key: None,
                        });
                    }
                }
            }
        }
    }

    if let Some((root_id, bucket_idx, node_ids)) = legend_click {
        let same_active = state
            .map3d_legend_bucket
            .as_ref()
            .is_some_and(|(rid, idx)| rid == &root_id && *idx == bucket_idx);
        if same_active {
            state.map3d_legend_bucket = None;
            state.set_selected_3d_nodes(&legend_target_layer_id, &[]);
        } else {
            state.map3d_legend_bucket = Some((root_id, bucket_idx));
            state.set_selected_3d_nodes(&legend_target_layer_id, &node_ids);
        }
    }

    if !emitted_events.is_empty() {
        let mut marker_sel_changed = false;
        for evt in &emitted_events {
            match evt {
                digitaltwin_protocol::CanvasEvent::MarkerSelected {
                    node_id, marker_id, ..
                } => {
                    let simultaneous = hit_candidates
                        .iter()
                        .any(|c| c.node_id == *node_id && c.simultaneous_select);
                    let list = state.selected_markers.entry(node_id.clone()).or_default();
                    if !simultaneous {
                        let before = list.len();
                        list.retain(|k| k == marker_id);
                        if list.len() != before {
                            marker_sel_changed = true;
                        }
                    }
                    if !list.contains(marker_id) {
                        list.push(marker_id.clone());
                        marker_sel_changed = true;
                    }
                }
                digitaltwin_protocol::CanvasEvent::MarkerDeselected {
                    node_id, marker_id, ..
                } => {
                    let remove_entry = if let Some(list) = state.selected_markers.get_mut(node_id) {
                        let before = list.len();
                        list.retain(|k| k != marker_id);
                        if list.len() != before {
                            marker_sel_changed = true;
                        }
                        list.is_empty()
                    } else {
                        false
                    };
                    if remove_entry {
                        state.selected_markers.remove(node_id);
                    }
                }
                _ => {}
            }
        }
        if marker_sel_changed {
            state.selected_markers_revision = state.selected_markers_revision.wrapping_add(1);
        }
        state.outgoing_events.extend(emitted_events);
    }
    occupied_label_rects.truncate(panel_count);
    state.marker_billboards = (!hit_candidates.is_empty()).then_some(MarkerBillboards {
        layer_id: legend_target_layer_id,
        viewport: target_vp_rect,
        panels: occupied_label_rects,
        candidates: hit_candidates,
    });
    state.overlay_scope_key_buf = scope_key_buf;
}

#[cfg(test)]
mod tests {
    use super::*;
    use bevy_egui::{EguiContext, EguiFullOutput};
    use digitaltwin_protocol::CanvasEvent;
    use digitaltwin_scene::{
        ActiveRole, BoardLayerStack, BoardSettings, CanvasDocument, RenderMode, TwinDistanceCheck,
        TwinMarkerItem, TwinMarkerState, TwinNodeKind, TwinPopupShowMode, ZoomMode,
    };

    use crate::plotting::triggers::clear_surface_trigger_ledger;

    #[test]
    fn readout_scale_tracks_board_size_without_distorting_text_or_standalone_markers() {
        let mut t = digitaltwin_scene::ArtboardTransform {
            origin_x: 0.0,
            origin_y: 0.0,
            scale_x: 0.3,
            scale_y: 0.8,
            fit_percent: 30.0,
        };
        assert_eq!(marker_label_scale(t, false), 1.0);
        assert_eq!(marker_label_scale(t, true), 0.5);
        t.scale_x = 1.0;
        assert_eq!(marker_label_scale(t, true), 0.8);
        t.scale_y = 1.0;
        assert_eq!(marker_label_scale(t, true), 1.0);
        t.scale_x = 4.0;
        t.scale_y = 4.0;
        assert_eq!(marker_label_scale(t, true), 2.0);
    }

    #[test]
    fn readouts_follow_visible_anchors_without_pinning_offscreen_points_to_edges() {
        let viewport = Rect::from_min_max(pos2(100.0, 90.0), pos2(800.0, 620.0));
        let panel = Rect::from_center_size(viewport.center(), vec2(110.0, 42.0));
        assert!(marker_anchor_visible(viewport.min, viewport, &[panel]));
        assert!(!marker_anchor_visible(
            viewport.center(),
            viewport,
            &[panel]
        ));
        for point in [
            pos2(99.0, 100.0),
            pos2(816.0, 400.0),
            pos2(180.0, -40.0),
            pos2(100.0, 980.0),
        ] {
            assert!(!marker_anchor_visible(point, viewport, &[]));
        }
    }

    #[test]
    fn marker_labels_avoid_neighbours_and_stay_in_the_viewport() {
        let viewport = Rect::from_min_max(pos2(5.0, 0.0), pos2(340.0, 240.0));
        let preferred = Rect::from_center_size(pos2(160.0, 80.0), vec2(120.0, 36.0));
        assert_eq!(
            place_marker_label(preferred, viewport, &[]),
            Some(preferred)
        );
        let moved = place_marker_label(preferred, viewport, &[preferred])
            .expect("the second marker has room above the first");
        assert!(!moved.expand(2.0).intersects(preferred));
        let edge = Rect::from_center_size(pos2(7.0, 3.0), preferred.size());
        let clamped = place_marker_label(edge, viewport, &[preferred, moved])
            .expect("an edge marker should move into the viewport");
        assert!(viewport.contains_rect(clamped));
        assert_eq!(place_marker_label(preferred, viewport, &[viewport]), None);
        assert_eq!(place_marker_label(viewport, preferred, &[]), None);
    }

    #[test]
    fn paint_surface_2d_ignores_markers_behind_camera() {
        clear_surface_trigger_ledger("scene:b-proj");
        let mut twin_doc = TwinSceneDocument::default();
        twin_doc.nodes.push(TwinSceneNode {
            id: "mk-node".into(),
            kind: TwinNodeKind::Marker,
            popup: Some(TwinNodePopup {
                enabled: true,
                mode: TwinPopupMode::TwoDFollow,
                show_mode: TwinPopupShowMode::All,
                ..Default::default()
            }),
            payload: Some(TwinNodePayload::Marker {
                marker_key: "mk".into(),
                simultaneous_select: false,
                click_to_deselect: true,
                hide_unselected_on_select: false,
                position_tween: false,
                auto_select: digitaltwin_scene::TwinAutoSelectMode::None,
                carousel_interval_sec: 5.0,
                disable_lighting: false,
                self_lit: false,
                lod_distance: 5000.0,
                states: vec![TwinMarkerState::default()],
                items: vec![TwinMarkerItem {
                    key: "behind".into(),
                    name: "Behind Marker".into(),
                    position: [0.0, 0.0, 10.0],
                    ..Default::default()
                }],
            }),
            ..Default::default()
        });

        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-proj".into(),
                name: "Proj".into(),
                view: SceneView::Scene,
                camera: CameraPose {
                    position: [0.0, 0.0, 0.0],
                    target: [0.0, 0.0, -1.0],
                },
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(twin_doc),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };
        let mut state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        state.pointer_pos = Some([400.0, 300.0]);
        state.clicked_this_frame = true;

        let mut cam2d = Camera::default();
        let mut egui_ctx = EguiContext::default();
        let mut egui_output = EguiFullOutput::default();
        paint_surface_2d(
            &mut state,
            800.0,
            600.0,
            1.0,
            100.0,
            100.0,
            &[],
            None,
            &mut cam2d,
            &mut egui_ctx,
            &mut egui_output,
        );
        assert!(
            !state.outgoing_events.iter().any(|e| matches!(
                e,
                CanvasEvent::MarkerClicked { .. } | CanvasEvent::MarkerSelected { .. }
            )),
            "marker behind camera must not hit or trigger on click"
        );
        if let Some(mut out) = egui_output.0.take() {
            out.textures_delta.clear();
        }

        if let Some(twin_doc) = state.doc.active_board.twin_scene_doc.as_mut()
            && let Some(TwinNodePayload::Marker { items, .. }) = twin_doc.nodes[0].payload.as_mut()
        {
            items.push(TwinMarkerItem {
                key: "front".into(),
                name: "Front Marker".into(),
                position: [0.0, 0.0, -10.0],
                ..Default::default()
            });
        }
        state.outgoing_events.clear();
        state.pointer_pos = Some([400.0, 300.0]);
        state.clicked_this_frame = true;
        paint_surface_2d(
            &mut state,
            800.0,
            600.0,
            1.0,
            100.0,
            100.0,
            &[],
            None,
            &mut cam2d,
            &mut egui_ctx,
            &mut egui_output,
        );
        assert!(state.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::MarkerClicked { node_id, marker_id, .. }
            if node_id == "mk-node" && marker_id == "front"
        )));
        assert!(!state.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::MarkerClicked { marker_id, .. } if marker_id == "behind"
        )));
        if let Some(mut out) = egui_output.0.take() {
            out.textures_delta.clear();
        }
        clear_surface_trigger_ledger("scene:b-proj");
    }

    #[test]
    fn paint_surface_2d_emits_marker_click_and_primitive_distance_frustum_events() {
        clear_surface_trigger_ledger("scene:b-ovl");
        let mut twin_doc = TwinSceneDocument::default();
        twin_doc.nodes.push(TwinSceneNode {
            id: "mk-node".into(),
            kind: TwinNodeKind::Marker,
            popup: Some(TwinNodePopup {
                enabled: true,
                mode: TwinPopupMode::TwoDFollow,
                show_mode: TwinPopupShowMode::Click,
                ..Default::default()
            }),
            payload: Some(TwinNodePayload::Marker {
                marker_key: "mk".into(),
                simultaneous_select: false,
                click_to_deselect: true,
                hide_unselected_on_select: false,
                position_tween: false,
                auto_select: digitaltwin_scene::TwinAutoSelectMode::None,
                carousel_interval_sec: 5.0,
                disable_lighting: false,
                self_lit: false,
                lod_distance: 5000.0,
                states: vec![TwinMarkerState::default()],
                items: vec![TwinMarkerItem {
                    key: "mk-1".into(),
                    name: "Tower A".into(),
                    position: [0.0, 0.0, 0.0],
                    ..Default::default()
                }],
            }),
            ..Default::default()
        });
        twin_doc.nodes.push(TwinSceneNode {
            id: "prim-1".into(),
            kind: TwinNodeKind::Primitive,
            position: [0.0, 0.0, 0.0],
            distance_check: Some(TwinDistanceCheck {
                enabled: true,
                near_m: 20.0,
                far_m: 100.0,
                camera_id: None,
            }),
            frustum_check: true,
            ..Default::default()
        });

        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-ovl".into(),
                name: "Overlay".into(),
                view: SceneView::Scene,
                camera: CameraPose {
                    position: [0.0, 0.0, 10.0],
                    target: [0.0, 0.0, 0.0],
                },
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(twin_doc),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };
        let mut state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        // Pointer at center of 800x600 viewport where (0,0,0) projects
        state.pointer_pos = Some([400.0, 300.0]);
        state.clicked_this_frame = true;

        let mut cam2d = Camera::default();
        let mut egui_ctx = EguiContext::default();
        let mut egui_output = EguiFullOutput::default();

        paint_surface_2d(
            &mut state,
            800.0,
            600.0,
            1.0,
            100.0,
            100.0,
            &[],
            None,
            &mut cam2d,
            &mut egui_ctx,
            &mut egui_output,
        );

        assert!(state.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::MarkerClicked { node_id, marker_id, .. }
            if node_id == "mk-node" && marker_id == "mk-1"
        )));
        assert!(state.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::MarkerSelected { node_id, marker_id, .. }
            if node_id == "mk-node" && marker_id == "mk-1"
        )));
        assert!(state.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::DistanceNear { node_id, .. } if node_id == "prim-1"
        )));
        assert!(state.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::FrustumEnter { node_id, .. } if node_id == "prim-1"
        )));
        if let Some(mut out) = egui_output.0.take() {
            out.textures_delta.clear();
        }
        clear_surface_trigger_ledger("scene:b-ovl");
    }

    #[test]
    fn overlay2d_projects_and_clicks_marker_without_payload_via_extra_props() {
        let scope = "scene:b-kit-ovl";
        clear_surface_trigger_ledger(scope);

        let mut kit_marker = TwinSceneNode {
            id: "kit-marker".into(),
            name: "Kit Marker".into(),
            kind: TwinNodeKind::Marker,
            payload: None,
            ..Default::default()
        };
        kit_marker
            .extra_props
            .insert("mark-key".into(), TwinPropValue::Str("kit-mk".into()));
        kit_marker
            .extra_props
            .insert("markText".into(), TwinPropValue::Str("传感器A".into()));
        kit_marker.extra_props.insert(
            "mark-panel-uid".into(),
            TwinPropValue::Str("panel-kit".into()),
        );
        kit_marker.extra_props.insert(
            "coordinate-data".into(),
            TwinPropValue::Str("120.0，30.0，0.0".into()),
        );

        let mut twin_doc = TwinSceneDocument::default();
        twin_doc.scene_settings.world_origin.lon = 120.0;
        twin_doc.scene_settings.world_origin.lat = 30.0;
        twin_doc.scene_settings.world_origin.alt = 0.0;
        kit_marker
            .extra_props
            .insert("mark-avoid-text-overlap".into(), TwinPropValue::Bool(true));
        kit_marker.extra_props.insert(
            "mark-text-offset".into(),
            TwinPropValue::FloatList(vec![160.0, -100.0]),
        );
        twin_doc.nodes.push(kit_marker);

        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-kit-ovl".into(),
                name: "Kit Overlay".into(),
                view: SceneView::Scene,
                camera: CameraPose {
                    position: [0.0, 0.0, 10.0],
                    target: [0.0, 0.0, 0.0],
                },
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(twin_doc),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };
        let mut state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);

        state.pointer_pos = Some([400.0, 300.0]);
        state.clicked_this_frame = true;
        let mut cam2d = Camera::default();
        let mut egui_ctx = EguiContext::default();
        let mut egui_output = EguiFullOutput::default();
        paint_surface_2d(
            &mut state,
            800.0,
            600.0,
            1.0,
            100.0,
            100.0,
            &[],
            None,
            &mut cam2d,
            &mut egui_ctx,
            &mut egui_output,
        );
        assert!(state.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::MarkerClicked { node_id, marker_id, .. }
            if node_id == "kit-marker" && marker_id == "kit-mk"
        )));
        assert!(state.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::MarkerSelected { node_id, marker_id, .. }
            if node_id == "kit-marker" && marker_id == "kit-mk"
        )));

        if let Some(mut out) = egui_output.0.take() {
            out.textures_delta.clear();
        }
        let label = state.marker_label_hits[0].rect.center();
        assert!(label.distance(pos2(400.0, 300.0)) > 120.0);
        state.outgoing_events.clear();
        state.marker_click_pos = Some([label.x, label.y]);
        state.pointer_pos = Some([3.0, 3.0]);
        state.clicked_this_frame = true;
        paint_surface_2d(
            &mut state,
            800.0,
            600.0,
            1.0,
            200.0,
            200.0,
            &[],
            None,
            &mut cam2d,
            &mut egui_ctx,
            &mut egui_output,
        );
        assert!(state.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::MarkerClicked { node_id, marker_id, .. }
            if node_id == "kit-marker" && marker_id == "kit-mk"
        )));
        clear_surface_trigger_ledger(scope);
    }

    #[test]
    fn embedded_orbit_click_with_empty_items_emits_marker_events_across_billboard_span() {
        let scope = "board:b-emb-mk:whaletwin-main";
        clear_surface_trigger_ledger(scope);

        let mut twin_doc = TwinSceneDocument::default();
        // A large model bounding box overlaps the projected icon. Its click rule
        // must not fire together with the marker's own drill-down.
        twin_doc.nodes.push(TwinSceneNode {
            id: "equipment".into(),
            kind: TwinNodeKind::GltfModel,
            position: [0.0, 0.7, 0.0],
            scale: [3.0, 3.0, 3.0],
            visible: true,
            selectable: true,
            ..Default::default()
        });
        twin_doc.nodes.push(TwinSceneNode {
            id: "marker-b1".into(),
            name: "B1 研发中心标记".into(),
            kind: TwinNodeKind::Marker,
            position: [0.0, 0.0, 0.0],
            visible: true,
            selectable: true,
            popup: Some(TwinNodePopup {
                enabled: true,
                mode: TwinPopupMode::ThreeDFollow,
                show_mode: TwinPopupShowMode::Click,
                ..Default::default()
            }),
            payload: Some(TwinNodePayload::Marker {
                marker_key: "marker-b1".into(),
                simultaneous_select: false,
                click_to_deselect: true,
                hide_unselected_on_select: false,
                position_tween: false,
                auto_select: digitaltwin_scene::TwinAutoSelectMode::None,
                carousel_interval_sec: 5.0,
                disable_lighting: false,
                self_lit: true,
                lod_distance: 5000.0,
                states: Vec::new(),
                items: Vec::new(),
            }),
            ..Default::default()
        });

        let (emb_center, emb_size) = digitaltwin_scene::board_rect_to_world(
            digitaltwin_scene::Rect2D::new(0.0, 0.0, 1280.0, 720.0),
            0.0,
            0.1,
            1280.0,
            720.0,
        );
        let mut doc = CanvasDocument {
            mode: RenderMode::Published,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-emb-mk".into(),
                name: "Board".into(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![digitaltwin_scene::LayerNode {
                    id: "whaletwin-main".into(),
                    name: "Twin".into(),
                    group_id: None,
                    parent_id: None,
                    category: digitaltwin_scene::WidgetCategory::ThreeD,
                    preset_id: Some("3d-whaletwin".into()),
                    center: emb_center,
                    size: emb_size,
                    color: [0.2, 0.4, 0.6],
                    hidden: false,
                    locked: false,
                    style: digitaltwin_scene::WidgetStyle::default(),
                    widget_config: digitaltwin_scene::WidgetConfig {
                        mouse_through: false,
                        should_load: true,
                        ..digitaltwin_scene::WidgetConfig::default()
                    },
                    has_chart: false,
                    twin_scene: Some(Box::new(BoardLayerStack {
                        id: "emb-3d".into(),
                        name: "Emb".into(),
                        view: SceneView::Scene,
                        camera: CameraPose {
                            position: [0.0, 0.7, 5.0],
                            target: [0.0, 0.7, 0.0],
                        },
                        settings: BoardSettings::default(),
                        layers: Vec::new(),
                        twin_scene_doc: Some(twin_doc),
                    })),
                    node_ext: None,
                }],
                twin_scene_doc: None,
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };
        doc.active_board.settings.width_px = 1280.0;
        doc.active_board.settings.height_px = 720.0;

        let mut state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        let mut cam2d = Camera::default();
        let mut egui_ctx = EguiContext::default();
        let mut egui_output = EguiFullOutput::default();

        // Prime transform on frame 1
        paint_surface_2d(
            &mut state,
            1280.0,
            720.0,
            1.0,
            50.0,
            50.0,
            &[],
            None,
            &mut cam2d,
            &mut egui_ctx,
            &mut egui_output,
        );
        if let Some(mut out) = egui_output.0.take() {
            out.textures_delta.clear();
        }

        let viewport = Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0));
        let obstacles = |state: &TwinSurfaceState| {
            let target = resolve_active_3d_overlay_target(state, viewport, state.last_transform)
                .expect("embedded scene");
            marker_board_obstacles(&state.doc, state.last_transform, &target)
        };
        let mut panel = state.doc.active_board.layers[0].clone();
        panel.id = "table".into();
        panel.twin_scene = None;
        panel.category = digitaltwin_scene::WidgetCategory::Text;
        panel.preset_id = Some("text-table".into());
        panel.widget_config.mouse_through = true;
        panel.style.panel_background = None;
        state.doc.active_board.layers.push(panel);
        assert!(obstacles(&state).is_empty());
        state.doc.active_board.layers[1].style.panel_background = Some([3, 12, 27, 230]);
        assert!(obstacles(&state)[0].contains(viewport.center()));
        state.doc.active_board.layers[1].hidden = true;
        assert!(obstacles(&state).is_empty());
        // A flyout can close before the next draw. Moving onto a marker while
        // the menu closes must not turn a button click into a second action.
        state.doc.active_board.layers[1].hidden = false;
        state.doc.active_board.layers[1].widget_config.mouse_through = false;
        state.outgoing_events.clear();
        state.pointer_down(820.0, 325.0, 0, false, false, false);
        state.pointer_up(820.0, 325.0, true);
        assert!(state.clicked_this_frame && state.marker_click_pos.is_none());
        state.doc.active_board.layers.pop();
        state.pointer_move(640.0, 360.0, false, false);
        paint_surface_2d(
            &mut state,
            1280.0,
            720.0,
            1.0,
            75.0,
            75.0,
            &[],
            None,
            &mut cam2d,
            &mut egui_ctx,
            &mut egui_output,
        );
        if let Some(mut out) = egui_output.0.take() {
            out.textures_delta.clear();
        }
        assert!(!state.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::MarkerClicked { .. } | CanvasEvent::MarkerSelected { .. }
        )));

        // Click on billboard midpoint `(640, 360)` (0.7m above base `[0, 0, 0]`, which is ~98px above base)
        state.outgoing_events.clear();
        state.pointer_down(640.0, 360.0, 0, false, false, false);
        state.pointer_up(640.0, 360.0, true);
        assert!(
            state.clicked_this_frame,
            "EmbeddedOrbit3D short click must set clicked_this_frame"
        );
        assert!(!state.outgoing_events.iter().any(|e| matches!(
            e, CanvasEvent::ObjectClicked { node_id, .. } if node_id == "equipment"
        )));

        paint_surface_2d(
            &mut state,
            1280.0,
            720.0,
            1.0,
            100.0,
            100.0,
            &[],
            None,
            &mut cam2d,
            &mut egui_ctx,
            &mut egui_output,
        );

        assert!(state.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::MarkerClicked { layer_id, node_id, marker_id, .. }
            if layer_id == "whaletwin-main"
                && node_id == "marker-b1"
                && marker_id == "marker-b1-default"
        )));
        assert!(state.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::MarkerSelected { layer_id, node_id, marker_id, .. }
            if layer_id == "whaletwin-main"
                && node_id == "marker-b1"
                && marker_id == "marker-b1-default"
        )));

        if let Some(mut out) = egui_output.0.take() {
            out.textures_delta.clear();
        }
        clear_surface_trigger_ledger(scope);
    }

    #[test]
    fn map3d_persistent_region_label_declutter_and_metric_formatting() {
        let r_a = egui::Rect::from_min_size(egui::pos2(100.0, 100.0), egui::vec2(80.0, 22.0));
        let r_b_overlap =
            egui::Rect::from_min_size(egui::pos2(120.0, 106.0), egui::vec2(80.0, 22.0));
        let r_c_clear = egui::Rect::from_min_size(egui::pos2(260.0, 100.0), egui::vec2(80.0, 22.0));
        let r_d_pinned_overlap =
            egui::Rect::from_min_size(egui::pos2(105.0, 102.0), egui::vec2(70.0, 20.0));

        let mask = declutter_map3d_label_rects(
            &[
                (r_a, false),
                (r_b_overlap, false),
                (r_c_clear, false),
                (r_d_pinned_overlap, true),
            ],
            true,
            4.0,
        );
        assert_eq!(mask, vec![true, false, true, true]);

        let mask_disabled =
            declutter_map3d_label_rects(&[(r_a, false), (r_b_overlap, false)], false, 4.0);
        assert_eq!(mask_disabled, vec![true, true]);

        // Cross-layer declutter: POI chip colliding with a kept region pill is dropped while
        // a clear POI chip is kept (even if region declutter is turned off).
        let (kept_reg, kept_poi) = declutter_map3d_layered_label_rects(
            &[(r_a, false)],
            false,
            &[(r_b_overlap, false), (r_c_clear, false)],
            4.0,
        );
        assert_eq!(kept_reg, vec![true]);
        assert_eq!(kept_poi, vec![false, true]);

        assert_eq!(
            format_region_metric_value(&TwinPropValue::Float(3893.0)),
            Some(("3893".to_owned(), 3893.0))
        );
        assert_eq!(
            format_region_metric_value(&TwinPropValue::Int(12500)),
            Some(("12500".to_owned(), 12500.0))
        );
        assert_eq!(
            format_region_metric_value(&TwinPropValue::Float(42.50)),
            Some(("42.5".to_owned(), 42.5))
        );

        let palette = [
            Color32::from_rgb(0x0c, 0x4a, 0x6e),
            Color32::from_rgb(0x38, 0xbd, 0xf8),
        ];
        let buckets = compute_map3d_legend_buckets(
            &[
                ("r-low".to_owned(), 100.0),
                ("r-mid".to_owned(), 500.0),
                ("r-high".to_owned(), 900.0),
            ],
            &palette,
            4,
        );
        assert_eq!(buckets.len(), 4);
        assert_eq!(buckets[0].node_ids, vec!["r-low".to_owned()]);
        assert_eq!(buckets[3].node_ids, vec!["r-high".to_owned()]);
    }

    #[test]
    fn clip_segment_to_camera_near_keeps_axis_guides_visible_when_endpoint_behind_camera() {
        let cam_pos = Vec3::new(0.0, 5.0, 10.0);
        let cam_forward = Vec3::new(0.0, 0.0, -1.0);
        // Long Z-axis guide passing right behind the camera (+500 is behind, -500 is ahead).
        let (ca, cb) = clip_segment_to_camera_near(
            Vec3::new(0.0, 0.0, -500.0),
            Vec3::new(0.0, 0.0, 500.0),
            cam_pos,
            cam_forward,
            0.15,
        )
        .expect("segment crossing near plane must clip cleanly instead of disappearing");
        assert!((ca - cam_pos).dot(cam_forward) >= 0.149);
        assert!((cb - cam_pos).dot(cam_forward) >= 0.149);
        assert!((cb.z - 9.85).abs() < 1e-3);

        // Segment completely behind camera must return None.
        assert!(
            clip_segment_to_camera_near(
                Vec3::new(0.0, 0.0, 20.0),
                Vec3::new(0.0, 0.0, 40.0),
                cam_pos,
                cam_forward,
                0.15,
            )
            .is_none()
        );
    }

    #[test]
    fn plan_b_bound_2d_popup_renders_tracks_live_pose_dismisses_and_reopens() {
        use digitaltwin_scene::{
            Rect2D, WidgetCategory, WidgetConfig, WidgetStyle, board_rect_to_world,
        };

        let make_vehicle_doc = |mode: RenderMode| {
            let mut twin_doc = TwinSceneDocument::default();
            let mut extra = std::collections::BTreeMap::new();
            extra.insert(
                "panel-size-3D".to_owned(),
                TwinPropValue::FloatList(vec![20.0, 10.0]),
            );
            twin_doc.nodes.push(TwinSceneNode {
                id: "car-piece-1".into(),
                name: "俩厢车白1".into(),
                kind: TwinNodeKind::GltfModel,
                position: [0.0, 0.0, 0.0],
                popup: Some(TwinNodePopup {
                    enabled: true,
                    panel_uid: Some("popup-vehicle-info".into()),
                    mode: TwinPopupMode::ThreeDFollow,
                    show_mode: TwinPopupShowMode::All,
                    size: [20.0, 10.0],
                    offset: [0.0, 10.0, 0.0],
                    ..TwinNodePopup::default()
                }),
                extra_props: extra,
                ..TwinSceneNode::default()
            });

            let (px, pz, pw, ph) = (745.0, 423.0, 350.0, 208.0);
            let (pop_center, pop_size) =
                board_rect_to_world(Rect2D::new(px, pz, pw, ph), 0.0, 1.0, 1920.0, 1080.0);
            let (txt_center, txt_size) = board_rect_to_world(
                Rect2D::new(px + 45.0, pz + 57.0, 260.0, 60.0),
                0.0,
                1.0,
                1920.0,
                1080.0,
            );

            let popup_root = LayerNode {
                id: "popup-vehicle-info".into(),
                name: "车辆信息弹窗".into(),
                group_id: None,
                parent_id: None,
                category: WidgetCategory::Suite,
                preset_id: Some("kit-popup".into()),
                center: pop_center,
                size: pop_size,
                color: [0.05, 0.2, 0.35],
                hidden: true,
                locked: false,
                style: WidgetStyle {
                    panel_background_media_key: Some(BUILTIN_VEHICLE_POPUP_BG_URI.to_owned()),
                    ..WidgetStyle::default()
                },
                widget_config: WidgetConfig::default(),
                has_chart: false,
                twin_scene: None,
                node_ext: None,
            };
            let popup_text = LayerNode {
                id: "popup-text-passengers".into(),
                name: "基础单行文本".into(),
                group_id: Some("popup-vehicle-info".into()),
                parent_id: Some("popup-vehicle-info".into()),
                category: WidgetCategory::Text,
                preset_id: Some("text-single".into()),
                center: txt_center,
                size: txt_size,
                color: [0.66, 0.69, 0.79],
                hidden: false,
                locked: false,
                style: WidgetStyle {
                    font_size: 20.0,
                    ..WidgetStyle::default()
                },
                widget_config: WidgetConfig {
                    content: Some("载客人数：6人".into()),
                    ..WidgetConfig::default()
                },
                has_chart: false,
                twin_scene: None,
                node_ext: None,
            };

            let (scene_center, scene_size) = board_rect_to_world(
                Rect2D::new(0.0, 0.0, 1920.0, 1080.0),
                0.0,
                1.0,
                1920.0,
                1080.0,
            );
            let scene_layer = LayerNode {
                id: "scene-3d-main".into(),
                name: "我的空白地面3D场景".into(),
                group_id: None,
                parent_id: None,
                category: WidgetCategory::ThreeD,
                preset_id: Some("3d-whaletwin".into()),
                center: scene_center,
                size: scene_size,
                color: [0.2, 0.4, 0.6],
                hidden: false,
                locked: false,
                style: WidgetStyle::default(),
                widget_config: WidgetConfig::default(),
                has_chart: false,
                twin_scene: Some(Box::new(BoardLayerStack {
                    id: "scene-3d-main".into(),
                    name: "我的空白地面3D场景".into(),
                    view: SceneView::Scene,
                    camera: CameraPose {
                        position: [0.0, 26.0, 65.0],
                        target: [0.0, 2.0, 0.0],
                    },
                    settings: BoardSettings::default(),
                    layers: Vec::new(),
                    twin_scene_doc: Some(twin_doc),
                })),
                node_ext: None,
            };

            CanvasDocument {
                mode,
                active_role: ActiveRole::Board,
                active_board: BoardLayerStack {
                    id: "board-main".into(),
                    name: "子看板1".into(),
                    view: SceneView::Board,
                    camera: CameraPose::default(),
                    settings: BoardSettings::default(),
                    layers: vec![scene_layer, popup_root, popup_text],
                    twin_scene_doc: None,
                },
                foreboard: None,
                backboard: None,
                transition: None,
                selected_ids: Vec::new(),
                show_grid: false,
                show_rulers: false,
                zoom: ZoomMode::Fit,
                pan_offset: [0.0, 0.0],
            }
        };

        for mode in [RenderMode::Preview, RenderMode::Editor] {
            let mut state = TwinSurfaceState::new(
                make_vehicle_doc(mode),
                FxHashMap::default(),
                FxHashMap::default(),
                1000.0,
            );
            let mut cam2d = Camera::default();
            let mut egui_ctx = EguiContext::default();
            let mut egui_out = EguiFullOutput::default();

            let mut paint_frame = |st: &mut TwinSurfaceState, now_ms: f64| {
                paint_surface_2d(
                    st,
                    1280.0,
                    720.0,
                    1.0,
                    now_ms,
                    1_764_200_000.0,
                    &[],
                    None,
                    &mut cam2d,
                    &mut egui_ctx,
                    &mut egui_out,
                );
                if let Some(out) = egui_out.0.as_mut() {
                    out.textures_delta.clear();
                }
            };

            paint_frame(&mut state, 1000.0);
            assert_eq!(
                state.popup_close_hit_rects.len(),
                1,
                "Plan B bound popup must register interactive close hit rect in {mode:?}"
            );
            let close_rect_a = state.popup_close_hit_rects[0].rect;

            // Moving the car via live_node_positions must shift the projected popup right.
            let mut poses = FxHashMap::default();
            poses.insert("car-piece-1".to_owned(), ([18.0, 0.0, 0.0], 0.0));
            state.sync_live_animation_poses(poses, FxHashMap::default());
            paint_frame(&mut state, 1016.0);
            assert_eq!(state.popup_close_hit_rects.len(), 1);
            let close_rect_b = state.popup_close_hit_rects[0].rect;
            assert!(
                close_rect_b[0] > close_rect_a[0] + 40.0,
                "popup must follow live animated car position ({} -> {})",
                close_rect_a[0],
                close_rect_b[0]
            );

            // Clicking the top-right × button dismisses the popup.
            let cx = (close_rect_b[0] + close_rect_b[2]) * 0.5;
            let cy = (close_rect_b[1] + close_rect_b[3]) * 0.5;
            state.pointer_down(cx, cy, 0, false, false, false);
            state.pointer_up(cx, cy, true);
            paint_frame(&mut state, 1032.0);
            assert!(
                state.popup_close_hit_rects.is_empty(),
                "clicking × must hide bound popup on subsequent frames"
            );

            // Reopening the car node restores the floating popup.
            state.reopen_node_popups("car-piece-1");
            paint_frame(&mut state, 1048.0);
            assert_eq!(
                state.popup_close_hit_rects.len(),
                1,
                "reopening node must restore floating popup"
            );
        }
    }

    #[test]
    fn plan_b_three_d_follow_scales_with_distance_and_orders_closest_close_hit_first() {
        let proj = CameraProjectionParams {
            fov_deg: 45.0,
            ..CameraProjectionParams::default()
        };
        let vp = Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0));
        let popup = TwinNodePopup {
            enabled: true,
            panel_uid: Some("p".into()),
            mode: TwinPopupMode::ThreeDFollow,
            show_mode: TwinPopupShowMode::All,
            size: [20.0, 10.0],
            offset: [0.0, 10.0, 0.0],
            ..TwinNodePopup::default()
        };
        let near = compute_floating_popup_rect(
            &popup,
            pos2(640.0, 360.0),
            vp,
            &proj,
            35.0,
            [0.0, 0.0],
            true,
            Some([350.0, 208.0]),
        );
        let far = compute_floating_popup_rect(
            &popup,
            pos2(640.0, 360.0),
            vp,
            &proj,
            70.0,
            [0.0, 0.0],
            true,
            Some([350.0, 208.0]),
        );
        assert!(
            near.width() > far.width() * 1.9,
            "near popup width ({}) should be ~2x far popup width ({}) at half depth",
            near.width(),
            far.width()
        );
        assert!(
            near.height() > far.height() * 1.9,
            "near popup height ({}) should be ~2x far popup height ({}) at half depth",
            near.height(),
            far.height()
        );

        let fixed_popup = TwinNodePopup {
            mode: TwinPopupMode::TwoDFixed,
            size: [300.0, 160.0],
            ..popup
        };
        let fixed_default = compute_floating_popup_rect(
            &fixed_popup,
            pos2(640.0, 360.0),
            vp,
            &proj,
            50.0,
            [0.0, 0.0],
            false,
            Some([350.0, 208.0]),
        );
        let fixed_shifted = compute_floating_popup_rect(
            &fixed_popup,
            pos2(640.0, 360.0),
            vp,
            &proj,
            50.0,
            [120.0, 65.0],
            false,
            Some([350.0, 208.0]),
        );
        assert!((fixed_shifted.left() - fixed_default.left() - 120.0).abs() < 1e-3);
        assert!((fixed_shifted.top() - fixed_default.top() - 65.0).abs() < 1e-3);
    }

    #[test]
    fn wire_box_clips_edges_inside_large_box_and_water_producer_draws_golden_rect_only_when_selected()
     {
        let inside_pose = CameraPose {
            position: [0.0, 5.0, 10.0],
            target: [0.0, 5.0, -10.0],
        };
        let cam_pos = Vec3::from_array(inside_pose.position);
        let cam_fwd = (Vec3::from_array(inside_pose.target) - cam_pos).normalize();
        let clipped = clip_segment_to_camera_near(
            Vec3::new(-50.0, -50.0, 50.0),  // behind camera
            Vec3::new(-50.0, -50.0, -50.0), // in front of camera
            cam_pos,
            cam_fwd,
            0.15,
        );
        assert!(
            clipped.is_some(),
            "front-to-back AO/ShallowWater edge must survive near-plane clipping"
        );

        let mut producer = TwinSceneNode {
            id: "prod-1".to_owned(),
            name: "出水点".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            position: [0.0, 1.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            ..TwinSceneNode::default()
        };
        producer.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("water-producer".to_owned()),
        );
        producer.extra_props.insert(
            "water-produce-range-size".to_owned(),
            TwinPropValue::FloatList(vec![10.0, 10.0]),
        );

        let mut twin_doc = TwinSceneDocument::default();
        twin_doc.nodes.push(producer);
        let doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-1".to_owned(),
                name: "3D场景".to_owned(),
                view: SceneView::Scene,
                camera: CameraPose {
                    position: [0.0, 18.0, 22.0],
                    target: [0.0, 0.0, 0.0],
                },
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(twin_doc),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };
        let mut state =
            TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 1000.0);
        let mut cam2d = Camera::default();
        let mut egui_ctx = EguiContext::default();
        let mut egui_out = EguiFullOutput::default();

        let mut count_golden_lines = |st: &mut TwinSurfaceState, now_ms: f64| -> usize {
            paint_surface_2d(
                st,
                1280.0,
                720.0,
                1.0,
                now_ms,
                1_764_200_000.0,
                &[],
                None,
                &mut cam2d,
                &mut egui_ctx,
                &mut egui_out,
            );
            let golden = Color32::from_rgb(0xe6, 0xb8, 0x6a);
            let count = egui_out
                .0
                .as_ref()
                .map(|o| {
                    o.shapes
                        .iter()
                        .filter(|s| {
                            matches!(
                                s.shape,
                                egui::Shape::LineSegment { stroke, .. } if stroke.color == golden
                            )
                        })
                        .count()
                })
                .unwrap_or(0);
            if let Some(out) = egui_out.0.as_mut() {
                out.textures_delta.clear();
            }
            count
        };

        state.doc.selected_ids.clear();
        assert_eq!(
            count_golden_lines(&mut state, 1000.0),
            0,
            "unselected water-producer should not clutter the viewport"
        );
        state.doc.selected_ids = vec!["prod-1".to_owned()];
        assert_eq!(
            count_golden_lines(&mut state, 1016.0),
            4,
            "selected water-producer must draw 4 golden edges for its XZ rectangle"
        );
    }

    #[test]
    fn world_relief_animation_drives_dirty_draw_only_while_visible_and_playing() {
        let mut bg_layer = LayerNode {
            id: "wr-bg-1".to_owned(),
            name: "背景".to_owned(),
            category: digitaltwin_scene::WidgetCategory::Media,
            preset_id: Some("media-video".to_owned()),
            center: [0.0, 0.0, 0.0],
            size: [2560.0, 1.0, 1080.0],
            color: [0.1, 0.14, 0.2],
            hidden: false,
            locked: false,
            group_id: None,
            parent_id: None,
            style: digitaltwin_scene::WidgetStyle::default(),
            widget_config: digitaltwin_scene::WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };
        let doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-wr".to_owned(),
                name: "看板 1".to_owned(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![bg_layer.clone()],
                twin_scene_doc: None,
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };
        let mut state =
            TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 1000.0);
        state.media.insert(
            "wr-bg-1".to_owned(),
            digitaltwin_media::Media {
                kind: digitaltwin_media::MediaKind::Video,
                src_urls: vec!["resources/深色世界地图.w.dv".to_owned()],
                autoplay: true,
                loop_playback: true,
                playback_rate: 1.0,
                ..digitaltwin_media::Media::default()
            },
        );
        let mut cam2d = Camera::default();
        let mut egui_ctx = EguiContext::default();
        let mut egui_out = EguiFullOutput::default();

        paint_surface_2d(
            &mut state,
            1280.0,
            720.0,
            1.0,
            1000.0,
            1_764_200_000.0,
            &[],
            None,
            &mut cam2d,
            &mut egui_ctx,
            &mut egui_out,
        );
        if let Some(mut out) = egui_out.0.take() {
            out.textures_delta.clear();
        }
        assert!(
            state
                .textures
                .contains_key(digitaltwin_media::world_relief::WORLD_CLOUD_ATLAS_KEY),
            "cloud atlas must be lazily loaded when a world relief layer is present"
        );
        assert!(
            state.dirty_draw,
            "playing world relief layer must keep dirty_draw true for continuous animation"
        );

        // Pausing via autoplay=false must stop continuous redraws (zero idle spin).
        state.media.get_mut("wr-bg-1").unwrap().autoplay = false;
        paint_surface_2d(
            &mut state,
            1280.0,
            720.0,
            1.0,
            1016.0,
            1_764_200_000.0,
            &[],
            None,
            &mut cam2d,
            &mut egui_ctx,
            &mut egui_out,
        );
        if let Some(mut out) = egui_out.0.take() {
            out.textures_delta.clear();
        }
        assert!(
            !state.dirty_draw,
            "paused world relief layer must not spin idle redraws"
        );

        // Re-enable autoplay, then hide the layer: must also stop spinning.
        state.media.get_mut("wr-bg-1").unwrap().autoplay = true;
        bg_layer.hidden = true;
        state.doc.active_board.layers[0] = bg_layer;
        paint_surface_2d(
            &mut state,
            1280.0,
            720.0,
            1.0,
            1032.0,
            1_764_200_000.0,
            &[],
            None,
            &mut cam2d,
            &mut egui_ctx,
            &mut egui_out,
        );
        if let Some(mut out) = egui_out.0.take() {
            out.textures_delta.clear();
        }
        assert!(
            !state.dirty_draw,
            "hidden world relief layer must not spin idle redraws"
        );
    }

    #[test]
    fn split_foreboard_mirrors_managed_translucent_textures_and_clears_on_blur_off() {
        let mut img_layer = digitaltwin_scene::LayerNode {
            id: "fore-img".into(),
            name: "前景透明图标".into(),
            group_id: None,
            parent_id: None,
            category: digitaltwin_scene::WidgetCategory::Shape,
            preset_id: None,
            center: [0.0, 0.0, 0.0],
            size: [4.0, 1.0, 2.0],
            color: [1.0, 1.0, 1.0],
            hidden: false,
            locked: false,
            style: digitaltwin_scene::WidgetStyle {
                opacity: 1.0,
                panel_background_media_key: Some("fore-logo.png".into()),
                panel_background_blur_px: 14.0,
                ..digitaltwin_scene::WidgetStyle::default()
            },
            widget_config: digitaltwin_scene::WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };
        img_layer.style.panel_background = Some([255, 255, 255, 40]);
        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-3d".into(),
                name: "3D场景".into(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: None,
            },
            foreboard: Some(BoardLayerStack {
                id: "fore".into(),
                name: "前景看板".into(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings {
                    width_px: 1920.0,
                    height_px: 1080.0,
                    background_enabled: true,
                    background_blur_px: 16.0,
                    ..BoardSettings::default()
                },
                layers: vec![img_layer],
                twin_scene_doc: None,
            }),
            backboard: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: digitaltwin_scene::ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
            transition: None,
        };

        let mut state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        // Translucent 2x2 RGBA texture registered through pending_images (Managed texture path).
        state.pending_images.insert(
            "fore-logo.png".into(),
            (2, 2, [255, 80, 120, 180].repeat(4)),
        );

        let mut cam2d = Camera::default();
        let mut egui_ctx = EguiContext::default();
        let mut egui_out = EguiFullOutput::default();
        let mut fore_cam = Camera::default();
        let mut fore_ctx = EguiContext::default();
        let mut fore_out = EguiFullOutput::default();

        paint_surface_2d_split(
            &mut state,
            1280.0,
            720.0,
            1.0,
            100.0,
            1_764_200_000.0,
            &[],
            None,
            &mut cam2d,
            &mut egui_ctx,
            &mut egui_out,
            Some((&mut fore_cam, &mut fore_ctx, &mut fore_out)),
        );

        assert!(
            state.fore_owned_egui_textures.contains_key("fore-logo.png"),
            "secondary foreboard context must mirror Managed texture handles"
        );
        let fore_mesh_uses_managed = fore_out.0.as_ref().is_some_and(|out| {
            out.shapes.iter().any(|cs| {
                matches!(
                    &cs.shape,
                    egui::Shape::Mesh(m)
                        if m.texture_id == state.fore_owned_egui_textures["fore-logo.png"].id()
                )
            })
        });
        assert!(
            fore_mesh_uses_managed,
            "foreboard layer must paint a textured mesh using the mirrored Managed texture ID"
        );
        if let Some(mut out) = egui_out.0.take() {
            out.textures_delta.clear();
        }
        if let Some(mut out) = fore_out.0.take() {
            out.textures_delta.clear();
        }

        // Turning GPU blur off clears secondary handles cleanly without losing the retained source.
        paint_surface_2d_split(
            &mut state,
            1280.0,
            720.0,
            1.0,
            116.0,
            1_764_200_000.0,
            &[],
            None,
            &mut cam2d,
            &mut egui_ctx,
            &mut egui_out,
            None,
        );
        assert!(state.fore_owned_egui_textures.is_empty());
        assert!(state.managed_egui_sources.contains_key("fore-logo.png"));
        if let Some(mut out) = egui_out.0.take() {
            out.textures_delta.clear();
        }
    }

    #[test]
    fn overlay_scope_key_reuses_buffer_across_scene_and_embedded_board_targets() {
        let mut buf = String::with_capacity(64);
        let ptr = buf.as_ptr();
        let cap = buf.capacity();

        OverlayScopeKey::Scene {
            board_id: "board-main",
        }
        .write_into(&mut buf);
        assert_eq!(buf, "scene:board-main");
        assert_eq!(buf.as_ptr(), ptr);
        assert_eq!(buf.capacity(), cap);

        OverlayScopeKey::Board {
            board_id: "board-main",
            layer_id: "twin-layer-1",
        }
        .write_into(&mut buf);
        assert_eq!(buf, "board:board-main:twin-layer-1");
        assert_eq!(buf.as_ptr(), ptr);
        assert_eq!(buf.capacity(), cap);

        OverlayScopeKey::Scene { board_id: "" }.write_into(&mut buf);
        assert_eq!(buf, "scene:");
        assert_eq!(buf.as_ptr(), ptr);
    }
}
