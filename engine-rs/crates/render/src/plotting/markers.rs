//! 3D Marker & Marker-Cluster subsystem (`F12.1`, `P20`–`P23`, `E8`).
//!
//! Handles `marker-manager-v2`, `marker-manager`, `marker`, and `data-marker-v2`:
//! - `space` and `geo` (`lon, lat, alt` -> ENU) positions, `towards_to_earth`, `position_tween`
//! - E8 validation: Chinese comma (`，`, U+FF0C) normalization and duplicate `mark-key` disambiguation
//! - Multi-state appearances (`default`, `hover`, `click`, custom), `coexist_active`,
//!   `hide_others_when_select`, `cancel_click_enable`, `disable_click`
//! - 2D textured billboard quad (`AlphaMode::Blend`, `unlit`/`disable_lighting`) and 3D GLTF body
//!   (`PendingMarkerGltf` -> `WorldAssetRoot`)
//! - `Carousel` & `Distance` auto-select and `NodeVisualRegistry` bounds registration.

use std::collections::{HashMap, HashSet};

use bevy::{
    asset::{AssetId, LoadState, RenderAssetUsages},
    camera::visibility::RenderLayers,
    gltf::Gltf,
    light::{NotShadowCaster, NotShadowReceiver},
    math::Affine2,
    mesh::PrimitiveTopology,
    prelude::*,
    world_serialization::{WorldAssetRoot, WorldInstanceReady},
};
use digitaltwin_scene::{
    TwinAutoSelectMode, TwinMarkerItem, TwinMarkerState, TwinNodePayload, TwinNodePopup,
    TwinPopupMode, TwinPopupShowMode, TwinSceneNode, TwinWorldOriginSettings,
};

use crate::{
    asset_hub::BinaryAssetHub,
    events3d::Pending3dEvents,
    postfx::{enu_offset_vec3, parse_hex_color, resolve_world_origin_llh},
    registry::{NodeVisualRegistry, NodeWorldBounds},
    scene3d::{NodeSpawnContext, TwinSceneEntity, should_suppress_shadow_casting},
};

use super::{
    PlottingDiagnostic, PlottingDiagnosticCode, PlottingDiagnostics, PlottingLodCull,
    compute_points_bounds, finite_clamp, parse_coord_str_e8, prop_bool, prop_f32, prop_str,
    prop_vec2_e8, prop_vec3, slot_from_render_layers, spawn_plotting_root,
    transform_bounds_to_world,
};

const EARTH_RADIUS_M: f32 = 6_371_000.0;

/// Billboard orientation mode for 3D marker bodies.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum MarkerBillboardMode {
    /// Keep node/terrain-aligned orientation.
    #[default]
    Normal,
    /// Face straight up toward sky (`+Y`).
    FaceSky,
    /// Rotate around world `+Y` axis to face camera horizontally.
    FaceCameraY,
    /// Full spherical billboard facing camera on all axes.
    FaceCameraAll,
}

/// Marker item component attached to each spawned marker entity.
#[derive(Component, Debug, Clone)]
pub struct MarkerItemVisual {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Parent marker cluster node ID.
    pub node_id: String,
    /// Disambiguated marker key.
    pub item_key: String,
    /// Base local scale before selection/hover emphasis.
    pub base_scale: Vec3,
    /// Hide this item when sibling items are selected (`hide_others_when_select`).
    pub hide_unselected_on_select: bool,
    /// Optional 2D quad material handle.
    pub material: Option<Handle<StandardMaterial>>,
    /// Base tint color for default state.
    pub base_color: Color,
    /// Optional default state 2D icon texture handle.
    pub default_texture: Option<Handle<Image>>,
    /// Optional hover state (`hover`) 2D icon texture handle.
    pub hover_texture: Option<Handle<Image>>,
    /// Optional selected/click state (`click` / `state2` / `selected`) 2D icon texture handle.
    pub selected_texture: Option<Handle<Image>>,
    /// Whether the parent node was selected in Editor mode when spawned.
    pub node_selected: bool,
}

/// Billboard mode component updated per-frame in `Update`.
#[derive(Component, Debug, Clone, Copy)]
pub struct MarkerBillboard {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Billboard alignment mode.
    pub mode: MarkerBillboardMode,
}

/// Smooth position tween component (`position_tween`).
#[derive(Component, Debug, Clone, Copy)]
pub struct MarkerTweenPos {
    /// Starting local position.
    pub start: Vec3,
    /// Target local position.
    pub target: Vec3,
    /// Elapsed tween time in seconds.
    pub elapsed: f32,
    /// Total tween duration in seconds.
    pub duration: f32,
}

/// Pending 2D texture handle polling for marker quad bodies.
#[derive(Component, Debug, Clone)]
pub struct PendingMarkerBodyTexture {
    /// Source texture URL/key.
    pub url: String,
    /// Target material handle.
    pub material: Handle<StandardMaterial>,
    /// True once resolved from [`BinaryAssetHub`].
    pub bound: bool,
}

/// Pending 3D GLTF body polling [`BinaryAssetHub::resolve_gltf`] -> [`WorldAssetRoot`].
#[derive(Component, Debug, Clone)]
pub struct PendingMarkerGltf {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Parent marker cluster node ID.
    pub node_id: String,
    /// Disambiguated marker key.
    pub item_key: String,
    /// GLTF/GLB/`.obj3` asset URL.
    pub gltf_url: String,
    /// Resolved `Handle<Gltf>` once registered in [`BinaryAssetHub`].
    pub handle: Option<Handle<Gltf>>,
    /// True once [`WorldAssetRoot`] has been spawned as child.
    pub instantiated: bool,
    /// True if GLTF load failed.
    pub failed: bool,
    /// Suppress shadow casting (`NotShadowCaster`) on instantiated GLTF descendants.
    pub suppress_shadows: bool,
    /// Whether instantiated GLTF descendants receive shadows (`!NotShadowReceiver`).
    pub receive_shadows: bool,
    /// Optional placeholder mesh entity hidden/despawned once GLTF instantiates.
    pub placeholder_entity: Option<Entity>,
}

/// Metadata attached to a marker's spawned [`WorldAssetRoot`] entity so [`WorldInstanceReady`]
/// propagates `RenderLayers`, [`TwinSceneEntity`], and shadow flags to all instantiated children.
#[derive(Component, Debug, Clone)]
pub struct MarkerGltfInstance {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Parent marker cluster node ID.
    pub node_id: String,
    /// Suppress shadow casting (`NotShadowCaster`).
    pub suppress_shadows: bool,
    /// Receive shadows (`!NotShadowReceiver`).
    pub receive_shadows: bool,
}

/// Runtime cluster configuration & state stored in [`MarkerRuntimeState`].
#[derive(Debug, Clone)]
pub struct MarkerClusterState {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Parent scene node ID.
    pub node_id: String,
    /// Cluster `mark-key`.
    pub marker_key: String,
    /// Ordered item keys (after E8 deduplication).
    pub item_keys: Vec<String>,
    /// World positions per item key.
    pub item_world_positions: HashMap<String, Vec3>,
    /// Previous item positions for `position_tween` continuity across rebuilds.
    pub prev_item_local_positions: HashMap<String, Vec3>,
    /// Selected item keys (ordered).
    pub selected_keys: Vec<String>,
    /// Currently hovered item key, if any.
    pub hovered_key: Option<String>,
    /// Allow multiple simultaneous selected items (`coexist_active`).
    pub simultaneous_select: bool,
    /// Clicking an already-selected item deselects it (`cancel_click_enable`).
    pub click_to_deselect: bool,
    /// Hide unselected items when any item is selected (`hide_others_when_select`).
    pub hide_unselected_on_select: bool,
    /// Disable click interaction (`!selectable` or `disable-click`).
    pub disable_click: bool,
    /// Auto-select mode (`None`, `Carousel`, `Distance`).
    pub auto_select: TwinAutoSelectMode,
    /// Carousel interval in seconds.
    pub carousel_interval_sec: f32,
    /// Elapsed carousel accumulator in seconds.
    pub carousel_elapsed_sec: f32,
    /// Current carousel cursor index.
    pub carousel_cursor: usize,
    /// Auto-select trigger distance in meters (for `Distance` mode).
    pub auto_select_distance_m: f32,
    /// Pause carousel while hovered.
    pub pause_on_hover: bool,
    /// Surface `selected_markers_revision` last pushed into `selected_keys`.
    pub surface_sync_rev: u64,
}

/// Shared runtime state across all marker clusters and E8 diagnostics.
#[derive(Resource, Default, Debug)]
pub struct MarkerRuntimeState {
    /// Active clusters keyed by `(slot, node_id)`.
    pub clusters: HashMap<(usize, String), MarkerClusterState>,
}

impl MarkerRuntimeState {
    /// Clears all marker clusters for `slot`.
    pub fn clear_slot(&mut self, slot: usize) {
        self.clusters.retain(|(s, _), _| *s != slot);
    }

    /// Returns whether `item_key` is currently selected inside `(slot, node_id)`.
    #[must_use]
    pub fn is_selected(&self, slot: usize, node_id: &str, item_key: &str) -> bool {
        self.clusters
            .get(&(slot, node_id.to_owned()))
            .is_some_and(|c| c.selected_keys.iter().any(|k| k == item_key))
    }

    /// Returns active selected keys for `(slot, node_id)`.
    #[must_use]
    pub fn selected_keys(&self, slot: usize, node_id: &str) -> &[String] {
        self.clusters
            .get(&(slot, node_id.to_owned()))
            .map_or(&[], |c| c.selected_keys.as_slice())
    }
}

/// Pushes imperative/2D `selected_markers` changes for `slot` into [`MarkerRuntimeState`]
/// without overwriting auto-selected (`Carousel`/`Distance`) cluster state every frame.
pub fn sync_slot_selected_markers(
    slot: usize,
    selected_markers: &HashMap<String, Vec<String>>,
    surface_sync_rev: u64,
    marker_rt: &mut MarkerRuntimeState,
) {
    for ((cluster_slot, node_id), cluster) in &mut marker_rt.clusters {
        if *cluster_slot == slot && cluster.surface_sync_rev != surface_sync_rev {
            cluster.selected_keys = selected_markers.get(node_id).cloned().unwrap_or_default();
            cluster.surface_sync_rev = surface_sync_rev;
        }
    }
}

/// Pushes the active 2D-hovered `(node_id, item_key)` for `slot` into [`MarkerRuntimeState`].
pub fn sync_slot_hovered_marker(
    slot: usize,
    hovered_marker: Option<&(String, String)>,
    marker_rt: &mut MarkerRuntimeState,
) {
    for ((cluster_slot, node_id), cluster) in &mut marker_rt.clusters {
        if *cluster_slot == slot {
            let next_hovered = hovered_marker
                .filter(|(nid, _)| nid == node_id)
                .map(|(_, key)| key.as_str());
            if cluster.hovered_key.as_deref() != next_hovered {
                cluster.hovered_key = next_hovered.map(str::to_owned);
            }
        }
    }
}

/// Result of E8 marker key deduplication and coordinate validation.
#[derive(Debug, Clone, PartialEq)]
pub struct ValidatedMarkerItems {
    /// Items with unique deterministic `key`s.
    pub items: Vec<TwinMarkerItem>,
    /// E8 diagnostics produced during validation.
    pub diagnostics: Vec<PlottingDiagnostic>,
}

/// **E8**: Validates and deduplicates marker `key`s without silent overwrites, returning deterministic
/// disambiguated keys and [`PlottingDiagnosticCode::DuplicateMarkerKey`] diagnostics.
#[must_use]
pub fn deduplicate_marker_keys(
    items: &[TwinMarkerItem],
    slot: usize,
    node_id: &str,
) -> ValidatedMarkerItems {
    let mut seen: HashMap<String, usize> = HashMap::with_capacity(items.len());
    let mut used_final: HashSet<String> = HashSet::with_capacity(items.len());
    let mut out = Vec::with_capacity(items.len());
    let mut diagnostics = Vec::new();

    for (idx, item) in items.iter().enumerate() {
        let mut cloned = item.clone();
        let raw_key = item.key.trim();
        let base_key = if raw_key.is_empty() {
            format!("{node_id}-item-{}", idx + 1)
        } else {
            raw_key.to_owned()
        };

        let count = seen.entry(base_key.clone()).or_insert(0);
        *count += 1;
        let final_key = if *count == 1 && !used_final.contains(&base_key) {
            base_key.clone()
        } else {
            let mut suffix = *count;
            let mut candidate = format!("{base_key}#{suffix}");
            while used_final.contains(&candidate) {
                suffix += 1;
                candidate = format!("{base_key}#{suffix}");
            }
            diagnostics.push(PlottingDiagnostic {
                slot,
                node_id: node_id.to_owned(),
                code: PlottingDiagnosticCode::DuplicateMarkerKey,
                message: format!(
                    "Duplicate mark-key '{base_key}' at index {idx} disambiguated to '{candidate}'"
                ),
            });
            candidate
        };
        used_final.insert(final_key.clone());
        cloned.key = final_key;
        out.push(cloned);
    }

    ValidatedMarkerItems {
        items: out,
        diagnostics,
    }
}

/// Applies a user click to a marker item in `cluster`, returning `(selected_now, deselected_keys)`.
pub fn apply_marker_click(cluster: &mut MarkerClusterState, item_key: &str) -> (bool, Vec<String>) {
    if cluster.disable_click {
        return (false, Vec::new());
    }
    let already_selected = cluster.selected_keys.iter().any(|k| k == item_key);
    let mut deselected = Vec::new();

    if already_selected {
        if cluster.click_to_deselect {
            cluster.selected_keys.retain(|k| k != item_key);
            deselected.push(item_key.to_owned());
            return (false, deselected);
        }
        return (true, deselected);
    }

    if !cluster.simultaneous_select {
        deselected.append(&mut cluster.selected_keys);
    }
    cluster.selected_keys.push(item_key.to_owned());
    (true, deselected)
}

/// Resolves a marker item's local ENU/space position relative to its parent cluster.
#[must_use]
pub fn resolve_marker_item_local_pos(
    item: &TwinMarkerItem,
    origin: &TwinWorldOriginSettings,
    node_offset: Vec3,
) -> Vec3 {
    if item.use_geo {
        let [ox, oy, oz] = resolve_world_origin_llh(origin);
        let enu = enu_offset_vec3(
            item.lon_lat_alt[0],
            item.lon_lat_alt[1],
            item.lon_lat_alt[2],
            ox,
            oy,
            oz,
        );
        enu + node_offset
    } else {
        Vec3::from_array(item.position) + node_offset
    }
}

/// Computes a radial orientation aligning local `+Y` away from Earth center `(0, -R_earth, 0)`
/// when `towards_to_earth == true`.
#[must_use]
pub fn orientation_towards_earth(world_pos: Vec3, base_rot: Quat) -> Quat {
    let earth_center = Vec3::new(0.0, -EARTH_RADIUS_M, 0.0);
    let radial_up = (world_pos - earth_center).normalize_or(Vec3::Y);
    Quat::from_rotation_arc(Vec3::Y, radial_up) * base_rot
}

fn parse_billboard_mode(node: &TwinSceneNode) -> MarkerBillboardMode {
    match prop_str(node, &["mark-face-mode", "faceMode", "markFaceMode"])
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("face-sky" | "sky") => MarkerBillboardMode::FaceSky,
        Some("face-camera" | "y" | "vertical" | "verticalonly") => MarkerBillboardMode::FaceCameraY,
        Some("face-camera-all" | "all" | "always") => MarkerBillboardMode::FaceCameraAll,
        _ => MarkerBillboardMode::Normal,
    }
}

fn parse_mark_size_vec2(node: &TwinSceneNode) -> ([f32; 2], bool) {
    let (v, had_cc) = prop_vec2_e8(node, &["mark-size", "markSize"], [f32::NAN, f32::NAN]);
    if v[0].is_finite() && v[1].is_finite() {
        return (
            [
                finite_clamp(v[0], 1.4, 0.1, 100.0),
                finite_clamp(v[1], 1.4, 0.1, 100.0),
            ],
            had_cc,
        );
    }
    let s = finite_clamp(
        prop_f32(node, &["mark-size", "markSize"], 1.4),
        1.4,
        0.1,
        100.0,
    );
    ([s, s], false)
}

/// Resolves popup configuration for a marker cluster/item from `node.popup` or `extra_props` fallback.
#[must_use]
pub(crate) fn resolve_marker_popup(
    node: &TwinSceneNode,
    item_panel_uid: Option<&str>,
) -> Option<TwinNodePopup> {
    if let Some(mut popup) = node.popup.clone() {
        if let Some(uid) = item_panel_uid.filter(|u| !u.trim().is_empty()) {
            popup.panel_uid = Some(uid.trim().to_owned());
        }
        return Some(popup);
    }
    let fallback_uid = item_panel_uid
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .or_else(|| prop_str(node, &["mark-panel-uid", "panel-uid"]));
    let panel_enabled = fallback_uid.is_some() || prop_bool(node, &["markPanel"], false);
    if !panel_enabled {
        return None;
    }
    let mode = match prop_str(node, &["mark-panel-way", "panel-way"])
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("3d" | "3dfollow") => TwinPopupMode::ThreeDFollow,
        Some("2d_static" | "2dfixed") => TwinPopupMode::TwoDFixed,
        _ => TwinPopupMode::TwoDFollow,
    };
    let show_mode = match prop_str(node, &["mark-panel-show-mode", "panel-show-mode"])
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("all" | "all-show" | "default-show") => TwinPopupShowMode::All,
        Some("carousel" | "carousel-show") => TwinPopupShowMode::Carousel,
        Some("hover" | "hover-show") => TwinPopupShowMode::Hover,
        _ if prop_bool(node, &["marker-panel-highlight-carousel"], false) => {
            TwinPopupShowMode::Carousel
        }
        _ => TwinPopupShowMode::Click,
    };
    let size = if node.extra_props.contains_key("mark-panel-size-2D") {
        let (sz, _) = prop_vec2_e8(node, &["mark-panel-size-2D"], [240.0, 140.0]);
        [sz[0].clamp(40.0, 1600.0), sz[1].clamp(24.0, 1200.0)]
    } else if mode == TwinPopupMode::ThreeDFollow
        && node.extra_props.contains_key("mark-panel-size-3D")
    {
        let (sz3, _) = prop_vec2_e8(node, &["mark-panel-size-3D"], [4.0, 2.4]);
        [
            (sz3[0] * 60.0).clamp(80.0, 640.0),
            (sz3[1] * 60.0).clamp(48.0, 480.0),
        ]
    } else {
        [280.0, 160.0]
    };
    let (offset, _) = prop_vec3(node, &["mark-panel-offset"], [0.0, 1.5, 0.0]);
    Some(TwinNodePopup {
        enabled: true,
        panel_uid: fallback_uid.map(str::to_owned),
        mode,
        size,
        offset,
        show_mode,
        ..Default::default()
    })
}

pub(crate) fn resolve_marker_config(
    node: &TwinSceneNode,
    origin: &TwinWorldOriginSettings,
) -> MarkerParsedConfig {
    let mut chinese_comma_notes = Vec::new();
    let (mark_offset, cc_off) = prop_vec3(node, &["mark-offset", "markOffset"], [0.0, 0.0, 0.0]);
    if cc_off {
        chinese_comma_notes.push("mark-offset".to_owned());
    }
    let (mark_rot_deg, cc_rot) =
        prop_vec3(node, &["mark-rotation", "markRotation"], [0.0, 0.0, 0.0]);
    if cc_rot {
        chinese_comma_notes.push("mark-rotation".to_owned());
    }
    let (mark_size, cc_size) = parse_mark_size_vec2(node);
    if cc_size {
        chinese_comma_notes.push("mark-size".to_owned());
    }

    let mut config = match &node.payload {
        Some(TwinNodePayload::Marker {
            marker_key,
            simultaneous_select,
            click_to_deselect,
            hide_unselected_on_select,
            position_tween,
            auto_select,
            carousel_interval_sec,
            disable_lighting,
            self_lit,
            lod_distance,
            states,
            items,
        }) => MarkerParsedConfig {
            marker_key: if marker_key.is_empty() {
                node.id.clone()
            } else {
                marker_key.clone()
            },
            simultaneous_select: *simultaneous_select,
            click_to_deselect: *click_to_deselect,
            hide_unselected_on_select: *hide_unselected_on_select,
            position_tween: *position_tween,
            auto_select: *auto_select,
            carousel_interval_sec: finite_clamp(*carousel_interval_sec, 5.0, 0.25, 3_600.0),
            disable_lighting: *disable_lighting,
            self_lit: *self_lit,
            lod_distance: if lod_distance.is_finite() && *lod_distance > 0.0 {
                *lod_distance
            } else {
                0.0
            },
            states: states.clone(),
            items: items.clone(),
            billboard_mode: parse_billboard_mode(node),
            towards_to_earth: prop_bool(node, &["towards-to-earth", "towardsToEarth"], false),
            disable_click: !node.selectable
                || prop_bool(node, &["disable-click", "disableClick"], false)
                || !prop_bool(node, &["mark-is-pickable", "is-pickable", "pickable"], true),
            mark_size,
            mark_scaling: finite_clamp(
                prop_f32(node, &["mark-scaling", "markScaling"], 1.0),
                1.0,
                0.05,
                50.0,
            ),
            children_adaptive_scale: prop_bool(
                node,
                &["children-adaptive-scale", "childrenAdaptiveScale"],
                false,
            ),
            mark_offset: Vec3::from_array(mark_offset),
            mark_rot_deg,
            auto_select_distance_m: finite_clamp(
                prop_f32(node, &["distance", "auto-select-distance"], 40.0),
                40.0,
                0.5,
                100_000.0,
            ),
            pause_on_hover: prop_bool(
                node,
                &["mark-panel-carousel-hover-stop", "hover-stop"],
                true,
            ),
            chinese_comma_notes,
        },
        _ => {
            let fallback_gltf =
                prop_str(node, &["mark-gltf-template", "gltfUrl", "model"]).map(str::to_owned);
            let fallback_tex = prop_str(node, &["mark-texture", "textureUrl"]).map(str::to_owned);
            let default_state = TwinMarkerState {
                state_id: "default".to_owned(),
                label: prop_str(node, &["markText", "mark-text"])
                    .unwrap_or(&node.name)
                    .to_owned(),
                body_kind: u8::from(fallback_gltf.is_some()),
                body_url: fallback_gltf.or(fallback_tex),
                text_color: prop_str(node, &["mark-text-color"])
                    .unwrap_or("#ffffff")
                    .to_owned(),
                text_size: finite_clamp(
                    prop_f32(
                        node,
                        &["mark-text-font-size", "mark-text-font-size-v1"],
                        14.0,
                    ),
                    14.0,
                    9.0,
                    150.0,
                ),
            };
            let mut single_item = TwinMarkerItem {
                key: prop_str(node, &["mark-key", "key"])
                    .unwrap_or(&node.id)
                    .to_owned(),
                name: prop_str(node, &["markText", "mark-text"])
                    .unwrap_or(&node.name)
                    .to_owned(),
                position: [0.0, 0.0, 0.0],
                lon_lat_alt: [0.0, 0.0, 0.0],
                use_geo: false,
                state_id: prop_str(node, &["style-state", "mark-style"])
                    .unwrap_or("default")
                    .to_owned(),
                popup_panel_uid: prop_str(node, &["mark-panel-uid", "panel-uid"])
                    .map(str::to_owned),
            };
            if let Some(raw_coord) = prop_str(node, &["coordinate-data", "coordinateData"])
                && let Some((coords, had_cc)) = parse_coord_str_e8(raw_coord)
            {
                single_item.lon_lat_alt = coords;
                single_item.use_geo = true;
                if had_cc {
                    chinese_comma_notes.push("coordinate-data".to_owned());
                }
            }
            let auto_select = match prop_str(node, &["auto-select-way", "autoSelect"])
                .map(str::to_ascii_lowercase)
                .as_deref()
            {
                Some("carousel") => TwinAutoSelectMode::Carousel,
                Some("distance") => TwinAutoSelectMode::Distance,
                _ if prop_bool(node, &["marker-panel-highlight-carousel"], false) => {
                    TwinAutoSelectMode::Carousel
                }
                _ if prop_bool(node, &["distance-enable"], false) => TwinAutoSelectMode::Distance,
                _ => TwinAutoSelectMode::None,
            };
            let lod_dist = finite_clamp(
                prop_f32(
                    node,
                    &[
                        "mark-display-diatance-range",
                        "display-distance-range",
                        "lodDistance",
                    ],
                    5_000.0,
                ),
                5_000.0,
                0.0,
                1_000_000.0,
            );
            MarkerParsedConfig {
                marker_key: prop_str(node, &["mark-key"]).unwrap_or(&node.id).to_owned(),
                simultaneous_select: prop_bool(node, &["coexist-active"], false),
                click_to_deselect: prop_bool(node, &["cancel-click-enable"], true),
                hide_unselected_on_select: prop_bool(node, &["hide-others-when-select"], false),
                position_tween: prop_bool(node, &["position-tween"], true),
                auto_select,
                carousel_interval_sec: finite_clamp(
                    prop_f32(
                        node,
                        &["mark-panel-carousel-time", "carousel-duration"],
                        5.0,
                    ),
                    5.0,
                    0.25,
                    3_600.0,
                ),
                disable_lighting: prop_bool(node, &["mark-material-disableLighting"], false),
                self_lit: prop_bool(node, &["mark-material-unlit"], true),
                lod_distance: if prop_bool(node, &["mark-lod-check"], true) {
                    lod_dist
                } else {
                    0.0
                },
                states: vec![default_state],
                items: vec![single_item],
                billboard_mode: parse_billboard_mode(node),
                towards_to_earth: prop_bool(node, &["towards-to-earth", "towardsToEarth"], false),
                disable_click: !node.selectable
                    || prop_bool(node, &["disable-click", "disableClick"], false)
                    || !prop_bool(node, &["mark-is-pickable", "is-pickable", "pickable"], true),
                mark_size,
                mark_scaling: finite_clamp(
                    prop_f32(node, &["mark-scaling", "markScaling"], 1.0),
                    1.0,
                    0.05,
                    50.0,
                ),
                children_adaptive_scale: prop_bool(
                    node,
                    &["children-adaptive-scale", "childrenAdaptiveScale"],
                    false,
                ),
                mark_offset: Vec3::from_array(mark_offset),
                mark_rot_deg,
                auto_select_distance_m: finite_clamp(
                    prop_f32(node, &["distance", "auto-select-distance"], 40.0),
                    40.0,
                    0.5,
                    100_000.0,
                ),
                pause_on_hover: prop_bool(
                    node,
                    &["mark-panel-carousel-hover-stop", "hover-stop"],
                    true,
                ),
                chinese_comma_notes,
            }
        }
    };

    // Always respect official typo `mark-display-diatance-range` & `display-distance-range` overrides.
    if let Some(range_raw) = prop_str(
        node,
        &["mark-display-diatance-range", "display-distance-range"],
    ) && let Some((coords, had_cc)) = parse_coord_str_e8(range_raw)
    {
        if coords[1].is_finite() && coords[1] > 0.0 {
            config.lod_distance = coords[1] as f32;
        }
        if had_cc {
            config
                .chinese_comma_notes
                .push("mark-display-diatance-range".to_owned());
        }
    }

    // Ensure geo-coordinates inside `origin` are finite.
    let _ = resolve_world_origin_llh(origin);
    config
}

pub(crate) struct MarkerParsedConfig {
    pub(crate) marker_key: String,
    pub(crate) simultaneous_select: bool,
    pub(crate) click_to_deselect: bool,
    pub(crate) hide_unselected_on_select: bool,
    pub(crate) position_tween: bool,
    pub(crate) auto_select: TwinAutoSelectMode,
    pub(crate) carousel_interval_sec: f32,
    pub(crate) disable_lighting: bool,
    pub(crate) self_lit: bool,
    pub(crate) lod_distance: f32,
    pub(crate) states: Vec<TwinMarkerState>,
    pub(crate) items: Vec<TwinMarkerItem>,
    pub(crate) billboard_mode: MarkerBillboardMode,
    pub(crate) towards_to_earth: bool,
    pub(crate) disable_click: bool,
    pub(crate) mark_size: [f32; 2],
    pub(crate) mark_scaling: f32,
    pub(crate) children_adaptive_scale: bool,
    pub(crate) mark_offset: Vec3,
    pub(crate) mark_rot_deg: [f32; 3],
    pub(crate) auto_select_distance_m: f32,
    pub(crate) pause_on_hover: bool,
    pub(crate) chinese_comma_notes: Vec<String>,
}

fn find_marker_state<'a>(
    states: &'a [TwinMarkerState],
    state_id: &str,
) -> Option<&'a TwinMarkerState> {
    states
        .iter()
        .find(|s| s.state_id == state_id)
        .or_else(|| states.iter().find(|s| s.state_id == "default"))
        .or_else(|| states.first())
}

/// Returns `validated_items` or synthesizes a single representative default marker item
/// keyed `{node.id}-default` when `validated_items` is empty (unless `emptyMarkerCluster` is set).
#[must_use]
pub(crate) fn resolve_effective_marker_items(
    node: &TwinSceneNode,
    validated_items: &[TwinMarkerItem],
) -> Vec<TwinMarkerItem> {
    if validated_items.is_empty() {
        if prop_bool(node, &["emptyMarkerCluster", "allowEmptyItems"], false) {
            return Vec::new();
        }
        vec![TwinMarkerItem {
            key: format!("{}-default", node.id),
            name: node.name.clone(),
            position: [0.0, 0.0, 0.0],
            lon_lat_alt: [0.0, 0.0, 0.0],
            use_geo: false,
            state_id: "default".to_owned(),
            popup_panel_uid: None,
        }]
    } else {
        validated_items.to_vec()
    }
}

/// Computes the effective `(width, height)` in meters for a marker quad from node/config/plot scale.
#[must_use]
pub(crate) fn resolve_marker_billboard_size(
    node: &TwinSceneNode,
    cfg: &MarkerParsedConfig,
    plot_scale: f32,
) -> (f32, f32) {
    let adaptive_mul = if cfg.children_adaptive_scale {
        let s = node.scale;
        let avg = (s[0].abs() + s[1].abs() + s[2].abs()) / 3.0;
        finite_clamp(avg, 1.0, 0.1, 20.0)
    } else {
        1.0
    };
    let eff_w = finite_clamp(
        cfg.mark_size[0] * cfg.mark_scaling * plot_scale * adaptive_mul,
        1.4,
        0.15,
        120.0,
    );
    let eff_h = finite_clamp(
        cfg.mark_size[1] * cfg.mark_scaling * plot_scale * adaptive_mul,
        1.4,
        0.15,
        120.0,
    );
    (eff_w, eff_h)
}

fn build_marker_quad_mesh(width: f32, height: f32) -> Mesh {
    let hw = width * 0.5;
    let hh = height * 0.5;
    let positions = vec![
        [-hw, 0.0, 0.0],
        [hw, 0.0, 0.0],
        [hw, hh * 2.0, 0.0],
        [-hw, hh * 2.0, 0.0],
    ];
    let normals = vec![[0.0, 0.0, 1.0]; 4];
    let uvs = vec![[0.0, 1.0], [1.0, 1.0], [1.0, 0.0], [0.0, 0.0]];
    let indices = vec![0_u32, 1, 2, 0, 2, 3];
    Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    )
    .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, positions)
    .with_inserted_attribute(Mesh::ATTRIBUTE_NORMAL, normals)
    .with_inserted_attribute(Mesh::ATTRIBUTE_UV_0, uvs)
    .with_inserted_indices(bevy::mesh::Indices::U32(indices))
}

#[inline]
fn follow_mesh_target_id(node: &TwinSceneNode) -> Option<&str> {
    if node.extra_props.is_empty() {
        return None;
    }
    prop_str(node, &["follow-mesh", "followMeshId"])
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

/// Pre-indexed O(N) lookup table equivalent to repeated calls to [`resolve_follow_mesh_offset`]
/// across all marker items in a `TwinSceneDocument`, turning O(Markers × Nodes) scans into
/// O(Nodes + Markers) with zero allocations when no node specifies `follow-mesh`.
pub(crate) struct FollowMeshLookup<'a> {
    child_targets: HashMap<(&'a str, &'a str), &'a str>,
    target_positions: HashMap<&'a str, Vec3>,
}

impl<'a> FollowMeshLookup<'a> {
    #[must_use]
    pub(crate) fn new(twin_doc: &'a digitaltwin_scene::TwinSceneDocument) -> Self {
        let mut child_targets: HashMap<(&'a str, &'a str), &'a str> = HashMap::new();
        let mut needed_targets: HashSet<&'a str> = HashSet::new();

        for node in &twin_doc.nodes {
            let Some(target_id) = follow_mesh_target_id(node) else {
                continue;
            };
            needed_targets.insert(target_id);
            if let Some(pid) = node.parent_id.as_deref() {
                let child_key = prop_str(node, &["key", "mark-key"]).unwrap_or(node.id.as_str());
                child_targets.entry((pid, child_key)).or_insert(target_id);
                if node.id.as_str() != child_key {
                    child_targets
                        .entry((pid, node.id.as_str()))
                        .or_insert(target_id);
                }
            }
        }

        Self::finish(twin_doc, child_targets, needed_targets)
    }

    #[must_use]
    pub(crate) fn for_marker_node(
        twin_doc: &'a digitaltwin_scene::TwinSceneDocument,
        marker_node: &'a TwinSceneNode,
    ) -> Self {
        let mut child_targets: HashMap<(&'a str, &'a str), &'a str> = HashMap::new();
        let mut needed_targets: HashSet<&'a str> = HashSet::new();

        if let Some(target_id) = follow_mesh_target_id(marker_node) {
            needed_targets.insert(target_id);
        }
        let parent_id = marker_node.id.as_str();
        for child in &twin_doc.nodes {
            if child.parent_id.as_deref() != Some(parent_id) {
                continue;
            }
            let Some(target_id) = follow_mesh_target_id(child) else {
                continue;
            };
            needed_targets.insert(target_id);
            let child_key = prop_str(child, &["key", "mark-key"]).unwrap_or(child.id.as_str());
            child_targets
                .entry((parent_id, child_key))
                .or_insert(target_id);
            if child.id.as_str() != child_key {
                child_targets
                    .entry((parent_id, child.id.as_str()))
                    .or_insert(target_id);
            }
        }

        Self::finish(twin_doc, child_targets, needed_targets)
    }

    fn finish(
        twin_doc: &'a digitaltwin_scene::TwinSceneDocument,
        child_targets: HashMap<(&'a str, &'a str), &'a str>,
        needed_targets: HashSet<&'a str>,
    ) -> Self {
        if needed_targets.is_empty() {
            return Self {
                child_targets,
                target_positions: HashMap::new(),
            };
        }
        let mut target_positions: HashMap<&'a str, Vec3> =
            HashMap::with_capacity(needed_targets.len());
        for node in &twin_doc.nodes {
            if needed_targets.contains(node.id.as_str()) {
                target_positions
                    .entry(node.id.as_str())
                    .or_insert_with(|| Vec3::from_array(node.position));
            }
        }
        Self {
            child_targets,
            target_positions,
        }
    }

    #[must_use]
    pub(crate) fn resolve_offset(
        &self,
        node: &TwinSceneNode,
        item_key: &str,
        self_world_pos: Vec3,
    ) -> Vec3 {
        if self.target_positions.is_empty() {
            return Vec3::ZERO;
        }
        let target_id = self
            .child_targets
            .get(&(node.id.as_str(), item_key))
            .copied()
            .or_else(|| follow_mesh_target_id(node));
        let Some(target_id) = target_id else {
            return Vec3::ZERO;
        };
        let Some(&target_pos) = self.target_positions.get(target_id) else {
            return Vec3::ZERO;
        };
        if !target_pos.is_finite() {
            return Vec3::ZERO;
        }
        let delta = target_pos - self_world_pos;
        if delta.is_finite() { delta } else { Vec3::ZERO }
    }
}

/// Computes local translation offset when a marker (or child key) follows a target mesh node.
#[must_use]
pub fn resolve_follow_mesh_offset(
    twin_doc: &digitaltwin_scene::TwinSceneDocument,
    node: &TwinSceneNode,
    item_key: &str,
    self_world_pos: Vec3,
) -> Vec3 {
    let per_key_target = twin_doc.nodes.iter().find_map(|child| {
        if child.parent_id.as_deref() != Some(node.id.as_str()) {
            return None;
        }
        let target = follow_mesh_target_id(child)?;
        let child_key = prop_str(child, &["key", "mark-key"]).unwrap_or(child.id.as_str());
        (child_key == item_key || child.id == item_key).then_some(target)
    });
    let target_id = per_key_target.or_else(|| follow_mesh_target_id(node));
    let Some(target_id) = target_id else {
        return Vec3::ZERO;
    };
    let Some(target) = twin_doc.nodes.iter().find(|n| n.id == target_id) else {
        return Vec3::ZERO;
    };
    let target_pos = Vec3::from_array(target.position);
    if !target_pos.is_finite() {
        return Vec3::ZERO;
    }
    let delta = target_pos - self_world_pos;
    if delta.is_finite() { delta } else { Vec3::ZERO }
}

/// Minimum static 2D marker quads in one bucket before merging into chunked meshes.
pub const AUTO_MARKER_BATCH_MIN_ITEMS: usize = 16;
/// Maximum 2D marker quads merged into a single chunk mesh.
pub const AUTO_MARKER_BATCH_MAX_ITEMS_PER_CHUNK: usize = 128;
const AUTO_MARKER_BATCH_SPATIAL_CELL_M: f32 = 20.0;

/// Marker component attached to chunk-batched static 2D marker quad mesh entities.
#[derive(Component, Debug, Clone, Copy)]
pub struct StaticMarkerBatchChunk {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Slot-local monotonic chunk identifier.
    pub chunk_id: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct StaticMarkerBatchKey {
    base_color_rgba_bits: [u32; 4],
    body_url: Option<String>,
    default_texture_id: Option<AssetId<Image>>,
    unlit: bool,
    receive_shadows: bool,
    lod_distance_bits: u32,
}

#[inline]
fn f32_canonical_bits(v: f32) -> u32 {
    if v == 0.0 {
        0.0_f32.to_bits()
    } else {
        v.to_bits()
    }
}

#[derive(Clone)]
pub(crate) struct StaticMarkerBatchMember {
    node_id: String,
    item_key: String,
    root_entity: Entity,
    ancestor_ids: Vec<String>,
    local_pos: Vec3,
    local_rot: Quat,
    world_mat: Mat4,
    world_pos: Vec3,
    eff_w: f32,
    eff_h: f32,
    effective_base_color: Color,
    body_url: Option<String>,
    default_texture: Option<Handle<Image>>,
    hover_texture: Option<Handle<Image>>,
    selected_texture: Option<Handle<Image>>,
    unlit: bool,
    receive_shadows: bool,
    lod_distance: f32,
    hide_unselected_on_select: bool,
}

#[derive(Clone)]
struct StaticMarkerChunkRecord {
    entity: Entity,
    members: Vec<StaticMarkerBatchMember>,
    material: Handle<StandardMaterial>,
    body_url: Option<String>,
    receive_shadows: bool,
    lod_distance: f32,
}

/// Per-slot registry of merged static 2D marker chunks and promoted unbatched markers.
#[derive(Default)]
pub(crate) struct SlotMarkerBatchState {
    next_chunk_id: u64,
    chunks: HashMap<u64, StaticMarkerChunkRecord>,
    item_to_chunk: HashMap<(String, String), u64>,
    node_to_items: HashMap<String, Vec<String>>,
    ancestor_to_nodes: HashMap<String, Vec<String>>,
    pub(crate) dynamic_unbatched_nodes: HashSet<String>,
    pub(crate) dynamic_unbatched_items: HashSet<(String, String)>,
}

impl SlotMarkerBatchState {
    pub(crate) fn clear_chunks(&mut self) {
        self.chunks.clear();
        self.item_to_chunk.clear();
        self.node_to_items.clear();
        self.ancestor_to_nodes.clear();
    }

    pub(crate) fn clear_all(&mut self) {
        self.clear_chunks();
        self.dynamic_unbatched_nodes.clear();
        self.dynamic_unbatched_items.clear();
    }

    #[must_use]
    pub(crate) fn is_empty(&self) -> bool {
        self.chunks.is_empty()
    }

    #[must_use]
    pub(crate) fn contains_item(&self, node_id: &str, item_key: &str) -> bool {
        self.item_to_chunk
            .iter()
            .any(|((nid, key), _)| nid == node_id && key == item_key)
    }

    #[must_use]
    pub(crate) fn contains_node_or_ancestor(&self, id: &str) -> bool {
        self.node_to_items.contains_key(id) || self.ancestor_to_nodes.contains_key(id)
    }

    #[cfg(test)]
    #[must_use]
    pub(crate) fn chunk_count(&self) -> usize {
        self.chunks.len()
    }

    #[cfg(test)]
    #[must_use]
    pub(crate) fn batched_item_count(&self) -> usize {
        self.item_to_chunk.len()
    }

    fn allocate_chunk_id(&mut self) -> u64 {
        self.next_chunk_id = self.next_chunk_id.wrapping_add(1).max(1);
        self.next_chunk_id
    }

    fn detach_ancestor_links(&mut self, node_id: &str) {
        self.ancestor_to_nodes.retain(|_, nodes| {
            nodes.retain(|nid| nid != node_id);
            !nodes.is_empty()
        });
    }

    fn remove_item_index(&mut self, node_id: &str, item_key: &str) {
        let remove_key = self
            .item_to_chunk
            .keys()
            .find(|k| k.0 == node_id && k.1 == item_key)
            .cloned();
        if let Some(k) = remove_key {
            self.item_to_chunk.remove(&k);
        }
        let mut node_empty = false;
        if let Some(items) = self.node_to_items.get_mut(node_id) {
            items.retain(|k| k != item_key);
            node_empty = items.is_empty();
        }
        if node_empty {
            self.node_to_items.remove(node_id);
            self.detach_ancestor_links(node_id);
        }
    }

    fn remove_node_indices(&mut self, node_id: &str) {
        if let Some(items) = self.node_to_items.remove(node_id) {
            for item_key in items {
                self.item_to_chunk.remove(&(node_id.to_owned(), item_key));
            }
        }
        self.detach_ancestor_links(node_id);
    }
}

/// Collects static 2D marker candidates across all `TwinNodeKind::Marker` nodes in one slot sync.
pub(crate) struct MarkerBatchCollector<'a> {
    pub(crate) candidates: Vec<(StaticMarkerBatchKey, StaticMarkerBatchMember)>,
    pub(crate) selected_markers: &'a HashMap<String, Vec<String>>,
    pub(crate) hovered_marker: Option<&'a (String, String)>,
    pub(crate) dynamic_unbatched_nodes: &'a HashSet<String>,
    pub(crate) dynamic_unbatched_items: &'a HashSet<(String, String)>,
    pub(crate) current_ancestors: Vec<String>,
}

impl<'a> MarkerBatchCollector<'a> {
    pub(crate) fn new(
        selected_markers: &'a HashMap<String, Vec<String>>,
        hovered_marker: Option<&'a (String, String)>,
        dynamic_unbatched_nodes: &'a HashSet<String>,
        dynamic_unbatched_items: &'a HashSet<(String, String)>,
    ) -> Self {
        Self {
            candidates: Vec::new(),
            selected_markers,
            hovered_marker,
            dynamic_unbatched_nodes,
            dynamic_unbatched_items,
            current_ancestors: Vec::new(),
        }
    }

    fn is_item_interactive(&self, node_id: &str, item_key: &str) -> bool {
        if self
            .hovered_marker
            .is_some_and(|(nid, key)| nid == node_id && key == item_key)
        {
            return true;
        }
        if self
            .selected_markers
            .get(node_id)
            .is_some_and(|keys| keys.iter().any(|k| k == item_key))
        {
            return true;
        }
        self.dynamic_unbatched_items
            .iter()
            .any(|(nid, key)| nid == node_id && key == item_key)
    }
}

struct StandaloneMarkerQuadSpawn<'a, 'cw, 'cs> {
    slot: usize,
    render_layer: &'a RenderLayers,
    root_entity: Option<Entity>,
    node_id: &'a str,
    item_key: &'a str,
    local_pos: Vec3,
    local_rot: Quat,
    world_pos: Vec3,
    quad_mesh: Handle<Mesh>,
    billboard_mode: MarkerBillboardMode,
    lod_distance: f32,
    receive_shadows: bool,
    effective_base_color: Color,
    unlit: bool,
    body_url: Option<&'a str>,
    default_texture: Option<Handle<Image>>,
    hover_texture: Option<Handle<Image>>,
    selected_texture: Option<Handle<Image>>,
    hide_unselected_on_select: bool,
    node_selected: bool,
    node_hovered: bool,
    commands: &'a mut Commands<'cw, 'cs>,
    meshes: &'a mut Assets<Mesh>,
    materials: &'a mut Assets<StandardMaterial>,
    visual_registry: &'a mut NodeVisualRegistry,
}

fn spawn_standalone_marker_quad_item(params: StandaloneMarkerQuadSpawn<'_, '_, '_>) -> Entity {
    let mut ecmd = params.commands.spawn((
        Transform::from_translation(params.local_pos).with_rotation(params.local_rot),
        Visibility::Inherited,
        params.render_layer.clone(),
        TwinSceneEntity {
            slot: params.slot,
            layer_id: params.node_id.to_owned(),
            is_root: false,
        },
    ));
    if let Some(root) = params.root_entity {
        ecmd.insert(ChildOf(root));
    }
    if params.billboard_mode != MarkerBillboardMode::Normal {
        ecmd.insert(MarkerBillboard {
            slot: params.slot,
            mode: params.billboard_mode,
        });
    }
    if params.lod_distance > 0.0 {
        ecmd.insert(PlottingLodCull {
            slot: params.slot,
            min_distance: 0.0,
            max_distance: params.lod_distance,
            world_center: params.world_pos,
        });
    }
    let item_entity = ecmd.id();

    let mat = params.materials.add(StandardMaterial {
        base_color: params.effective_base_color,
        base_color_texture: params.default_texture.clone(),
        emissive: if params.node_selected {
            LinearRgba::rgb(0.12, 0.55, 0.95)
        } else if params.node_hovered {
            LinearRgba::rgb(0.06, 0.32, 0.65)
        } else {
            LinearRgba::BLACK
        },
        unlit: params.unlit,
        double_sided: true,
        cull_mode: None,
        alpha_mode: AlphaMode::Blend,
        uv_transform: Affine2::IDENTITY,
        ..default()
    });

    {
        let mut item_ecmd = params.commands.entity(item_entity);
        item_ecmd.insert((
            Mesh3d(params.quad_mesh),
            MeshMaterial3d(mat.clone()),
            NotShadowCaster,
        ));
        if !params.receive_shadows {
            item_ecmd.insert(NotShadowReceiver);
        }
        if let Some(url) = params.body_url.filter(|u| !u.trim().is_empty()) {
            item_ecmd.insert(PendingMarkerBodyTexture {
                url: url.to_owned(),
                material: mat.clone(),
                bound: false,
            });
        }
    }
    params
        .visual_registry
        .register_material(params.slot, params.node_id, mat.clone());

    if params.node_selected {
        let ring_mesh = params.meshes.add(Torus::new(0.42, 0.48));
        let ring_mat = params.materials.add(StandardMaterial {
            base_color: Color::srgba(0.22, 0.82, 1.0, 0.85),
            emissive: LinearRgba::rgb(0.35, 1.25, 1.85),
            unlit: true,
            alpha_mode: AlphaMode::Blend,
            ..default()
        });
        let ring_pos = if params.root_entity.is_some() {
            params.local_pos
        } else {
            params.world_pos
        };
        let mut ring_ecmd = params.commands.spawn((
            Mesh3d(ring_mesh),
            MeshMaterial3d(ring_mat),
            Transform::from_xyz(ring_pos.x, ring_pos.y + 0.03, ring_pos.z),
            Visibility::Inherited,
            params.render_layer.clone(),
            TwinSceneEntity {
                slot: params.slot,
                layer_id: params.node_id.to_owned(),
                is_root: false,
            },
        ));
        if let Some(root) = params.root_entity {
            ring_ecmd.insert(ChildOf(root));
        }
    }

    params
        .commands
        .entity(item_entity)
        .insert(MarkerItemVisual {
            slot: params.slot,
            node_id: params.node_id.to_owned(),
            item_key: params.item_key.to_owned(),
            base_scale: Vec3::ONE,
            hide_unselected_on_select: params.hide_unselected_on_select,
            material: Some(mat),
            base_color: params.effective_base_color,
            default_texture: params.default_texture,
            hover_texture: params.hover_texture,
            selected_texture: params.selected_texture,
            node_selected: params.node_selected,
        });
    params
        .visual_registry
        .register_child(params.slot, params.node_id, item_entity);
    item_entity
}

/// Spawns a `TwinNodeKind::Marker` cluster root and all item bodies (`Quad` 2D or `WorldAssetRoot` GLTF).
pub fn spawn_marker_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) {
    spawn_marker_node_with_batching(ctx, None);
}

/// Spawns a `TwinNodeKind::Marker` cluster root and optionally collects eligible static 2D quad
/// items into `batch_collector` so they can be merged across nodes into chunked meshes.
pub(crate) fn spawn_marker_node_with_batching(
    ctx: &mut NodeSpawnContext<'_, '_, '_>,
    mut batch_collector: Option<&mut MarkerBatchCollector<'_>>,
) {
    let root = spawn_plotting_root(ctx);
    let cfg = resolve_marker_config(ctx.node, &ctx.twin_doc.scene_settings.world_origin);
    let validated = deduplicate_marker_keys(&cfg.items, ctx.slot, &ctx.node.id);

    let item_rot = Quat::from_euler(
        EulerRot::YXZ,
        cfg.mark_rot_deg[1].to_radians(),
        cfg.mark_rot_deg[0].to_radians(),
        cfg.mark_rot_deg[2].to_radians(),
    );
    let (eff_w, eff_h) = resolve_marker_billboard_size(ctx.node, &cfg, ctx.plot_scale);
    let effective_size = eff_w.max(eff_h);

    // If no explicit items exist, spawn one representative marker at local origin.
    let items_to_spawn = resolve_effective_marker_items(ctx.node, &validated.items);
    let node_batch_eligible = batch_collector.as_deref().is_some_and(|collector| {
        !ctx.selected
            && !ctx.hovered
            && cfg.billboard_mode == MarkerBillboardMode::Normal
            && !cfg.hide_unselected_on_select
            && cfg.auto_select == TwinAutoSelectMode::None
            && !collector.dynamic_unbatched_nodes.contains(&ctx.node.id)
    });
    let mut shared_quad_mesh: Option<Handle<Mesh>> = None;
    let hover_state_tex = ["hover", "hovered"]
        .into_iter()
        .find_map(|sid| {
            cfg.states
                .iter()
                .find(|s| s.state_id.eq_ignore_ascii_case(sid))
        })
        .and_then(|s| s.body_url.as_deref())
        .filter(|u| !u.is_empty())
        .and_then(|u| ctx.binary_hub.and_then(|h| h.resolve_image(u, false)));
    let selected_state_tex = ["click", "selected", "active", "state2"]
        .into_iter()
        .find_map(|sid| {
            cfg.states
                .iter()
                .find(|s| s.state_id.eq_ignore_ascii_case(sid))
        })
        .and_then(|s| s.body_url.as_deref())
        .filter(|u| !u.is_empty())
        .and_then(|u| ctx.binary_hub.and_then(|h| h.resolve_image(u, false)));
    let mut local_points = Vec::with_capacity(items_to_spawn.len());
    let mut item_world_positions = HashMap::with_capacity(items_to_spawn.len());
    let mut item_local_positions = HashMap::with_capacity(items_to_spawn.len());
    let mut item_entities = HashMap::with_capacity(items_to_spawn.len());
    let mut item_keys = Vec::with_capacity(items_to_spawn.len());

    let follow_lookup = FollowMeshLookup::for_marker_node(ctx.twin_doc, ctx.node);

    for item in &items_to_spawn {
        let local_pos = {
            let follow_offset =
                follow_lookup.resolve_offset(ctx.node, &item.key, ctx.world_transform.translation);
            let raw = resolve_marker_item_local_pos(
                item,
                &ctx.twin_doc.scene_settings.world_origin,
                cfg.mark_offset + follow_offset,
            );
            if raw.is_finite() { raw } else { Vec3::ZERO }
        };
        let world_pos = {
            let raw = ctx.world_transform.transform_point(local_pos);
            if raw.is_finite() { raw } else { Vec3::ZERO }
        };
        local_points.push(local_pos);
        item_keys.push(item.key.clone());
        item_world_positions.insert(item.key.clone(), world_pos);
        item_local_positions.insert(item.key.clone(), local_pos);

        let state = find_marker_state(&cfg.states, &item.state_id);
        let body_kind = state.map_or(0, |s| s.body_kind);
        let body_url = state
            .and_then(|s| s.body_url.as_deref())
            .map(str::trim)
            .filter(|u| !u.is_empty())
            .map(str::to_owned);
        let base_color = state
            .and_then(|s| parse_hex_color(&s.text_color))
            .unwrap_or(Color::srgba(
                0.20,
                0.78,
                1.0,
                finite_clamp(ctx.node.opacity, 1.0, 0.2, 1.0),
            ));

        let rot = if cfg.towards_to_earth {
            orientation_towards_earth(world_pos, item_rot)
        } else {
            item_rot
        };

        if body_kind == 1
            && let Some(gltf_url) = body_url.as_deref()
        {
            let mut ecmd = ctx.commands.spawn((
                Transform::from_translation(local_pos).with_rotation(rot),
                Visibility::Inherited,
                ctx.render_layer.clone(),
                ChildOf(root),
                TwinSceneEntity {
                    slot: ctx.slot,
                    layer_id: ctx.node.id.clone(),
                    is_root: false,
                },
            ));
            if cfg.billboard_mode != MarkerBillboardMode::Normal {
                ecmd.insert(MarkerBillboard {
                    slot: ctx.slot,
                    mode: cfg.billboard_mode,
                });
            }
            if cfg.lod_distance > 0.0 {
                ecmd.insert(PlottingLodCull {
                    slot: ctx.slot,
                    min_distance: 0.0,
                    max_distance: cfg.lod_distance,
                    world_center: world_pos,
                });
            }
            let item_entity = ecmd.id();

            let gltf_handle = ctx
                .binary_hub
                .and_then(|hub| hub.resolve_gltf(gltf_url).cloned());
            let placeholder_mesh = ctx.meshes.add(Sphere::new(0.18));
            let placeholder_color = Color::srgba(0.22, 0.74, 0.98, 0.32);
            let placeholder_mat = ctx.materials.add(StandardMaterial {
                base_color: placeholder_color,
                emissive: if ctx.selected {
                    LinearRgba::rgb(0.15, 0.65, 1.0)
                } else {
                    LinearRgba::rgb(0.05, 0.25, 0.45)
                },
                unlit: true,
                alpha_mode: AlphaMode::Blend,
                ..default()
            });
            let placeholder_entity = ctx
                .commands
                .spawn((
                    Mesh3d(placeholder_mesh),
                    MeshMaterial3d(placeholder_mat.clone()),
                    Transform::from_xyz(0.0, 0.45, 0.0),
                    Visibility::Inherited,
                    ctx.render_layer.clone(),
                    ChildOf(item_entity),
                ))
                .id();
            ctx.commands.entity(item_entity).insert(PendingMarkerGltf {
                slot: ctx.slot,
                node_id: ctx.node.id.clone(),
                item_key: item.key.clone(),
                gltf_url: gltf_url.to_owned(),
                handle: gltf_handle,
                instantiated: false,
                failed: false,
                suppress_shadows: should_suppress_shadow_casting(ctx.node),
                receive_shadows: ctx.node.receive_shadows,
                placeholder_entity: Some(placeholder_entity),
            });
            item_entities.insert(item.key.clone(), item_entity);
            ctx.commands.entity(item_entity).insert(MarkerItemVisual {
                slot: ctx.slot,
                node_id: ctx.node.id.clone(),
                item_key: item.key.clone(),
                base_scale: Vec3::ONE,
                hide_unselected_on_select: cfg.hide_unselected_on_select,
                material: Some(placeholder_mat),
                base_color: placeholder_color,
                default_texture: None,
                hover_texture: hover_state_tex.clone(),
                selected_texture: selected_state_tex.clone(),
                node_selected: ctx.selected,
            });
            ctx.visual_registry
                .register_child(ctx.slot, &ctx.node.id, item_entity);
        } else {
            let has_tex_url = body_url.is_some();
            let tex_handle = body_url
                .as_deref()
                .and_then(|u| ctx.binary_hub.and_then(|h| h.resolve_image(u, false)));
            let effective_base_color = if tex_handle.is_some() {
                Color::srgba(
                    1.0,
                    1.0,
                    1.0,
                    finite_clamp(ctx.node.opacity, 1.0, 0.05, 1.0),
                )
            } else if has_tex_url {
                Color::srgba(0.22, 0.74, 0.98, 0.25)
            } else {
                base_color
            };
            let unlit = cfg.self_lit || cfg.disable_lighting || tex_handle.is_some() || has_tex_url;

            if node_batch_eligible
                && let Some(collector) = batch_collector.as_deref_mut()
                && !collector.is_item_interactive(&ctx.node.id, &item.key)
            {
                let srgba = effective_base_color.to_srgba();
                let batch_key = StaticMarkerBatchKey {
                    base_color_rgba_bits: [
                        f32_canonical_bits(srgba.red),
                        f32_canonical_bits(srgba.green),
                        f32_canonical_bits(srgba.blue),
                        f32_canonical_bits(srgba.alpha),
                    ],
                    body_url: body_url.clone(),
                    default_texture_id: tex_handle.as_ref().map(Handle::id),
                    unlit,
                    receive_shadows: ctx.node.receive_shadows,
                    lod_distance_bits: if cfg.lod_distance > 0.0 {
                        f32_canonical_bits(cfg.lod_distance)
                    } else {
                        0
                    },
                };
                let world_mat = ctx.world_transform.to_matrix()
                    * Mat4::from_rotation_translation(rot, local_pos);
                let ancestor_ids = collector.current_ancestors.clone();
                collector.candidates.push((
                    batch_key,
                    StaticMarkerBatchMember {
                        node_id: ctx.node.id.clone(),
                        item_key: item.key.clone(),
                        root_entity: root,
                        ancestor_ids,
                        local_pos,
                        local_rot: rot,
                        world_mat,
                        world_pos,
                        eff_w,
                        eff_h,
                        effective_base_color,
                        body_url,
                        default_texture: tex_handle,
                        hover_texture: hover_state_tex.clone(),
                        selected_texture: selected_state_tex.clone(),
                        unlit,
                        receive_shadows: ctx.node.receive_shadows,
                        lod_distance: cfg.lod_distance,
                        hide_unselected_on_select: cfg.hide_unselected_on_select,
                    },
                ));
            } else {
                let quad_mesh = shared_quad_mesh
                    .get_or_insert_with(|| ctx.meshes.add(build_marker_quad_mesh(eff_w, eff_h)))
                    .clone();
                let item_entity = spawn_standalone_marker_quad_item(StandaloneMarkerQuadSpawn {
                    slot: ctx.slot,
                    render_layer: &ctx.render_layer,
                    root_entity: Some(root),
                    node_id: &ctx.node.id,
                    item_key: &item.key,
                    local_pos,
                    local_rot: rot,
                    world_pos,
                    quad_mesh,
                    billboard_mode: cfg.billboard_mode,
                    lod_distance: cfg.lod_distance,
                    receive_shadows: ctx.node.receive_shadows,
                    effective_base_color,
                    unlit,
                    body_url: body_url.as_deref(),
                    default_texture: tex_handle,
                    hover_texture: hover_state_tex.clone(),
                    selected_texture: selected_state_tex.clone(),
                    hide_unselected_on_select: cfg.hide_unselected_on_select,
                    node_selected: ctx.selected,
                    node_hovered: ctx.hovered,
                    commands: &mut *ctx.commands,
                    meshes: &mut *ctx.meshes,
                    materials: &mut *ctx.materials,
                    visual_registry: &mut *ctx.visual_registry,
                });
                item_entities.insert(item.key.clone(), item_entity);
            }
        }

        let item_bounds_key = format!("{}::{}", ctx.node.id, item.key);
        ctx.visual_registry.set_world_bounds(
            ctx.slot,
            &item_bounds_key,
            NodeWorldBounds {
                center: (world_pos + Vec3::new(0.0, effective_size * 0.5, 0.0)).into(),
                size: [effective_size, effective_size, effective_size],
            },
        );
    }

    let local_bounds = compute_points_bounds(&local_points, effective_size * 0.6);
    let world_bounds = transform_bounds_to_world(local_bounds, &ctx.world_transform);
    ctx.visual_registry
        .set_world_bounds(ctx.slot, &ctx.node.id, world_bounds);

    let cluster_key = (ctx.slot, ctx.node.id.clone());
    let cluster = MarkerClusterState {
        slot: ctx.slot,
        node_id: ctx.node.id.clone(),
        marker_key: cfg.marker_key,
        item_keys,
        item_world_positions,
        prev_item_local_positions: item_local_positions.clone(),
        selected_keys: Vec::new(),
        hovered_key: None,
        simultaneous_select: cfg.simultaneous_select,
        click_to_deselect: cfg.click_to_deselect,
        hide_unselected_on_select: cfg.hide_unselected_on_select,
        disable_click: cfg.disable_click,
        auto_select: cfg.auto_select,
        carousel_interval_sec: cfg.carousel_interval_sec,
        carousel_elapsed_sec: 0.0,
        carousel_cursor: 0,
        auto_select_distance_m: cfg.auto_select_distance_m,
        pause_on_hover: cfg.pause_on_hover,
        surface_sync_rev: 0,
    };

    // Note: `NodeSpawnContext` does not hold `MarkerRuntimeState` or `PlottingDiagnostics`;
    // attach a small registration component on `root` so `Update` syncs them into resources cleanly.
    ctx.commands.entity(root).insert(PendingMarkerRegistration {
        cluster_key,
        cluster,
        item_local_positions,
        item_entities,
        diagnostics: validated.diagnostics,
        chinese_comma_notes: cfg.chinese_comma_notes,
        slot: ctx.slot,
        node_id: ctx.node.id.clone(),
        position_tween: cfg.position_tween,
    });
}

fn merge_marker_chunk_mesh(members: &[StaticMarkerBatchMember]) -> Option<(Mesh, Vec3, f32)> {
    let mut sum = Vec3::ZERO;
    let mut count = 0_u32;
    for m in members {
        if m.world_pos.is_finite() {
            sum += m.world_pos;
            count += 1;
        }
    }
    if count == 0 {
        return None;
    }
    let chunk_center = sum / count as f32;
    let mut positions: Vec<[f32; 3]> = Vec::with_capacity(members.len() * 4);
    let mut normals: Vec<[f32; 3]> = Vec::with_capacity(members.len() * 4);
    let mut uvs: Vec<[f32; 2]> = Vec::with_capacity(members.len() * 4);
    let mut indices: Vec<u32> = Vec::with_capacity(members.len() * 6);
    let mut max_radius_sq = 0.0_f32;

    for m in members {
        let hw = m.eff_w * 0.5;
        let corners = [
            Vec3::new(-hw, 0.0, 0.0),
            Vec3::new(hw, 0.0, 0.0),
            Vec3::new(hw, m.eff_h, 0.0),
            Vec3::new(-hw, m.eff_h, 0.0),
        ];
        let mat3 = Mat3::from_mat4(m.world_mat);
        let raw_n = if mat3.determinant().abs() > 1e-8 {
            mat3.inverse().transpose().mul_vec3(Vec3::Z)
        } else {
            Vec3::Z
        };
        let n_arr = if raw_n.is_finite() {
            raw_n.normalize_or(Vec3::Z).to_array()
        } else {
            Vec3::Z.to_array()
        };
        let base = positions.len() as u32;
        for local_corner in corners {
            let world_pt = m.world_mat.transform_point3(local_corner);
            let rel = if world_pt.is_finite() {
                world_pt - chunk_center
            } else {
                Vec3::ZERO
            };
            max_radius_sq = max_radius_sq.max(rel.length_squared());
            positions.push(rel.to_array());
            normals.push(n_arr);
        }
        uvs.extend_from_slice(&[[0.0, 1.0], [1.0, 1.0], [1.0, 0.0], [0.0, 0.0]]);
        if m.world_mat.determinant() < 0.0 {
            indices.extend_from_slice(&[base, base + 2, base + 1, base, base + 3, base + 2]);
        } else {
            indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
        }
    }

    let mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    )
    .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, positions)
    .with_inserted_attribute(Mesh::ATTRIBUTE_NORMAL, normals)
    .with_inserted_attribute(Mesh::ATTRIBUTE_UV_0, uvs)
    .with_inserted_indices(bevy::mesh::Indices::U32(indices));
    Some((mesh, chunk_center, max_radius_sq.sqrt()))
}

struct MarkerChunkSpawn<'a, 'cw, 'cs> {
    slot: usize,
    chunk_id: u64,
    render_layer: &'a RenderLayers,
    mesh: Mesh,
    chunk_center: Vec3,
    chunk_radius: f32,
    material: Handle<StandardMaterial>,
    body_url: Option<&'a str>,
    receive_shadows: bool,
    lod_distance: f32,
    commands: &'a mut Commands<'cw, 'cs>,
    meshes: &'a mut Assets<Mesh>,
}

fn spawn_marker_chunk_entity(params: MarkerChunkSpawn<'_, '_, '_>) -> Entity {
    let mesh_handle = params.meshes.add(params.mesh);
    let mut ecmd = params.commands.spawn((
        Mesh3d(mesh_handle),
        MeshMaterial3d(params.material.clone()),
        Transform::from_translation(params.chunk_center),
        Visibility::Inherited,
        params.render_layer.clone(),
        TwinSceneEntity {
            slot: params.slot,
            layer_id: format!("__static_marker_batch__{}", params.chunk_id),
            is_root: true,
        },
        StaticMarkerBatchChunk {
            slot: params.slot,
            chunk_id: params.chunk_id,
        },
        NotShadowCaster,
    ));
    if !params.receive_shadows {
        ecmd.insert(NotShadowReceiver);
    }
    if params.lod_distance > 0.0 {
        ecmd.insert(PlottingLodCull {
            slot: params.slot,
            min_distance: 0.0,
            max_distance: params.lod_distance + params.chunk_radius,
            world_center: params.chunk_center,
        });
    }
    if let Some(url) = params.body_url.filter(|u| !u.is_empty()) {
        ecmd.insert(PendingMarkerBodyTexture {
            url: url.to_owned(),
            material: params.material,
            bound: false,
        });
    }
    ecmd.id()
}

pub(crate) struct MarkerBatchSpawnParams<'a, 'cw, 'cs> {
    pub slot: usize,
    pub render_layer: &'a RenderLayers,
    pub commands: &'a mut Commands<'cw, 'cs>,
    pub meshes: &'a mut Assets<Mesh>,
    pub materials: &'a mut Assets<StandardMaterial>,
    pub visual_registry: &'a mut NodeVisualRegistry,
    pub state: &'a mut SlotMarkerBatchState,
}

fn spawn_unbatched_marker_members(
    members: Vec<StaticMarkerBatchMember>,
    quad_cache: &mut HashMap<(u32, u32), Handle<Mesh>>,
    params: &mut MarkerBatchSpawnParams<'_, '_, '_>,
) {
    for member in members {
        let size_key = (
            f32_canonical_bits(member.eff_w),
            f32_canonical_bits(member.eff_h),
        );
        let quad_mesh = quad_cache
            .entry(size_key)
            .or_insert_with(|| {
                params
                    .meshes
                    .add(build_marker_quad_mesh(member.eff_w, member.eff_h))
            })
            .clone();
        spawn_standalone_marker_quad_item(StandaloneMarkerQuadSpawn {
            slot: params.slot,
            render_layer: params.render_layer,
            root_entity: Some(member.root_entity),
            node_id: &member.node_id,
            item_key: &member.item_key,
            local_pos: member.local_pos,
            local_rot: member.local_rot,
            world_pos: member.world_pos,
            quad_mesh,
            billboard_mode: MarkerBillboardMode::Normal,
            lod_distance: member.lod_distance,
            receive_shadows: member.receive_shadows,
            effective_base_color: member.effective_base_color,
            unlit: member.unlit,
            body_url: member.body_url.as_deref(),
            default_texture: member.default_texture,
            hover_texture: member.hover_texture,
            selected_texture: member.selected_texture,
            hide_unselected_on_select: member.hide_unselected_on_select,
            node_selected: false,
            node_hovered: false,
            commands: params.commands,
            meshes: params.meshes,
            materials: params.materials,
            visual_registry: params.visual_registry,
        });
    }
}

fn register_chunk_members(
    state: &mut SlotMarkerBatchState,
    chunk_id: u64,
    members: &[StaticMarkerBatchMember],
) {
    for m in members {
        state
            .item_to_chunk
            .insert((m.node_id.clone(), m.item_key.clone()), chunk_id);
        state
            .node_to_items
            .entry(m.node_id.clone())
            .or_default()
            .push(m.item_key.clone());
        for anc in &m.ancestor_ids {
            let list = state.ancestor_to_nodes.entry(anc.clone()).or_default();
            if !list.iter().any(|existing_id| existing_id == &m.node_id) {
                list.push(m.node_id.clone());
            }
        }
    }
}

/// Automatically batches eligible static 2D marker quads into spatially sorted chunks
/// (`<= AUTO_MARKER_BATCH_MAX_ITEMS_PER_CHUNK` items per chunk) when a bucket has at least
/// [`AUTO_MARKER_BATCH_MIN_ITEMS`] items, spawning smaller buckets standalone.
pub(crate) fn spawn_static_marker_batches(
    candidates: Vec<(StaticMarkerBatchKey, StaticMarkerBatchMember)>,
    params: &mut MarkerBatchSpawnParams<'_, '_, '_>,
) {
    let mut quad_cache: HashMap<(u32, u32), Handle<Mesh>> = HashMap::new();
    if candidates.len() < AUTO_MARKER_BATCH_MIN_ITEMS {
        let members = candidates.into_iter().map(|(_, m)| m).collect();
        spawn_unbatched_marker_members(members, &mut quad_cache, params);
        return;
    }

    let mut buckets: HashMap<StaticMarkerBatchKey, Vec<StaticMarkerBatchMember>> = HashMap::new();
    for (key, member) in candidates {
        buckets.entry(key).or_default().push(member);
    }

    let mut unbatched: Vec<StaticMarkerBatchMember> = Vec::new();
    for (_, mut group) in buckets {
        if group.len() < AUTO_MARKER_BATCH_MIN_ITEMS {
            unbatched.extend(group);
            continue;
        }
        group.sort_by(|a, b| {
            let cell = |p: Vec3| {
                let inv = 1.0 / AUTO_MARKER_BATCH_SPATIAL_CELL_M;
                (
                    (p.x * inv).floor() as i32,
                    (p.z * inv).floor() as i32,
                    (p.y * inv).floor() as i32,
                )
            };
            cell(a.world_pos)
                .cmp(&cell(b.world_pos))
                .then_with(|| a.node_id.cmp(&b.node_id))
                .then_with(|| a.item_key.cmp(&b.item_key))
        });

        let rep = &group[0];
        let shared_mat = params.materials.add(StandardMaterial {
            base_color: rep.effective_base_color,
            base_color_texture: rep.default_texture.clone(),
            emissive: LinearRgba::BLACK,
            unlit: rep.unlit,
            double_sided: true,
            cull_mode: None,
            alpha_mode: AlphaMode::Blend,
            uv_transform: Affine2::IDENTITY,
            ..default()
        });
        let body_url = rep.body_url.clone();
        let receive_shadows = rep.receive_shadows;
        let lod_distance = rep.lod_distance;

        let mut chunk_start = 0_usize;
        while chunk_start < group.len() {
            let chunk_end = (chunk_start + AUTO_MARKER_BATCH_MAX_ITEMS_PER_CHUNK).min(group.len());
            let chunk_members: Vec<StaticMarkerBatchMember> =
                group[chunk_start..chunk_end].to_vec();
            chunk_start = chunk_end;

            let Some((mesh, chunk_center, chunk_radius)) = merge_marker_chunk_mesh(&chunk_members)
            else {
                unbatched.extend(chunk_members);
                continue;
            };
            let chunk_id = params.state.allocate_chunk_id();
            let entity = spawn_marker_chunk_entity(MarkerChunkSpawn {
                slot: params.slot,
                chunk_id,
                render_layer: params.render_layer,
                mesh,
                chunk_center,
                chunk_radius,
                material: shared_mat.clone(),
                body_url: body_url.as_deref(),
                receive_shadows,
                lod_distance,
                commands: params.commands,
                meshes: params.meshes,
            });
            register_chunk_members(params.state, chunk_id, &chunk_members);
            params.state.chunks.insert(
                chunk_id,
                StaticMarkerChunkRecord {
                    entity,
                    members: chunk_members,
                    material: shared_mat.clone(),
                    body_url: body_url.clone(),
                    receive_shadows,
                    lod_distance,
                },
            );
        }
    }

    if !unbatched.is_empty() {
        spawn_unbatched_marker_members(unbatched, &mut quad_cache, params);
    }
}

pub(crate) struct MarkerBatchSplitParams<'a, 'cw, 'cs> {
    pub slot: usize,
    pub render_layer: &'a RenderLayers,
    pub commands: &'a mut Commands<'cw, 'cs>,
    pub meshes: &'a mut Assets<Mesh>,
    pub materials: &'a mut Assets<StandardMaterial>,
    pub visual_registry: &'a mut NodeVisualRegistry,
    pub state: &'a mut SlotMarkerBatchState,
}

pub(crate) struct MarkerNodeSplitOptions<'a> {
    pub spawn_standalone: bool,
    pub selected_node_ids: &'a [String],
    pub hovered_node_id: Option<&'a str>,
}

fn rebuild_remaining_marker_chunk(
    chunk_id: u64,
    remaining: Vec<StaticMarkerBatchMember>,
    old_rec: StaticMarkerChunkRecord,
    params: &mut MarkerBatchSplitParams<'_, '_, '_>,
) {
    if let Some((mesh, chunk_center, chunk_radius)) = merge_marker_chunk_mesh(&remaining) {
        let new_entity = spawn_marker_chunk_entity(MarkerChunkSpawn {
            slot: params.slot,
            chunk_id,
            render_layer: params.render_layer,
            mesh,
            chunk_center,
            chunk_radius,
            material: old_rec.material.clone(),
            body_url: old_rec.body_url.as_deref(),
            receive_shadows: old_rec.receive_shadows,
            lod_distance: old_rec.lod_distance,
            commands: params.commands,
            meshes: params.meshes,
        });
        params.state.chunks.insert(
            chunk_id,
            StaticMarkerChunkRecord {
                entity: new_entity,
                members: remaining,
                material: old_rec.material,
                body_url: old_rec.body_url,
                receive_shadows: old_rec.receive_shadows,
                lod_distance: old_rec.lod_distance,
            },
        );
    }
}

fn spawn_extracted_marker_members(
    extracted: Vec<StaticMarkerBatchMember>,
    selected_node_ids: &[String],
    hovered_node_id: Option<&str>,
    params: &mut MarkerBatchSplitParams<'_, '_, '_>,
) {
    let mut quad_cache: HashMap<(u32, u32), Handle<Mesh>> = HashMap::new();
    for member in extracted {
        let node_selected = selected_node_ids.iter().any(|id| id == &member.node_id);
        let node_hovered = !node_selected && hovered_node_id == Some(member.node_id.as_str());
        let root_entity = params
            .visual_registry
            .get(params.slot, &member.node_id)
            .and_then(|r| r.root_entity)
            .or(Some(member.root_entity));
        let size_key = (
            f32_canonical_bits(member.eff_w),
            f32_canonical_bits(member.eff_h),
        );
        let quad_mesh = quad_cache
            .entry(size_key)
            .or_insert_with(|| {
                params
                    .meshes
                    .add(build_marker_quad_mesh(member.eff_w, member.eff_h))
            })
            .clone();
        spawn_standalone_marker_quad_item(StandaloneMarkerQuadSpawn {
            slot: params.slot,
            render_layer: params.render_layer,
            root_entity,
            node_id: &member.node_id,
            item_key: &member.item_key,
            local_pos: member.local_pos,
            local_rot: member.local_rot,
            world_pos: member.world_pos,
            quad_mesh,
            billboard_mode: MarkerBillboardMode::Normal,
            lod_distance: member.lod_distance,
            receive_shadows: member.receive_shadows,
            effective_base_color: member.effective_base_color,
            unlit: member.unlit,
            body_url: member.body_url.as_deref(),
            default_texture: member.default_texture,
            hover_texture: member.hover_texture,
            selected_texture: member.selected_texture,
            hide_unselected_on_select: member.hide_unselected_on_select,
            node_selected,
            node_hovered,
            commands: params.commands,
            meshes: params.meshes,
            materials: params.materials,
            visual_registry: params.visual_registry,
        });
    }
}

/// Extracts specific `(node_id, item_key)` marker items from only their containing static chunks
/// and spawns standalone `MarkerItemVisual` entities for interactive select/hover states.
pub(crate) fn split_marker_items_out_of_batch(
    targets: &[(String, String)],
    params: &mut MarkerBatchSplitParams<'_, '_, '_>,
) -> usize {
    if targets.is_empty() || params.state.is_empty() {
        return 0;
    }

    let mut target_set: HashSet<(String, String)> = HashSet::new();
    let mut affected_chunks: HashSet<u64> = HashSet::new();
    for (node_id, item_key) in targets {
        let key = (node_id.clone(), item_key.clone());
        params.state.dynamic_unbatched_items.insert(key.clone());
        if let Some(&chunk_id) = params.state.item_to_chunk.get(&key) {
            affected_chunks.insert(chunk_id);
            target_set.insert(key);
        }
    }
    if affected_chunks.is_empty() {
        return 0;
    }

    let mut extracted: Vec<StaticMarkerBatchMember> = Vec::new();
    for chunk_id in affected_chunks {
        let Some(old_rec) = params.state.chunks.remove(&chunk_id) else {
            continue;
        };
        params.commands.entity(old_rec.entity).try_despawn();
        let mut remaining: Vec<StaticMarkerBatchMember> = Vec::new();
        for member in old_rec.members.clone() {
            if target_set.contains(&(member.node_id.clone(), member.item_key.clone())) {
                params
                    .state
                    .remove_item_index(&member.node_id, &member.item_key);
                extracted.push(member);
            } else {
                remaining.push(member);
            }
        }
        if !remaining.is_empty() {
            rebuild_remaining_marker_chunk(chunk_id, remaining, old_rec, params);
        }
    }

    let count = extracted.len();
    spawn_extracted_marker_members(extracted, &[], None, params);
    count
}

/// Extracts all batched marker items owned by `targets` (marker node IDs or ancestor group IDs)
/// from only their containing chunks, optionally respawning them as standalone item entities.
pub(crate) fn split_marker_nodes_out_of_batch(
    targets: &[String],
    opts: MarkerNodeSplitOptions<'_>,
    params: &mut MarkerBatchSplitParams<'_, '_, '_>,
) -> usize {
    if targets.is_empty() || params.state.is_empty() {
        return 0;
    }

    let mut resolved_nodes: HashSet<String> = HashSet::new();
    for target in targets {
        if let Some(children) = params.state.ancestor_to_nodes.get(target) {
            for nid in children {
                resolved_nodes.insert(nid.clone());
            }
        }
        if params.state.node_to_items.contains_key(target) {
            resolved_nodes.insert(target.clone());
        }
    }
    if resolved_nodes.is_empty() {
        return 0;
    }

    let mut affected_chunks: HashSet<u64> = HashSet::new();
    for nid in &resolved_nodes {
        params.state.dynamic_unbatched_nodes.insert(nid.clone());
        if let Some(items) = params.state.node_to_items.get(nid) {
            for item_key in items {
                if let Some(&chunk_id) = params
                    .state
                    .item_to_chunk
                    .get(&(nid.clone(), item_key.clone()))
                {
                    affected_chunks.insert(chunk_id);
                }
            }
        }
        params.state.remove_node_indices(nid);
    }
    if affected_chunks.is_empty() {
        return 0;
    }

    let mut extracted: Vec<StaticMarkerBatchMember> = Vec::new();
    for chunk_id in affected_chunks {
        let Some(old_rec) = params.state.chunks.remove(&chunk_id) else {
            continue;
        };
        params.commands.entity(old_rec.entity).try_despawn();
        let mut remaining: Vec<StaticMarkerBatchMember> = Vec::new();
        for member in old_rec.members.clone() {
            if resolved_nodes.contains(&member.node_id) {
                extracted.push(member);
            } else {
                remaining.push(member);
            }
        }
        if !remaining.is_empty() {
            rebuild_remaining_marker_chunk(chunk_id, remaining, old_rec, params);
        }
    }

    let count = extracted.len();
    if opts.spawn_standalone {
        spawn_extracted_marker_members(
            extracted,
            opts.selected_node_ids,
            opts.hovered_node_id,
            params,
        );
    }
    count
}

/// Component queued on a spawned marker cluster root to register runtime state & E8 diagnostics.
#[derive(Component, Debug, Clone)]
pub struct PendingMarkerRegistration {
    pub cluster_key: (usize, String),
    pub cluster: MarkerClusterState,
    pub item_local_positions: HashMap<String, Vec3>,
    pub item_entities: HashMap<String, Entity>,
    pub diagnostics: Vec<PlottingDiagnostic>,
    pub chinese_comma_notes: Vec<String>,
    pub slot: usize,
    pub node_id: String,
    pub position_tween: bool,
}

/// Polls [`BinaryAssetHub::resolve_gltf`] and spawns [`WorldAssetRoot`] for 3D marker bodies.
pub fn poll_marker_gltf_bodies(
    mut commands: Commands,
    asset_server: Option<Res<AssetServer>>,
    binary_hub: Option<Res<BinaryAssetHub>>,
    gltf_assets: Option<Res<Assets<Gltf>>>,
    mut pending_q: Query<(Entity, &mut PendingMarkerGltf)>,
) {
    for (entity, mut pending) in &mut pending_q {
        if pending.instantiated || pending.failed || pending.gltf_url.is_empty() {
            continue;
        }
        if let Some(hub) = binary_hub.as_deref()
            && hub.is_failed(&pending.gltf_url)
        {
            pending.failed = true;
            continue;
        }
        if pending.handle.is_none()
            && let Some(hub) = binary_hub.as_deref()
        {
            pending.handle = hub.resolve_gltf(&pending.gltf_url).cloned();
        }
        let Some(handle) = pending.handle.as_ref() else {
            continue;
        };
        if let Some(server) = asset_server.as_deref()
            && matches!(server.load_state(handle.id()), LoadState::Failed(_))
        {
            pending.failed = true;
            continue;
        }
        let Some(gltfs) = gltf_assets.as_deref() else {
            continue;
        };
        let Some(gltf) = gltfs.get(handle) else {
            continue;
        };
        let Some(scene_handle) = gltf
            .default_scene
            .clone()
            .or_else(|| gltf.scenes.first().cloned())
        else {
            pending.failed = true;
            continue;
        };

        commands.spawn((
            WorldAssetRoot(scene_handle),
            Transform::IDENTITY,
            Visibility::Inherited,
            RenderLayers::layer(pending.slot),
            TwinSceneEntity {
                slot: pending.slot,
                layer_id: pending.node_id.clone(),
                is_root: false,
            },
            MarkerGltfInstance {
                slot: pending.slot,
                node_id: pending.node_id.clone(),
                suppress_shadows: pending.suppress_shadows,
                receive_shadows: pending.receive_shadows,
            },
            ChildOf(entity),
        ));
        if let Some(ph) = pending.placeholder_entity.take() {
            commands.entity(ph).try_despawn();
        }
        pending.instantiated = true;
    }
}

/// Propagates `RenderLayers::layer(slot)`, [`TwinSceneEntity`], and shadow flags to all
/// descendant entities instantiated by a marker's [`WorldAssetRoot`] (`WorldInstanceReady`).
pub fn on_marker_gltf_world_instance_ready(
    scene_ready: On<WorldInstanceReady>,
    mut commands: Commands,
    children: Query<&Children>,
    instance_q: Query<&MarkerGltfInstance>,
) {
    let root = scene_ready.entity;
    let Ok(meta) = instance_q.get(root) else {
        return;
    };

    for desc in children.iter_descendants(root) {
        let mut dcmd = commands.entity(desc);
        dcmd.insert((
            RenderLayers::layer(meta.slot),
            TwinSceneEntity {
                slot: meta.slot,
                layer_id: meta.node_id.clone(),
                is_root: false,
            },
        ));
        if meta.suppress_shadows {
            dcmd.insert(NotShadowCaster);
        }
        if !meta.receive_shadows {
            dcmd.insert(NotShadowReceiver);
        }
    }
}

/// Polls [`BinaryAssetHub::resolve_image`] for 2D marker quad textures loaded after initial spawn.
pub fn poll_marker_body_textures(
    binary_hub: Option<Res<BinaryAssetHub>>,
    images: Option<Res<Assets<Image>>>,
    mut materials: Option<ResMut<Assets<StandardMaterial>>>,
    mut pending_q: Query<(&mut PendingMarkerBodyTexture, Option<&mut MarkerItemVisual>)>,
) {
    let Some(hub) = binary_hub.as_deref() else {
        return;
    };
    let Some(mats) = materials.as_deref_mut() else {
        return;
    };
    for (mut pending, mut vis_meta) in &mut pending_q {
        if pending.bound {
            continue;
        }
        if let Some(tex) = hub.resolve_image(&pending.url, false)
            && let Some(mut mat) = mats.get_mut(&pending.material)
        {
            let aspect = images
                .as_deref()
                .and_then(|imgs| imgs.get(&tex))
                .map(|img| {
                    let w = img.width().max(1) as f32;
                    let h = img.height().max(1) as f32;
                    (w / h).clamp(0.42, 2.4)
                });
            if let Some(vm) = vis_meta.as_deref_mut()
                && vm.default_texture.is_none()
            {
                vm.default_texture = Some(tex.clone());
            }
            // Wait until the Image asset dimensions are available if possible so aspect ratio binds too
            mat.base_color_texture = Some(tex);
            mat.base_color = Color::WHITE;
            mat.unlit = true;
            if let Some(meta) = vis_meta.as_deref_mut() {
                meta.base_color = Color::WHITE;
                if let Some(asp) = aspect {
                    meta.base_scale = Vec3::new(asp, 1.0, 1.0);
                }
            }
            if aspect.is_some() || images.is_none() {
                pending.bound = true;
            }
        }
    }
}

type MarkerTweenQuery<'w, 's> =
    Query<'w, 's, (Entity, &'static mut Transform, &'static mut MarkerTweenPos)>;
type MarkerBillboardQuery<'w, 's> = Query<
    'w,
    's,
    (
        &'static MarkerBillboard,
        &'static GlobalTransform,
        &'static mut Transform,
    ),
    Without<MarkerTweenPos>,
>;
type MarkerVisualQuery<'w, 's> = Query<
    'w,
    's,
    (
        &'static MarkerItemVisual,
        Option<&'static super::PlottingLodCull>,
        &'static mut Visibility,
        &'static mut Transform,
    ),
>;

/// Updates marker `position_tween`, billboards (`FaceSky`/`FaceCameraY`/`FaceCameraAll`),
/// selection highlight feedback (material `emissive`/`base_color` + scale), and
/// `hide_others_when_select` visibility.
#[allow(clippy::too_many_arguments)]
pub fn step_marker_animations_and_billboards(
    time: Res<Time>,
    mut commands: Commands,
    mut marker_state: ResMut<MarkerRuntimeState>,
    mut diagnostics: ResMut<PlottingDiagnostics>,
    mut pending_events: Option<ResMut<Pending3dEvents>>,
    mut materials: Option<ResMut<Assets<StandardMaterial>>>,
    cameras: Query<(&Camera, &GlobalTransform, Option<&RenderLayers>), With<Camera3d>>,
    pending_regs: Query<(Entity, &PendingMarkerRegistration)>,
    mut tf_set: ParamSet<(
        MarkerTweenQuery<'_, '_>,
        MarkerBillboardQuery<'_, '_>,
        MarkerVisualQuery<'_, '_>,
    )>,
) {
    for (entity, reg) in &pending_regs {
        for diag in &reg.diagnostics {
            diagnostics.push(diag.clone());
            if let Some(events) = pending_events.as_deref_mut() {
                let code = match diag.code {
                    PlottingDiagnosticCode::ChineseCommaNormalized => {
                        digitaltwin_protocol::PlottingDiagnosticKind::ChineseCommaNormalized
                    }
                    PlottingDiagnosticCode::DuplicateMarkerKey => {
                        digitaltwin_protocol::PlottingDiagnosticKind::DuplicateMarkerKey
                    }
                    PlottingDiagnosticCode::DegenerateGeometry => {
                        digitaltwin_protocol::PlottingDiagnosticKind::DegenerateGeometry
                    }
                };
                events.push_plotting_diagnostic(diag.slot, "", &diag.node_id, code, &diag.message);
            }
        }
        for field in &reg.chinese_comma_notes {
            let msg = format!("Normalized Chinese comma (，) in marker field '{field}'");
            diagnostics.push(PlottingDiagnostic {
                slot: reg.slot,
                node_id: reg.node_id.clone(),
                code: PlottingDiagnosticCode::ChineseCommaNormalized,
                message: msg.clone(),
            });
            if let Some(events) = pending_events.as_deref_mut() {
                events.push_plotting_diagnostic(
                    reg.slot,
                    "",
                    &reg.node_id,
                    digitaltwin_protocol::PlottingDiagnosticKind::ChineseCommaNormalized,
                    msg,
                );
            }
        }

        let (prev_selected, prev_positions, prev_sync_rev) = marker_state
            .clusters
            .get(&reg.cluster_key)
            .map(|c| {
                (
                    c.selected_keys.clone(),
                    c.prev_item_local_positions.clone(),
                    c.surface_sync_rev,
                )
            })
            .unwrap_or_default();
        if reg.position_tween {
            for (key, &new_pos) in &reg.item_local_positions {
                if let Some(&old_pos) = prev_positions.get(key)
                    && old_pos.distance_squared(new_pos) > 1e-4
                    && let Some(&item_entity) = reg.item_entities.get(key)
                {
                    commands.entity(item_entity).insert(MarkerTweenPos {
                        start: old_pos,
                        target: new_pos,
                        elapsed: 0.0,
                        duration: 0.35,
                    });
                }
            }
        }
        let mut cluster = reg.cluster.clone();
        cluster.surface_sync_rev = prev_sync_rev;
        if !prev_selected.is_empty() {
            cluster.selected_keys = prev_selected
                .into_iter()
                .filter(|k| cluster.item_keys.iter().any(|ik| ik == k))
                .collect();
        }
        marker_state
            .clusters
            .insert(reg.cluster_key.clone(), cluster);
        commands
            .entity(entity)
            .remove::<PendingMarkerRegistration>();
    }

    let dt = time.delta_secs();
    if dt.is_finite() && dt > 0.0 {
        for (entity, mut tf, mut tween) in &mut tf_set.p0() {
            tween.elapsed += dt;
            let t = (tween.elapsed / tween.duration.max(1e-3)).clamp(0.0, 1.0);
            let smooth = t * t * (3.0 - 2.0 * t);
            tf.translation = tween.start.lerp(tween.target, smooth);
            if t >= 1.0 {
                commands.entity(entity).remove::<MarkerTweenPos>();
            }
        }
    }

    let mut slot_cams: [Option<Vec3>; 32] = [None; 32];
    for (cam, cam_gt, layers) in &cameras {
        if !cam.is_active {
            continue;
        }
        let Some(slot) = slot_from_render_layers(layers) else {
            continue;
        };
        if slot < slot_cams.len() && slot_cams[slot].is_none() {
            let pos = cam_gt.translation();
            if pos.is_finite() {
                slot_cams[slot] = Some(pos);
            }
        }
    }

    for (bb, gt, mut tf) in &mut tf_set.p1() {
        match bb.mode {
            MarkerBillboardMode::Normal => {}
            MarkerBillboardMode::FaceSky => {
                tf.rotation = Quat::from_rotation_x(-std::f32::consts::FRAC_PI_2);
            }
            MarkerBillboardMode::FaceCameraY => {
                if let Some(cam_pos) = slot_cams.get(bb.slot).copied().flatten() {
                    let pos = gt.translation();
                    let dir = Vec3::new(cam_pos.x - pos.x, 0.0, cam_pos.z - pos.z);
                    if dir.length_squared() > 1e-6 {
                        let yaw = dir.x.atan2(dir.z);
                        tf.rotation = Quat::from_rotation_y(yaw);
                    }
                }
            }
            MarkerBillboardMode::FaceCameraAll => {
                if let Some(cam_pos) = slot_cams.get(bb.slot).copied().flatten() {
                    let pos = gt.translation();
                    let diff = cam_pos - pos;
                    if diff.length_squared() > 1e-6 {
                        let look = Transform::from_translation(pos).looking_at(cam_pos, Vec3::Y);
                        tf.rotation = look.rotation;
                    }
                }
            }
        }
    }

    for (vis_meta, lod, mut vis, mut tf) in &mut tf_set.p2() {
        let cluster = marker_state
            .clusters
            .get(&(vis_meta.slot, vis_meta.node_id.clone()));
        let is_selected =
            cluster.is_some_and(|c| c.selected_keys.iter().any(|k| k == &vis_meta.item_key));
        let is_hovered =
            cluster.is_some_and(|c| c.hovered_key.as_deref() == Some(vis_meta.item_key.as_str()));

        let lod_culled = lod.is_some_and(|l| {
            slot_cams
                .get(l.slot)
                .copied()
                .flatten()
                .is_some_and(|cam_pos| {
                    l.world_center.is_finite()
                        && ((l.min_distance.is_finite()
                            && l.min_distance > 0.0
                            && cam_pos.distance(l.world_center) < l.min_distance)
                            || (l.max_distance.is_finite()
                                && l.max_distance > 0.0
                                && cam_pos.distance(l.world_center) > l.max_distance))
                })
        });
        let next_vis = if lod_culled {
            Visibility::Hidden
        } else if !vis_meta.hide_unselected_on_select
            || cluster.is_none_or(|c| c.selected_keys.is_empty())
            || is_selected
        {
            Visibility::Inherited
        } else {
            Visibility::Hidden
        };
        if *vis != next_vis {
            *vis = next_vis;
        }

        let scale_mul = if is_selected {
            1.25
        } else if is_hovered {
            1.12
        } else {
            1.0
        };
        let target_scale = vis_meta.base_scale * scale_mul;
        if tf.scale.distance_squared(target_scale) > 1e-6 {
            tf.scale = target_scale;
        }

        if let Some(mats) = materials.as_deref_mut()
            && let Some(mat_handle) = vis_meta.material.as_ref()
        {
            let has_tex = mats
                .get(mat_handle)
                .is_some_and(|m| m.base_color_texture.is_some());
            let desired_tex = if is_selected {
                vis_meta
                    .selected_texture
                    .as_ref()
                    .or(vis_meta.default_texture.as_ref())
            } else if is_hovered {
                vis_meta
                    .hover_texture
                    .as_ref()
                    .or(vis_meta.default_texture.as_ref())
            } else {
                vis_meta.default_texture.as_ref()
            };
            let (target_emissive, target_base_color) = if is_selected {
                (
                    LinearRgba::rgb(0.28, 0.72, 1.0),
                    if has_tex {
                        Color::srgba(1.0, 1.0, 1.0, vis_meta.base_color.alpha())
                    } else {
                        Color::srgba(1.0, 0.92, 0.35, vis_meta.base_color.alpha())
                    },
                )
            } else if is_hovered {
                (
                    LinearRgba::rgb(0.10, 0.38, 0.75),
                    if has_tex {
                        Color::srgba(1.0, 1.0, 1.0, vis_meta.base_color.alpha())
                    } else {
                        Color::srgba(0.65, 0.92, 1.0, vis_meta.base_color.alpha())
                    },
                )
            } else if vis_meta.node_selected {
                (LinearRgba::rgb(0.12, 0.55, 0.95), vis_meta.base_color)
            } else {
                (LinearRgba::BLACK, vis_meta.base_color)
            };
            let needs_update = mats.get(mat_handle).is_some_and(|m| {
                m.emissive != target_emissive
                    || m.base_color != target_base_color
                    || (desired_tex.is_some() && m.base_color_texture.as_ref() != desired_tex)
            });
            if needs_update && let Some(mut mat) = mats.get_mut(mat_handle) {
                mat.emissive = target_emissive;
                mat.base_color = target_base_color;
                if let Some(tex) = desired_tex {
                    mat.base_color_texture = Some(tex.clone());
                }
            }
        }
    }
}

/// Evaluates `Auto-Select` (`Carousel` & `Distance`) on marker clusters and emits
/// `MarkerSelected` / `MarkerDeselected` `DTEV` events into [`Pending3dEvents`].
pub fn step_marker_auto_select(
    time: Res<Time>,
    cameras: Query<(&Camera, &GlobalTransform, Option<&RenderLayers>), With<Camera3d>>,
    mut marker_state: ResMut<MarkerRuntimeState>,
    mut pending_events: ResMut<Pending3dEvents>,
) {
    let dt = time.delta_secs();
    let mut slot_cams: [Option<Vec3>; 32] = [None; 32];
    for (cam, cam_gt, layers) in &cameras {
        if !cam.is_active {
            continue;
        }
        let Some(slot) = slot_from_render_layers(layers) else {
            continue;
        };
        if slot < slot_cams.len() && slot_cams[slot].is_none() {
            let pos = cam_gt.translation();
            if pos.is_finite() {
                slot_cams[slot] = Some(pos);
            }
        }
    }

    for ((slot, node_id), cluster) in &mut marker_state.clusters {
        if cluster.item_keys.is_empty() {
            continue;
        }
        match cluster.auto_select {
            TwinAutoSelectMode::None => {}
            TwinAutoSelectMode::Carousel => {
                if cluster.pause_on_hover && cluster.hovered_key.is_some() {
                    continue;
                }
                if dt.is_finite() && dt > 0.0 {
                    cluster.carousel_elapsed_sec += dt;
                }
                if cluster.carousel_elapsed_sec >= cluster.carousel_interval_sec {
                    cluster.carousel_elapsed_sec = 0.0;
                    let idx = cluster.carousel_cursor % cluster.item_keys.len();
                    let next_key = cluster.item_keys[idx].clone();
                    cluster.carousel_cursor = (idx + 1) % cluster.item_keys.len();
                    if cluster.selected_keys.as_slice() != [next_key.clone()] {
                        for old_key in cluster.selected_keys.drain(..) {
                            pending_events.push_marker_deselected(
                                *slot,
                                "",
                                node_id,
                                &old_key,
                                Some(old_key.clone()),
                            );
                        }
                        cluster.selected_keys.push(next_key.clone());
                        pending_events.push_marker_selected(
                            *slot,
                            "",
                            node_id,
                            next_key.clone(),
                            Some(next_key),
                            Some("carousel".to_owned()),
                        );
                    }
                }
            }
            TwinAutoSelectMode::Distance => {
                let Some(cam_pos) = slot_cams.get(*slot).copied().flatten() else {
                    continue;
                };
                let mut best: Option<(String, f32)> = None;
                for key in &cluster.item_keys {
                    if let Some(&pos) = cluster.item_world_positions.get(key) {
                        let d = cam_pos.distance(pos);
                        if d <= cluster.auto_select_distance_m
                            && best.as_ref().is_none_or(|(_, bd)| d < *bd)
                        {
                            best = Some((key.clone(), d));
                        }
                    }
                }
                let next_keys: Vec<String> = best.into_iter().map(|(k, _)| k).collect();
                if cluster.selected_keys != next_keys {
                    for old_key in cluster.selected_keys.drain(..) {
                        pending_events.push_marker_deselected(
                            *slot,
                            "",
                            node_id,
                            &old_key,
                            Some(old_key.clone()),
                        );
                    }
                    for new_key in next_keys {
                        cluster.selected_keys.push(new_key.clone());
                        pending_events.push_marker_selected(
                            *slot,
                            "",
                            node_id,
                            new_key.clone(),
                            Some(new_key),
                            Some("distance".to_owned()),
                        );
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::registry::NodeVisualRegistry;
    use bevy::world_serialization::{WorldAsset, WorldSerializationPlugin};
    use digitaltwin_scene::{TwinNodeKind, TwinPropValue};

    #[test]
    fn marker_extra_props_parses_vec2_mark_size_and_defaults_unlit_true() {
        let mut node = TwinSceneNode {
            id: "mk-kit".to_owned(),
            name: "Kit Marker".to_owned(),
            kind: TwinNodeKind::Marker,
            ..Default::default()
        };
        node.extra_props.insert(
            "mark-size".to_owned(),
            TwinPropValue::Vec3([20.0, 32.0, 0.0]),
        );
        let cfg = resolve_marker_config(&node, &TwinWorldOriginSettings::default());
        assert_eq!(cfg.mark_size, [20.0, 32.0]);
        assert!(cfg.self_lit, "mark-material-unlit should default to true");

        node.extra_props
            .insert("mark-size".to_owned(), TwinPropValue::Str("18,24".into()));
        let cfg2 = resolve_marker_config(&node, &TwinWorldOriginSettings::default());
        assert_eq!(cfg2.mark_size, [18.0, 24.0]);

        node.extra_props
            .insert("mark-material-unlit".to_owned(), TwinPropValue::Bool(false));
        let cfg3 = resolve_marker_config(&node, &TwinWorldOriginSettings::default());
        assert!(!cfg3.self_lit);
    }

    #[test]
    fn marker_gltf_world_instance_ready_propagates_render_layers_for_slot_gt_0() {
        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
            super::super::PlottingPlugin,
        ));
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<Pending3dEvents>();
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();
        app.register_type::<Name>();
        app.register_type::<Mesh3d>();
        app.register_type::<MeshMaterial3d<StandardMaterial>>();
        app.register_type::<Transform>();
        app.register_type::<GlobalTransform>();
        app.register_type::<TransformTreeChanged>();
        app.register_type::<Visibility>();
        app.register_type::<InheritedVisibility>();
        app.register_type::<ViewVisibility>();
        app.register_type::<bevy::camera::visibility::VisibilityClass>();

        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::new(1.0, 1.0, 1.0));
        let mat_h = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        let mut sub_world = World::new();
        sub_world.spawn((
            Mesh3d(mesh_h),
            MeshMaterial3d(mat_h),
            Name::new("MarkerBodyPart"),
            Transform::IDENTITY,
            Visibility::Inherited,
        ));
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(sub_world));

        let root = app
            .world_mut()
            .spawn((
                WorldAssetRoot(world_asset_h),
                Transform::IDENTITY,
                Visibility::Inherited,
                RenderLayers::layer(2),
                MarkerGltfInstance {
                    slot: 2,
                    node_id: "mk-3d".to_owned(),
                    suppress_shadows: true,
                    receive_shadows: false,
                },
            ))
            .id();

        app.update();
        app.update();

        let children = app
            .world()
            .entity(root)
            .get::<Children>()
            .expect("marker gltf instance children");
        let desc = children.iter().next().expect("marker gltf descendant");
        let ent = app.world().entity(desc);
        assert_eq!(ent.get::<RenderLayers>(), Some(&RenderLayers::layer(2)));
        let marker_comp = ent.get::<TwinSceneEntity>().expect("TwinSceneEntity");
        assert_eq!(marker_comp.slot, 2);
        assert_eq!(marker_comp.layer_id, "mk-3d");
        assert!(ent.contains::<NotShadowCaster>());
        assert!(ent.contains::<NotShadowReceiver>());
    }

    #[test]
    fn step_marker_animations_updates_material_and_scale_on_selection_in_published_mode() {
        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            super::super::PlottingPlugin,
        ));
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<Pending3dEvents>();
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();

        let mut twin_doc = digitaltwin_scene::TwinSceneDocument::default();
        let node = TwinSceneNode {
            id: "mk-pub".to_owned(),
            name: "Published Marker".to_owned(),
            kind: TwinNodeKind::Marker,
            payload: Some(TwinNodePayload::Marker {
                marker_key: "mk-pub".to_owned(),
                simultaneous_select: false,
                click_to_deselect: true,
                hide_unselected_on_select: false,
                position_tween: false,
                auto_select: TwinAutoSelectMode::None,
                carousel_interval_sec: 5.0,
                disable_lighting: false,
                self_lit: true,
                lod_distance: 5000.0,
                states: Vec::new(),
                items: Vec::new(),
            }),
            ..Default::default()
        };
        twin_doc.nodes.push(node.clone());

        let spawn_system = app.world_mut().register_system(
            move |mut commands: Commands,
                  mut meshes: ResMut<Assets<Mesh>>,
                  mut materials: ResMut<Assets<StandardMaterial>>,
                  mut registry: ResMut<NodeVisualRegistry>| {
                let material_map = HashMap::new();
                let mut ctx = NodeSpawnContext {
                    slot: 0,
                    node: &node,
                    twin_doc: &twin_doc,
                    material_map: &material_map,
                    parent_entity: None,
                    local_transform: Transform::IDENTITY,
                    world_transform: Transform::IDENTITY,
                    is_night: false,
                    plot_scale: 1.0,
                    weather_mods: crate::SlotSurfaceModifiers::default(),
                    selected: false,
                    hovered: false,
                    render_layer: RenderLayers::layer(0),
                    commands: &mut commands,
                    meshes: &mut meshes,
                    materials: &mut materials,
                    binary_hub: None,
                    visual_registry: &mut registry,
                    fx_diagnostics: None,
                };
                spawn_marker_node(&mut ctx);
            },
        );
        app.world_mut()
            .run_system(spawn_system)
            .expect("spawn marker");
        app.update();

        // Initially unselected: emissive is BLACK and scale is Vec3::ONE.
        let (mat_handle, initial_base_color, initial_scale) = {
            let mut q = app.world_mut().query::<(&MarkerItemVisual, &Transform)>();
            let (vis, tf) = q
                .iter(app.world())
                .find(|(v, _)| v.node_id == "mk-pub")
                .expect("spawned MarkerItemVisual");
            assert_eq!(vis.item_key, "mk-pub-default");
            (
                vis.material.clone().expect("material handle"),
                vis.base_color,
                tf.scale,
            )
        };
        assert_eq!(initial_scale, Vec3::ONE);
        {
            let mats = app.world().resource::<Assets<StandardMaterial>>();
            let mat = mats.get(&mat_handle).expect("material");
            assert_eq!(mat.emissive, LinearRgba::BLACK);
            assert_eq!(mat.base_color, initial_base_color);
        }

        // Select `"mk-pub-default"` as happens on click in Published mode.
        let mut selected = HashMap::new();
        selected.insert("mk-pub".to_owned(), vec!["mk-pub-default".to_owned()]);
        {
            let mut rt = app.world_mut().resource_mut::<MarkerRuntimeState>();
            sync_slot_selected_markers(0, &selected, 1, &mut rt);
        }
        app.update();

        {
            let mut q = app.world_mut().query::<(&MarkerItemVisual, &Transform)>();
            let (_, tf) = q
                .iter(app.world())
                .find(|(v, _)| v.node_id == "mk-pub")
                .expect("selected MarkerItemVisual");
            assert_eq!(tf.scale, Vec3::splat(1.25));
            let mats = app.world().resource::<Assets<StandardMaterial>>();
            let mat = mats.get(&mat_handle).expect("material");
            assert_ne!(mat.emissive, LinearRgba::BLACK);
            assert_ne!(mat.base_color, initial_base_color);
        }

        // Deselect and confirm material & scale revert cleanly.
        let empty = HashMap::new();
        {
            let mut rt = app.world_mut().resource_mut::<MarkerRuntimeState>();
            sync_slot_selected_markers(0, &empty, 2, &mut rt);
        }
        app.update();

        {
            let mut q = app.world_mut().query::<(&MarkerItemVisual, &Transform)>();
            let (_, tf) = q
                .iter(app.world())
                .find(|(v, _)| v.node_id == "mk-pub")
                .expect("deselected MarkerItemVisual");
            assert_eq!(tf.scale, Vec3::ONE);
            let mats = app.world().resource::<Assets<StandardMaterial>>();
            let mat = mats.get(&mat_handle).expect("material");
            assert_eq!(mat.emissive, LinearRgba::BLACK);
            assert_eq!(mat.base_color, initial_base_color);
        }
    }

    #[test]
    fn marker_size_accepts_float_list_wire_parity_with_vec3() {
        use crate::env::SlotSurfaceModifiers;
        use crate::scene3d::NodeSpawnContext;
        use digitaltwin_scene::TwinSceneDocument;

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();

        let mut props_vec3 = std::collections::BTreeMap::new();
        props_vec3.insert(
            "mark-size".to_owned(),
            TwinPropValue::Vec3([24.0, 36.0, 0.0]),
        );
        let mut props_fl = std::collections::BTreeMap::new();
        props_fl.insert(
            "mark-size".to_owned(),
            TwinPropValue::FloatList(vec![24.0, 36.0]),
        );

        let m_vec3 = TwinSceneNode {
            id: "m-vec3".into(),
            kind: TwinNodeKind::Marker,
            extra_props: props_vec3,
            ..Default::default()
        };
        let m_fl = TwinSceneNode {
            id: "m-fl".into(),
            kind: TwinNodeKind::Marker,
            extra_props: props_fl,
            ..Default::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![m_vec3.clone(), m_fl.clone()],
            ..Default::default()
        };

        for node in [&m_vec3, &m_fl] {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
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
                        spawn_marker_node(&mut ctx);
                    });
                });
            });
            app.world_mut().flush();
        }

        let reg = app.world().resource::<NodeVisualRegistry>();
        let b1 = reg
            .get(0, "m-vec3")
            .and_then(|r| r.world_bounds)
            .expect("vec3 marker bounds");
        let b2 = reg
            .get(0, "m-fl")
            .and_then(|r| r.world_bounds)
            .expect("float_list marker bounds");
        assert!(
            (b1.size[0] - b2.size[0]).abs() < 1e-3,
            "FloatList mark-size dropped: {:?} vs {:?}",
            b1.size,
            b2.size
        );
    }

    #[test]
    fn resolve_effective_marker_items_respects_empty_marker_cluster_prop() {
        let mut node = TwinSceneNode {
            id: "node-tech-map-marker-1".to_owned(),
            name: "免费标记1".to_owned(),
            ..TwinSceneNode::default()
        };
        assert_eq!(
            resolve_effective_marker_items(&node, &[]).len(),
            1,
            "default empty marker node synthesizes 1 representative item",
        );
        node.extra_props
            .insert("emptyMarkerCluster".to_owned(), TwinPropValue::Bool(true));
        assert!(
            resolve_effective_marker_items(&node, &[]).is_empty(),
            "emptyMarkerCluster=true keeps create-from-data=[] marker manager at 0 spawned items",
        );
    }

    #[test]
    fn follow_mesh_lookup_matches_resolve_follow_mesh_offset_across_edge_cases() {
        use digitaltwin_scene::TwinSceneDocument;

        let target_a = TwinSceneNode {
            id: "mesh-a".to_owned(),
            position: [10.0, 2.0, -4.0],
            ..TwinSceneNode::default()
        };
        let target_b = TwinSceneNode {
            id: "mesh-b".to_owned(),
            position: [-3.0, 5.0, 8.0],
            ..TwinSceneNode::default()
        };
        let target_nan = TwinSceneNode {
            id: "mesh-nan".to_owned(),
            position: [f32::NAN, 0.0, 0.0],
            ..TwinSceneNode::default()
        };

        let mut marker_parent = TwinSceneNode {
            id: "mk-1".to_owned(),
            kind: TwinNodeKind::Marker,
            position: [1.0, 2.0, 3.0],
            ..TwinSceneNode::default()
        };
        marker_parent.extra_props.insert(
            "follow-mesh".to_owned(),
            TwinPropValue::Str("mesh-a".to_owned()),
        );

        // Child with whitespace-only follow-mesh must not shadow a subsequent child with same key.
        let mut blank_child = TwinSceneNode {
            id: "child-blank".to_owned(),
            parent_id: Some("mk-1".to_owned()),
            ..TwinSceneNode::default()
        };
        blank_child.extra_props.insert(
            "key".to_owned(),
            TwinPropValue::Str("k-override".to_owned()),
        );
        blank_child.extra_props.insert(
            "follow-mesh".to_owned(),
            TwinPropValue::Str("   ".to_owned()),
        );

        let mut override_child = TwinSceneNode {
            id: "child-id-override".to_owned(),
            parent_id: Some("mk-1".to_owned()),
            ..TwinSceneNode::default()
        };
        override_child.extra_props.insert(
            "key".to_owned(),
            TwinPropValue::Str("k-override".to_owned()),
        );
        override_child.extra_props.insert(
            "followMeshId".to_owned(),
            TwinPropValue::Str("mesh-b".to_owned()),
        );

        let mut second_override = TwinSceneNode {
            id: "child-second".to_owned(),
            parent_id: Some("mk-1".to_owned()),
            ..TwinSceneNode::default()
        };
        second_override.extra_props.insert(
            "key".to_owned(),
            TwinPropValue::Str("k-override".to_owned()),
        );
        second_override.extra_props.insert(
            "follow-mesh".to_owned(),
            TwinPropValue::Str("mesh-a".to_owned()),
        );

        let mut nan_child = TwinSceneNode {
            id: "child-nan".to_owned(),
            parent_id: Some("mk-1".to_owned()),
            ..TwinSceneNode::default()
        };
        nan_child.extra_props.insert(
            "follow-mesh".to_owned(),
            TwinPropValue::Str("mesh-nan".to_owned()),
        );

        let mut missing_target_marker = TwinSceneNode {
            id: "mk-missing".to_owned(),
            kind: TwinNodeKind::Marker,
            ..TwinSceneNode::default()
        };
        missing_target_marker.extra_props.insert(
            "follow-mesh".to_owned(),
            TwinPropValue::Str("does-not-exist".to_owned()),
        );

        let plain_marker = TwinSceneNode {
            id: "mk-plain".to_owned(),
            kind: TwinNodeKind::Marker,
            ..TwinSceneNode::default()
        };

        let doc = TwinSceneDocument {
            nodes: vec![
                target_a,
                target_b,
                target_nan,
                marker_parent.clone(),
                blank_child,
                override_child,
                second_override,
                nan_child,
                missing_target_marker.clone(),
                plain_marker.clone(),
            ],
            ..TwinSceneDocument::default()
        };

        let full_lookup = FollowMeshLookup::new(&doc);
        let self_pos = Vec3::new(1.0, 2.0, 3.0);

        for (node, keys) in [
            (
                &marker_parent,
                &["k-fallback", "k-override", "child-id-override", "child-nan"][..],
            ),
            (&missing_target_marker, &["any"][..]),
            (&plain_marker, &["any"][..]),
        ] {
            let single_lookup = FollowMeshLookup::for_marker_node(&doc, node);
            for &k in keys {
                let expected = resolve_follow_mesh_offset(&doc, node, k, self_pos);
                assert_eq!(
                    full_lookup.resolve_offset(node, k, self_pos),
                    expected,
                    "full lookup mismatch for node={} key={k}",
                    node.id
                );
                assert_eq!(
                    single_lookup.resolve_offset(node, k, self_pos),
                    expected,
                    "single-node lookup mismatch for node={} key={k}",
                    node.id
                );
            }
        }
        assert_eq!(
            full_lookup.resolve_offset(&marker_parent, "k-override", self_pos),
            Vec3::new(-4.0, 3.0, 5.0)
        );
        assert_eq!(
            full_lookup.resolve_offset(&marker_parent, "child-id-override", self_pos),
            Vec3::new(-4.0, 3.0, 5.0)
        );
        assert_eq!(
            full_lookup.resolve_offset(&marker_parent, "k-fallback", self_pos),
            Vec3::new(9.0, 0.0, -7.0)
        );
        assert_eq!(
            full_lookup.resolve_offset(&marker_parent, "child-nan", self_pos),
            Vec3::ZERO
        );

        // Empty follow-mesh scene takes the zero-allocation fast path.
        let empty_follow_doc = TwinSceneDocument {
            nodes: vec![plain_marker.clone()],
            ..TwinSceneDocument::default()
        };
        let empty_lookup = FollowMeshLookup::new(&empty_follow_doc);
        assert_eq!(
            empty_lookup.resolve_offset(&plain_marker, "any", self_pos),
            Vec3::ZERO
        );
    }

    fn make_static_marker_test_node(
        id: &str,
        pos: [f32; 3],
        item_count: usize,
        face_mode: Option<&str>,
        hide_unselected_on_select: bool,
    ) -> TwinSceneNode {
        let mut items = Vec::with_capacity(item_count);
        for i in 0..item_count {
            items.push(TwinMarkerItem {
                key: format!("item-{i}"),
                name: format!("Marker {id}-{i}"),
                position: [(i as f32) * 2.0, 0.0, 0.0],
                lon_lat_alt: [0.0, 0.0, 0.0],
                use_geo: false,
                state_id: "default".to_owned(),
                popup_panel_uid: None,
            });
        }
        let mut node = TwinSceneNode {
            id: id.to_owned(),
            name: id.to_owned(),
            kind: TwinNodeKind::Marker,
            position: pos,
            payload: Some(TwinNodePayload::Marker {
                marker_key: format!("mk-{id}"),
                simultaneous_select: false,
                click_to_deselect: true,
                hide_unselected_on_select,
                position_tween: true,
                auto_select: TwinAutoSelectMode::None,
                carousel_interval_sec: 5.0,
                disable_lighting: false,
                self_lit: false,
                lod_distance: 5000.0,
                states: vec![TwinMarkerState {
                    state_id: "default".to_owned(),
                    label: "sensor".to_owned(),
                    text_color: "#e2e8f0".to_owned(),
                    text_size: 13.0,
                    body_kind: 0,
                    body_url: None,
                }],
                items,
            }),
            ..Default::default()
        };
        if let Some(mode) = face_mode {
            node.extra_props.insert(
                "mark-face-mode".to_owned(),
                digitaltwin_scene::TwinPropValue::Str(mode.to_owned()),
            );
        }
        node
    }

    fn spawn_marker_nodes_with_batching_for_test(
        app: &mut App,
        nodes: Vec<TwinSceneNode>,
        selected_markers: HashMap<String, Vec<String>>,
        hovered_marker: Option<(String, String)>,
    ) -> SlotMarkerBatchState {
        let twin_doc = digitaltwin_scene::TwinSceneDocument {
            nodes,
            ..Default::default()
        };
        let batch_state =
            std::sync::Arc::new(std::sync::Mutex::new(SlotMarkerBatchState::default()));
        let batch_state_hook = batch_state.clone();
        let sys = app.world_mut().register_system(
            move |mut commands: Commands,
                  mut meshes: ResMut<Assets<Mesh>>,
                  mut materials: ResMut<Assets<StandardMaterial>>,
                  mut registry: ResMut<NodeVisualRegistry>| {
                let mut state_guard = batch_state_hook.lock().expect("batch state lock");
                let mut collector = MarkerBatchCollector::new(
                    &selected_markers,
                    hovered_marker.as_ref(),
                    &state_guard.dynamic_unbatched_nodes,
                    &state_guard.dynamic_unbatched_items,
                );
                let material_map = HashMap::new();
                let render_layer = RenderLayers::layer(0);
                for node in &twin_doc.nodes {
                    let tf = Transform::from_translation(Vec3::from_array(node.position));
                    let mut ctx = NodeSpawnContext {
                        slot: 0,
                        node,
                        twin_doc: &twin_doc,
                        material_map: &material_map,
                        parent_entity: None,
                        local_transform: tf,
                        world_transform: tf,
                        is_night: false,
                        plot_scale: 1.0,
                        weather_mods: crate::SlotSurfaceModifiers::default(),
                        selected: false,
                        hovered: false,
                        render_layer: render_layer.clone(),
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        binary_hub: None,
                        visual_registry: &mut registry,
                        fx_diagnostics: None,
                    };
                    spawn_marker_node_with_batching(&mut ctx, Some(&mut collector));
                }
                if !collector.candidates.is_empty() {
                    spawn_static_marker_batches(
                        collector.candidates,
                        &mut MarkerBatchSpawnParams {
                            slot: 0,
                            render_layer: &render_layer,
                            commands: &mut commands,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            visual_registry: &mut registry,
                            state: &mut state_guard,
                        },
                    );
                }
            },
        );
        app.world_mut().run_system(sys).expect("run batch test");
        let mut out = SlotMarkerBatchState::default();
        std::mem::swap(&mut out, &mut batch_state.lock().expect("lock"));
        out
    }

    fn new_marker_batch_test_app() -> App {
        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            super::super::PlottingPlugin,
        ));
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<Pending3dEvents>();
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();
        app
    }

    #[test]
    fn static_marker_auto_batching_threshold_merging_and_cluster_patterns() {
        // 1) Below threshold (15 nodes) stays standalone.
        let mut app_small = new_marker_batch_test_app();
        let small_nodes: Vec<_> = (0..15)
            .map(|i| {
                make_static_marker_test_node(
                    &format!("small-{i}"),
                    [i as f32 * 3.0, 2.5, 0.0],
                    1,
                    None,
                    false,
                )
            })
            .collect();
        let state_small = spawn_marker_nodes_with_batching_for_test(
            &mut app_small,
            small_nodes,
            HashMap::new(),
            None,
        );
        assert_eq!(state_small.chunk_count(), 0);
        assert_eq!(state_small.batched_item_count(), 0);
        let chunk_cnt = app_small
            .world_mut()
            .query::<&StaticMarkerBatchChunk>()
            .iter(app_small.world())
            .count();
        let item_vis_cnt = app_small
            .world_mut()
            .query::<&MarkerItemVisual>()
            .iter(app_small.world())
            .count();
        assert_eq!(chunk_cnt, 0);
        assert_eq!(item_vis_cnt, 15);

        // 2) 200 separate static marker nodes merge into 2 chunks (128 + 72).
        let mut app_200 = new_marker_batch_test_app();
        let grid_nodes: Vec<_> = (0..200)
            .map(|i| {
                let x = (i % 20) as f32 * 3.0;
                let z = (i / 20) as f32 * 3.0;
                make_static_marker_test_node(&format!("marker-{i}"), [x, 2.5, z], 1, None, false)
            })
            .collect();
        let state_200 = spawn_marker_nodes_with_batching_for_test(
            &mut app_200,
            grid_nodes,
            HashMap::new(),
            None,
        );
        assert_eq!(state_200.chunk_count(), 2);
        assert_eq!(state_200.batched_item_count(), 200);
        assert_eq!(
            app_200
                .world_mut()
                .query::<&StaticMarkerBatchChunk>()
                .iter(app_200.world())
                .count(),
            2
        );
        assert_eq!(
            app_200
                .world_mut()
                .query::<&MarkerItemVisual>()
                .iter(app_200.world())
                .count(),
            0
        );
        assert_eq!(
            app_200
                .world_mut()
                .query::<&PendingMarkerRegistration>()
                .iter(app_200.world())
                .count(),
            200
        );
        {
            let reg = app_200.world().resource::<NodeVisualRegistry>();
            assert!(
                reg.get(0, "marker-0")
                    .and_then(|r| r.world_bounds)
                    .is_some()
            );
            assert!(
                reg.get(0, "marker-0::item-0")
                    .and_then(|r| r.world_bounds)
                    .is_some()
            );
        }
        app_200.update();
        assert_eq!(
            app_200
                .world()
                .resource::<MarkerRuntimeState>()
                .clusters
                .len(),
            200
        );

        // 3) Single cluster Marker node with 150 items merges into 2 chunks (128 + 22).
        let mut app_cluster = new_marker_batch_test_app();
        let cluster_nodes = vec![make_static_marker_test_node(
            "cluster-0",
            [0.0, 2.5, 0.0],
            150,
            None,
            false,
        )];
        let state_cluster = spawn_marker_nodes_with_batching_for_test(
            &mut app_cluster,
            cluster_nodes,
            HashMap::new(),
            None,
        );
        assert_eq!(state_cluster.chunk_count(), 2);
        assert_eq!(state_cluster.batched_item_count(), 150);
        assert_eq!(
            app_cluster
                .world_mut()
                .query::<&MarkerItemVisual>()
                .iter(app_cluster.world())
                .count(),
            0
        );

        // 4) Dynamic billboard / hide_unselected_on_select stay standalone.
        let mut app_dyn = new_marker_batch_test_app();
        let dyn_nodes: Vec<_> = (0..20)
            .map(|i| {
                make_static_marker_test_node(
                    &format!("dyn-{i}"),
                    [i as f32 * 2.0, 1.0, 0.0],
                    1,
                    Some(if i % 2 == 0 { "face-camera" } else { "normal" }),
                    i % 2 != 0,
                )
            })
            .collect();
        let state_dyn = spawn_marker_nodes_with_batching_for_test(
            &mut app_dyn,
            dyn_nodes,
            HashMap::new(),
            None,
        );
        assert_eq!(state_dyn.chunk_count(), 0);
        assert_eq!(
            app_dyn
                .world_mut()
                .query::<&MarkerItemVisual>()
                .iter(app_dyn.world())
                .count(),
            20
        );
    }

    #[test]
    fn static_marker_targeted_split_on_select_hover_and_live_patch() {
        let mut app = new_marker_batch_test_app();
        let nodes: Vec<_> = (0..200)
            .map(|i| {
                let x = (i % 20) as f32 * 3.0;
                let z = (i / 20) as f32 * 3.0;
                make_static_marker_test_node(&format!("marker-{i}"), [x, 2.5, z], 1, None, false)
            })
            .collect();
        let state =
            spawn_marker_nodes_with_batching_for_test(&mut app, nodes, HashMap::new(), None);
        assert_eq!(state.chunk_count(), 2);
        assert_eq!(state.batched_item_count(), 200);

        let initial_chunks: Vec<Entity> = app
            .world_mut()
            .query::<(Entity, &StaticMarkerBatchChunk)>()
            .iter(app.world())
            .map(|(e, _)| e)
            .collect();
        assert_eq!(initial_chunks.len(), 2);

        let state_arc = std::sync::Arc::new(std::sync::Mutex::new(state));
        let state_for_split = state_arc.clone();

        // Step A: Select 1 marker item -> only its chunk is rebuilt; sibling chunk entity survives.
        let split_item_sys = app.world_mut().register_system(
            move |mut commands: Commands,
                  mut meshes: ResMut<Assets<Mesh>>,
                  mut materials: ResMut<Assets<StandardMaterial>>,
                  mut registry: ResMut<NodeVisualRegistry>| {
                let mut st = state_for_split.lock().expect("lock");
                let render_layer = RenderLayers::layer(0);
                let extracted = split_marker_items_out_of_batch(
                    &[("marker-0".to_owned(), "item-0".to_owned())],
                    &mut MarkerBatchSplitParams {
                        slot: 0,
                        render_layer: &render_layer,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        visual_registry: &mut registry,
                        state: &mut st,
                    },
                );
                assert_eq!(extracted, 1);
            },
        );
        app.world_mut()
            .run_system(split_item_sys)
            .expect("split item");
        {
            let st = state_arc.lock().expect("lock");
            assert_eq!(st.chunk_count(), 2);
            assert_eq!(st.batched_item_count(), 199);
            assert!(
                st.dynamic_unbatched_items
                    .contains(&("marker-0".to_owned(), "item-0".to_owned()))
            );
        }
        let after_select_chunks: Vec<Entity> = app
            .world_mut()
            .query::<(Entity, &StaticMarkerBatchChunk)>()
            .iter(app.world())
            .map(|(e, _)| e)
            .collect();
        assert_eq!(after_select_chunks.len(), 2);
        assert!(
            initial_chunks
                .iter()
                .any(|orig| after_select_chunks.contains(orig)),
            "untouched chunk should preserve its exact Entity across single-item split"
        );

        // Step B: Hover another marker item and live-patch a marker node.
        let state_for_hover_patch = state_arc.clone();
        let split_hover_and_node_sys = app.world_mut().register_system(
            move |mut commands: Commands,
                  mut meshes: ResMut<Assets<Mesh>>,
                  mut materials: ResMut<Assets<StandardMaterial>>,
                  mut registry: ResMut<NodeVisualRegistry>| {
                let mut st = state_for_hover_patch.lock().expect("lock");
                let render_layer = RenderLayers::layer(0);
                let hover_extracted = split_marker_items_out_of_batch(
                    &[("marker-1".to_owned(), "item-0".to_owned())],
                    &mut MarkerBatchSplitParams {
                        slot: 0,
                        render_layer: &render_layer,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        visual_registry: &mut registry,
                        state: &mut st,
                    },
                );
                assert_eq!(hover_extracted, 1);

                let node_extracted = split_marker_nodes_out_of_batch(
                    &["marker-2".to_owned()],
                    MarkerNodeSplitOptions {
                        spawn_standalone: true,
                        selected_node_ids: &[],
                        hovered_node_id: None,
                    },
                    &mut MarkerBatchSplitParams {
                        slot: 0,
                        render_layer: &render_layer,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        visual_registry: &mut registry,
                        state: &mut st,
                    },
                );
                assert_eq!(node_extracted, 1);
            },
        );
        app.world_mut()
            .run_system(split_hover_and_node_sys)
            .expect("split hover and node");

        {
            let st = state_arc.lock().expect("lock");
            assert_eq!(st.batched_item_count(), 197);
            assert!(st.dynamic_unbatched_nodes.contains("marker-2"));
        }
        assert_eq!(
            app.world_mut()
                .query::<&MarkerItemVisual>()
                .iter(app.world())
                .count(),
            3
        );
        let root_m2 = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "marker-2")
            .and_then(|r| r.root_entity)
            .expect("marker-2 root");
        let m2_parent = app
            .world_mut()
            .query::<(&MarkerItemVisual, &ChildOf)>()
            .iter(app.world())
            .find(|(v, _)| v.node_id == "marker-2")
            .map(|(_, c)| c.parent());
        assert_eq!(m2_parent, Some(root_m2));
    }
}
