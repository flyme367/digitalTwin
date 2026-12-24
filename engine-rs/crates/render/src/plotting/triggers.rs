//! 3D `DTEV` Trigger Evaluation (`DistanceNear`/`DistanceFar` with hysteresis, `FrustumEnter`/`FrustumExit`
//! via Bevy `Frustum::intersects_obb`, and marker click/hover/popup state transitions) (`F16.1`, `E10`).

use std::{borrow::Cow, sync::OnceLock};

use bevy::{
    camera::{
        primitives::{Aabb, Frustum},
        visibility::RenderLayers,
    },
    ecs::system::SystemParam,
    math::Affine3A,
    platform::collections::{HashMap, HashSet, hash_map::EntryRef},
    prelude::*,
};
use digitaltwin_protocol::CanvasEvent;
use digitaltwin_scene::{
    CameraPose, CameraProjectionParams, TwinCameraDef, TwinCameraKind, TwinNodeKind,
    TwinNodePayload, TwinNodePopup, TwinPopupShowMode, TwinPropValue, TwinSceneDocument,
    TwinSceneNode, project_world_to_viewport, resolve_projection_params, unproject_viewport_ray,
};
use parking_lot::Mutex;

use crate::{
    events3d::Pending3dEvents,
    key_ref::SlotKeyRef,
    postfx::enu_offset_vec3,
    postfx::resolve_world_origin_llh,
    registry::{NodeVisualRegistry, NodeWorldBounds},
    scene3d::TwinSceneEntity,
};

use super::{
    markers::{
        deduplicate_marker_keys, resolve_effective_marker_items, resolve_marker_config,
        resolve_marker_popup,
    },
    slot_from_render_layers,
};

/// Distance trigger zone with hysteresis to prevent boundary jitter.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum DistanceZone {
    #[default]
    Unknown,
    Near,
    InRange,
    Far,
}

/// Pure distance hysteresis transition evaluator.
///
/// Returns `(next_zone, Option<is_near_event>)` where `Some(true)` means `DistanceNear`
/// and `Some(false)` means `DistanceFar`.
#[must_use]
pub fn evaluate_distance_hysteresis(
    prev: DistanceZone,
    distance_m: f32,
    near_m: f32,
    far_m: f32,
) -> (DistanceZone, Option<bool>) {
    if !distance_m.is_finite() {
        return (prev, None);
    }
    let near = near_m.max(0.0);
    let far = far_m.max(near + 0.5);
    let hyst = ((far - near) * 0.05).clamp(0.25, 2.0);

    match prev {
        DistanceZone::Unknown => {
            if distance_m <= near {
                (DistanceZone::Near, Some(true))
            } else if distance_m >= far {
                (DistanceZone::Far, Some(false))
            } else {
                (DistanceZone::InRange, None)
            }
        }
        DistanceZone::Near => {
            if distance_m >= far {
                (DistanceZone::Far, Some(false))
            } else if distance_m > near + hyst {
                (DistanceZone::InRange, None)
            } else {
                (DistanceZone::Near, None)
            }
        }
        DistanceZone::InRange => {
            if distance_m <= near {
                (DistanceZone::Near, Some(true))
            } else if distance_m >= far {
                (DistanceZone::Far, Some(false))
            } else {
                (DistanceZone::InRange, None)
            }
        }
        DistanceZone::Far => {
            if distance_m <= near {
                (DistanceZone::Near, Some(true))
            } else if distance_m < far - hyst {
                (DistanceZone::InRange, None)
            } else {
                (DistanceZone::Far, None)
            }
        }
    }
}

/// Component attached to plotting entities with `distance_check` or `frustum_check` enabled.
#[derive(Component, Debug, Clone)]
pub struct PlottingTriggerTarget {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Scene node ID.
    pub node_id: String,
    /// Optional embedded `3d-whaletwin*` layer ID (`""` for full 3D scenes).
    pub layer_id: String,
    /// Enable camera distance trigger checks.
    pub distance_enabled: bool,
    /// Near threshold in meters.
    pub near_m: f32,
    /// Far threshold in meters.
    pub far_m: f32,
    /// Optional `检测对象` target ID (`None` / `"__main__"` -> active slot camera, camera ID/name, or 3D node ID).
    pub distance_target_id: Option<String>,
    /// Enable camera frustum enter/exit trigger checks.
    pub frustum_enabled: bool,
    /// Optional `检测相机` ID (`None` / `"__main__"` -> active slot camera).
    pub frustum_camera_id: Option<String>,
}

/// Component attached to 3D nodes enabling `相机进入检测` (`在外隐藏内部` / `在内隐藏外部`).
#[derive(Component, Debug, Clone)]
pub struct CameraEnterVolume {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Scene node ID.
    pub node_id: String,
    /// Hide descendants when active camera is outside bounds (`在外隐藏内部`).
    pub hide_inside_when_outside: bool,
    /// Hide external sibling/scene roots when active camera is inside bounds (`在内隐藏外部`).
    pub hide_outside_when_inside: bool,
}

fn is_main_camera_alias(id: &str, main_cam_id: Option<&str>) -> bool {
    let trimmed = id.trim();
    trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("__main__")
        || trimmed.eq_ignore_ascii_case("activeCamera")
        || trimmed.eq_ignore_ascii_case("camera")
        || main_cam_id.is_some_and(|mid| mid == trimmed)
}

fn resolve_distance_ref_point(
    target_id: Option<&str>,
    active_cam_pos: Vec3,
    main_cam_id: Option<&str>,
    cameras: &[TwinCameraDef],
    lookup_node_center: &impl Fn(&str) -> Option<Vec3>,
) -> Vec3 {
    let Some(tid) = target_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return active_cam_pos;
    };
    if is_main_camera_alias(tid, main_cam_id) {
        return active_cam_pos;
    }
    if let Some(cam) = cameras.iter().find(|c| c.id == tid || c.name == tid) {
        let p = Vec3::from_array(cam.pose.position);
        if p.is_finite() {
            return p;
        }
    }
    if let Some(node_pos) = lookup_node_center(tid)
        && node_pos.is_finite()
    {
        return node_pos;
    }
    active_cam_pos
}

fn resolve_frustum_camera<'a>(
    camera_id: Option<&str>,
    main_cam_id: Option<&str>,
    cameras: &'a [TwinCameraDef],
) -> Option<&'a TwinCameraDef> {
    let cid = camera_id.map(str::trim).filter(|s| !s.is_empty())?;
    if is_main_camera_alias(cid, main_cam_id) {
        return None;
    }
    cameras.iter().find(|c| c.id == cid || c.name == cid)
}

/// ECS resource tracking previous trigger states per `(slot, node_id)`.
#[derive(Resource, Default, Debug)]
pub struct TriggerRuntimeState {
    /// Previous distance zone per `(slot, node_id)`.
    pub distance_zones: HashMap<(usize, String), DistanceZone>,
    /// Previous frustum visibility per `(slot, node_id)`.
    pub in_frustum: HashMap<(usize, String), bool>,
}

impl TriggerRuntimeState {
    /// Clears all tracked trigger states for `slot`.
    pub fn clear_slot(&mut self, slot: usize) {
        self.distance_zones.retain(|(s, _), _| *s != slot);
        self.in_frustum.retain(|(s, _), _| *s != slot);
    }
}

/// Grouped ECS queries/resources for [`step_plotting_triggers`].
#[derive(SystemParam)]
pub struct PlottingTriggersParams<'w, 's> {
    cameras: Query<
        'w,
        's,
        (
            &'static Camera,
            &'static GlobalTransform,
            &'static Frustum,
            Option<&'static RenderLayers>,
        ),
        With<Camera3d>,
    >,
    node_transforms: Query<'w, 's, &'static GlobalTransform, Without<Camera3d>>,
    visual_registry: Res<'w, NodeVisualRegistry>,
    trigger_state: ResMut<'w, TriggerRuntimeState>,
    pending_events: ResMut<'w, Pending3dEvents>,
    targets: Query<'w, 's, &'static PlottingTriggerTarget>,
}

/// Evaluates `DistanceNear`/`DistanceFar` and `FrustumEnter`/`FrustumExit` for ECS plotting entities
/// using Bevy's [`Frustum::intersects_obb`] (or explicit `检测相机` projection) and [`NodeVisualRegistry`].
pub fn step_plotting_triggers(mut params: PlottingTriggersParams<'_, '_>) {
    let mut slot_cams: [Option<(Vec3, &Frustum, [f32; 2])>; 32] = [None; 32];
    for (cam, cam_gt, frustum, layers) in &params.cameras {
        if !cam.is_active {
            continue;
        }
        let Some(slot) = slot_from_render_layers(layers) else {
            continue;
        };
        if slot < slot_cams.len() && slot_cams[slot].is_none() {
            let pos = cam_gt.translation();
            if pos.is_finite() {
                let vp_wh = cam
                    .logical_viewport_size()
                    .map_or([1600.0, 900.0], |v| [v.x.max(1.0), v.y.max(1.0)]);
                slot_cams[slot] = Some((pos, frustum, vp_wh));
            }
        }
    }

    for target in &params.targets {
        let Some((cam_pos, frustum, vp_wh)) = slot_cams.get(target.slot).copied().flatten() else {
            continue;
        };
        let Some(bounds) = params
            .visual_registry
            .get(target.slot, &target.node_id)
            .and_then(|rec| rec.world_bounds)
        else {
            continue;
        };

        let slot_cam_meta = params.visual_registry.slot_cameras(target.slot);
        let main_cam_id = slot_cam_meta.and_then(|(mid, _)| mid.as_deref());
        let cameras = slot_cam_meta.map_or(&[][..], |(_, cams)| cams.as_slice());

        let key_ref = SlotKeyRef(target.slot, target.node_id.as_str());
        let center = Vec3::from_array(bounds.center);

        if target.distance_enabled {
            let ref_point = resolve_distance_ref_point(
                target.distance_target_id.as_deref(),
                cam_pos,
                main_cam_id,
                cameras,
                &|nid| {
                    let rec = params.visual_registry.get(target.slot, nid)?;
                    if let Some(ent) = rec.root_entity
                        && let Ok(gt) = params.node_transforms.get(ent)
                    {
                        let t = gt.translation();
                        if t.is_finite() {
                            return Some(t);
                        }
                    }
                    rec.world_bounds.map(|b| Vec3::from_array(b.center))
                },
            );
            let dist = ref_point.distance(center);
            let evt = match params.trigger_state.distance_zones.entry_ref(&key_ref) {
                EntryRef::Occupied(mut occ) => {
                    let (next_zone, evt) =
                        evaluate_distance_hysteresis(*occ.get(), dist, target.near_m, target.far_m);
                    *occ.get_mut() = next_zone;
                    evt
                }
                EntryRef::Vacant(vac) => {
                    let (next_zone, evt) = evaluate_distance_hysteresis(
                        DistanceZone::Unknown,
                        dist,
                        target.near_m,
                        target.far_m,
                    );
                    vac.insert(next_zone);
                    evt
                }
            };
            match evt {
                Some(true) => params.pending_events.push_distance_near(
                    target.slot,
                    &target.layer_id,
                    &target.node_id,
                    dist,
                ),
                Some(false) => params.pending_events.push_distance_far(
                    target.slot,
                    &target.layer_id,
                    &target.node_id,
                    dist,
                ),
                None => {}
            }
        }

        if target.frustum_enabled {
            let is_in = if let Some(alt_cam) =
                resolve_frustum_camera(target.frustum_camera_id.as_deref(), main_cam_id, cameras)
            {
                let d = Vec3::from_array(alt_cam.pose.position)
                    .distance(Vec3::from_array(alt_cam.pose.target))
                    .max(1.0);
                let alt_proj = resolve_projection_params(Some(alt_cam), None, d, vp_wh);
                is_aabb_in_camera_view(bounds.center, bounds.size, alt_cam.pose, &alt_proj, vp_wh)
            } else {
                let half = Vec3::from_array(bounds.size) * 0.5;
                let aabb = Aabb::from_min_max(center - half, center + half);
                frustum.intersects_obb(&aabb, &Affine3A::IDENTITY, true, true)
            };
            let prev_in = match params.trigger_state.in_frustum.entry_ref(&key_ref) {
                EntryRef::Occupied(mut occ) => Some(occ.insert(is_in)),
                EntryRef::Vacant(vac) => {
                    vac.insert(is_in);
                    None
                }
            };
            match (prev_in, is_in) {
                (Some(false), true) | (None, true) => {
                    params.pending_events.push_frustum_enter(
                        target.slot,
                        &target.layer_id,
                        &target.node_id,
                    );
                }
                (Some(true), false) => {
                    params.pending_events.push_frustum_exit(
                        target.slot,
                        &target.layer_id,
                        &target.node_id,
                    );
                }
                _ => {}
            }
        }
    }
}

/// Grouped ECS queries/resources for [`step_camera_enter_volumes`].
#[derive(SystemParam)]
pub struct CameraEnterParams<'w, 's> {
    cameras: Query<
        'w,
        's,
        (
            &'static Camera,
            &'static GlobalTransform,
            Option<&'static RenderLayers>,
        ),
        With<Camera3d>,
    >,
    volumes:
        Query<'w, 's, (Entity, &'static CameraEnterVolume), Without<crate::models::RoomVolume>>,
    children_q: Query<'w, 's, &'static Children>,
    parents_q: Query<'w, 's, &'static ChildOf>,
    roots_q: Query<'w, 's, (Entity, &'static TwinSceneEntity)>,
    vis_q: Query<'w, 's, &'static mut Visibility>,
    visual_registry: Res<'w, NodeVisualRegistry>,
    prev_hidden_inside: Local<'s, HashSet<Entity>>,
    prev_hidden_outside: Local<'s, HashSet<Entity>>,
}

/// Evaluates `相机进入检测` (`在外隐藏内部` / `在内隐藏外部`) per frame for volumes carrying [`CameraEnterVolume`].
pub fn step_camera_enter_volumes(mut params: CameraEnterParams<'_, '_>) {
    let mut slot_cam_pos: [Option<Vec3>; 32] = [None; 32];
    for (cam, cam_gt, layers) in &params.cameras {
        if !cam.is_active {
            continue;
        }
        let Some(slot) = slot_from_render_layers(layers) else {
            continue;
        };
        if slot < slot_cam_pos.len() && slot_cam_pos[slot].is_none() {
            let pos = cam_gt.translation();
            if pos.is_finite() {
                slot_cam_pos[slot] = Some(pos);
            }
        }
    }

    let mut next_hidden_inside: HashSet<Entity> = HashSet::new();
    let mut next_hidden_outside: HashSet<Entity> = HashSet::new();
    let mut active_external_slots: HashMap<usize, HashSet<Entity>> = HashMap::new();

    for (vol_ent, vol) in &params.volumes {
        let Some(cam_pos) = slot_cam_pos.get(vol.slot).copied().flatten() else {
            continue;
        };
        let Some(bounds) = params
            .visual_registry
            .get(vol.slot, &vol.node_id)
            .and_then(|rec| rec.world_bounds)
        else {
            continue;
        };
        let center = Vec3::from_array(bounds.center);
        let half = (Vec3::from_array(bounds.size) * 0.5).max(Vec3::splat(0.1));
        let delta = (cam_pos - center).abs();
        let inside = delta.x <= half.x && delta.y <= half.y && delta.z <= half.z;

        if vol.hide_inside_when_outside
            && !inside
            && let Ok(children) = params.children_q.get(vol_ent)
        {
            for &child in children {
                next_hidden_inside.insert(child);
            }
        }

        if vol.hide_outside_when_inside && inside {
            let exempt = active_external_slots.entry(vol.slot).or_default();
            exempt.insert(vol_ent);
            for desc in params.children_q.iter_descendants(vol_ent) {
                exempt.insert(desc);
            }
            let mut cur = vol_ent;
            while let Ok(child_of) = params.parents_q.get(cur) {
                let p = child_of.parent();
                exempt.insert(p);
                cur = p;
            }
        }
    }

    for (slot, exempt) in &active_external_slots {
        for (ent, marker) in &params.roots_q {
            if marker.slot == *slot
                && marker.is_root
                && marker.layer_id != "__grid__"
                && !exempt.contains(&ent)
            {
                next_hidden_outside.insert(ent);
            }
        }
    }

    for &ent in params
        .prev_hidden_inside
        .difference(&next_hidden_inside)
        .chain(params.prev_hidden_outside.difference(&next_hidden_outside))
    {
        if !next_hidden_inside.contains(&ent)
            && !next_hidden_outside.contains(&ent)
            && let Ok(mut vis) = params.vis_q.get_mut(ent)
            && *vis == Visibility::Hidden
        {
            *vis = Visibility::Inherited;
        }
    }

    for &ent in next_hidden_inside.iter().chain(next_hidden_outside.iter()) {
        if let Ok(mut vis) = params.vis_q.get_mut(ent)
            && *vis != Visibility::Hidden
        {
            *vis = Visibility::Hidden;
        }
    }

    *params.prev_hidden_inside = next_hidden_inside;
    *params.prev_hidden_outside = next_hidden_outside;
}

/// Returns `true` for the 9 plotting `TwinNodeKind` variants handled by ECS `PlottingPlugin`.
#[must_use]
pub const fn is_plotting_node_kind(kind: TwinNodeKind) -> bool {
    matches!(
        kind,
        TwinNodeKind::Marker
            | TwinNodeKind::Flyline
            | TwinNodeKind::Fence
            | TwinNodeKind::Pipeline
            | TwinNodeKind::Streamer
            | TwinNodeKind::Polygon
            | TwinNodeKind::Heatmap
            | TwinNodeKind::VideoFusion
            | TwinNodeKind::MilitaryPlot
    )
}

#[derive(Default)]
struct SurfaceTriggerLedger {
    distance_zones: HashMap<String, DistanceZone>,
    in_frustum: HashMap<String, bool>,
    camera_vertical_y: HashMap<String, f32>,
    hovered_marker: Option<(String, String)>,
    carousel_idx: HashMap<String, (usize, f64)>,
}

static SURFACE_LEDGERS: OnceLock<Mutex<HashMap<String, SurfaceTriggerLedger>>> = OnceLock::new();

fn ledger_map() -> &'static Mutex<HashMap<String, SurfaceTriggerLedger>> {
    SURFACE_LEDGERS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Clears the cached overlay trigger ledger for `scope_key` (useful in tests).
pub fn clear_surface_trigger_ledger(scope_key: &str) {
    ledger_map().lock().remove(scope_key);
}

/// Active screen-space marker hit candidate passed from `overlay2d.rs`.
#[derive(Debug, Clone)]
pub struct OverlayMarkerHitCandidate {
    /// Node ID of the marker cluster.
    pub node_id: String,
    /// Disambiguated marker key.
    pub item_key: String,
    /// Screen-space base anchor `[x, y]`.
    pub screen_xy: [f32; 2],
    /// Optional screen-space top anchor `[x, y]` of the marker billboard span `[base .. base + eff_h]`.
    pub screen_top_xy: Option<[f32; 2]>,
    /// Hit radius in logical pixels.
    pub hit_radius_px: f32,
    /// Simultaneous selection allowed (`coexist_active`).
    pub simultaneous_select: bool,
    /// Clicking an already-selected item deselects it (`cancel_click_enable`).
    pub click_to_deselect: bool,
    /// Disable click interaction (`disable_click`).
    pub disable_click: bool,
    /// Optional item-level popup panel UID.
    pub popup_panel_uid: Option<String>,
}

fn distance_to_marker_candidate(cand: &OverlayMarkerHitCandidate, px: f32, py: f32) -> f32 {
    let [bx, by] = cand.screen_xy;
    if let Some([tx, ty]) = cand.screen_top_xy {
        let sx = tx - bx;
        let sy = ty - by;
        let len_sq = sx * sx + sy * sy;
        if len_sq > 1e-4 {
            let t = (((px - bx) * sx + (py - by) * sy) / len_sq).clamp(0.0, 1.0);
            let cx = bx + sx * t;
            let cy = by + sy * t;
            return (cx - px).hypot(cy - py);
        }
    }
    (bx - px).hypot(by - py)
}

/// Use the same projected billboard span for pointer release, hover and marker actions.
pub(crate) fn nearest_marker(
    candidates: &[OverlayMarkerHitCandidate],
    [px, py]: [f32; 2],
) -> Option<&OverlayMarkerHitCandidate> {
    candidates
        .iter()
        .filter_map(|candidate| {
            let distance = distance_to_marker_candidate(candidate, px, py);
            (distance <= candidate.hit_radius_px).then_some((distance, candidate))
        })
        .min_by(|a, b| a.0.total_cmp(&b.0))
        .map(|(_, candidate)| candidate)
}

fn ray_hits_aabb_forward(origin: Vec3, dir: Vec3, aabb_min: [f32; 3], aabb_max: [f32; 3]) -> bool {
    let mut t_min = 0.0_f32;
    let mut t_max = f32::INFINITY;
    let o = origin.to_array();
    let d = dir.to_array();
    for axis in 0..3 {
        if d[axis].abs() < 1e-6 {
            if o[axis] < aabb_min[axis] || o[axis] > aabb_max[axis] {
                return false;
            }
        } else {
            let inv = 1.0 / d[axis];
            let mut t1 = (aabb_min[axis] - o[axis]) * inv;
            let mut t2 = (aabb_max[axis] - o[axis]) * inv;
            if t1 > t2 {
                std::mem::swap(&mut t1, &mut t2);
            }
            t_min = t_min.max(t1);
            t_max = t_max.min(t2);
            if t_min > t_max {
                return false;
            }
        }
    }
    t_max >= 0.0
}

/// Pure-Rust frustum containment test using [`project_world_to_viewport`] across `[0..w, 0..h]`,
/// augmented with viewport view-ray intersection so large planes filling the frustum also match.
#[must_use]
pub fn is_aabb_in_camera_view(
    center: [f32; 3],
    size: [f32; 3],
    pose: CameraPose,
    params: &CameraProjectionParams,
    viewport_wh: [f32; 2],
) -> bool {
    let hx = size[0].abs() * 0.5;
    let hy = size[1].abs() * 0.5;
    let hz = size[2].abs() * 0.5;
    let vw = viewport_wh[0].max(1.0);
    let vh = viewport_wh[1].max(1.0);

    for sx in [-1.0_f32, 0.0, 1.0] {
        for sy in [-1.0_f32, 0.0, 1.0] {
            for sz in [-1.0_f32, 0.0, 1.0] {
                let pt = [
                    center[0] + sx * hx,
                    center[1] + sy * hy,
                    center[2] + sz * hz,
                ];
                if let Some([px, py]) = project_world_to_viewport(pt, pose, params, viewport_wh)
                    && px >= 0.0
                    && px <= vw
                    && py >= 0.0
                    && py <= vh
                {
                    return true;
                }
            }
        }
    }

    let aabb_min = [center[0] - hx, center[1] - hy, center[2] - hz];
    let aabb_max = [center[0] + hx, center[1] + hy, center[2] + hz];
    for &(rx, ry) in &[
        (0.5_f32, 0.5_f32),
        (0.15, 0.15),
        (0.85, 0.15),
        (0.15, 0.85),
        (0.85, 0.85),
    ] {
        if let Some((origin, dir)) =
            unproject_viewport_ray([0.0, 0.0, vw, vh], pose, params, vw * rx, vh * ry)
            && ray_hits_aabb_forward(
                Vec3::from_array(origin),
                Vec3::from_array(dir),
                aabb_min,
                aabb_max,
            )
        {
            return true;
        }
    }
    false
}

/// Snapshot of active marker & 3D node selections/hover returned to `overlay2d.rs` for popup filtering.
#[derive(Debug, Clone, Default)]
pub struct OverlayInteractionSnapshot<'a> {
    /// Selected marker keys per `node_id` (borrowed from input when unchanged).
    pub selected_by_node: Cow<'a, HashMap<String, Vec<String>>>,
    /// Currently hovered `(node_id, item_key)` if pointer is over a marker.
    pub hovered_marker: Option<(String, String)>,
    /// Active carousel `(node_id -> item_key)` per carousel node.
    pub carousel_active_key: HashMap<String, String>,
    /// Selected 3D scene node IDs (for non-marker node popups like 3D map regions).
    pub selected_node_ids: Vec<String>,
    /// Currently hovered 3D scene node ID (for non-marker node popups like 3D map regions).
    pub hovered_node_id: Option<String>,
}

/// Parameters for [`step_surface_triggers_and_markers`].
pub struct SurfaceTriggerInput<'a, 's> {
    /// Unique ledger scope key (e.g. board ID).
    pub scope_key: &'a str,
    /// Embedded layer ID (`""` for standalone `SceneView::Scene`).
    pub layer_id: &'a str,
    /// Active twin document.
    pub twin_doc: &'a TwinSceneDocument,
    /// Active camera pose.
    pub camera_pose: CameraPose,
    /// Active projection parameters.
    pub proj_params: &'a CameraProjectionParams,
    /// Viewport logical dimensions `[w, h]`.
    pub viewport_wh: [f32; 2],
    /// Local pointer coordinates relative to the 3D viewport `[x, y]`.
    pub local_pointer: Option<[f32; 2]>,
    /// True if a click occurred this frame.
    pub clicked_this_frame: bool,
    /// Current timestamp in milliseconds.
    pub now_ms: f64,
    /// Pre-projected marker hit candidates for this frame.
    pub marker_candidates: &'a [OverlayMarkerHitCandidate],
    /// Optional world bounds map (`node_id -> NodeWorldBounds`).
    pub node_bounds: &'a HashMap<String, NodeWorldBounds>,
    /// Authoritative selected marker keys per node ID from [`crate::surface::TwinSurfaceState`].
    pub selected_markers: &'s HashMap<String, Vec<String>>,
}

/// Evaluates non-plotting node `distance_check`/`frustum_check` triggers and marker item
/// click/hover/carousel state transitions for `overlay2d.rs`, pushing `CanvasEvent`s directly
/// to `out_events`.
pub fn step_surface_triggers_and_markers<'s>(
    input: &SurfaceTriggerInput<'_, 's>,
    out_events: &mut Vec<CanvasEvent>,
) -> OverlayInteractionSnapshot<'s> {
    let mut guard = ledger_map().lock();
    if !guard.contains_key(input.scope_key) {
        guard.insert(input.scope_key.to_owned(), SurfaceTriggerLedger::default());
    }
    let Some(ledger) = guard.get_mut(input.scope_key) else {
        return OverlayInteractionSnapshot {
            selected_by_node: Cow::Borrowed(input.selected_markers),
            ..OverlayInteractionSnapshot::default()
        };
    };
    let cam_pos = Vec3::from_array(input.camera_pose.position);
    let main_cam_id = input.twin_doc.scene_settings.main_camera_id.as_deref();
    let cameras = input.twin_doc.cameras.as_slice();

    // 1. Evaluate distance/frustum triggers on non-plotting nodes (e.g. `Primitive`, `GltfModel`).
    for node in &input.twin_doc.nodes {
        if !node.visible || is_plotting_node_kind(node.kind) {
            continue;
        }
        let active_distance = node.distance_check.as_ref().filter(|dc| dc.enabled);
        let active_frustum = node.frustum_check
            && !matches!(
                node.kind,
                TwinNodeKind::GltfModel | TwinNodeKind::InstancedMesh
            );
        if active_distance.is_none() && !active_frustum {
            continue;
        }
        let (center, size) = input.node_bounds.get(&node.id).map_or_else(
            || {
                let anchor = resolve_node_world_anchor(node, input.twin_doc);
                (anchor.to_array(), [1.0, 1.0, 1.0])
            },
            |b| (b.center, b.size),
        );

        if let Some(dc) = active_distance {
            let ref_point = resolve_distance_ref_point(
                dc.camera_id.as_deref(),
                cam_pos,
                main_cam_id,
                cameras,
                &|tid| {
                    if let Some(b) = input.node_bounds.get(tid) {
                        return Some(Vec3::from_array(b.center));
                    }
                    input
                        .twin_doc
                        .nodes
                        .iter()
                        .find(|n| n.id == tid || n.name == tid)
                        .map(|n| resolve_node_world_anchor(n, input.twin_doc))
                },
            );
            let dist = ref_point.distance(Vec3::from_array(center));
            let prev = ledger
                .distance_zones
                .get(&node.id)
                .copied()
                .unwrap_or(DistanceZone::Unknown);
            let (next_zone, evt) = evaluate_distance_hysteresis(prev, dist, dc.near_m, dc.far_m);
            if let Some(slot) = ledger.distance_zones.get_mut(&node.id) {
                *slot = next_zone;
            } else {
                ledger.distance_zones.insert(node.id.clone(), next_zone);
            }
            match evt {
                Some(true) => out_events.push(CanvasEvent::DistanceNear {
                    layer_id: input.layer_id.to_owned(),
                    node_id: node.id.clone(),
                    distance_m: dist,
                }),
                Some(false) => out_events.push(CanvasEvent::DistanceFar {
                    layer_id: input.layer_id.to_owned(),
                    node_id: node.id.clone(),
                    distance_m: dist,
                }),
                None => {}
            }
        }

        if active_frustum {
            let frustum_cam_id = node
                .extra_props
                .get("check-frustum-camera")
                .or_else(|| node.extra_props.get("frustumCameraId"))
                .and_then(|v| match v {
                    TwinPropValue::Str(s) => Some(s.as_str()),
                    _ => None,
                });
            let is_in = if let Some(alt_cam) =
                resolve_frustum_camera(frustum_cam_id, main_cam_id, cameras)
            {
                let alt_dist = Vec3::from_array(alt_cam.pose.position)
                    .distance(Vec3::from_array(alt_cam.pose.target))
                    .max(1.0);
                let alt_proj =
                    resolve_projection_params(Some(alt_cam), None, alt_dist, input.viewport_wh);
                is_aabb_in_camera_view(center, size, alt_cam.pose, &alt_proj, input.viewport_wh)
            } else {
                is_aabb_in_camera_view(
                    center,
                    size,
                    input.camera_pose,
                    input.proj_params,
                    input.viewport_wh,
                )
            };
            let prev = ledger.in_frustum.get(&node.id).copied();
            if let Some(slot) = ledger.in_frustum.get_mut(&node.id) {
                *slot = is_in;
            } else {
                ledger.in_frustum.insert(node.id.clone(), is_in);
            }
            match (prev, is_in) {
                (Some(false), true) | (None, true) => {
                    out_events.push(CanvasEvent::FrustumEnter {
                        layer_id: input.layer_id.to_owned(),
                        node_id: node.id.clone(),
                    });
                }
                (Some(true), false) => {
                    out_events.push(CanvasEvent::FrustumExit {
                        layer_id: input.layer_id.to_owned(),
                        node_id: node.id.clone(),
                    });
                }
                _ => {}
            }
        }
    }

    // 1b. Evaluate camera vertical focus triggers (`垂直方向靠近焦点时` / `垂直方向远离焦点时`).
    // Live parity: track `camera.position.y` (`status.yDistance`) only when `camera_distance_check`
    // is enabled, establish baseline on Frame 1 without emitting, and emit on directional threshold crossing.
    let default_main_id = main_cam_id.or_else(|| cameras.first().map(|c| c.id.as_str()));
    ledger.camera_vertical_y.retain(|cid, _| {
        cameras.iter().any(|c| {
            c.id == *cid
                && c.camera_distance_check
                && matches!(
                    c.kind,
                    TwinCameraKind::ArcRotate | TwinCameraKind::Walk | TwinCameraKind::Fps
                )
        })
    });
    for cam in cameras {
        if !cam.camera_distance_check
            || !matches!(
                cam.kind,
                TwinCameraKind::ArcRotate | TwinCameraKind::Walk | TwinCameraKind::Fps
            )
        {
            continue;
        }
        let pose = if default_main_id == Some(cam.id.as_str()) {
            input.camera_pose
        } else {
            cam.pose
        };
        // Honor `cam.check_camera` (`检测对象`) when configured to monitor a specific camera or
        // compute vertical distance relative to a target node (`DEF-TWIN-16`).
        let cur_y = match cam
            .check_camera
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(ref_id) if ref_id != cam.id => {
                if is_main_camera_alias(ref_id, main_cam_id) || default_main_id == Some(ref_id) {
                    input.camera_pose.position[1]
                } else if let Some(other_cam) =
                    cameras.iter().find(|c| c.id == ref_id || c.name == ref_id)
                {
                    other_cam.pose.position[1]
                } else if let Some(target_node) = input
                    .twin_doc
                    .nodes
                    .iter()
                    .find(|n| n.id == ref_id || n.name == ref_id)
                {
                    let node_y = input
                        .node_bounds
                        .get(&target_node.id)
                        .map_or(target_node.position[1], |b| b.center[1]);
                    (pose.position[1] - node_y).abs()
                } else {
                    pose.position[1]
                }
            }
            _ => pose.position[1],
        };
        if !cur_y.is_finite() {
            continue;
        }
        let Some(prev_y) = ledger.camera_vertical_y.insert(cam.id.clone(), cur_y) else {
            continue;
        };
        let mut crossed_near = false;
        let mut crossed_far = false;
        for rule in &input.twin_doc.interactions {
            if !rule.enabled {
                continue;
            }
            let trig = rule.trigger.trim();
            if trig != "cameraFocusNearVertical" && trig != "cameraFocusFarVertical" {
                continue;
            }
            let matches_cam = match rule
                .target_node_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some("__all__") | Some("*") => true,
                Some(id) if is_main_camera_alias(id, main_cam_id) => {
                    default_main_id == Some(cam.id.as_str())
                }
                Some(id) => id == cam.id,
                None => default_main_id == Some(cam.id.as_str()),
            };
            if !matches_cam {
                continue;
            }
            let threshold_m = rule
                .trigger_threshold
                .filter(|v| v.is_finite() && *v >= 0.0)
                .unwrap_or(10.0);
            if trig == "cameraFocusNearVertical" && prev_y > threshold_m && cur_y <= threshold_m {
                crossed_near = true;
            } else if trig == "cameraFocusFarVertical"
                && prev_y <= threshold_m
                && cur_y > threshold_m
            {
                crossed_far = true;
            }
        }
        if crossed_near {
            out_events.push(CanvasEvent::CameraFocusNearVertical {
                camera_id: cam.id.clone(),
                distance_m: cur_y,
                prev_distance_m: Some(prev_y),
            });
        }
        if crossed_far {
            out_events.push(CanvasEvent::CameraFocusFarVertical {
                camera_id: cam.id.clone(),
                distance_m: cur_y,
                prev_distance_m: Some(prev_y),
            });
        }
    }

    // 2. Hit-test pointer against projected marker candidates for hover & sub-item click events.
    let hovered = input
        .local_pointer
        .and_then(|point| nearest_marker(input.marker_candidates, point));

    let hover_changed = match (&ledger.hovered_marker, hovered) {
        (None, None) => false,
        (Some((old_node, old_key)), Some(cand)) => {
            old_node != &cand.node_id || old_key != &cand.item_key
        }
        _ => true,
    };
    if hover_changed {
        if let Some((old_node, old_key)) = ledger.hovered_marker.take() {
            out_events.push(CanvasEvent::ObjectHoverLeave {
                layer_id: input.layer_id.to_owned(),
                node_id: old_node,
                monomer_id: Some(old_key),
            });
        }
        if let Some(cand) = hovered {
            out_events.push(CanvasEvent::ObjectHoverEnter {
                layer_id: input.layer_id.to_owned(),
                node_id: cand.node_id.clone(),
                monomer_id: Some(cand.item_key.clone()),
            });
            ledger.hovered_marker = Some((cand.node_id.clone(), cand.item_key.clone()));
        }
    }

    let mut selected_by_node = Cow::Borrowed(input.selected_markers);
    if input.clicked_this_frame
        && let Some(cand) = hovered
        && !cand.disable_click
    {
        out_events.push(CanvasEvent::MarkerClicked {
            layer_id: input.layer_id.to_owned(),
            node_id: cand.node_id.clone(),
            marker_id: cand.item_key.clone(),
            marker_key: Some(cand.item_key.clone()),
            marker_state: Some("click".to_owned()),
        });

        let already = selected_by_node
            .get(&cand.node_id)
            .is_some_and(|sel| sel.iter().any(|k| k == &cand.item_key));
        if already {
            if cand.click_to_deselect {
                let selected = selected_by_node
                    .to_mut()
                    .entry(cand.node_id.clone())
                    .or_default();
                selected.retain(|k| k != &cand.item_key);
                out_events.push(CanvasEvent::MarkerDeselected {
                    layer_id: input.layer_id.to_owned(),
                    node_id: cand.node_id.clone(),
                    marker_id: cand.item_key.clone(),
                    marker_key: Some(cand.item_key.clone()),
                });
            }
        } else {
            let selected = selected_by_node
                .to_mut()
                .entry(cand.node_id.clone())
                .or_default();
            if !cand.simultaneous_select {
                for old_key in selected.drain(..) {
                    out_events.push(CanvasEvent::MarkerDeselected {
                        layer_id: input.layer_id.to_owned(),
                        node_id: cand.node_id.clone(),
                        marker_id: old_key.clone(),
                        marker_key: Some(old_key),
                    });
                }
            }
            selected.push(cand.item_key.clone());
            out_events.push(CanvasEvent::MarkerSelected {
                layer_id: input.layer_id.to_owned(),
                node_id: cand.node_id.clone(),
                marker_id: cand.item_key.clone(),
                marker_key: Some(cand.item_key.clone()),
                marker_state: Some("click".to_owned()),
            });
        }
    }

    // 3. Advance popup carousel timers (`TwinPopupShowMode::Carousel`).
    let mut carousel_active_key = HashMap::new();
    for node in &input.twin_doc.nodes {
        if !node.visible {
            continue;
        }
        let is_marker = node.kind == TwinNodeKind::Marker
            || matches!(node.payload, Some(TwinNodePayload::Marker { .. }));
        if !is_marker {
            continue;
        }
        let Some(popup) = resolve_marker_popup(node, None) else {
            continue;
        };
        if !popup.enabled || popup.show_mode != TwinPopupShowMode::Carousel {
            continue;
        }
        let cfg = resolve_marker_config(node, &input.twin_doc.scene_settings.world_origin);
        let validated = deduplicate_marker_keys(&cfg.items, 0, &node.id);
        let items = resolve_effective_marker_items(node, &validated.items);
        if !items.is_empty() {
            let interval_ms = f64::from(cfg.carousel_interval_sec.max(0.5)) * 1000.0;
            let entry = if let Some(existing) = ledger.carousel_idx.get_mut(&node.id) {
                existing
            } else {
                ledger
                    .carousel_idx
                    .entry(node.id.clone())
                    .or_insert((0, input.now_ms))
            };
            if input.now_ms - entry.1 >= interval_ms {
                entry.0 = (entry.0 + 1) % items.len();
                entry.1 = input.now_ms;
            }
            let item = &items[entry.0 % items.len()];
            carousel_active_key.insert(node.id.clone(), item.key.clone());
        }
    }

    OverlayInteractionSnapshot {
        selected_by_node,
        hovered_marker: ledger.hovered_marker.clone(),
        carousel_active_key,
        selected_node_ids: Vec::new(),
        hovered_node_id: None,
    }
}

/// Evaluates whether a node or marker item's linked [`TwinNodePopup`] should be visible.
#[must_use]
pub fn is_popup_visible_for_item(
    popup: &TwinNodePopup,
    node_id: &str,
    item_key: Option<&str>,
    snapshot: &OverlayInteractionSnapshot<'_>,
) -> bool {
    if !popup.enabled {
        return false;
    }
    let is_hovered = || -> bool {
        if let Some(k) = item_key {
            snapshot
                .hovered_marker
                .as_ref()
                .is_some_and(|(nid, ik)| nid == node_id && k == ik)
        } else {
            snapshot.hovered_node_id.as_deref() == Some(node_id)
                || snapshot
                    .hovered_marker
                    .as_ref()
                    .is_some_and(|(nid, _)| nid == node_id)
        }
    };
    let is_selected = || -> bool {
        if let Some(k) = item_key {
            snapshot
                .selected_by_node
                .get(node_id)
                .is_some_and(|sel| sel.iter().any(|s| s == k))
        } else {
            snapshot.selected_node_ids.iter().any(|id| id == node_id)
                || snapshot
                    .selected_by_node
                    .get(node_id)
                    .is_some_and(|sel| !sel.is_empty())
        }
    };
    match popup.show_mode {
        TwinPopupShowMode::All => true,
        TwinPopupShowMode::Carousel => match item_key {
            Some(k) => snapshot
                .carousel_active_key
                .get(node_id)
                .is_some_and(|active| active == k),
            None => true,
        },
        TwinPopupShowMode::Hover => {
            if is_hovered() {
                return true;
            }
            if popup.sync_hover_click && is_selected() {
                return true;
            }
            false
        }
        TwinPopupShowMode::Click => {
            if is_selected() {
                return true;
            }
            if popup.sync_hover_click && is_hovered() {
                return true;
            }
            false
        }
    }
}

/// Computes a `TwinSceneNode`'s world-space anchor position for 2D overlay labels/popups,
/// traversing its full ancestor transform hierarchy (supporting child `3D地图` regions).
#[must_use]
pub fn resolve_node_world_anchor(node: &TwinSceneNode, doc: &TwinSceneDocument) -> Vec3 {
    let origin = &doc.scene_settings.world_origin;
    if node
        .parent_id
        .as_deref()
        .is_some_and(|pid| !pid.is_empty() && pid != node.id)
    {
        let world_mat = crate::surface::TwinSurfaceState::v2_node_world_mat4(doc, node);
        let pos = world_mat.w_axis.truncate();
        if pos.is_finite() {
            return pos;
        }
    }
    let base = Vec3::from_array(node.position);
    let safe_base = if base.is_finite() { base } else { Vec3::ZERO };
    if let Some(ind) = &node.independent_origin
        && ind.enabled
    {
        let [ox, oy, oz] = resolve_world_origin_llh(origin);
        let enu = enu_offset_vec3(ind.lon, ind.lat, ind.alt, ox, oy, oz);
        if enu.is_finite() {
            safe_base + enu
        } else {
            safe_base
        }
    } else {
        safe_base
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use digitaltwin_scene::TwinPropValue;

    #[test]
    fn surface_triggers_supports_marker_without_payload_carousel_and_click() {
        let scope = "test-kit-marker-no-payload";
        clear_surface_trigger_ledger(scope);

        let mut node = TwinSceneNode {
            id: "mk-kit-car".to_owned(),
            name: "Kit Marker".to_owned(),
            kind: TwinNodeKind::Marker,
            ..Default::default()
        };
        node.extra_props
            .insert("mark-key".to_owned(), TwinPropValue::Str("kit-k1".into()));
        node.extra_props
            .insert("markText".to_owned(), TwinPropValue::Str("传感器A".into()));
        node.extra_props.insert(
            "mark-panel-uid".to_owned(),
            TwinPropValue::Str("panel-kit-1".into()),
        );
        node.extra_props.insert(
            "mark-panel-show-mode".to_owned(),
            TwinPropValue::Str("carousel-show".into()),
        );
        node.extra_props
            .insert("carousel-duration".to_owned(), TwinPropValue::Float(2.0));

        let mut twin_doc = TwinSceneDocument::default();
        twin_doc.nodes.push(node);

        let candidate = OverlayMarkerHitCandidate {
            node_id: "mk-kit-car".to_owned(),
            item_key: "kit-k1".to_owned(),
            screen_xy: [120.0, 90.0],
            screen_top_xy: None,
            hit_radius_px: 18.0,
            simultaneous_select: false,
            click_to_deselect: true,
            disable_click: false,
            popup_panel_uid: Some("panel-kit-1".to_owned()),
        };

        let empty_selected = HashMap::new();
        let mut out_events = Vec::new();
        let snap = step_surface_triggers_and_markers(
            &SurfaceTriggerInput {
                scope_key: scope,
                layer_id: "",
                twin_doc: &twin_doc,
                camera_pose: CameraPose::default(),
                proj_params: &CameraProjectionParams::default(),
                viewport_wh: [800.0, 600.0],
                local_pointer: Some([120.0, 90.0]),
                clicked_this_frame: true,
                now_ms: 100.0,
                marker_candidates: &[candidate],
                node_bounds: &HashMap::new(),
                selected_markers: &empty_selected,
            },
            &mut out_events,
        );

        assert_eq!(
            snap.carousel_active_key
                .get("mk-kit-car")
                .map(String::as_str),
            Some("kit-k1")
        );
        assert!(out_events.iter().any(|e| matches!(
            e,
            CanvasEvent::MarkerClicked { node_id, marker_id, .. }
            if node_id == "mk-kit-car" && marker_id == "kit-k1"
        )));
        assert!(out_events.iter().any(|e| matches!(
            e,
            CanvasEvent::MarkerSelected { node_id, marker_id, .. }
            if node_id == "mk-kit-car" && marker_id == "kit-k1"
        )));

        clear_surface_trigger_ledger(scope);
    }

    #[test]
    fn surface_triggers_restricts_frustum_check_to_primitive_nodes() {
        let scope = "test-primitive-only-frustum";
        clear_surface_trigger_ledger(scope);

        let mut twin_doc = TwinSceneDocument::default();
        twin_doc.nodes.push(TwinSceneNode {
            id: "prim-in-view".to_owned(),
            kind: TwinNodeKind::Primitive,
            position: [0.0, 0.0, -10.0],
            visible: true,
            frustum_check: true,
            ..Default::default()
        });
        twin_doc.nodes.push(TwinSceneNode {
            id: "gltf-in-view".to_owned(),
            kind: TwinNodeKind::GltfModel,
            position: [0.0, 0.0, -10.0],
            visible: true,
            frustum_check: true,
            ..Default::default()
        });

        let mut out_events = Vec::new();
        let _ = step_surface_triggers_and_markers(
            &SurfaceTriggerInput {
                scope_key: scope,
                layer_id: "",
                twin_doc: &twin_doc,
                camera_pose: CameraPose {
                    position: [0.0, 0.0, 0.0],
                    target: [0.0, 0.0, -10.0],
                },
                proj_params: &CameraProjectionParams::default(),
                viewport_wh: [800.0, 600.0],
                local_pointer: None,
                clicked_this_frame: false,
                now_ms: 100.0,
                marker_candidates: &[],
                node_bounds: &HashMap::new(),
                selected_markers: &HashMap::new(),
            },
            &mut out_events,
        );

        assert!(out_events.iter().any(|e| matches!(
            e,
            CanvasEvent::FrustumEnter { node_id, .. } if node_id == "prim-in-view"
        )));
        assert!(!out_events.iter().any(|e| matches!(
            e,
            CanvasEvent::FrustumEnter { node_id, .. } | CanvasEvent::FrustumExit { node_id, .. }
            if node_id == "gltf-in-view"
        )));

        clear_surface_trigger_ledger(scope);
    }

    #[test]
    fn distance_check_evaluates_against_moving_scene_node_and_non_main_camera() {
        let scope = "test-distance-target-node-and-cam";
        clear_surface_trigger_ledger(scope);

        let mut twin_doc = TwinSceneDocument::default();
        twin_doc.scene_settings.main_camera_id = Some("cam-main".into());
        twin_doc.cameras.push(TwinCameraDef {
            id: "cam-main".into(),
            pose: CameraPose {
                position: [0.0, 0.0, 200.0],
                target: [0.0, 0.0, 0.0],
            },
            ..TwinCameraDef::default()
        });
        twin_doc.cameras.push(TwinCameraDef {
            id: "cam-aux".into(),
            pose: CameraPose {
                position: [0.0, 0.0, 5.0],
                target: [0.0, 0.0, 0.0],
            },
            ..TwinCameraDef::default()
        });
        twin_doc.nodes.push(TwinSceneNode {
            id: "mover-car".into(),
            kind: TwinNodeKind::Primitive,
            position: [0.0, 0.0, 2.0],
            visible: true,
            ..Default::default()
        });
        twin_doc.nodes.push(TwinSceneNode {
            id: "gate-node".into(),
            kind: TwinNodeKind::Primitive,
            position: [0.0, 0.0, 0.0],
            visible: true,
            distance_check: Some(digitaltwin_scene::TwinDistanceCheck {
                enabled: true,
                near_m: 10.0,
                far_m: 30.0,
                camera_id: Some("mover-car".into()),
            }),
            ..Default::default()
        });
        twin_doc.nodes.push(TwinSceneNode {
            id: "aux-cam-sensor".into(),
            kind: TwinNodeKind::Primitive,
            position: [0.0, 0.0, 1.0],
            visible: true,
            distance_check: Some(digitaltwin_scene::TwinDistanceCheck {
                enabled: true,
                near_m: 10.0,
                far_m: 30.0,
                camera_id: Some("cam-aux".into()),
            }),
            ..Default::default()
        });

        let mut node_bounds = HashMap::new();
        node_bounds.insert(
            "mover-car".into(),
            NodeWorldBounds {
                center: [0.0, 0.0, 2.0],
                size: [1.0, 1.0, 1.0],
            },
        );
        let mut out_events = Vec::new();
        let _ = step_surface_triggers_and_markers(
            &SurfaceTriggerInput {
                scope_key: scope,
                layer_id: "",
                twin_doc: &twin_doc,
                camera_pose: CameraPose {
                    position: [0.0, 0.0, 200.0],
                    target: [0.0, 0.0, 0.0],
                },
                proj_params: &CameraProjectionParams::default(),
                viewport_wh: [800.0, 600.0],
                local_pointer: None,
                clicked_this_frame: false,
                now_ms: 100.0,
                marker_candidates: &[],
                node_bounds: &node_bounds,
                selected_markers: &HashMap::new(),
            },
            &mut out_events,
        );
        assert!(out_events.iter().any(|e| matches!(
            e,
            CanvasEvent::DistanceNear { node_id, distance_m, .. }
            if node_id == "gate-node" && (*distance_m - 2.0).abs() < 1e-3
        )));
        assert!(out_events.iter().any(|e| matches!(
            e,
            CanvasEvent::DistanceNear { node_id, distance_m, .. }
            if node_id == "aux-cam-sensor" && (*distance_m - 4.0).abs() < 1e-3
        )));

        // Move `mover-car` far away -> `gate-node` emits DistanceFar while active camera is still at z=200
        out_events.clear();
        node_bounds.insert(
            "mover-car".into(),
            NodeWorldBounds {
                center: [0.0, 0.0, 50.0],
                size: [1.0, 1.0, 1.0],
            },
        );
        let _ = step_surface_triggers_and_markers(
            &SurfaceTriggerInput {
                scope_key: scope,
                layer_id: "",
                twin_doc: &twin_doc,
                camera_pose: CameraPose {
                    position: [0.0, 0.0, 200.0],
                    target: [0.0, 0.0, 0.0],
                },
                proj_params: &CameraProjectionParams::default(),
                viewport_wh: [800.0, 600.0],
                local_pointer: None,
                clicked_this_frame: false,
                now_ms: 200.0,
                marker_candidates: &[],
                node_bounds: &node_bounds,
                selected_markers: &HashMap::new(),
            },
            &mut out_events,
        );
        assert!(out_events.iter().any(|e| matches!(
            e,
            CanvasEvent::DistanceFar { node_id, .. } if node_id == "gate-node"
        )));

        clear_surface_trigger_ledger(scope);
    }

    #[test]
    fn frustum_check_evaluates_against_explicit_non_main_camera_on_primitive() {
        let scope = "test-frustum-explicit-alt-camera";
        clear_surface_trigger_ledger(scope);

        let mut twin_doc = TwinSceneDocument::default();
        twin_doc.scene_settings.main_camera_id = Some("cam-main".into());
        twin_doc.cameras.push(TwinCameraDef {
            id: "cam-main".into(),
            pose: CameraPose {
                position: [0.0, 0.0, 0.0],
                target: [0.0, 0.0, -10.0],
            },
            ..TwinCameraDef::default()
        });
        twin_doc.cameras.push(TwinCameraDef {
            id: "cam-watch".into(),
            pose: CameraPose {
                position: [500.0, 0.0, 0.0],
                target: [500.0, 0.0, -10.0],
            },
            ..TwinCameraDef::default()
        });
        twin_doc.nodes.push(TwinSceneNode {
            id: "prim-watched-by-aux".into(),
            kind: TwinNodeKind::Primitive,
            position: [0.0, 0.0, -10.0],
            visible: true,
            frustum_check: true,
            extra_props: std::collections::BTreeMap::from([(
                "check-frustum-camera".to_owned(),
                TwinPropValue::Str("cam-watch".into()),
            )]),
            ..Default::default()
        });

        let mut out_events = Vec::new();
        let _ = step_surface_triggers_and_markers(
            &SurfaceTriggerInput {
                scope_key: scope,
                layer_id: "",
                twin_doc: &twin_doc,
                camera_pose: CameraPose {
                    position: [0.0, 0.0, 0.0],
                    target: [0.0, 0.0, -10.0],
                },
                proj_params: &CameraProjectionParams::default(),
                viewport_wh: [800.0, 600.0],
                local_pointer: None,
                clicked_this_frame: false,
                now_ms: 100.0,
                marker_candidates: &[],
                node_bounds: &HashMap::new(),
                selected_markers: &HashMap::new(),
            },
            &mut out_events,
        );
        // Active camera sees origin (0,0,-10), but cam-watch at x=500 does NOT -> must not fire FrustumEnter
        assert!(
            !out_events.iter().any(|e| matches!(
                e,
                CanvasEvent::FrustumEnter { node_id, .. } if node_id == "prim-watched-by-aux"
            )),
            "expected no FrustumEnter for cam-watch at x=500, got: {out_events:?}"
        );

        clear_surface_trigger_ledger(scope);
    }

    #[test]
    fn surface_triggers_skips_inactive_non_plotting_nodes_and_preserves_selected_markers() {
        let scope = "test-skip-inactive-and-selected-markers";
        clear_surface_trigger_ledger(scope);

        let mut twin_doc = TwinSceneDocument::default();
        // Inactive Primitive with no triggers enabled (and non-trivial parent_id).
        twin_doc.nodes.push(TwinSceneNode {
            id: "idle-prim".to_owned(),
            kind: TwinNodeKind::Primitive,
            parent_id: Some("missing-parent".to_owned()),
            position: [0.0, 0.0, -5.0],
            visible: true,
            ..Default::default()
        });
        // Non-Primitive with disabled distance_check and ineligible frustum_check.
        twin_doc.nodes.push(TwinSceneNode {
            id: "idle-gltf".to_owned(),
            kind: TwinNodeKind::GltfModel,
            position: [0.0, 0.0, -5.0],
            visible: true,
            frustum_check: true,
            distance_check: Some(digitaltwin_scene::TwinDistanceCheck {
                enabled: false,
                near_m: 10.0,
                far_m: 30.0,
                camera_id: None,
            }),
            ..Default::default()
        });
        // Active GltfModel with enabled distance_check.
        twin_doc.nodes.push(TwinSceneNode {
            id: "active-gltf".to_owned(),
            kind: TwinNodeKind::GltfModel,
            position: [0.0, 0.0, -4.0],
            visible: true,
            distance_check: Some(digitaltwin_scene::TwinDistanceCheck {
                enabled: true,
                near_m: 10.0,
                far_m: 30.0,
                camera_id: None,
            }),
            ..Default::default()
        });
        // Active Primitive with frustum_check.
        twin_doc.nodes.push(TwinSceneNode {
            id: "active-prim".to_owned(),
            kind: TwinNodeKind::Primitive,
            position: [0.0, 0.0, -10.0],
            visible: true,
            frustum_check: true,
            ..Default::default()
        });

        let candidate = OverlayMarkerHitCandidate {
            node_id: "mk-1".to_owned(),
            item_key: "k1".to_owned(),
            screen_xy: [100.0, 100.0],
            screen_top_xy: None,
            hit_radius_px: 16.0,
            simultaneous_select: false,
            click_to_deselect: true,
            disable_click: false,
            popup_panel_uid: None,
        };
        let mut selected = HashMap::from([("mk-1".to_owned(), vec!["k1".to_owned()])]);

        let cam_pose = CameraPose {
            position: [0.0, 0.0, 0.0],
            target: [0.0, 0.0, -10.0],
        };
        let proj = CameraProjectionParams::default();
        let mut out_events = Vec::new();
        let snap1 = step_surface_triggers_and_markers(
            &SurfaceTriggerInput {
                scope_key: scope,
                layer_id: "",
                twin_doc: &twin_doc,
                camera_pose: cam_pose,
                proj_params: &proj,
                viewport_wh: [800.0, 600.0],
                local_pointer: Some([100.0, 100.0]),
                clicked_this_frame: false,
                now_ms: 100.0,
                marker_candidates: std::slice::from_ref(&candidate),
                node_bounds: &HashMap::new(),
                selected_markers: &selected,
            },
            &mut out_events,
        );
        assert!(
            matches!(snap1.selected_by_node, Cow::Borrowed(_)),
            "non-click frame must borrow selected_markers without cloning"
        );
        assert_eq!(
            snap1.selected_by_node.get("mk-1").map(Vec::as_slice),
            Some(&["k1".to_owned()][..])
        );
        assert_eq!(
            snap1.hovered_marker,
            Some(("mk-1".to_owned(), "k1".to_owned()))
        );
        assert!(out_events.iter().any(|e| matches!(
            e,
            CanvasEvent::DistanceNear { node_id, .. } if node_id == "active-gltf"
        )));
        assert!(out_events.iter().any(|e| matches!(
            e,
            CanvasEvent::FrustumEnter { node_id, .. } if node_id == "active-prim"
        )));
        assert!(out_events.iter().any(|e| matches!(
            e,
            CanvasEvent::ObjectHoverEnter { node_id, monomer_id, .. }
            if node_id == "mk-1" && monomer_id.as_deref() == Some("k1")
        )));

        {
            let guard = ledger_map().lock();
            let ledger = guard.get(scope).expect("ledger present");
            assert!(!ledger.distance_zones.contains_key("idle-prim"));
            assert!(!ledger.distance_zones.contains_key("idle-gltf"));
            assert!(ledger.distance_zones.contains_key("active-gltf"));
            assert!(!ledger.in_frustum.contains_key("idle-prim"));
            assert!(!ledger.in_frustum.contains_key("idle-gltf"));
            assert!(ledger.in_frustum.contains_key("active-prim"));
        }

        // Steady frame: same hover, same selected_markers -> zero events emitted, selection preserved.
        out_events.clear();
        let snap2 = step_surface_triggers_and_markers(
            &SurfaceTriggerInput {
                scope_key: scope,
                layer_id: "",
                twin_doc: &twin_doc,
                camera_pose: cam_pose,
                proj_params: &proj,
                viewport_wh: [800.0, 600.0],
                local_pointer: Some([100.0, 100.0]),
                clicked_this_frame: false,
                now_ms: 200.0,
                marker_candidates: std::slice::from_ref(&candidate),
                node_bounds: &HashMap::new(),
                selected_markers: &selected,
            },
            &mut out_events,
        );
        assert!(
            out_events.is_empty(),
            "expected no events on steady frame, got {out_events:?}"
        );
        assert!(
            matches!(snap2.selected_by_node, Cow::Borrowed(_)),
            "steady frame must borrow selected_markers without cloning"
        );
        assert_eq!(snap2.selected_by_node.as_ref(), &selected);

        // Clicking an already-selected marker with click_to_deselect == false also borrows without cloning.
        let mut non_deselect_cand = candidate.clone();
        non_deselect_cand.click_to_deselect = false;
        let snap2b = step_surface_triggers_and_markers(
            &SurfaceTriggerInput {
                scope_key: scope,
                layer_id: "",
                twin_doc: &twin_doc,
                camera_pose: cam_pose,
                proj_params: &proj,
                viewport_wh: [800.0, 600.0],
                local_pointer: Some([100.0, 100.0]),
                clicked_this_frame: true,
                now_ms: 250.0,
                marker_candidates: std::slice::from_ref(&non_deselect_cand),
                node_bounds: &HashMap::new(),
                selected_markers: &selected,
            },
            &mut out_events,
        );
        assert!(
            matches!(snap2b.selected_by_node, Cow::Borrowed(_)),
            "no-op click on already-selected marker must borrow selected_markers without cloning"
        );
        assert_eq!(snap2b.selected_by_node.as_ref(), &selected);

        // Click on already-selected marker with click_to_deselect -> clones COW and deselects immediately.
        out_events.clear();
        let snap3 = step_surface_triggers_and_markers(
            &SurfaceTriggerInput {
                scope_key: scope,
                layer_id: "",
                twin_doc: &twin_doc,
                camera_pose: cam_pose,
                proj_params: &proj,
                viewport_wh: [800.0, 600.0],
                local_pointer: Some([100.0, 100.0]),
                clicked_this_frame: true,
                now_ms: 300.0,
                marker_candidates: std::slice::from_ref(&candidate),
                node_bounds: &HashMap::new(),
                selected_markers: &selected,
            },
            &mut out_events,
        );
        assert!(
            matches!(snap3.selected_by_node, Cow::Owned(_)),
            "deselecting click must materialize owned selected_by_node"
        );
        assert!(snap3.selected_by_node.get("mk-1").is_none_or(Vec::is_empty));
        assert!(out_events.iter().any(|e| matches!(
            e,
            CanvasEvent::MarkerDeselected { node_id, marker_id, .. }
            if node_id == "mk-1" && marker_id == "k1"
        )));

        // External selection change + pointer leaving marker -> emits HoverLeave and reflects new selection.
        selected.insert("mk-1".to_owned(), vec!["k2".to_owned()]);
        out_events.clear();
        let snap4 = step_surface_triggers_and_markers(
            &SurfaceTriggerInput {
                scope_key: scope,
                layer_id: "",
                twin_doc: &twin_doc,
                camera_pose: cam_pose,
                proj_params: &proj,
                viewport_wh: [800.0, 600.0],
                local_pointer: None,
                clicked_this_frame: false,
                now_ms: 400.0,
                marker_candidates: std::slice::from_ref(&candidate),
                node_bounds: &HashMap::new(),
                selected_markers: &selected,
            },
            &mut out_events,
        );
        assert!(matches!(snap4.selected_by_node, Cow::Borrowed(_)));
        assert_eq!(
            snap4.selected_by_node.get("mk-1").map(Vec::as_slice),
            Some(&["k2".to_owned()][..])
        );
        assert!(snap4.hovered_marker.is_none());
        assert!(out_events.iter().any(|e| matches!(
            e,
            CanvasEvent::ObjectHoverLeave { node_id, monomer_id, .. }
            if node_id == "mk-1" && monomer_id.as_deref() == Some("k1")
        )));

        clear_surface_trigger_ledger(scope);
    }

    #[test]
    fn vertical_focus_triggers_emit_near_and_far_with_custom_threshold() {
        let scope = "test-cam-vertical-focus";
        clear_surface_trigger_ledger(scope);

        let mut twin_doc = TwinSceneDocument::default();
        twin_doc.scene_settings.main_camera_id = Some("cam-main".into());
        twin_doc.cameras.push(TwinCameraDef {
            id: "cam-main".into(),
            kind: TwinCameraKind::ArcRotate,
            camera_distance_check: false,
            ..TwinCameraDef::default()
        });
        twin_doc
            .interactions
            .push(digitaltwin_scene::TwinInteractionRule {
                id: "rule-v1".into(),
                trigger: "cameraFocusNearVertical".into(),
                target_node_id: Some("cam-main".into()),
                action: "switch-state".into(),
                trigger_threshold: Some(6.0),
                ..Default::default()
            });
        twin_doc
            .interactions
            .push(digitaltwin_scene::TwinInteractionRule {
                id: "rule-v2".into(),
                trigger: "cameraFocusFarVertical".into(),
                target_node_id: Some("cam-main".into()),
                action: "switch-state".into(),
                trigger_threshold: Some(6.0),
                ..Default::default()
            });

        let proj = CameraProjectionParams::default();
        let empty_bounds = HashMap::new();
        let empty_selected = HashMap::new();
        let step_at = |y: f32, target_y: f32, now_ms: f64, doc: &TwinSceneDocument| {
            let mut events = Vec::new();
            let _ = step_surface_triggers_and_markers(
                &SurfaceTriggerInput {
                    scope_key: scope,
                    layer_id: "",
                    twin_doc: doc,
                    camera_pose: CameraPose {
                        position: [0.0, y, 10.0],
                        target: [0.0, target_y, 0.0],
                    },
                    proj_params: &proj,
                    viewport_wh: [800.0, 600.0],
                    local_pointer: None,
                    clicked_this_frame: false,
                    now_ms,
                    marker_candidates: &[],
                    node_bounds: &empty_bounds,
                    selected_markers: &empty_selected,
                },
                &mut events,
            );
            events
        };

        // Disabled camera_distance_check must never fire even across threshold.
        let events_disabled_1 = step_at(20.0, 0.0, 50.0, &twin_doc);
        let events_disabled_2 = step_at(4.0, 0.0, 75.0, &twin_doc);
        assert!(events_disabled_1.is_empty() && events_disabled_2.is_empty());

        // Enable camera_distance_check: Frame 1 establishes baseline Y without emitting.
        twin_doc.cameras[0].camera_distance_check = true;
        let events_frame1 = step_at(20.0, 18.0, 100.0, &twin_doc);
        assert!(
            events_frame1.is_empty(),
            "frame 1 must not spuriously fire: {events_frame1:?}"
        );

        // Crossing 20 -> 4 (even with target.y=18) crosses threshold 6.0 based on camera position.y.
        let events_near = step_at(4.0, 18.0, 200.0, &twin_doc);
        assert!(events_near.iter().any(|e| matches!(
            e,
            CanvasEvent::CameraFocusNearVertical { camera_id, distance_m, prev_distance_m }
            if camera_id == "cam-main"
                && (*distance_m - 4.0).abs() < 1e-3
                && prev_distance_m.is_some_and(|p| (p - 20.0).abs() < 1e-3)
        )));

        // Moving back up 4 -> 12 crosses threshold 6.0 upward -> FarVertical fires once.
        let events_far = step_at(12.0, 18.0, 300.0, &twin_doc);
        assert!(events_far.iter().any(|e| matches!(
            e,
            CanvasEvent::CameraFocusFarVertical { camera_id, distance_m, prev_distance_m }
            if camera_id == "cam-main"
                && (*distance_m - 12.0).abs() < 1e-3
                && prev_distance_m.is_some_and(|p| (p - 4.0).abs() < 1e-3)
        )));

        clear_surface_trigger_ledger(scope);
    }

    #[test]
    fn vertical_focus_multi_threshold_rules_avoid_spurious_cross_direction_and_track_prev_y() {
        let scope = "test-cam-vertical-multi-threshold";
        clear_surface_trigger_ledger(scope);

        let mut twin_doc = TwinSceneDocument::default();
        twin_doc.scene_settings.main_camera_id = Some("cam-main".into());
        twin_doc.cameras.push(TwinCameraDef {
            id: "cam-main".into(),
            kind: TwinCameraKind::ArcRotate,
            camera_distance_check: true,
            ..TwinCameraDef::default()
        });
        twin_doc.interactions = vec![
            digitaltwin_scene::TwinInteractionRule {
                id: "near-20".into(),
                trigger: "cameraFocusNearVertical".into(),
                target_node_id: Some("cam-main".into()),
                action: "switch-state".into(),
                trigger_threshold: Some(20.0),
                ..Default::default()
            },
            digitaltwin_scene::TwinInteractionRule {
                id: "near-5".into(),
                trigger: "cameraFocusNearVertical".into(),
                target_node_id: Some("cam-main".into()),
                action: "switch-state".into(),
                trigger_threshold: Some(5.0),
                ..Default::default()
            },
        ];

        let proj = CameraProjectionParams::default();
        let empty_bounds = HashMap::new();
        let empty_selected = HashMap::new();
        let step_at = |y: f32, now_ms: f64| {
            let mut events = Vec::new();
            let _ = step_surface_triggers_and_markers(
                &SurfaceTriggerInput {
                    scope_key: scope,
                    layer_id: "",
                    twin_doc: &twin_doc,
                    camera_pose: CameraPose {
                        position: [0.0, y, 10.0],
                        target: [0.0, 0.0, 0.0],
                    },
                    proj_params: &proj,
                    viewport_wh: [800.0, 600.0],
                    local_pointer: None,
                    clicked_this_frame: false,
                    now_ms,
                    marker_candidates: &[],
                    node_bounds: &empty_bounds,
                    selected_markers: &empty_selected,
                },
                &mut events,
            );
            events
        };

        // Frame 1 at y=25: silent.
        assert!(step_at(25.0, 100.0).is_empty());

        // Single drop 25 -> 3 emits ONE NearVertical event carrying prev=25, cur=3 so both 20m and 5m match cleanly.
        let ev2 = step_at(3.0, 200.0);
        assert_eq!(ev2.len(), 1);
        assert!(matches!(
            &ev2[0],
            CanvasEvent::CameraFocusNearVertical { distance_m, prev_distance_m: Some(prev), .. }
            if (*distance_m - 3.0).abs() < 1e-3 && (*prev - 25.0).abs() < 1e-3
        ));

        // Climbing 3 -> 30 with NO FarVertical rule must NOT emit CameraFocusFarVertical.
        let ev3 = step_at(30.0, 300.0);
        assert!(
            ev3.is_empty(),
            "near-only rules must not emit FarVertical: {ev3:?}"
        );

        // Incremental drop 30 -> 18 -> 3 carries accurate prev_y on each step.
        let ev4 = step_at(18.0, 400.0);
        assert!(matches!(
            ev4.as_slice(),
            [CanvasEvent::CameraFocusNearVertical { distance_m, prev_distance_m: Some(prev), .. }]
            if (*distance_m - 18.0).abs() < 1e-3 && (*prev - 30.0).abs() < 1e-3
        ));
        let ev5 = step_at(3.0, 500.0);
        assert!(matches!(
            ev5.as_slice(),
            [CanvasEvent::CameraFocusNearVertical { distance_m, prev_distance_m: Some(prev), .. }]
            if (*distance_m - 3.0).abs() < 1e-3 && (*prev - 18.0).abs() < 1e-3
        ));

        clear_surface_trigger_ledger(scope);
    }

    #[test]
    fn frustum_check_evaluates_large_ground_plane_via_center_view_ray_and_lights() {
        let scope = "test-large-ground-plane-frustum";
        clear_surface_trigger_ledger(scope);

        let mut twin_doc = TwinSceneDocument::default();
        twin_doc.nodes.push(TwinSceneNode {
            id: "huge-ground".into(),
            kind: TwinNodeKind::Primitive,
            visible: true,
            frustum_check: true,
            ..Default::default()
        });
        twin_doc.nodes.push(TwinSceneNode {
            id: "spot-1".into(),
            kind: TwinNodeKind::SpotLight,
            position: [0.0, 3.0, -10.0],
            visible: true,
            frustum_check: true,
            ..Default::default()
        });

        let mut bounds = HashMap::new();
        // Huge 400x400 plane shifted so no corner or center [500,0,500] projects cleanly, yet ray hits!
        bounds.insert(
            "huge-ground".into(),
            NodeWorldBounds {
                center: [0.0, 0.0, -100.0],
                size: [800.0, 0.2, 800.0],
            },
        );

        let mut out_events = Vec::new();
        let _ = step_surface_triggers_and_markers(
            &SurfaceTriggerInput {
                scope_key: scope,
                layer_id: "",
                twin_doc: &twin_doc,
                camera_pose: CameraPose {
                    position: [0.0, 5.0, 0.0],
                    target: [0.0, 0.0, -20.0],
                },
                proj_params: &CameraProjectionParams::default(),
                viewport_wh: [800.0, 600.0],
                local_pointer: None,
                clicked_this_frame: false,
                now_ms: 100.0,
                marker_candidates: &[],
                node_bounds: &bounds,
                selected_markers: &HashMap::new(),
            },
            &mut out_events,
        );
        assert!(out_events.iter().any(|e| matches!(
            e,
            CanvasEvent::FrustumEnter { node_id, .. } if node_id == "huge-ground"
        )));
        assert!(out_events.iter().any(|e| matches!(
            e,
            CanvasEvent::FrustumEnter { node_id, .. } if node_id == "spot-1"
        )));

        clear_surface_trigger_ledger(scope);
    }
}
