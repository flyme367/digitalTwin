//! Target carousel cycling animation (`F14.5`).

use bevy::{platform::collections::HashSet, prelude::*};
use digitaltwin_scene::TwinNodePayload;

use crate::{
    registry::NodeVisualRegistry,
    scene3d::{NodeSpawnContext, NodeSpawnOutcome, TwinSceneEntity},
};

/// Camera focus request queued by [`step_carousel_animations`] when `switch_perspective` is enabled.
#[derive(Debug, Clone, PartialEq)]
pub struct CarouselFocusRequest {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Target node IDs belonging to the newly active carousel group.
    pub target_node_ids: Vec<String>,
    /// Requested fly-to duration in seconds.
    pub duration_sec: f32,
    /// Optional explicit camera ID selected for carousel perspective transitions (`selectCameraId`).
    pub select_camera_id: Option<String>,
    /// Optional perspective preset mode for the active group (`0 = auto/none`, `>0 = preset values`).
    pub perspective_kind: u8,
    /// Optional preset camera values `[pos_x, pos_y, pos_z, target_x, target_y, target_z, fov?]`.
    pub perspective_values: Vec<f32>,
}

/// Per-frame queue of carousel perspective-focus requests drained by the canvas host (`F14.5`).
#[derive(Resource, Default, Debug)]
pub struct CarouselFocusQueue {
    /// Queued focus requests awaiting host camera solver application.
    pub pending: Vec<CarouselFocusRequest>,
}

impl CarouselFocusQueue {
    /// Enqueues a perspective focus request for a carousel group transition.
    pub fn push(&mut self, req: CarouselFocusRequest) {
        if self.pending.len() >= 128 {
            self.pending.remove(0);
        }
        self.pending.push(req);
    }

    /// Drains all pending focus requests belonging to `slot` in FIFO order.
    pub fn drain_for_slot(&mut self, slot: usize) -> Vec<CarouselFocusRequest> {
        let mut drained = Vec::new();
        let mut remaining = Vec::with_capacity(self.pending.len());
        for item in self.pending.drain(..) {
            if item.slot == slot {
                drained.push(item);
            } else {
                remaining.push(item);
            }
        }
        self.pending = remaining;
        drained
    }
}

/// Active carousel animation cycling focus/visibility across `groups` (or singleton `target_node_ids`).
#[derive(Component, Debug, Clone)]
pub struct CarouselAnimationRunner {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Carousel animation node ID.
    pub node_id: String,
    /// Ordered scene node IDs cycled by this carousel (union across groups).
    pub target_node_ids: Vec<String>,
    /// Multi-object carousel groups (`group:{k}:targets`, falling back to singleton `target_node_ids`).
    pub groups: Vec<Vec<String>>,
    /// Seconds to hold each item before advancing.
    pub interval_sec: f32,
    /// Transition pulse duration in seconds.
    pub duration_sec: f32,
    /// Whether cycling wraps around at the end.
    pub loop_anim: bool,
    /// Whether carousel playback is active.
    pub playing: bool,
    /// Currently visible group index.
    pub active_index: usize,
    /// Accumulated time on current slide.
    pub timer_sec: f32,
    /// Initialized flag so initial visibility is applied on first step.
    pub initialized: bool,
    /// Whether cycling should focus the active camera on the highlighted group target.
    pub switch_perspective: bool,
    /// Optional selected camera node ID for carousel transitions (`selectCameraId`).
    pub select_camera_id: Option<String>,
    /// Optional per-group preset perspective metadata `(perspective_kind, perspective_values)`.
    pub group_perspectives: Vec<(u8, Vec<f32>)>,
    /// Active target node ID highlighted for perspective focus when `switch_perspective` is enabled.
    pub focused_target_id: Option<String>,
}

impl Default for CarouselAnimationRunner {
    fn default() -> Self {
        Self {
            slot: 0,
            node_id: String::new(),
            target_node_ids: Vec::new(),
            groups: Vec::new(),
            interval_sec: 3.0,
            duration_sec: 0.5,
            loop_anim: true,
            playing: true,
            active_index: 0,
            timer_sec: 0.0,
            initialized: false,
            switch_perspective: false,
            select_camera_id: None,
            group_perspectives: Vec::new(),
            focused_target_id: None,
        }
    }
}

fn sanitize_interval_sec(interval_sec: f32) -> f32 {
    if interval_sec.is_finite() {
        interval_sec.clamp(0.1, 3_600.0)
    } else {
        3.0
    }
}

fn sanitize_duration_sec(duration_sec: f32) -> f32 {
    if duration_sec.is_finite() {
        duration_sec.clamp(0.0, 10.0)
    } else {
        0.5
    }
}

/// Spawns a [`CarouselAnimationRunner`] entity for a `CarouselAnimation` node (`F14.5`).
pub fn spawn_carousel_animation_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    let Some(TwinNodePayload::CarouselAnimation {
        target_node_ids,
        interval_sec,
        duration_sec,
        loop_anim,
        playing,
        ext,
    }) = &ctx.node.payload
    else {
        return NodeSpawnOutcome::FallbackProxy;
    };

    let mut groups: Vec<Vec<String>> = Vec::new();
    let mut group_perspectives: Vec<(u8, Vec<f32>)> = Vec::new();
    if !ext.groups.is_empty() {
        for grp in &ext.groups {
            let members: Vec<String> = grp
                .target_node_ids
                .iter()
                .map(|id| id.trim().to_owned())
                .filter(|id| !id.is_empty())
                .collect();
            groups.push(members);
            group_perspectives.push((grp.perspective_kind, grp.perspective_values.clone()));
        }
    } else {
        let group_count =
            super::prop_int(ctx.node, &["groupCount", "group-count", "group_count"], 0)
                .clamp(0, 256) as usize;
        if group_count > 0 {
            for k in 1..=group_count {
                let key = format!("group:{k}:targets");
                let members = super::prop_str_list(ctx.node, &[key.as_str()])
                    .unwrap_or_default()
                    .into_iter()
                    .map(|id| id.trim().to_owned())
                    .filter(|id| !id.is_empty())
                    .collect::<Vec<_>>();
                groups.push(members);
                group_perspectives.push((0, Vec::new()));
            }
        }
    }
    if groups.is_empty() || groups.iter().all(Vec::is_empty) {
        groups = target_node_ids
            .iter()
            .map(|id| id.trim().to_owned())
            .filter(|id| !id.is_empty())
            .map(|id| vec![id])
            .collect();
        group_perspectives = vec![(0, Vec::new()); groups.len()];
    }

    let mut all_targets = Vec::new();
    let mut seen_targets = HashSet::new();
    for id in target_node_ids
        .iter()
        .chain(groups.iter().flat_map(|g| g.iter()))
    {
        let trimmed = id.trim();
        if !trimmed.is_empty() && seen_targets.insert(trimmed.to_owned()) {
            all_targets.push(trimmed.to_owned());
        }
    }

    let switch_perspective = ext.switch_perspective
        || super::prop_bool(
            ctx.node,
            &[
                "switchPerspective",
                "switch-perspective",
                "change-perspective",
            ],
            false,
        );
    let select_camera_id = ext
        .select_camera_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            super::prop_str(ctx.node, &["selectCameraId", "select-camera"])
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        });

    let mut ecmd = ctx.commands.spawn((
        Transform::IDENTITY,
        Visibility::Inherited,
        ctx.render_layer.clone(),
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: true,
        },
        CarouselAnimationRunner {
            slot: ctx.slot,
            node_id: ctx.node.id.clone(),
            target_node_ids: all_targets,
            groups,
            interval_sec: sanitize_interval_sec(*interval_sec),
            duration_sec: sanitize_duration_sec(*duration_sec),
            loop_anim: *loop_anim,
            playing: *playing,
            active_index: 0,
            timer_sec: 0.0,
            initialized: false,
            switch_perspective,
            select_camera_id,
            group_perspectives,
            focused_target_id: None,
        },
    ));
    if let Some(parent) = ctx.parent_entity {
        ecmd.insert(ChildOf(parent));
    }
    let entity = ecmd.id();
    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, entity);
    NodeSpawnOutcome::Handled
}

/// Steps all active [`CarouselAnimationRunner`] controllers and updates target visibilities.
pub fn step_carousel_animations(
    time: Res<Time>,
    registry: Res<NodeVisualRegistry>,
    mut focus_queue: Option<ResMut<CarouselFocusQueue>>,
    mut runners_q: Query<&mut CarouselAnimationRunner>,
    mut vis_q: Query<&mut Visibility>,
) {
    let dt = time.delta_secs().min(0.25);
    for mut runner in &mut runners_q {
        let len = if runner.groups.is_empty() {
            runner.target_node_ids.len()
        } else {
            runner.groups.len()
        };
        if len == 0 {
            continue;
        }
        if runner.active_index >= len {
            runner.active_index = 0;
        }

        let safe_interval = sanitize_interval_sec(runner.interval_sec);
        let safe_duration = sanitize_duration_sec(runner.duration_sec);
        runner.interval_sec = safe_interval;
        runner.duration_sec = safe_duration;

        let mut changed = !runner.initialized;
        runner.initialized = true;

        if runner.playing && dt > 0.0 && len > 1 {
            runner.timer_sec += dt;
            let period = (safe_interval + safe_duration * 0.25).max(0.1);
            if runner.timer_sec >= period {
                runner.timer_sec -= period;
                if runner.active_index + 1 < len {
                    runner.active_index += 1;
                    changed = true;
                } else if runner.loop_anim {
                    runner.active_index = 0;
                    changed = true;
                } else {
                    runner.playing = false;
                }
            }
        }

        if changed {
            let active_group: Vec<String> = if runner.groups.is_empty() {
                runner
                    .target_node_ids
                    .get(runner.active_index)
                    .cloned()
                    .into_iter()
                    .collect()
            } else {
                runner
                    .groups
                    .get(runner.active_index)
                    .cloned()
                    .unwrap_or_default()
            };

            runner.focused_target_id = if runner.switch_perspective {
                active_group.first().cloned()
            } else {
                None
            };
            if runner.switch_perspective
                && !active_group.is_empty()
                && let Some(queue) = focus_queue.as_deref_mut()
            {
                let (perspective_kind, perspective_values) = runner
                    .group_perspectives
                    .get(runner.active_index)
                    .cloned()
                    .unwrap_or((0, Vec::new()));
                queue.push(CarouselFocusRequest {
                    slot: runner.slot,
                    target_node_ids: active_group.clone(),
                    duration_sec: safe_duration.clamp(0.15, 2.5),
                    select_camera_id: runner.select_camera_id.clone(),
                    perspective_kind,
                    perspective_values,
                });
            }

            let active_set: HashSet<&str> = active_group.iter().map(String::as_str).collect();
            let mut all_ids = Vec::new();
            let mut seen_ids = HashSet::new();
            for id in runner
                .target_node_ids
                .iter()
                .chain(runner.groups.iter().flat_map(|g| g.iter()))
            {
                if seen_ids.insert(id.as_str()) {
                    all_ids.push(id.clone());
                }
            }

            for target_id in &all_ids {
                let desired = if active_set.contains(target_id.as_str()) {
                    Visibility::Inherited
                } else {
                    Visibility::Hidden
                };
                if let Some(rec) = registry.get(runner.slot, target_id) {
                    if let Some(root_e) = rec.root_entity
                        && let Ok(mut vis) = vis_q.get_mut(root_e)
                        && *vis != desired
                    {
                        *vis = desired;
                    }
                    for &child_e in &rec.child_entities {
                        if let Ok(mut vis) = vis_q.get_mut(child_e)
                            && *vis != desired
                        {
                            *vis = desired;
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        CarouselAnimationRunner, CarouselFocusQueue, spawn_carousel_animation_node,
        step_carousel_animations,
    };
    use crate::env::SlotSurfaceModifiers;
    use crate::fx::prop_bool;
    use crate::registry::NodeVisualRegistry;
    use crate::scene3d::{NodeSpawnContext, NodeSpawnOutcome};
    use bevy::camera::visibility::RenderLayers;
    use bevy::prelude::*;
    use digitaltwin_scene::{
        TwinNodeKind, TwinNodePayload, TwinPropValue, TwinSceneDocument, TwinSceneNode,
    };
    use bevy::platform::collections::HashMap;
    use std::time::Duration;

    #[test]
    fn carousel_cycles_target_visibility_in_order() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.25),
        ));
        app.init_resource::<NodeVisualRegistry>();
        app.add_systems(Update, step_carousel_animations);

        let a = app.world_mut().spawn(Visibility::Inherited).id();
        let b = app.world_mut().spawn(Visibility::Inherited).id();
        {
            let mut reg = app.world_mut().resource_mut::<NodeVisualRegistry>();
            reg.register_root(0, "n1", a);
            reg.register_root(0, "n2", b);
        }

        app.world_mut().spawn(CarouselAnimationRunner {
            slot: 0,
            node_id: "car-1".to_owned(),
            target_node_ids: vec!["n1".to_owned(), "n2".to_owned()],
            groups: Vec::new(),
            interval_sec: 0.2,
            duration_sec: 0.0,
            loop_anim: true,
            playing: true,
            active_index: 0,
            timer_sec: 0.0,
            initialized: false,
            switch_perspective: false,
            focused_target_id: None,
            ..Default::default()
        });

        // First update has dt = 0 in Bevy Time (`first frame`), initializes visibility on n1/n2.
        app.update();
        assert_eq!(
            *app.world().entity(a).get::<Visibility>().expect("va"),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world().entity(b).get::<Visibility>().expect("vb"),
            Visibility::Hidden
        );

        // Second update steps by ManualDuration(0.25s) >= 0.2s interval -> switches to n2.
        app.update();
        assert_eq!(
            *app.world().entity(a).get::<Visibility>().expect("va2"),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world().entity(b).get::<Visibility>().expect("vb2"),
            Visibility::Inherited
        );

        let mut node_persp = TwinSceneNode {
            id: "carousel-persp".to_owned(),
            kind: TwinNodeKind::CarouselAnimation,
            payload: Some(TwinNodePayload::CarouselAnimation {
                target_node_ids: vec!["n1".into(), "n2".into()],
                interval_sec: 0.2,
                duration_sec: 0.0,
                loop_anim: true,
                playing: true,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        };
        node_persp.extra_props.insert(
            "switch-perspective".into(),
            digitaltwin_scene::TwinPropValue::Bool(true),
        );
        let mut runner_persp = CarouselAnimationRunner {
            slot: 0,
            node_id: node_persp.id.clone(),
            target_node_ids: vec!["n1".into(), "n2".into()],
            groups: Vec::new(),
            interval_sec: 0.2,
            duration_sec: 0.0,
            loop_anim: true,
            playing: true,
            active_index: 0,
            timer_sec: 0.0,
            initialized: false,
            switch_perspective: prop_bool(
                &node_persp,
                &["switchPerspective", "switch-perspective"],
                false,
            ),
            focused_target_id: None,
            ..Default::default()
        };
        assert!(runner_persp.switch_perspective);
        let c_ent = app.world_mut().spawn(runner_persp.clone()).id();
        app.update();
        runner_persp = app
            .world()
            .entity(c_ent)
            .get::<CarouselAnimationRunner>()
            .unwrap()
            .clone();
        assert_eq!(runner_persp.focused_target_id.as_deref(), Some("n2"));
        app.update();
        runner_persp = app
            .world()
            .entity(c_ent)
            .get::<CarouselAnimationRunner>()
            .unwrap()
            .clone();
        assert_eq!(runner_persp.focused_target_id.as_deref(), Some("n1"));
    }

    #[test]
    fn carousel_multi_group_preserves_shared_targets_enqueues_focus_and_sanitizes_inf() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(3.5),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<CarouselFocusQueue>();
        app.add_systems(Update, step_carousel_animations);

        let g1_a = app.world_mut().spawn(Visibility::Inherited).id();
        let g1_b = app.world_mut().spawn(Visibility::Inherited).id();
        let shared = app.world_mut().spawn(Visibility::Inherited).id();
        let g2_a = app.world_mut().spawn(Visibility::Inherited).id();

        let mut car_node = TwinSceneNode {
            id: "car-multi".to_owned(),
            kind: TwinNodeKind::CarouselAnimation,
            payload: Some(TwinNodePayload::CarouselAnimation {
                target_node_ids: vec![
                    "g1-a".to_owned(),
                    "g1-b".to_owned(),
                    "shared".to_owned(),
                    "g2-a".to_owned(),
                ],
                interval_sec: f32::INFINITY,
                duration_sec: 0.0,
                loop_anim: true,
                playing: true,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        };
        car_node
            .extra_props
            .insert("groupCount".to_owned(), TwinPropValue::Int(2));
        car_node.extra_props.insert(
            "group:1:targets".to_owned(),
            TwinPropValue::StrList(vec![
                "g1-a".to_owned(),
                "g1-b".to_owned(),
                "shared".to_owned(),
            ]),
        );
        car_node.extra_props.insert(
            "group:2:targets".to_owned(),
            TwinPropValue::StrList(vec!["shared".to_owned(), "g2-a".to_owned()]),
        );
        car_node
            .extra_props
            .insert("switchPerspective".to_owned(), TwinPropValue::Bool(true));

        let doc = TwinSceneDocument {
            nodes: vec![car_node.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "g1-a", g1_a);
                        reg.register_root(0, "g1-b", g1_b);
                        reg.register_root(0, "shared", shared);
                        reg.register_root(0, "g2-a", g2_a);
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &car_node,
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
                            spawn_carousel_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
            app.world_mut().flush();
        }

        let car_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "car-multi")
            .and_then(|r| r.root_entity)
            .expect("carousel entity");
        let spawned_runner = app
            .world()
            .entity(car_e)
            .get::<CarouselAnimationRunner>()
            .expect("runner");
        assert!(spawned_runner.interval_sec.is_finite());
        assert_eq!(spawned_runner.groups.len(), 2);

        // Frame 1 (dt = 0): initializes Group 1 -> g1-a, g1-b, shared visible; g2-a hidden.
        app.update();
        assert_eq!(
            *app.world().entity(g1_a).get::<Visibility>().unwrap(),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world().entity(g1_b).get::<Visibility>().unwrap(),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world().entity(shared).get::<Visibility>().unwrap(),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world().entity(g2_a).get::<Visibility>().unwrap(),
            Visibility::Hidden
        );
        let q1 = app
            .world_mut()
            .resource_mut::<CarouselFocusQueue>()
            .drain_for_slot(0);
        assert_eq!(q1.len(), 1);
        assert_eq!(q1[0].target_node_ids, vec!["g1-a", "g1-b", "shared"]);

        // Frame 2 (ManualDuration = 3.5s >= sanitized 3.0s interval): advances to Group 2.
        // Note `step_carousel_animations` clamps dt to 0.25s per frame, so run 13 frames (13 * 0.25 = 3.25s >= 3.0s).
        for _ in 0..13 {
            app.update();
        }
        assert_eq!(
            *app.world().entity(g1_a).get::<Visibility>().unwrap(),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world().entity(g1_b).get::<Visibility>().unwrap(),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world().entity(shared).get::<Visibility>().unwrap(),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world().entity(g2_a).get::<Visibility>().unwrap(),
            Visibility::Inherited
        );
        let q2 = app
            .world_mut()
            .resource_mut::<CarouselFocusQueue>()
            .drain_for_slot(0);
        assert_eq!(q2.len(), 1);
        assert_eq!(q2[0].target_node_ids, vec!["shared", "g2-a"]);
    }

    #[test]
    fn carousel_ext_populates_groups_select_camera_and_perspective_values() {
        use digitaltwin_scene::{TwinCarouselAnimationExt, TwinCarouselGroup};

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.1),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<CarouselFocusQueue>();
        app.add_systems(Update, step_carousel_animations);

        let a = app.world_mut().spawn(Visibility::Inherited).id();
        let b = app.world_mut().spawn(Visibility::Inherited).id();
        let car_node = TwinSceneNode {
            id: "car-ext".to_owned(),
            kind: TwinNodeKind::CarouselAnimation,
            payload: Some(TwinNodePayload::CarouselAnimation {
                target_node_ids: Vec::new(),
                interval_sec: 1.0,
                duration_sec: 0.5,
                loop_anim: true,
                playing: true,
                ext: Box::new(TwinCarouselAnimationExt {
                    switch_perspective: true,
                    select_camera_id: Some("cam-orbit".into()),
                    groups: vec![
                        TwinCarouselGroup {
                            target_node_ids: vec!["n-a".into()],
                            perspective_kind: 1,
                            perspective_values: vec![10.0, 20.0, 30.0, 0.0, 0.0, 0.0],
                        },
                        TwinCarouselGroup {
                            target_node_ids: vec!["n-b".into()],
                            perspective_kind: 0,
                            perspective_values: Vec::new(),
                        },
                    ],
                }),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![car_node.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "n-a", a);
                        reg.register_root(0, "n-b", b);
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &car_node,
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
                            spawn_carousel_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
        app.world_mut().flush();
        app.update();

        let drained = app
            .world_mut()
            .resource_mut::<CarouselFocusQueue>()
            .drain_for_slot(0);
        assert_eq!(drained.len(), 1);
        assert_eq!(drained[0].select_camera_id.as_deref(), Some("cam-orbit"));
        assert_eq!(drained[0].perspective_kind, 1);
        assert_eq!(
            drained[0].perspective_values,
            vec![10.0, 20.0, 30.0, 0.0, 0.0, 0.0]
        );
    }
}
