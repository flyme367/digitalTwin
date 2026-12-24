//! Room occlusion culling (`F9.5`): interior/exterior/sky/foliage visibility toggling.

use bevy::{
    camera::visibility::RenderLayers,
    platform::collections::{HashMap, HashSet},
    prelude::*,
};
use digitaltwin_scene::{TwinNodePayload, TwinPropValue, TwinSceneNode};

use crate::{env::ProceduralSkyDome, node_props::prop_bool, scene3d::TwinSceneEntity};

/// Resource exposing active per-slot room culling overrides for `env` and `materials` (`F9.5`).
#[derive(Resource, Default, Debug)]
pub struct RoomCullingState {
    /// Canvas slots where the active camera is inside a `room-sky-culling` volume.
    pub sky_culled_slots: HashSet<usize>,
    /// Canvas slots where the active camera is inside a `room-foliage-culling` volume.
    pub foliage_culled_slots: HashSet<usize>,
    /// Entities hidden by room culling on the previous tick so we never override unrelated `Visibility::Hidden`.
    managed_hidden_entities: HashSet<Entity>,
    /// Slots whose `ProceduralSkyDome` was hidden by `room-sky-culling` on the previous tick.
    managed_hidden_sky_slots: HashSet<usize>,
}

/// Marker attached to room bounding volumes (`is_room` / `extra_props["room"]`).
#[derive(Component, Debug, Clone)]
pub struct RoomVolume {
    /// Canvas slot index.
    pub slot: usize,
    /// Owning scene node ID.
    pub node_id: String,
    /// Local-space OBB center offset (auto-computed from GLTF sub-mesh hierarchy when `auto_sync_bounds` is true).
    pub local_center: Vec3,
    /// Local-space half-extents `[hx, hy, hz]` used for point-in-OBB camera containment checks.
    pub half_extents: Vec3,
    /// When `true`, `sync_gltf_world_bounds` replaces fallback extents with the loaded GLTF hierarchy OBB.
    pub auto_sync_bounds: bool,
    /// Hide room interior when camera is outside the room.
    pub inside_culling: bool,
    /// Hide exterior scene entities when camera is inside the room.
    pub outside_culling: bool,
    /// Hide sky dome / sky pass when camera is inside the room.
    pub sky_culling: bool,
    /// Hide foliage/vegetation brushes when camera is inside the room.
    pub foliage_culling: bool,
}

fn has_prop(node: &TwinSceneNode, keys: &[&str]) -> bool {
    keys.iter().any(|k| node.extra_props.contains_key(*k))
}

/// Extracts a [`RoomVolume`] configuration if `node` represents a room culling volume
/// (`Primitive`, `GltfModel`, `InstancedMesh`, or `TransformGroup` with `room` / `isRoom` /
/// `camera-enter-check`).
#[must_use]
pub fn parse_room_volume(node: &TwinSceneNode, local_scale: Vec3) -> Option<RoomVolume> {
    if !crate::models::role::can_node_host_room_volume(node) {
        return None;
    }
    let payload_is_room = matches!(
        node.payload,
        Some(TwinNodePayload::Primitive { is_room: true, .. })
    );
    let prop_is_room = prop_bool(node, &["room", "isRoom"], false);
    let prop_camera_enter = prop_bool(node, &["camera-enter-check", "cameraEnterCheck"], false);
    if !payload_is_room && !prop_is_room && !prop_camera_enter {
        return None;
    }

    let min_local_x = 0.25 / local_scale.x.abs().max(1e-4);
    let min_local_y = 0.25 / local_scale.y.abs().max(1e-4);
    let min_local_z = 0.25 / local_scale.z.abs().max(1e-4);
    // `is_point_inside_room` transforms world points through `room_gt.affine().inverse()`,
    // which already divides out `local_scale`, so `half_extents` must stay in unscaled local space.
    let (hx, hy, hz, has_custom_bounds) =
        if let Some(TwinPropValue::Vec3(he)) = node.extra_props.get("boundsHalfExtents") {
            (
                he[0].abs().max(min_local_x),
                he[1].abs().max(min_local_y),
                he[2].abs().max(min_local_z),
                true,
            )
        } else if let Some(TwinPropValue::FloatList(he)) = node.extra_props.get("boundsHalfExtents")
            && he.len() >= 3
        {
            (
                (he[0].abs() as f32).max(min_local_x),
                (he[1].abs() as f32).max(min_local_y),
                (he[2].abs() as f32).max(min_local_z),
                true,
            )
        } else {
            let (w, h, d) = match &node.payload {
                Some(TwinNodePayload::Primitive {
                    width,
                    height,
                    depth,
                    ..
                }) => (*width, *height, *depth),
                _ => (10.0, 4.0, 10.0),
            };
            (
                (w.abs() * 0.5).max(min_local_x),
                (h.abs() * 0.5).max(min_local_y),
                (d.abs() * 0.5).max(min_local_z),
                false,
            )
        };
    let is_primitive = matches!(node.payload, Some(TwinNodePayload::Primitive { .. }));

    let default_culling = !prop_camera_enter || payload_is_room;
    let inside_culling = if has_prop(node, &["room-inside-culling", "roomInsideCulling"]) {
        prop_bool(node, &["room-inside-culling", "roomInsideCulling"], true)
    } else if has_prop(node, &["hide-inside-when-outside", "hideInsideWhenOutside"]) {
        prop_bool(
            node,
            &["hide-inside-when-outside", "hideInsideWhenOutside"],
            false,
        )
    } else {
        default_culling
    };
    let outside_culling = if has_prop(node, &["room-outside-culling", "roomOutsideCulling"]) {
        prop_bool(node, &["room-outside-culling", "roomOutsideCulling"], true)
    } else if has_prop(node, &["hide-outside-when-inside", "hideOutsideWhenInside"]) {
        prop_bool(
            node,
            &["hide-outside-when-inside", "hideOutsideWhenInside"],
            false,
        )
    } else {
        default_culling
    };
    let sky_culling = if has_prop(node, &["room-sky-culling", "roomSkyCulling"]) {
        prop_bool(node, &["room-sky-culling", "roomSkyCulling"], true)
    } else {
        default_culling
    };
    let foliage_culling = if has_prop(node, &["room-foliage-culling", "roomFoliageCulling"]) {
        prop_bool(node, &["room-foliage-culling", "roomFoliageCulling"], true)
    } else {
        default_culling
    };

    Some(RoomVolume {
        slot: 0,
        node_id: node.id.clone(),
        local_center: Vec3::ZERO,
        half_extents: Vec3::new(hx, hy, hz),
        auto_sync_bounds: !has_custom_bounds && !is_primitive,
        inside_culling,
        outside_culling,
        sky_culling,
        foliage_culling,
    })
}

fn is_point_inside_room(
    world_pt: Vec3,
    room_gt: &GlobalTransform,
    local_center: Vec3,
    half_extents: Vec3,
) -> bool {
    let local = room_gt.affine().inverse().transform_point3(world_pt) - local_center;
    local.x.abs() <= half_extents.x
        && local.y.abs() <= half_extents.y
        && local.z.abs() <= half_extents.z
}

fn camera_slot_for_layers(
    layers: Option<&RenderLayers>,
    active_slots: &HashSet<usize>,
) -> Option<usize> {
    if let Some(rl) = layers {
        for &slot in active_slots {
            if rl.intersects(&RenderLayers::layer(slot)) {
                return Some(slot);
            }
        }
    }
    if active_slots.len() == 1 {
        active_slots.iter().next().copied()
    } else {
        None
    }
}

/// Evaluates slot `Camera3d` containment against [`RoomVolume`] entities and toggles interior,
/// exterior, sky, and foliage culling visibility.
#[allow(clippy::type_complexity)]
pub fn update_room_culling(
    mut state: ResMut<RoomCullingState>,
    cameras: Query<(&Camera, &GlobalTransform, Option<&RenderLayers>), With<Camera3d>>,
    rooms: Query<
        (Entity, &RoomVolume, &GlobalTransform, Option<&Children>),
        (Without<Camera3d>, Without<ProceduralSkyDome>),
    >,
    mut scene_entities: Query<
        (Entity, &TwinSceneEntity, &GlobalTransform, &mut Visibility),
        (
            Without<RoomVolume>,
            Without<ProceduralSkyDome>,
            Without<Camera3d>,
        ),
    >,
    mut sky_domes: Query<
        (&ProceduralSkyDome, &mut Visibility),
        (
            Without<RoomVolume>,
            Without<TwinSceneEntity>,
            Without<Camera3d>,
        ),
    >,
    children_query: Query<&Children>,
) {
    if rooms.is_empty() {
        if !state.sky_culled_slots.is_empty() {
            state.sky_culled_slots.clear();
        }
        if !state.foliage_culled_slots.is_empty() {
            state.foliage_culled_slots.clear();
        }
        if state.managed_hidden_entities.is_empty() && state.managed_hidden_sky_slots.is_empty() {
            return;
        }
        if !state.managed_hidden_entities.is_empty() {
            for (entity, _, _, mut vis) in &mut scene_entities {
                if state.managed_hidden_entities.remove(&entity) {
                    *vis = Visibility::Inherited;
                }
            }
            state.managed_hidden_entities.clear();
        }
        if !state.managed_hidden_sky_slots.is_empty() {
            for (dome, mut vis) in &mut sky_domes {
                if state.managed_hidden_sky_slots.remove(&dome.slot) {
                    *vis = Visibility::Inherited;
                }
            }
            state.managed_hidden_sky_slots.clear();
        }
        return;
    }

    state.sky_culled_slots.clear();
    state.foliage_culled_slots.clear();

    let mut active_slots = HashSet::new();
    for (_, room, _, _) in &rooms {
        active_slots.insert(room.slot);
    }

    let mut cam_pos_by_slot: HashMap<usize, Vec3> = HashMap::new();
    for (cam, gt, layers) in &cameras {
        if !cam.is_active {
            continue;
        }
        if let Some(slot) = camera_slot_for_layers(layers, &active_slots) {
            cam_pos_by_slot.insert(slot, gt.translation());
        }
    }

    struct RoomEval {
        entity: Entity,
        slot: usize,
        node_id: String,
        gt: GlobalTransform,
        local_center: Vec3,
        half_extents: Vec3,
        inside: bool,
        inside_culling: bool,
        outside_culling: bool,
        descendants: HashSet<Entity>,
    }

    let mut evals: Vec<RoomEval> = Vec::new();
    let mut active_inside_by_slot: HashMap<usize, Vec<usize>> = HashMap::new();

    for (entity, room, gt, _) in &rooms {
        let inside = cam_pos_by_slot.get(&room.slot).is_some_and(|pos| {
            is_point_inside_room(*pos, gt, room.local_center, room.half_extents)
        });
        if inside {
            if room.sky_culling {
                state.sky_culled_slots.insert(room.slot);
            }
            if room.foliage_culling {
                state.foliage_culled_slots.insert(room.slot);
            }
        }
        let descendants: HashSet<Entity> = children_query.iter_descendants(entity).collect();
        let idx = evals.len();
        if inside {
            active_inside_by_slot
                .entry(room.slot)
                .or_default()
                .push(idx);
        }
        evals.push(RoomEval {
            entity,
            slot: room.slot,
            node_id: room.node_id.clone(),
            gt: *gt,
            local_center: room.local_center,
            half_extents: room.half_extents,
            inside,
            inside_culling: room.inside_culling,
            outside_culling: room.outside_culling,
            descendants,
        });
    }

    let mut next_hidden: HashSet<Entity> = HashSet::new();

    for (entity, marker, gt, mut vis) in &mut scene_entities {
        let mut should_hide = false;
        let entity_pos = gt.translation();

        for r in &evals {
            if r.slot != marker.slot
                || entity == r.entity
                || marker.layer_id == r.node_id
                || marker.layer_id == "__grid__"
            {
                continue;
            }
            let is_interior = r.descendants.contains(&entity)
                || is_point_inside_room(entity_pos, &r.gt, r.local_center, r.half_extents);
            if !r.inside && r.inside_culling && is_interior {
                should_hide = true;
                break;
            }
        }

        if !should_hide && let Some(inside_indices) = active_inside_by_slot.get(&marker.slot) {
            for &idx in inside_indices {
                let r = &evals[idx];
                if entity == r.entity
                    || marker.layer_id == r.node_id
                    || marker.layer_id == "__grid__"
                {
                    continue;
                }
                if r.outside_culling {
                    let is_interior = r.descendants.contains(&entity)
                        || is_point_inside_room(entity_pos, &r.gt, r.local_center, r.half_extents);
                    if !is_interior {
                        should_hide = true;
                        break;
                    }
                }
            }
        }

        if should_hide {
            if *vis != Visibility::Hidden {
                *vis = Visibility::Hidden;
                next_hidden.insert(entity);
            } else if state.managed_hidden_entities.contains(&entity) {
                next_hidden.insert(entity);
            }
        } else if state.managed_hidden_entities.contains(&entity) {
            *vis = Visibility::Inherited;
        }
    }
    state.managed_hidden_entities = next_hidden;

    for (dome, mut vis) in &mut sky_domes {
        if state.sky_culled_slots.contains(&dome.slot) {
            *vis = Visibility::Hidden;
            state.managed_hidden_sky_slots.insert(dome.slot);
        } else if state.managed_hidden_sky_slots.remove(&dome.slot) {
            *vis = Visibility::Inherited;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{RoomCullingState, parse_room_volume, update_room_culling};
    use crate::{env::ProceduralSkyDome, scene3d::TwinSceneEntity};
    use bevy::{camera::visibility::RenderLayers, prelude::*};
    use digitaltwin_scene::{
        TwinNodeKind, TwinNodePayload, TwinPrimitiveShape, TwinPropValue, TwinSceneNode,
    };

    #[test]
    fn room_culling_toggles_interior_exterior_and_sky_by_camera_containment() {
        let mut node = TwinSceneNode {
            id: "room-1".to_owned(),
            kind: TwinNodeKind::Primitive,
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Box,
                radius: 1.0,
                hemisphere_ratio: 1.0,
                width: 10.0,
                height: 4.0,
                depth: 10.0,
                subdivisions: 1,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 10.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: true,
                clipping_target_id: None,
            }),
            ..TwinSceneNode::default()
        };
        node.extra_props
            .insert("room-inside-culling".to_owned(), TwinPropValue::Bool(true));
        node.extra_props
            .insert("room-outside-culling".to_owned(), TwinPropValue::Bool(true));
        node.extra_props
            .insert("room-sky-culling".to_owned(), TwinPropValue::Bool(true));
        node.extra_props
            .insert("room-foliage-culling".to_owned(), TwinPropValue::Bool(true));

        let room = parse_room_volume(&node, Vec3::ONE).expect("parsed room volume");

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<RoomCullingState>();
        app.add_systems(Update, update_room_culling);

        let cam_e = app
            .world_mut()
            .spawn((
                Camera3d::default(),
                Camera::default(),
                GlobalTransform::from_translation(Vec3::new(30.0, 2.0, 0.0)),
                RenderLayers::layer(0),
            ))
            .id();
        app.world_mut()
            .spawn((room, GlobalTransform::from_translation(Vec3::ZERO)));
        let interior_e = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "desk".to_owned(),
                    is_root: true,
                },
                GlobalTransform::from_translation(Vec3::new(1.0, 1.0, 1.0)),
                Visibility::Inherited,
            ))
            .id();
        let exterior_e = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "tree".to_owned(),
                    is_root: true,
                },
                GlobalTransform::from_translation(Vec3::new(25.0, 0.0, 0.0)),
                Visibility::Inherited,
            ))
            .id();
        let sky_e = app
            .world_mut()
            .spawn((ProceduralSkyDome { slot: 0 }, Visibility::Inherited))
            .id();

        // Camera outside: interior hidden, exterior & sky visible.
        app.update();
        assert_eq!(
            *app.world()
                .entity(interior_e)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world()
                .entity(exterior_e)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world().entity(sky_e).get::<Visibility>().expect("vis"),
            Visibility::Inherited
        );

        // Move camera inside room: interior visible, exterior & sky hidden.
        *app.world_mut()
            .entity_mut(cam_e)
            .get_mut::<GlobalTransform>()
            .expect("cam gt") = GlobalTransform::from_translation(Vec3::new(0.0, 1.0, 0.0));
        app.update();
        assert_eq!(
            *app.world()
                .entity(interior_e)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world()
                .entity(exterior_e)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world().entity(sky_e).get::<Visibility>().expect("vis"),
            Visibility::Hidden
        );
        let culling = app.world().resource::<RoomCullingState>();
        assert!(culling.sky_culled_slots.contains(&0));
        assert!(culling.foliage_culled_slots.contains(&0));
    }

    #[test]
    fn omitted_room_culling_options_default_to_true_matching_schema() {
        let mut node = TwinSceneNode {
            id: "room-defaults".to_owned(),
            kind: TwinNodeKind::Primitive,
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Box,
                radius: 1.0,
                hemisphere_ratio: 1.0,
                width: 8.0,
                height: 4.0,
                depth: 8.0,
                subdivisions: 1,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 10.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: true,
                clipping_target_id: None,
            }),
            ..TwinSceneNode::default()
        };
        let room = parse_room_volume(&node, Vec3::ONE).expect("parsed room volume");
        assert!(room.inside_culling);
        assert!(room.outside_culling);
        assert!(room.sky_culling);
        assert!(room.foliage_culling);

        node.extra_props.insert(
            "room-outside-culling".to_owned(),
            TwinPropValue::Bool(false),
        );
        node.extra_props
            .insert("room-sky-culling".to_owned(), TwinPropValue::Bool(false));
        let overridden = parse_room_volume(&node, Vec3::ONE).expect("overridden room");
        assert!(overridden.inside_culling);
        assert!(!overridden.outside_culling);
        assert!(!overridden.sky_culling);
        assert!(overridden.foliage_culling);
        assert!(!overridden.auto_sync_bounds);
    }

    #[test]
    fn gltf_room_volume_preserves_own_shell_submeshes_and_respects_local_center_offset() {
        let mut gltf_node = TwinSceneNode {
            id: "hall-building".to_owned(),
            kind: TwinNodeKind::GltfModel,
            ..TwinSceneNode::default()
        };
        gltf_node
            .extra_props
            .insert("room".to_owned(), TwinPropValue::Bool(true));

        let mut room = parse_room_volume(&gltf_node, Vec3::ONE).expect("gltf room");
        assert!(room.auto_sync_bounds);
        // Simulate sync_gltf_world_bounds populating a floor-pivoted building OBB (Y = 0..12m -> center Y=6, hy=6).
        room.local_center = Vec3::new(0.0, 6.0, 0.0);
        room.half_extents = Vec3::new(10.0, 6.0, 8.0);
        room.auto_sync_bounds = false;

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<RoomCullingState>();
        app.add_systems(Update, update_room_culling);

        let cam_e = app
            .world_mut()
            .spawn((
                Camera3d::default(),
                Camera::default(),
                GlobalTransform::from_translation(Vec3::new(40.0, 5.0, 0.0)),
                RenderLayers::layer(0),
            ))
            .id();
        let room_root = app
            .world_mut()
            .spawn((room, GlobalTransform::from_translation(Vec3::ZERO)))
            .id();
        // Own GLTF outer wall sub-mesh (`layer_id == "hall-building"`) must remain visible from outside AND inside!
        let shell_wall = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "hall-building".to_owned(),
                    is_root: false,
                },
                GlobalTransform::from_translation(Vec3::new(0.0, 6.0, 8.0)),
                Visibility::Inherited,
                ChildOf(room_root),
            ))
            .id();
        let interior_chair = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "chair-inside".to_owned(),
                    is_root: true,
                },
                GlobalTransform::from_translation(Vec3::new(0.0, 1.5, 0.0)),
                Visibility::Inherited,
            ))
            .id();

        app.update();
        assert_eq!(
            *app.world()
                .entity(shell_wall)
                .get::<Visibility>()
                .expect("wall vis"),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world()
                .entity(interior_chair)
                .get::<Visibility>()
                .expect("chair vis"),
            Visibility::Hidden
        );

        // Move camera to Y = 10.0m (inside 0..12m floor-pivoted building, though > old 2m fallback!):
        *app.world_mut()
            .entity_mut(cam_e)
            .get_mut::<GlobalTransform>()
            .expect("cam gt") = GlobalTransform::from_translation(Vec3::new(0.0, 10.0, 0.0));
        app.update();
        assert_eq!(
            *app.world()
                .entity(shell_wall)
                .get::<Visibility>()
                .expect("wall vis inside"),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world()
                .entity(interior_chair)
                .get::<Visibility>()
                .expect("chair vis inside"),
            Visibility::Inherited
        );
    }

    #[test]
    fn update_room_culling_short_circuits_when_no_rooms_and_restores_on_despawn() {
        let mut app = App::new();
        app.init_resource::<RoomCullingState>()
            .add_systems(Update, update_room_culling);

        app.world_mut().spawn((
            Camera3d::default(),
            Camera::default(),
            GlobalTransform::from_translation(Vec3::new(0.0, 1.5, 40.0)),
            RenderLayers::layer(0),
        ));
        let user_hidden = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "hidden-by-user".to_owned(),
                    is_root: true,
                },
                GlobalTransform::from_translation(Vec3::ZERO),
                Visibility::Hidden,
            ))
            .id();
        let interior = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "interior-item".to_owned(),
                    is_root: true,
                },
                GlobalTransform::from_translation(Vec3::new(0.0, 1.0, 0.0)),
                Visibility::Inherited,
            ))
            .id();

        // Idle frame with zero rooms must keep unrelated hidden entities untouched.
        app.update();
        assert_eq!(
            *app.world()
                .entity(user_hidden)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world()
                .entity(interior)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Inherited
        );

        // Spawn a room volume -> interior is hidden while camera is outside.
        let room_e = app
            .world_mut()
            .spawn((
                super::RoomVolume {
                    slot: 0,
                    node_id: "room-a".to_owned(),
                    local_center: Vec3::ZERO,
                    half_extents: Vec3::splat(5.0),
                    auto_sync_bounds: false,
                    inside_culling: true,
                    outside_culling: false,
                    sky_culling: true,
                    foliage_culling: false,
                },
                GlobalTransform::IDENTITY,
            ))
            .id();
        app.update();
        assert_eq!(
            *app.world()
                .entity(interior)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Hidden
        );

        // Despawn the room -> managed entity restores to Inherited and managed sets drain cleanly.
        app.world_mut().entity_mut(room_e).despawn();
        app.update();
        assert_eq!(
            *app.world()
                .entity(interior)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world()
                .entity(user_hidden)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Hidden
        );
        let state = app.world().resource::<RoomCullingState>();
        assert!(state.managed_hidden_entities.is_empty());
        assert!(state.managed_hidden_sky_slots.is_empty());
    }

    #[test]
    fn camera_enter_check_respects_hide_inside_only_and_keeps_exterior_and_sky_visible() {
        let mut node = TwinSceneNode {
            id: "enter-box".to_owned(),
            kind: TwinNodeKind::Primitive,
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Box,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: 10.0,
                height: 6.0,
                depth: 10.0,
                subdivisions: 1,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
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
        node.extra_props
            .insert("camera-enter-check".to_owned(), TwinPropValue::Bool(true));
        node.extra_props
            .insert("room".to_owned(), TwinPropValue::Bool(true));
        node.extra_props.insert(
            "hide-inside-when-outside".to_owned(),
            TwinPropValue::Bool(true),
        );
        node.extra_props.insert(
            "hide-outside-when-inside".to_owned(),
            TwinPropValue::Bool(false),
        );

        let room = parse_room_volume(&node, Vec3::ONE).expect("camera-enter volume");
        assert!(room.inside_culling);
        assert!(!room.outside_culling);
        assert!(!room.sky_culling);
        assert!(!room.foliage_culling);

        let mut app = App::new();
        app.init_resource::<RoomCullingState>()
            .add_systems(Update, update_room_culling);

        let cam_ent = app
            .world_mut()
            .spawn((
                Camera3d::default(),
                Camera::default(),
                GlobalTransform::from_translation(Vec3::new(0.0, 2.0, 25.0)),
                RenderLayers::layer(0),
            ))
            .id();
        let interior = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "inside-cube".to_owned(),
                    is_root: true,
                },
                GlobalTransform::from_translation(Vec3::new(0.0, 1.0, 0.0)),
                Visibility::Inherited,
            ))
            .id();
        let exterior = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "outside-cube".to_owned(),
                    is_root: true,
                },
                GlobalTransform::from_translation(Vec3::new(30.0, 1.0, 0.0)),
                Visibility::Inherited,
            ))
            .id();
        let sky = app
            .world_mut()
            .spawn((ProceduralSkyDome { slot: 0 }, Visibility::Inherited))
            .id();
        app.world_mut().spawn((room, GlobalTransform::IDENTITY));

        // Camera outside: interior hidden, exterior + sky remain visible.
        app.update();
        assert_eq!(
            *app.world().entity(interior).get::<Visibility>().unwrap(),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world().entity(exterior).get::<Visibility>().unwrap(),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world().entity(sky).get::<Visibility>().unwrap(),
            Visibility::Inherited
        );

        // Move camera inside: interior becomes visible, exterior + sky remain visible.
        *app.world_mut()
            .entity_mut(cam_ent)
            .get_mut::<GlobalTransform>()
            .unwrap() = GlobalTransform::from_translation(Vec3::new(0.0, 1.0, 0.0));
        app.update();
        assert_eq!(
            *app.world().entity(interior).get::<Visibility>().unwrap(),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world().entity(exterior).get::<Visibility>().unwrap(),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world().entity(sky).get::<Visibility>().unwrap(),
            Visibility::Inherited
        );
    }

    #[test]
    fn scaled_primitive_room_volume_uses_unscaled_local_extents_with_global_scale() {
        let mut node = TwinSceneNode {
            id: "scaled-room".to_owned(),
            kind: TwinNodeKind::Primitive,
            scale: [10.0, 8.0, 10.0],
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Box,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: 1.0,
                height: 1.0,
                depth: 1.0,
                subdivisions: 1,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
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
        node.extra_props
            .insert("camera-enter-check".to_owned(), TwinPropValue::Bool(true));
        node.extra_props.insert(
            "hide-inside-when-outside".to_owned(),
            TwinPropValue::Bool(true),
        );

        let scale = Vec3::new(10.0, 8.0, 10.0);
        let room = parse_room_volume(&node, scale).expect("scaled room volume");
        assert!((room.half_extents.x - 0.5).abs() < 1e-4);
        assert!((room.half_extents.y - 0.5).abs() < 1e-4);
        assert!((room.half_extents.z - 0.5).abs() < 1e-4);

        let gt = GlobalTransform::from(
            Transform::from_translation(Vec3::new(0.0, 2.0, 0.0)).with_scale(scale),
        );
        // 18m on +Z is outside [-5..+5]m even though 18/10 = 1.8 < 5.0 if wrongly double-scaled!
        assert!(!super::is_point_inside_room(
            Vec3::new(-2.0, 2.0, 18.0),
            &gt,
            room.local_center,
            room.half_extents,
        ));
        assert!(super::is_point_inside_room(
            Vec3::new(-3.5, 2.0, 0.5),
            &gt,
            room.local_center,
            room.half_extents,
        ));
    }
}
