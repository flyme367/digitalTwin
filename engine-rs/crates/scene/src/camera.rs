//! Pure-Rust multi-camera physics/kinematics solver, projection resolver, spline patrol, and AABB collision.

use std::{
    collections::{HashMap, HashSet},
    f32::consts::{FRAC_PI_2, PI, TAU},
};

use crate::{
    BoardLayerStack, CameraPose, TwinCameraDef, TwinCameraKind, TwinCameraPresetView,
    TwinFast3dSnapshot, TwinNodeKind, TwinNodePayload, TwinPropValue, TwinSceneDocument,
    TwinSceneNode,
};

const MIN_DISTANCE: f32 = 0.05;
const GRAVITY_MPS2: f32 = 9.81;
const JUMP_IMPULSE_MPS: f32 = 5.2;

/// Resolved GPU-compatible camera projection parameters shared by Bevy sync, raycasting, and gizmos.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CameraProjectionParams {
    /// True for orthographic projection (`ScalingMode::FixedHorizontal`), false for perspective.
    pub is_ortho: bool,
    /// Vertical field of view in degrees (clamped to `[1.0, 179.0]`).
    pub fov_deg: f32,
    /// Orthographic horizontal width in world units (`> 0.01`).
    pub ortho_width: f32,
    /// Near clip plane distance (`>= 0.01`).
    pub near: f32,
    /// Far clip plane distance (`> near + 1.0`).
    pub far: f32,
    /// Normalized screen-space frustum shift (`SubCameraView` offset).
    pub screen_offset: [f32; 2],
    /// Viewport aspect ratio (`width / height`).
    pub aspect: f32,
}

impl Default for CameraProjectionParams {
    fn default() -> Self {
        Self {
            is_ortho: false,
            fov_deg: 45.0,
            ortho_width: 40.0,
            near: 0.1,
            far: 10_000.0,
            screen_offset: [0.0, 0.0],
            aspect: 16.0 / 9.0,
        }
    }
}

/// Official 5 third-person avatar presets (`F8.4`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ThirdPersonAvatarKind {
    /// `机器人(第3人称)`
    #[default]
    Robot,
    /// `救护车(第3人称)`
    Ambulance,
    /// `黑色轿车(第3人称)`
    BlackCar,
    /// `热气球(第3人称)`
    HotAirBalloon,
    /// `工作人员(第3人称)`
    Worker,
}

/// Parses either official Chinese avatar preset names or ASCII aliases into [`ThirdPersonAvatarKind`].
#[must_use]
pub fn parse_third_person_avatar(raw: Option<&str>) -> ThirdPersonAvatarKind {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return ThirdPersonAvatarKind::Robot;
    };
    let lower = trimmed.to_ascii_lowercase();
    if trimmed.contains("救护车") || lower.contains("ambulance") {
        ThirdPersonAvatarKind::Ambulance
    } else if trimmed.contains("黑色轿车")
        || trimmed.contains("轿车")
        || lower.contains("car")
        || lower.contains("sedan")
    {
        ThirdPersonAvatarKind::BlackCar
    } else if trimmed.contains("热气球") || lower.contains("balloon") {
        ThirdPersonAvatarKind::HotAirBalloon
    } else if trimmed.contains("工作人员") || lower.contains("worker") || lower.contains("staff")
    {
        ThirdPersonAvatarKind::Worker
    } else {
        ThirdPersonAvatarKind::Robot
    }
}

/// Default initial altitude above ground (meters) for a newly placed hot-air balloon preset.
pub const DEFAULT_BALLOON_INITIAL_ALTITUDE_M: f32 = 15.0;

/// Returns the default spawn elevation (Y in meters) for a third-person avatar preset
/// when no explicit `modelPosition` has been recorded yet.
#[must_use]
pub const fn default_third_person_initial_y(kind: ThirdPersonAvatarKind) -> f32 {
    match kind {
        ThirdPersonAvatarKind::HotAirBalloon => DEFAULT_BALLOON_INITIAL_ALTITUDE_M,
        ThirdPersonAvatarKind::Robot
        | ThirdPersonAvatarKind::Ambulance
        | ThirdPersonAvatarKind::BlackCar
        | ThirdPersonAvatarKind::Worker => 0.0,
    }
}

/// Axis-aligned world-space collider box extracted from visible scene geometry.
#[derive(Debug, Clone, PartialEq)]
pub struct CameraColliderAabb {
    /// Source node or layer identifier.
    pub id: String,
    /// Minimum corner `[x, y, z]`.
    pub min: [f32; 3],
    /// Maximum corner `[x, y, z]`.
    pub max: [f32; 3],
}

/// Per-frame keyboard, pointer, and wheel snapshot consumed by [`CameraSolverState`].
#[derive(Debug, Clone, Default)]
pub struct CameraInputSnapshot {
    /// Frame delta time in seconds.
    pub dt_sec: f32,
    /// Move forward (`W` or `ArrowUp`).
    pub forward: bool,
    /// Move backward (`S` or `ArrowDown`).
    pub backward: bool,
    /// Strafe/turn left (`A` or `ArrowLeft`).
    pub left: bool,
    /// Strafe/turn right (`D` or `ArrowRight`).
    pub right: bool,
    /// Ascend / hover up (`E` or `PageUp`).
    pub up: bool,
    /// Descend / crouch (`Q` or `PageDown`).
    pub down: bool,
    /// Jump trigger (`Space`).
    pub jump_pressed: bool,
    /// Sprint modifier (`Shift`).
    pub sprint: bool,
    /// Orbit / look delta in logical pixels `[dx, dy]`.
    pub orbit_delta: [f32; 2],
    /// Pan delta in logical pixels `[dx, dy]`.
    pub pan_delta: [f32; 2],
    /// Wheel scroll delta.
    pub wheel_delta: f32,
    /// True when browser pointer lock is active.
    pub pointer_locked: bool,
    /// True when the user is actively dragging/interacting with the camera.
    pub user_interacting: bool,
}

impl CameraInputSnapshot {
    /// Builds a movement snapshot from pressed DOM `KeyboardEvent.code` sets.
    #[must_use]
    pub fn from_key_sets<'a, I, J>(
        pressed: I,
        just_pressed: J,
        dt_sec: f32,
        arrow_key_control: bool,
        pointer_locked: bool,
    ) -> Self
    where
        I: IntoIterator<Item = &'a str>,
        J: IntoIterator<Item = &'a str>,
    {
        let mut snap = Self {
            dt_sec,
            pointer_locked,
            ..Self::default()
        };
        for code in pressed {
            match code {
                "KeyW" => snap.forward = true,
                "KeyS" => snap.backward = true,
                "KeyA" => snap.left = true,
                "KeyD" => snap.right = true,
                "KeyE" | "PageUp" => snap.up = true,
                "KeyQ" | "PageDown" => snap.down = true,
                "ShiftLeft" | "ShiftRight" => snap.sprint = true,
                "ArrowUp" if arrow_key_control => snap.forward = true,
                "ArrowDown" if arrow_key_control => snap.backward = true,
                "ArrowLeft" if arrow_key_control => snap.left = true,
                "ArrowRight" if arrow_key_control => snap.right = true,
                _ => {}
            }
        }
        for code in just_pressed {
            if code == "Space" {
                snap.jump_pressed = true;
            }
        }
        snap
    }

    fn has_locomotion_input(&self) -> bool {
        self.forward
            || self.backward
            || self.left
            || self.right
            || self.up
            || self.down
            || self.jump_pressed
    }
}

/// Articulated third-person avatar kinematic state driven by [`CameraSolverState`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AvatarRigState {
    /// Selected avatar preset kind.
    pub kind: ThirdPersonAvatarKind,
    /// World-space avatar base (feet/wheels) position.
    pub position: [f32; 3],
    /// Avatar heading yaw in radians (`0.0` = `+Z`).
    pub yaw_rad: f32,
    /// Instantaneous horizontal speed in meters per second.
    pub speed_mps: f32,
    /// Accumulated locomotion animation phase in radians.
    pub phase_rad: f32,
    /// Vertical hover/bob offset in meters (used notably by `HotAirBalloon` and gait bob).
    pub bob_y: f32,
    /// True when standing on ground/collider surface.
    pub grounded: bool,
    /// Front-wheel steering angle (radians) for vehicles, or burner boost `[0..1]` for balloon.
    pub steer_rad: f32,
    /// Longitudinal chassis/torso pitch lean angle in radians.
    pub pitch_rad: f32,
    /// Lateral cornering/pendulum roll angle in radians.
    pub roll_rad: f32,
}

impl Default for AvatarRigState {
    fn default() -> Self {
        Self {
            kind: ThirdPersonAvatarKind::Robot,
            position: [0.0, 0.0, 0.0],
            yaw_rad: 0.0,
            speed_mps: 0.0,
            phase_rad: 0.0,
            bob_y: 0.0,
            grounded: true,
            steer_rad: 0.0,
            pitch_rad: 0.0,
            roll_rad: 0.0,
        }
    }
}

/// Camera solver output events mapped 1:1 to `DTEV` `CanvasEvent`.
#[derive(Debug, Clone, PartialEq)]
pub enum CameraSolverEvent {
    /// Emitted when camera pose changes (`commit = false` during flight/drag, `true` on settle).
    CameraChanged {
        position: [f32; 3],
        target: [f32; 3],
        commit: bool,
    },
    /// Emitted once when a `fly_to_camera_preset` transition reaches its target preset.
    PresetViewReached {
        camera_id: String,
        preset_id: String,
    },
    /// Emitted once when a `Walk` / `ThirdPerson` `walk_path` patrol finishes.
    WalkPatrolFinished { camera_id: String },
    /// Emitted when pointer-lock state toggles.
    PointerLockChanged { camera_id: String, locked: bool },
}

/// Output produced by [`CameraSolverState::step`].
#[derive(Debug, Clone, PartialEq)]
pub struct CameraRuntimeOutput {
    /// Active camera pose after stepping.
    pub pose: CameraPose,
    /// Active camera projection parameters.
    pub projection: CameraProjectionParams,
    /// Third-person avatar rig state when active camera is `ThirdPerson`.
    pub avatar: Option<AvatarRigState>,
    /// Solver events generated during this step.
    pub events: Vec<CameraSolverEvent>,
}

/// Easing curve applied to `camera-preset-flyto` transitions (`F8`, ShanHaiBi v4.7.14).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum FlyToEasing {
    /// Linear (`无`).
    None,
    /// Exponential / cubic ease-in (`指数进入`).
    EaseIn,
    /// Exponential / cubic ease-out (`指数离开` — ShanHaiBi default).
    #[default]
    EaseOut,
    /// Smooth ease-in-out (`指数进入并离开`).
    EaseInOut,
}

impl FlyToEasing {
    /// Parses ShanHaiBi Chinese or ASCII easing names into [`FlyToEasing`].
    #[must_use]
    pub fn from_str_opt(raw: Option<&str>) -> Self {
        let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
            return Self::EaseOut;
        };
        let lower = trimmed.to_ascii_lowercase();
        if trimmed == "无" || lower == "none" || lower == "linear" {
            Self::None
        } else if trimmed == "指数进入" || lower == "easein" || lower == "ease-in" {
            Self::EaseIn
        } else if trimmed == "指数进入并离开" || lower == "easeinout" || lower == "ease-in-out"
        {
            Self::EaseInOut
        } else {
            Self::EaseOut
        }
    }

    /// Evaluates the easing factor for normalized `t` in `[0.0, 1.0]`.
    #[must_use]
    pub fn eval(self, t: f32) -> f32 {
        let x = t.clamp(0.0, 1.0);
        match self {
            Self::None => x,
            Self::EaseIn => {
                if x <= 0.0 {
                    0.0
                } else {
                    2.0_f32.powf(10.0 * (x - 1.0)).clamp(0.0, 1.0)
                }
            }
            Self::EaseOut => {
                if x >= 1.0 {
                    1.0
                } else {
                    (1.0 - 2.0_f32.powf(-10.0 * x)).clamp(0.0, 1.0)
                }
            }
            Self::EaseInOut => x * x * (3.0 - 2.0 * x),
        }
    }
}

/// Active fly-to preset transition state.
#[derive(Debug, Clone, PartialEq)]
pub struct CameraTransitionState {
    /// Target camera ID.
    pub camera_id: String,
    /// Target preset ID.
    pub preset_id: String,
    /// Optional embedded `3d-whaletwin*` layer ID.
    pub embedded_layer_id: Option<String>,
    /// Starting camera pose.
    pub start_pose: CameraPose,
    /// Destination camera pose.
    pub target_pose: CameraPose,
    /// Starting vertical FOV in degrees.
    pub start_fov_deg: f32,
    /// Target vertical FOV in degrees, if overridden by preset.
    pub target_fov_deg: Option<f32>,
    /// Interpolated FOV during active flight.
    pub current_fov_deg: Option<f32>,
    /// Starting Euler rotation in degrees.
    pub start_rotation_deg: [f32; 3],
    /// Target Euler rotation in degrees, if overridden by preset.
    pub target_rotation_deg: Option<[f32; 3]>,
    /// Interpolated Euler rotation during active flight.
    pub current_rotation_deg: Option<[f32; 3]>,
    /// Total duration in seconds.
    pub duration_sec: f32,
    /// Elapsed time in seconds.
    pub elapsed_sec: f32,
    /// Interpolation easing mode.
    pub easing: FlyToEasing,
}

#[derive(Debug, Clone, Default)]
struct WalkPatrolState {
    active: bool,
    loop_patrol: bool,
    finished_emitted: bool,
    distance_m: f32,
    path_signature: u64,
}

/// Persistent per-viewport camera physics & transition state.
#[derive(Debug, Clone)]
pub struct CameraSolverState {
    /// Active camera pose.
    pub pose: CameraPose,
    /// Active camera ID.
    pub active_camera_id: Option<String>,
    /// Active fly-to preset transition, if any.
    pub transition: Option<CameraTransitionState>,
    /// External Cesium camera pose override (`E4`).
    pub cesium_override_pose: Option<CameraPose>,
    /// Last resolved projection parameters.
    pub projection: CameraProjectionParams,
    /// Current third-person avatar rig state when active camera is `ThirdPerson`.
    pub avatar: Option<AvatarRigState>,
    alpha_rad: f32,
    beta_rad: f32,
    radius: f32,
    vel_alpha: f32,
    vel_beta: f32,
    vel_radius: f32,
    vel_pan: [f32; 3],
    vel_y: f32,
    grounded: bool,
    fov_override_deg: Option<f32>,
    ortho_width_override: Option<f32>,
    follow_distance_override: Option<f32>,
    follow_height_override: Option<f32>,
    follow_rotation_override_deg: Option<f32>,
    last_follow_target: Option<[f32; 3]>,
    last_follow_yaw_rad: f32,
    walk_patrol: WalkPatrolState,
    applied_initial_preset: Option<(String, String)>,
    last_synced_doc_pose: Option<CameraPose>,
    recent_engine_poses: Vec<(CameraPose, f32)>,
    last_doc_main_camera_id: Option<String>,
    last_doc_fov: Option<f32>,
    last_doc_ortho_width: Option<f32>,
    last_kind: Option<TwinCameraKind>,
    elapsed_clock_sec: f32,
    live_target_poses: HashMap<String, ([f32; 3], f32)>,
    live_camera_poses: HashMap<String, CameraPose>,
    last_doc_model_pos: Option<[f32; 3]>,
    third_person_camera_yaw_rad: Option<f32>,
    third_person_radial_lock: bool,
    third_person_vertical_speed: f32,
    last_patrol_play_prop: Option<bool>,
    locomotion_dirty: bool,
    /// Camera IDs that have already completed `preheat_on_init` warmup (`DEF-TWIN-16`).
    pub preheated_cameras: HashSet<String>,
}

impl Default for CameraSolverState {
    fn default() -> Self {
        Self::new(CameraPose::default())
    }
}

impl CameraSolverState {
    /// Creates a new solver initialized from `initial_pose`.
    #[must_use]
    pub fn new(initial_pose: CameraPose) -> Self {
        let mut solver = Self {
            pose: initial_pose,
            active_camera_id: None,
            transition: None,
            cesium_override_pose: None,
            projection: CameraProjectionParams::default(),
            avatar: None,
            alpha_rad: 0.78,
            beta_rad: 1.0,
            radius: 18.0,
            vel_alpha: 0.0,
            vel_beta: 0.0,
            vel_radius: 0.0,
            vel_pan: [0.0; 3],
            vel_y: 0.0,
            grounded: true,
            fov_override_deg: None,
            ortho_width_override: None,
            follow_distance_override: None,
            follow_height_override: None,
            follow_rotation_override_deg: None,
            last_follow_target: None,
            last_follow_yaw_rad: 0.0,
            walk_patrol: WalkPatrolState::default(),
            applied_initial_preset: None,
            last_synced_doc_pose: Some(initial_pose),
            recent_engine_poses: Vec::new(),
            last_doc_main_camera_id: None,
            last_doc_fov: None,
            last_doc_ortho_width: None,
            last_kind: None,
            elapsed_clock_sec: 0.0,
            live_target_poses: HashMap::new(),
            live_camera_poses: HashMap::new(),
            last_doc_model_pos: None,
            third_person_camera_yaw_rad: None,
            third_person_radial_lock: false,
            third_person_vertical_speed: 1.0,
            last_patrol_play_prop: None,
            locomotion_dirty: false,
            preheated_cameras: HashSet::new(),
        };
        solver.sync_spherical_from_pose(initial_pose);
        solver
    }

    /// Synchronizes live per-frame animated node `(world_position, yaw_rad)` and `camera-path` poses
    /// from the 3D FX runtime without mutating or rebuilding the document.
    pub fn set_live_animation_poses(
        &mut self,
        target_poses: HashMap<String, ([f32; 3], f32)>,
        camera_poses: HashMap<String, CameraPose>,
    ) {
        self.live_target_poses = target_poses;
        self.live_camera_poses = camera_poses;
    }

    /// Returns live per-frame animated target `(world_position, yaw_rad)` poses.
    #[must_use]
    pub fn live_target_poses(&self) -> &HashMap<String, ([f32; 3], f32)> {
        &self.live_target_poses
    }

    /// Returns `true` when an explicit FOV override (wheel FOV or fly-to/initial preset) is active.
    #[must_use]
    pub fn has_fov_override(&self) -> bool {
        self.fov_override_deg.is_some()
    }

    /// Returns the active transient FOV override in degrees, if set.
    #[must_use]
    pub fn fov_override_deg(&self) -> Option<f32> {
        self.fov_override_deg
    }

    /// Returns the active interactive orthographic width override, if set.
    #[must_use]
    pub fn ortho_width_override(&self) -> Option<f32> {
        self.ortho_width_override
    }

    /// Returns `true` when rotational, zoom, or pan inertia is currently coasting.
    #[must_use]
    pub fn has_active_inertia(&self) -> bool {
        self.vel_alpha.abs() > 1e-4
            || self.vel_beta.abs() > 1e-4
            || self.vel_radius.abs() > 1e-4
            || dot3(self.vel_pan, self.vel_pan) > 1e-6
    }

    fn record_engine_pose(&mut self, pose: CameraPose) {
        let now = self.elapsed_clock_sec;
        if let Some((last, ts)) = self.recent_engine_poses.last_mut()
            && poses_approx_equal(*last, pose)
        {
            *ts = now;
            return;
        }
        if self.recent_engine_poses.len() >= 64 {
            self.recent_engine_poses.remove(0);
        }
        self.recent_engine_poses.push((pose, now));
    }

    fn is_recent_engine_pose(&self, pose: CameraPose) -> bool {
        self.recent_engine_poses
            .iter()
            .any(|&(p, _)| poses_approx_equal(p, pose))
    }

    /// Resets spherical/kinematic state to match an externally supplied `pose`.
    pub fn reset_to_pose(&mut self, pose: CameraPose) {
        self.pose = pose;
        self.vel_alpha = 0.0;
        self.vel_beta = 0.0;
        self.vel_radius = 0.0;
        self.vel_pan = [0.0; 3];
        self.vel_y = 0.0;
        self.third_person_camera_yaw_rad = Some(initial_third_person_yaw(pose));
        self.recent_engine_poses.clear();
        self.record_engine_pose(pose);
        self.sync_spherical_from_pose(pose);
    }

    /// Switches active camera to `camera_id`, clearing transient FOV/transition overrides while
    /// preserving the last document `board_pose` tracker so subsequent `update_document` calls do
    /// not revert the newly selected camera back to the default board camera.
    pub fn switch_camera(
        &mut self,
        twin_doc: Option<&TwinSceneDocument>,
        camera_id: &str,
        camera_pose: CameraPose,
    ) {
        let prev_doc_pose = self.last_synced_doc_pose;
        self.transition = None;
        self.fov_override_deg = None;
        self.ortho_width_override = None;
        self.last_doc_main_camera_id =
            twin_doc.and_then(|d| d.scene_settings.main_camera_id.clone());
        self.sync_with_document_inner(twin_doc, Some(camera_id), camera_pose, true, false);
        if prev_doc_pose.is_some() {
            self.last_synced_doc_pose = prev_doc_pose;
        }
    }

    /// Synchronizes solver metadata with a `TwinSceneDocument` update without clobbering active gestures.
    pub fn sync_with_document(
        &mut self,
        twin_doc: Option<&TwinSceneDocument>,
        board_pose: CameraPose,
        force_pose_sync: bool,
    ) {
        self.sync_with_document_preserving_gesture(twin_doc, board_pose, force_pose_sync, false);
    }

    /// Synchronizes solver metadata with a `TwinSceneDocument` update while preserving an in-flight
    /// user orbit/pan gesture (`user_interacting`) and ignoring stale echoes of engine-emitted poses
    /// while rotational/pan/zoom inertia is coasting.
    pub fn sync_with_document_preserving_gesture(
        &mut self,
        twin_doc: Option<&TwinSceneDocument>,
        board_pose: CameraPose,
        force_pose_sync: bool,
        user_interacting: bool,
    ) {
        let doc_main = twin_doc.and_then(|d| d.scene_settings.main_camera_id.clone());
        let override_id = if doc_main != self.last_doc_main_camera_id {
            self.last_doc_main_camera_id = doc_main.clone();
            doc_main
        } else {
            self.active_camera_id.clone()
        };
        self.sync_with_document_inner(
            twin_doc,
            override_id.as_deref(),
            board_pose,
            force_pose_sync,
            user_interacting,
        );
    }

    /// Starts or restarts spline walk patrol from distance `0.0`, optionally activating `camera_id`.
    pub fn start_walk_patrol(&mut self, camera_id: Option<&str>, loop_patrol: bool) {
        if let Some(id) = camera_id.map(str::trim).filter(|s| !s.is_empty()) {
            self.active_camera_id = Some(id.to_owned());
            self.transition = None;
        }
        self.walk_patrol.active = true;
        self.walk_patrol.loop_patrol = loop_patrol;
        self.walk_patrol.finished_emitted = false;
        self.walk_patrol.distance_m = 0.0;
    }

    fn sync_with_document_inner(
        &mut self,
        twin_doc: Option<&TwinSceneDocument>,
        override_id: Option<&str>,
        board_pose: CameraPose,
        force_pose_sync: bool,
        user_interacting: bool,
    ) {
        let active_cam = resolve_active_camera(twin_doc, override_id);
        let next_cam_id = active_cam.map(|c| c.id.clone());
        let next_kind = active_cam.map(|c| c.kind);
        let next_cam_fov = active_cam.map(|c| c.fov);
        let next_cam_ortho_width =
            active_cam.and_then(|c| c.ortho_width.filter(|w| w.is_finite() && *w > 0.01));
        let cam_changed = next_cam_id != self.active_camera_id || next_kind != self.last_kind;
        let doc_fov_changed = match (self.last_doc_fov, next_cam_fov) {
            (Some(prev), Some(next)) => (prev - next).abs() > 1e-4,
            _ => false,
        };
        let doc_ortho_width_changed = self.last_doc_ortho_width != next_cam_ortho_width
            && match (self.last_doc_ortho_width, next_cam_ortho_width) {
                (Some(prev), Some(next)) => (prev - next).abs() > 1e-4,
                _ => true,
            };

        if cam_changed {
            self.active_camera_id = next_cam_id.clone();
            self.last_kind = next_kind;
            self.fov_override_deg = None;
            self.ortho_width_override = None;
            self.follow_distance_override = None;
            self.follow_height_override = None;
            self.follow_rotation_override_deg = None;
            self.vel_alpha = 0.0;
            self.vel_beta = 0.0;
            self.vel_radius = 0.0;
            self.vel_pan = [0.0; 3];
            self.vel_y = 0.0;
            self.last_doc_model_pos = None;
            self.third_person_camera_yaw_rad = None;
            self.last_patrol_play_prop = None;
            self.locomotion_dirty = false;
            if let Some(cam) = active_cam {
                self.init_walk_patrol_with_doc(cam, twin_doc);
                if cam.kind == TwinCameraKind::ThirdPerson {
                    let model_pos = find_camera_meta_in_doc(twin_doc, &cam.id)
                        .and_then(|n| read_prop_vec3(n, &["modelPosition", "model-position"]));
                    self.last_doc_model_pos = model_pos;
                    self.init_avatar_for_camera_at(cam, model_pos);
                } else {
                    self.avatar = None;
                }
            } else {
                self.avatar = None;
            }
        } else {
            if doc_fov_changed {
                self.fov_override_deg = None;
            }
            if doc_ortho_width_changed {
                self.ortho_width_override = None;
            }
        }

        if let Some(cam) = active_cam {
            if let Some(meta_node) = find_camera_meta_in_doc(twin_doc, &cam.id) {
                self.third_person_radial_lock =
                    read_prop_bool(meta_node, &["radialLock", "radial-lock"], false);
                self.third_person_vertical_speed = read_prop_f32(
                    meta_node,
                    &["verticalAngularSpeed", "vertical-angular-speed"],
                    cam.angular_speed,
                )
                .max(0.05);
            } else {
                self.third_person_radial_lock = false;
                self.third_person_vertical_speed = cam.angular_speed.max(0.05);
            }
            let sig = hash_walk_path(&cam.walk_path);
            if sig != self.walk_patrol.path_signature {
                self.init_walk_patrol_with_doc(cam, twin_doc);
            }
            if let Some(pn) = find_walk_patrol_in_doc(twin_doc, &cam.id)
                && (pn.extra_props.contains_key("playAnimation")
                    || pn.extra_props.contains_key("play-animation"))
            {
                let play_prop = read_prop_bool(pn, &["playAnimation", "play-animation"], false);
                let loop_prop = read_prop_bool(pn, &["animationLoop", "animation-loop"], false);
                self.walk_patrol.loop_patrol = loop_prop;
                if self.last_patrol_play_prop != Some(play_prop) {
                    self.last_patrol_play_prop = Some(play_prop);
                    if play_prop && cam.walk_path.len() >= 2 {
                        self.walk_patrol.active = true;
                        self.walk_patrol.finished_emitted = false;
                        self.walk_patrol.distance_m = 0.0;
                    } else if !play_prop {
                        self.walk_patrol.active = false;
                    }
                }
            }

            if cam.preheat_on_init && !cam.id.is_empty() && !self.preheated_cameras.contains(&cam.id)
            {
                self.preheated_cameras.insert(cam.id.clone());
                // Pre-resolve projection & initial pose immediately so the first rendered frame
                // avoids lazy transition jumps (`DEF-TWIN-16`).
                if let Some(pv_pose) = resolve_earth_or_vector_pose(cam, twin_doc) {
                    self.reset_to_pose(pv_pose);
                } else {
                    self.reset_to_pose(cam.pose);
                }
                let dx = self.pose.position[0] - self.pose.target[0];
                let dy = self.pose.position[1] - self.pose.target[1];
                let dz = self.pose.position[2] - self.pose.target[2];
                let preheat_dist = (dx * dx + dy * dy + dz * dz).sqrt().max(1.0);
                self.projection =
                    resolve_projection_params(Some(cam), None, preheat_dist, [1280.0, 720.0]);
            } else if cam_changed
                && cam.earth_perspective
                && let Some(pv_pose) = resolve_earth_or_vector_pose(cam, twin_doc)
            {
                self.reset_to_pose(pv_pose);
            }

            if let Some(preset_id) = cam.initial_preset_id.as_deref()
                && !preset_id.is_empty()
                && self.applied_initial_preset.as_ref()
                    != Some(&(cam.id.clone(), preset_id.to_owned()))
                && let Some(preset) = cam.presets.iter().find(|p| p.id == preset_id)
            {
                let preset_pose = CameraPose {
                    position: preset.position,
                    target: preset.target,
                };
                self.applied_initial_preset = Some((cam.id.clone(), preset_id.to_owned()));
                self.fov_override_deg = preset.fov.map(|f| f.clamp(1.0, 179.0));
                self.reset_to_pose(preset_pose);
                self.last_doc_fov = next_cam_fov;
                self.last_doc_ortho_width = next_cam_ortho_width;
                self.last_synced_doc_pose = Some(board_pose);
                return;
            }
            if cam.kind == TwinCameraKind::ThirdPerson {
                let kind = parse_third_person_avatar(cam.preset_avatar.as_deref());
                let doc_model_pos = find_camera_meta_in_doc(twin_doc, &cam.id)
                    .and_then(|n| read_prop_vec3(n, &["modelPosition", "model-position"]));
                let model_pos_changed =
                    doc_model_pos.is_some() && doc_model_pos != self.last_doc_model_pos;
                if let Some(av) = &mut self.avatar {
                    av.kind = kind;
                    if model_pos_changed && let Some(mp) = doc_model_pos {
                        av.position = [mp[0], mp[1].max(0.0), mp[2]];
                        self.last_doc_model_pos = Some(mp);
                    }
                } else {
                    self.last_doc_model_pos = doc_model_pos;
                    self.init_avatar_for_camera_at(cam, doc_model_pos);
                }
            }
        }

        let external_pose_changed = force_pose_sync
            || (self.transition.is_none()
                && self
                    .last_synced_doc_pose
                    .is_none_or(|prev| !poses_approx_equal(prev, board_pose)));
        let dynamic_chase_camera = !cam_changed
            && matches!(
                next_kind,
                Some(TwinCameraKind::ThirdPerson | TwinCameraKind::Follow)
            );
        let preserve_live_camera = !force_pose_sync
            && (user_interacting
                || self.locomotion_dirty
                || dynamic_chase_camera
                || poses_approx_equal(self.pose, board_pose)
                || self.is_recent_engine_pose(board_pose));
        if external_pose_changed && !preserve_live_camera {
            self.reset_to_pose(board_pose);
        }
        self.last_doc_fov = next_cam_fov;
        self.last_doc_ortho_width = next_cam_ortho_width;
        self.last_synced_doc_pose = Some(board_pose);
    }

    /// Starts or snaps a fly-to transition toward `preset`.
    pub fn start_fly_to(
        &mut self,
        camera_id: String,
        preset: &TwinCameraPresetView,
        embedded_layer_id: Option<String>,
        duration_override_sec: Option<f32>,
        cam: Option<&TwinCameraDef>,
    ) -> Vec<CameraSolverEvent> {
        self.start_fly_to_eased(
            camera_id,
            preset,
            embedded_layer_id,
            duration_override_sec,
            cam,
            FlyToEasing::EaseInOut,
        )
    }

    /// Starts or snaps a fly-to transition toward `preset` with an explicit [`FlyToEasing`] mode.
    pub fn start_fly_to_eased(
        &mut self,
        camera_id: String,
        preset: &TwinCameraPresetView,
        embedded_layer_id: Option<String>,
        duration_override_sec: Option<f32>,
        cam: Option<&TwinCameraDef>,
        easing: FlyToEasing,
    ) -> Vec<CameraSolverEvent> {
        let mut events = Vec::new();
        let target_pose = CameraPose {
            position: preset.position,
            target: preset.target,
        };
        let duration_sec = duration_override_sec
            .filter(|d| d.is_finite() && *d >= 0.0)
            .unwrap_or(preset.duration_sec.max(0.0));
        let start_fov = self
            .fov_override_deg
            .or_else(|| cam.map(|c| c.fov))
            .unwrap_or(45.0)
            .clamp(1.0, 179.0);
        let target_fov = preset.fov.map(|f| f.clamp(1.0, 179.0));
        let start_rot = cam.map_or([0.0, 0.0, 0.0], |c| c.rotation_deg);

        if duration_sec <= 1e-4 {
            self.transition = None;
            if let Some(f) = target_fov {
                self.fov_override_deg = Some(f);
                self.projection.fov_deg = f;
            }
            self.reset_to_pose(target_pose);
            events.push(CameraSolverEvent::CameraChanged {
                position: target_pose.position,
                target: target_pose.target,
                commit: true,
            });
            events.push(CameraSolverEvent::PresetViewReached {
                camera_id,
                preset_id: preset.id.clone(),
            });
        } else {
            self.vel_alpha = 0.0;
            self.vel_beta = 0.0;
            self.vel_radius = 0.0;
            self.vel_pan = [0.0; 3];
            self.walk_patrol.active = false;
            self.transition = Some(CameraTransitionState {
                camera_id,
                preset_id: preset.id.clone(),
                embedded_layer_id,
                start_pose: self.pose,
                target_pose,
                start_fov_deg: start_fov,
                target_fov_deg: target_fov,
                current_fov_deg: Some(start_fov),
                start_rotation_deg: start_rot,
                target_rotation_deg: preset.rotation_deg,
                current_rotation_deg: Some(start_rot),
                duration_sec,
                elapsed_sec: 0.0,
                easing,
            });
        }
        events
    }

    /// Applies an immediate orbit impulse (in radians) respecting `TwinCameraLimits` when configured.
    /// For `Fps` and `Walk` cameras, rotates the view direction (`pose.target`) in place around
    /// `pose.position` with pitch clamped to `[-1.52, 1.52]` radians.
    pub fn apply_orbit_impulse(
        &mut self,
        d_yaw_rad: f32,
        d_pitch_rad: f32,
        cam: Option<&TwinCameraDef>,
    ) {
        if !d_yaw_rad.is_finite() || !d_pitch_rad.is_finite() {
            return;
        }
        self.transition = None;
        self.walk_patrol.active = false;
        if let Some(c) = cam
            && matches!(c.kind, TwinCameraKind::Fps | TwinCameraKind::Walk)
        {
            let ang_scale = c.angular_speed.max(0.05);
            let dyaw = d_yaw_rad * ang_scale;
            let dpitch = d_pitch_rad * ang_scale;
            let mut forward = sub3(self.pose.target, self.pose.position);
            let view_dist = len3(forward).clamp(1.0, 500.0);
            forward = normalize3(forward);
            if len3(forward) < 1e-4 {
                forward = [0.0, 0.0, -1.0];
            }
            let yaw = forward[0].atan2(forward[2]) - dyaw;
            let pitch = (forward[1].clamp(-0.99, 0.99).asin() - dpitch).clamp(-1.52, 1.52);
            let cos_p = pitch.cos();
            let next_forward = [cos_p * yaw.sin(), pitch.sin(), cos_p * yaw.cos()];
            self.pose.target = add3(self.pose.position, mul3(next_forward, view_dist));
            self.sync_spherical_from_pose(self.pose);
            self.record_engine_pose(self.pose);
            return;
        }
        self.sync_spherical_from_pose(self.pose);
        if let Some(c) = cam
            && matches!(c.kind, TwinCameraKind::Follow | TwinCameraKind::ThirdPerson)
        {
            let (yaw_scale, pitch_scale) = if c.kind == TwinCameraKind::ThirdPerson {
                (
                    c.angular_speed.max(0.05),
                    self.third_person_vertical_speed.max(0.05),
                )
            } else {
                (1.0, 1.0)
            };
            let default_rot = if c.kind == TwinCameraKind::ThirdPerson {
                0.0
            } else {
                c.follow_rotation_deg
            };
            let rot = self
                .follow_rotation_override_deg
                .unwrap_or(default_rot)
                + (d_yaw_rad * yaw_scale).to_degrees();
            self.follow_rotation_override_deg =
                Some(clamp_opt_range(rot, c.follow_rotation_limits));
            let h = self
                .follow_height_override
                .unwrap_or(c.follow_height_offset)
                + d_pitch_rad * pitch_scale * 6.0;
            let clamped_h = if c.kind == TwinCameraKind::ThirdPerson
                && c.follow_height_offset_limits.is_none()
            {
                h.clamp(-1.5, 200.0)
            } else {
                clamp_opt_range(h, c.follow_height_offset_limits)
            };
            self.follow_height_override = Some(clamped_h);
        }

        let (ang_scale, rot_damp_x, rot_damp_y) = cam.map_or((1.0, 0.0, 0.0), |c| {
            let damp_x = c.inertia.rotation_damping_x.clamp(0.0, 0.99);
            let damp_y = c.inertia.rotation_damping_y.clamp(0.0, 0.99);
            (c.angular_speed.max(0.05), damp_x, damp_y)
        });
        let dyaw = d_yaw_rad * ang_scale;
        let dpitch = d_pitch_rad * ang_scale;
        self.alpha_rad += dyaw;
        self.beta_rad -= dpitch;
        self.clamp_arc_rotate(cam);
        if rot_damp_x > 0.01 {
            let inst_alpha = (dyaw * 14.0).clamp(-3.2, 3.2);
            self.vel_alpha = (self.vel_alpha * 0.55 + inst_alpha * 0.45).clamp(-3.2, 3.2);
        }
        if rot_damp_y > 0.01 {
            let inst_beta = (-dpitch * 14.0).clamp(-2.8, 2.8);
            self.vel_beta = (self.vel_beta * 0.55 + inst_beta * 0.45).clamp(-2.8, 2.8);
        }
        self.rebuild_pose_from_spherical();
        self.record_engine_pose(self.pose);
    }

    /// Applies an immediate pan delta (in logical pixels) respecting `limit_up_move` and pan sensitivity.
    pub fn apply_pan_delta(&mut self, dx_px: f32, dy_px: f32, cam: Option<&TwinCameraDef>) {
        if !dx_px.is_finite() || !dy_px.is_finite() {
            return;
        }
        self.transition = None;
        self.walk_patrol.active = false;
        let Some((right, up, _)) = camera_basis_from_pose(self.pose) else {
            return;
        };
        let dist = dist3(self.pose.target, self.pose.position).max(1.0);
        let sens = cam.map_or(1.0, |c| {
            let custom = if c.inertia.custom_controls {
                c.inertia.pan_sensitivity.max(0.05)
            } else {
                1.0
            };
            custom * c.panning_speed.max(0.05)
        });
        let scale = dist * 0.0014 * sens;
        let mut delta = [
            (-right[0] * dx_px + up[0] * dy_px) * scale,
            (-right[1] * dx_px + up[1] * dy_px) * scale,
            (-right[2] * dx_px + up[2] * dy_px) * scale,
        ];
        if cam.is_some_and(|c| c.limit_up_move) && self.pose.target[1] + delta[1] < 0.0 {
            delta[1] = -self.pose.target[1];
        }
        self.pose.position = add3(self.pose.position, delta);
        self.pose.target = add3(self.pose.target, delta);
        if cam.is_some_and(|c| c.inertia.pan_inertia > 0.01) {
            self.vel_pan = [
                (self.vel_pan[0] + delta[0] * 16.0).clamp(-200.0, 200.0),
                (self.vel_pan[1] + delta[1] * 16.0).clamp(-200.0, 200.0),
                (self.vel_pan[2] + delta[2] * 16.0).clamp(-200.0, 200.0),
            ];
        }
        self.sync_spherical_from_pose(self.pose);
        self.record_engine_pose(self.pose);
    }

    fn apply_projection_overrides(&self, proj: &mut CameraProjectionParams) {
        if let Some(fov) = self.fov_override_deg {
            proj.fov_deg = fov;
        }
        if let Some(ow) = self.ortho_width_override {
            proj.ortho_width = ow;
        }
    }

    fn ortho_width_bounds(cam: &TwinCameraDef) -> (f32, f32) {
        let min_w = (cam.limits.min_radius.max(0.05) * 0.5).max(0.25);
        let max_w = (cam.limits.max_radius.max(min_w) * 4.0).max(min_w + 1.0);
        (min_w, max_w)
    }

    /// Applies an immediate wheel dolly or FOV zoom respecting `wheel_fov`, limits, and `ortho`.
    pub fn apply_wheel_delta(&mut self, dy: f32, cam: Option<&TwinCameraDef>) {
        self.apply_wheel_delta_around_pivot(dy, None, cam);
    }

    /// Applies an immediate wheel dolly or FOV zoom, smoothly focusing onto and zooming around
    /// `pivot` when provided (e.g. the currently selected 3D model center) in arc-rotate / Cesium
    /// camera modes.
    pub fn apply_wheel_delta_around_pivot(
        &mut self,
        dy: f32,
        pivot: Option<[f32; 3]>,
        cam: Option<&TwinCameraDef>,
    ) {
        if !dy.is_finite() || dy.abs() < 1e-6 {
            return;
        }
        self.transition = None;
        if let Some(c) = cam {
            if c.wheel_fov && !c.ortho {
                let base_fov = self.fov_override_deg.unwrap_or(c.fov).clamp(5.0, 120.0);
                let step = dy * 0.04 * (c.wheel_precision / 3.0).clamp(0.1, 10.0);
                let next_fov = (base_fov + step).clamp(5.0, 120.0);
                self.fov_override_deg = Some(next_fov);
                self.projection.fov_deg = next_fov;
                return;
            }
            if matches!(c.kind, TwinCameraKind::Follow | TwinCameraKind::ThirdPerson) {
                if c.kind == TwinCameraKind::ThirdPerson && self.third_person_radial_lock {
                    return;
                }
                let cur = self.follow_distance_override.unwrap_or(c.follow_distance);
                let factor = (dy * 0.0015 * (c.wheel_precision / 3.0).clamp(0.1, 10.0)).exp();
                let next =
                    clamp_opt_range((cur * factor).clamp(0.5, 5_000.0), c.follow_distance_limits);
                self.follow_distance_override = Some(next);
            }
        }

        let sens = cam.map_or(1.0, |c| {
            let custom = if c.inertia.custom_controls {
                c.inertia.wheel_sensitivity.max(0.05)
            } else {
                1.0
            };
            custom * (c.wheel_precision / 3.0).clamp(0.1, 10.0)
        });
        let factor = (dy * 0.0015 * sens).exp();
        if let Some(c) = cam
            && c.ortho
            && (c.ortho_width.is_some() || self.ortho_width_override.is_some())
        {
            let base_w = self
                .ortho_width_override
                .or(c.ortho_width)
                .filter(|w| w.is_finite() && *w > 0.01)
                .unwrap_or_else(|| self.projection.ortho_width.max(1.0));
            let (min_w, max_w) = Self::ortho_width_bounds(c);
            let next_w = (base_w * factor).clamp(min_w, max_w);
            self.ortho_width_override = Some(next_w);
            self.projection.ortho_width = next_w;
        }

        let can_use_pivot = cam.is_none_or(|c| {
            !matches!(
                c.kind,
                TwinCameraKind::Follow
                    | TwinCameraKind::ThirdPerson
                    | TwinCameraKind::Walk
                    | TwinCameraKind::Fps
            )
        });
        if can_use_pivot && let Some(center) = pivot.filter(|p| p.iter().all(|v| v.is_finite())) {
            let prev_pos = self.pose.position;
            let prev_tgt = self.pose.target;
            let step_mag = (dy.abs() * 0.0015 * sens).min(1.5);
            let focus_alpha = (1.0 - (-step_mag * 4.0).exp()).clamp(0.0, 1.0);
            let blended_target = lerp3(prev_tgt, center, focus_alpha);
            let next_target = if dist3(blended_target, center) < 1e-3 {
                center
            } else {
                blended_target
            };

            let raw_rel = sub3(prev_pos, center);
            let rel_len = len3(raw_rel);
            let (pivot_offset, current_dist) = if rel_len > 1e-4 {
                (raw_rel, rel_len)
            } else {
                let fallback_dir = normalize3(sub3(prev_pos, prev_tgt));
                let dir = if len3(fallback_dir) > 1e-4 {
                    fallback_dir
                } else {
                    normalize3([0.62, 0.48, 0.72])
                };
                let d = dist3(prev_pos, prev_tgt).max(1.0);
                (mul3(dir, d), d)
            };

            self.pose.target = center;
            self.pose.position = add3(center, pivot_offset);
            self.sync_spherical_from_pose(self.pose);
            self.radius = current_dist * factor;
            self.clamp_arc_rotate(cam);
            self.rebuild_pose_from_spherical();
            let next_pos = self.pose.position;

            self.pose.target = if dist3(next_pos, next_target) > MIN_DISTANCE {
                next_target
            } else {
                center
            };
            self.pose.position = next_pos;
            self.sync_spherical_from_pose(self.pose);
            if cam.is_some_and(|c| c.inertia.zoom_inertia > 0.01) {
                self.vel_radius = (self.vel_radius + (factor - 1.0) * 14.0).clamp(-10.0, 10.0);
            }
            self.record_engine_pose(self.pose);
            return;
        }

        self.sync_spherical_from_pose(self.pose);
        self.radius *= factor;
        self.clamp_arc_rotate(cam);
        if cam.is_some_and(|c| c.inertia.zoom_inertia > 0.01) {
            self.vel_radius = (self.vel_radius + (factor - 1.0) * 14.0).clamp(-10.0, 10.0);
        }
        self.rebuild_pose_from_spherical();
        self.record_engine_pose(self.pose);
    }

    /// Returns the active Fast-3D pre-rendered snapshot metadata, if any.
    #[must_use]
    pub fn active_fast3d_snapshot<'a>(
        &self,
        cam: &'a TwinCameraDef,
    ) -> Option<&'a TwinFast3dSnapshot> {
        if cam.fast3d_snapshots.is_empty() {
            return None;
        }
        if let Some(idx) = cam.fast3d_index
            && idx >= 0
            && let Some(snap) = cam.fast3d_snapshots.get(idx as usize)
        {
            return Some(snap);
        }
        cam.fast3d_snapshots.first()
    }

    /// Advances active camera physics, spline patrol, fly-to transitions, and avatar simulation by `input.dt_sec`.
    pub fn step(
        &mut self,
        board: &BoardLayerStack,
        input: &CameraInputSnapshot,
        viewport_wh: [f32; 2],
    ) -> CameraRuntimeOutput {
        self.step_with_ground_sampler(board, input, viewport_wh, |_, _| None)
    }

    /// Advances active camera physics while sampling dynamic 3D terrain heightfield elevation at `(world_x, world_z)`.
    pub fn step_with_ground_sampler<F>(
        &mut self,
        board: &BoardLayerStack,
        input: &CameraInputSnapshot,
        viewport_wh: [f32; 2],
        mut ground_sampler: F,
    ) -> CameraRuntimeOutput
    where
        F: FnMut(f32, f32) -> Option<f32>,
    {
        let dt = if input.dt_sec.is_finite() {
            input.dt_sec.clamp(0.0, 0.25)
        } else {
            0.0
        };
        self.elapsed_clock_sec += dt;
        let mut events = Vec::new();
        let twin_doc = board.twin_scene_doc.as_ref();
        let active_cam = resolve_active_camera(twin_doc, self.active_camera_id.as_deref());
        let use_cesium = twin_doc.is_some_and(|t| t.scene_settings.use_cesium_camera)
            || active_cam.is_some_and(|c| c.kind == TwinCameraKind::Cesium);

        // 1. Cesium external override (`E4`) suspends internal physics & auto-rotate,
        // while preserving interactive orbit/pan/wheel pose when `cesium_override_pose` is `None`.
        if use_cesium {
            self.transition = None;
            if let Some(cesium_pose) = self.cesium_override_pose
                && !poses_approx_equal(self.pose, cesium_pose)
            {
                self.reset_to_pose(cesium_pose);
            }
            let dist = dist3(self.pose.position, self.pose.target).max(1.0);
            let mut proj = resolve_projection_params(active_cam, None, dist, viewport_wh);
            self.apply_projection_overrides(&mut proj);
            self.projection = proj;
            return CameraRuntimeOutput {
                pose: self.pose,
                projection: proj,
                avatar: None,
                events,
            };
        }

        // 2. Explicit user movement cancels active fly-to transitions.
        if self.transition.is_some()
            && (input.has_locomotion_input()
                || input.orbit_delta[0].hypot(input.orbit_delta[1]) > 0.5
                || input.pan_delta[0].hypot(input.pan_delta[1]) > 0.5
                || input.wheel_delta.abs() > 0.1)
        {
            self.transition = None;
        }

        // 3. Active fly-to preset transition.
        if let Some(mut fly) = self.transition.take() {
            fly.elapsed_sec += dt;
            let raw_t = if fly.duration_sec <= 1e-4 {
                1.0
            } else {
                (fly.elapsed_sec / fly.duration_sec).clamp(0.0, 1.0)
            };
            let s = fly.easing.eval(raw_t);
            let next_pose = CameraPose {
                position: lerp3(fly.start_pose.position, fly.target_pose.position, s),
                target: lerp3(fly.start_pose.target, fly.target_pose.target, s),
            };
            if let Some(tfov) = fly.target_fov_deg {
                let f = fly.start_fov_deg + (tfov - fly.start_fov_deg) * s;
                fly.current_fov_deg = Some(f);
                self.fov_override_deg = Some(f);
            }
            if let Some(trot) = fly.target_rotation_deg {
                fly.current_rotation_deg = Some(lerp3(fly.start_rotation_deg, trot, s));
            }
            self.pose = next_pose;
            self.sync_spherical_from_pose(next_pose);

            let finished = raw_t >= 1.0;
            events.push(CameraSolverEvent::CameraChanged {
                position: next_pose.position,
                target: next_pose.target,
                commit: finished,
            });
            if finished {
                events.push(CameraSolverEvent::PresetViewReached {
                    camera_id: fly.camera_id,
                    preset_id: fly.preset_id,
                });
            } else {
                self.transition = Some(fly);
            }

            let dist = dist3(self.pose.position, self.pose.target).max(1.0);
            let mut proj =
                resolve_projection_params(active_cam, self.transition.as_ref(), dist, viewport_wh);
            self.apply_projection_overrides(&mut proj);
            self.projection = proj;
            return CameraRuntimeOutput {
                pose: self.pose,
                projection: proj,
                avatar: self.avatar,
                events,
            };
        }

        // 4. Mode-specific simulation step (with live `camera-path` override when active).
        let prev_pose = self.pose;
        let kind = active_cam.map_or(TwinCameraKind::ArcRotate, |c| c.kind);
        let live_cam_override = if !input.user_interacting
            && !input.has_locomotion_input()
            && input.orbit_delta[0].hypot(input.orbit_delta[1]) <= 0.5
        {
            active_cam
                .and_then(|c| {
                    self.live_camera_poses
                        .get(&c.id)
                        .or_else(|| self.live_camera_poses.get(&c.name))
                })
                .or_else(|| self.live_camera_poses.get(""))
                .copied()
                .filter(|p| poses_finite(*p) && dist3(p.position, p.target) > MIN_DISTANCE)
        } else {
            None
        };
        if let Some(cam_pose) = live_cam_override {
            self.pose = cam_pose;
            self.sync_spherical_from_pose(cam_pose);
        } else {
            match kind {
                TwinCameraKind::ArcRotate => {
                    self.step_arc_rotate(active_cam, input, dt);
                }
                TwinCameraKind::Follow => {
                    if let Some(cam) = active_cam {
                        self.step_follow(cam, board, input, dt);
                    }
                }
                TwinCameraKind::Walk => {
                    if let Some(cam) = active_cam {
                        self.step_walk(cam, board, input, dt, &mut events, &mut ground_sampler);
                    }
                }
                TwinCameraKind::Fps => {
                    if let Some(cam) = active_cam {
                        self.step_fps(cam, board, input, dt, &mut ground_sampler);
                    }
                }
                TwinCameraKind::ThirdPerson => {
                    if let Some(cam) = active_cam {
                        self.step_third_person(
                            cam,
                            board,
                            input,
                            dt,
                            &mut events,
                            &mut ground_sampler,
                        );
                    }
                }
                TwinCameraKind::Cesium => {}
            }
        }

        if !poses_approx_equal(prev_pose, self.pose) {
            if input.has_locomotion_input() {
                self.locomotion_dirty = true;
            }
            self.record_engine_pose(self.pose);
            events.push(CameraSolverEvent::CameraChanged {
                position: self.pose.position,
                target: self.pose.target,
                commit: false,
            });
        } else if !input.user_interacting && !self.has_active_inertia() && self.transition.is_none()
        {
            if self.locomotion_dirty && !input.has_locomotion_input() && self.vel_y.abs() <= 1e-3 {
                self.locomotion_dirty = false;
                self.record_engine_pose(self.pose);
                events.push(CameraSolverEvent::CameraChanged {
                    position: self.pose.position,
                    target: self.pose.target,
                    commit: true,
                });
            }
            let now = self.elapsed_clock_sec;
            self.recent_engine_poses
                .retain(|&(_, ts)| (now - ts) <= 2.5);
        }

        let dist = dist3(self.pose.position, self.pose.target).max(1.0);
        let mut proj = resolve_projection_params(active_cam, None, dist, viewport_wh);
        self.apply_projection_overrides(&mut proj);
        self.projection = proj;

        CameraRuntimeOutput {
            pose: self.pose,
            projection: proj,
            avatar: (kind == TwinCameraKind::ThirdPerson)
                .then_some(self.avatar)
                .flatten(),
            events,
        }
    }

    fn step_arc_rotate(
        &mut self,
        cam: Option<&TwinCameraDef>,
        input: &CameraInputSnapshot,
        dt: f32,
    ) {
        if input.orbit_delta[0].abs() > 1e-4 || input.orbit_delta[1].abs() > 1e-4 {
            self.apply_orbit_impulse(
                input.orbit_delta[0] * 0.0035,
                input.orbit_delta[1] * 0.0035,
                cam,
            );
        }
        if dt <= 0.0 {
            return;
        }
        let mut changed = false;

        if let Some(c) = cam
            && c.auto_rotate.enabled
            && !input.user_interacting
        {
            self.alpha_rad += c.auto_rotate.speed * dt;
            changed = true;
        }

        let (damp_x, damp_y, damp_z, damp_p) = cam.map_or((0.0, 0.0, 0.0, 0.0), |c| {
            (
                c.inertia.rotation_damping_x.clamp(0.0, 0.99),
                c.inertia.rotation_damping_y.clamp(0.0, 0.99),
                c.inertia.zoom_inertia.clamp(0.0, 0.99),
                c.inertia.pan_inertia.clamp(0.0, 0.99),
            )
        });

        if !input.user_interacting {
            if self.vel_alpha.abs() > 1e-4 {
                self.alpha_rad += self.vel_alpha * dt;
                changed = true;
            }
            if self.vel_beta.abs() > 1e-4 {
                self.beta_rad += self.vel_beta * dt;
                changed = true;
            }
            if self.vel_radius.abs() > 1e-4 {
                let scale = (self.vel_radius * dt).exp();
                self.radius *= scale;
                if let Some(c) = cam
                    && c.ortho
                    && let Some(cur_w) = self.ortho_width_override
                {
                    let (min_w, max_w) = Self::ortho_width_bounds(c);
                    let next_w = (cur_w * scale).clamp(min_w, max_w);
                    self.ortho_width_override = Some(next_w);
                    self.projection.ortho_width = next_w;
                }
                changed = true;
            }
            let pan_mag_sq = dot3(self.vel_pan, self.vel_pan);
            if pan_mag_sq > 1e-6 {
                let mut step_pan = mul3(self.vel_pan, dt);
                if cam.is_some_and(|c| c.limit_up_move) && self.pose.target[1] + step_pan[1] < 0.0 {
                    step_pan[1] = -self.pose.target[1];
                }
                self.pose.target = add3(self.pose.target, step_pan);
                changed = true;
            }
        }

        let exp_scale = dt * 60.0;
        let active_rot_damp_x = if input.user_interacting {
            damp_x.min(0.80)
        } else {
            damp_x
        };
        let active_rot_damp_y = if input.user_interacting {
            damp_y.min(0.80)
        } else {
            damp_y
        };
        self.vel_alpha *= active_rot_damp_x.powf(exp_scale);
        self.vel_beta *= active_rot_damp_y.powf(exp_scale);
        self.vel_radius *= damp_z.powf(exp_scale);
        let p_decay = damp_p.powf(exp_scale);
        self.vel_pan = mul3(self.vel_pan, p_decay);

        if self.vel_alpha.abs() <= 1e-4 {
            self.vel_alpha = 0.0;
        }
        if self.vel_beta.abs() <= 1e-4 {
            self.vel_beta = 0.0;
        }
        if self.vel_radius.abs() <= 1e-4 {
            self.vel_radius = 0.0;
        }
        if dot3(self.vel_pan, self.vel_pan) <= 1e-6 {
            self.vel_pan = [0.0; 3];
        }

        if changed {
            self.clamp_arc_rotate(cam);
            self.rebuild_pose_from_spherical();
        }
    }

    fn step_follow(
        &mut self,
        cam: &TwinCameraDef,
        board: &BoardLayerStack,
        input: &CameraInputSnapshot,
        dt: f32,
    ) {
        let pan_sens = cam.panning_speed.max(0.05);
        if input.orbit_delta[0].abs() > 1e-4 {
            let cur_rot = self
                .follow_rotation_override_deg
                .unwrap_or(cam.follow_rotation_deg);
            let next_raw = cur_rot - input.orbit_delta[0] * 0.25 * pan_sens;
            let next_rot = if cam.follow_rotation_limits.is_some() {
                clamp_opt_range(next_raw, cam.follow_rotation_limits)
            } else {
                (next_raw + 180.0).rem_euclid(360.0) - 180.0
            };
            self.follow_rotation_override_deg = Some(next_rot);
        }
        if input.orbit_delta[1].abs() > 1e-4 || input.pan_delta[1].abs() > 1e-4 {
            let cur_h = self
                .follow_height_override
                .unwrap_or(cam.follow_height_offset);
            let next_raw = cur_h + (input.orbit_delta[1] + input.pan_delta[1]) * 0.05 * pan_sens;
            let next_h = if cam.follow_height_offset_limits.is_some() {
                clamp_opt_range(next_raw, cam.follow_height_offset_limits)
            } else {
                next_raw.clamp(-500.0, 2_000.0)
            };
            self.follow_height_override = Some(next_h);
        }
        let resolved_target = cam
            .follow_target_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(|id| self.live_target_poses.get(id).copied())
            .or_else(|| resolve_follow_target(board, cam.follow_target_id.as_deref()));
        let (target_pos, target_yaw_rad) = if let Some((pos, yaw)) = resolved_target {
            self.last_follow_target = Some(pos);
            self.last_follow_yaw_rad = yaw;
            (pos, yaw)
        } else {
            // Missing or deleted target (`T2-05-04`): freeze last valid target or pose.target safely.
            let fallback = self.last_follow_target.unwrap_or(self.pose.target);
            (fallback, self.last_follow_yaw_rad)
        };

        let dist = clamp_opt_range(
            self.follow_distance_override.unwrap_or(cam.follow_distance),
            cam.follow_distance_limits,
        )
        .max(0.5);
        let height = clamp_opt_range(
            self.follow_height_override
                .unwrap_or(cam.follow_height_offset),
            cam.follow_height_offset_limits,
        );
        let rot_deg = clamp_opt_range(
            self.follow_rotation_override_deg
                .unwrap_or(cam.follow_rotation_deg),
            cam.follow_rotation_limits,
        );
        let sync_target_rot = find_camera_meta_node(board, &cam.id).is_some_and(|n| {
            read_prop_bool(n, &["syncTargetRotation", "sync-target-rotation"], false)
        });
        let total_yaw = if sync_target_rot {
            target_yaw_rad + rot_deg.to_radians()
        } else {
            rot_deg.to_radians()
        };
        let desired_pos = [
            target_pos[0] - total_yaw.sin() * dist,
            target_pos[1] + height,
            target_pos[2] - total_yaw.cos() * dist,
        ];
        let blend = if dt <= 0.0 {
            1.0
        } else {
            1.0 - (-8.0 * dt).exp()
        };
        let next_pos = lerp3(self.pose.position, desired_pos, blend);
        let next_target = lerp3(self.pose.target, target_pos, blend);
        if poses_finite(CameraPose {
            position: next_pos,
            target: next_target,
        }) && dist3(next_pos, next_target) > MIN_DISTANCE
        {
            self.pose.position = next_pos;
            self.pose.target = next_target;
            self.sync_spherical_from_pose(self.pose);
        }
    }

    fn step_walk<F>(
        &mut self,
        cam: &TwinCameraDef,
        board: &BoardLayerStack,
        input: &CameraInputSnapshot,
        dt: f32,
        events: &mut Vec<CameraSolverEvent>,
        ground_sampler: &mut F,
    ) where
        F: FnMut(f32, f32) -> Option<f32>,
    {
        if input.has_locomotion_input() || input.orbit_delta[0].hypot(input.orbit_delta[1]) > 0.5 {
            self.walk_patrol.active = false;
        }

        if self.walk_patrol.active && cam.walk_path.len() >= 2 {
            let total_len = walk_path_total_length(&cam.walk_path);
            if total_len > 1e-4 {
                let patrol_node = find_walk_patrol_node(board, &cam.id);
                let meta_node = find_camera_meta_node(board, &cam.id);
                let sync_rotation = meta_node
                    .map(|n| read_prop_bool(n, &["syncRotation", "sync-rotation"], true))
                    .or_else(|| {
                        patrol_node
                            .map(|n| read_prop_bool(n, &["syncRotation", "sync-rotation"], true))
                    })
                    .unwrap_or(true);
                let (start_m, end_m) = patrol_node
                    .and_then(|n| {
                        let start_f =
                            read_prop_f32(n, &["startFrame", "start-frame", "animation-from"], 0.0);
                        let end_f =
                            read_prop_f32(n, &["endFrame", "end-frame", "animation-to"], 0.0);
                        let total_f = read_prop_f32(
                            n,
                            &["totalFrames", "total-frames", "animation-count-frame"],
                            0.0,
                        );
                        if total_f > 0.0 && end_f > start_f && start_f >= 0.0 {
                            let s = (start_f / total_f).clamp(0.0, 0.99);
                            let e = (end_f / total_f).clamp(s + 0.01, 1.0);
                            Some((total_len * s, total_len * e))
                        } else {
                            None
                        }
                    })
                    .unwrap_or((0.0, total_len));
                let span_m = (end_m - start_m).max(1e-3);

                if self.walk_patrol.distance_m < start_m {
                    self.walk_patrol.distance_m = start_m;
                }
                let anim_speed_scale = patrol_node
                    .map(|n| read_prop_f32(n, &["animationSpeed", "animation-speed"], 1.0))
                    .unwrap_or(1.0)
                    .max(0.05);
                let step_speed = (cam.speed.max(0.1) * anim_speed_scale).max(0.1);
                self.walk_patrol.distance_m += step_speed * dt;
                let reached_end = self.walk_patrol.distance_m >= end_m;
                let sample_d = if self.walk_patrol.loop_patrol && reached_end {
                    self.walk_patrol.distance_m =
                        start_m + ((self.walk_patrol.distance_m - start_m) % span_m);
                    self.walk_patrol.distance_m
                } else {
                    self.walk_patrol.distance_m.clamp(start_m, end_m)
                };
                let prev_offset = sub3(self.pose.target, self.pose.position);
                let pos = sample_walk_path(&cam.walk_path, sample_d);
                self.pose.position = pos;
                if sync_rotation {
                    let look_d = (sample_d + 1.0).min(total_len);
                    let ahead = sample_walk_path(&cam.walk_path, look_d);
                    let tangent = if dist3(ahead, pos) > 1e-3 {
                        normalize3(sub3(ahead, pos))
                    } else {
                        let prev_pos = sample_walk_path(&cam.walk_path, (sample_d - 1.0).max(0.0));
                        normalize3(sub3(pos, prev_pos))
                    };
                    self.pose.target = add3(pos, mul3(tangent, 10.0));
                } else {
                    let offset = if len3(prev_offset) > 1e-3 {
                        prev_offset
                    } else {
                        [0.0, 0.0, -10.0]
                    };
                    self.pose.target = add3(pos, offset);
                }
                self.sync_spherical_from_pose(self.pose);
                if reached_end && !self.walk_patrol.loop_patrol {
                    self.walk_patrol.active = false;
                    if !self.walk_patrol.finished_emitted {
                        self.walk_patrol.finished_emitted = true;
                        events.push(CameraSolverEvent::WalkPatrolFinished {
                            camera_id: cam.id.clone(),
                        });
                    }
                }
                return;
            }
            self.walk_patrol.active = false;
        }

        if self.walk_patrol.finished_emitted
            && !input.has_locomotion_input()
            && input.orbit_delta[0].hypot(input.orbit_delta[1]) <= 1e-4
        {
            return;
        }

        self.step_first_person_locomotion(cam, board, input, dt, ground_sampler);
    }

    fn step_fps<F>(
        &mut self,
        cam: &TwinCameraDef,
        board: &BoardLayerStack,
        input: &CameraInputSnapshot,
        dt: f32,
        ground_sampler: &mut F,
    ) where
        F: FnMut(f32, f32) -> Option<f32>,
    {
        self.step_first_person_locomotion(cam, board, input, dt, ground_sampler);
    }

    fn step_first_person_locomotion<F>(
        &mut self,
        cam: &TwinCameraDef,
        board: &BoardLayerStack,
        input: &CameraInputSnapshot,
        dt: f32,
        ground_sampler: &mut F,
    ) where
        F: FnMut(f32, f32) -> Option<f32>,
    {
        let has_look = input.orbit_delta[0].abs() > 1e-4 || input.orbit_delta[1].abs() > 1e-4;
        if dt <= 0.0 && !input.jump_pressed && !has_look {
            return;
        }
        let mut forward = sub3(self.pose.target, self.pose.position);
        let view_dist = len3(forward).clamp(1.0, 500.0);
        forward = normalize3(forward);
        if len3(forward) < 1e-4 {
            forward = [0.0, 0.0, -1.0];
        }

        // Look rotation from orbit_delta (mouse look when locked or dragging).
        let look_scale = 0.0035 * cam.angular_speed.max(0.05);
        if input.orbit_delta[0].abs() > 1e-4 || input.orbit_delta[1].abs() > 1e-4 {
            let yaw = forward[0].atan2(forward[2]) - input.orbit_delta[0] * look_scale;
            let pitch = (forward[1].clamp(-0.99, 0.99).asin() - input.orbit_delta[1] * look_scale)
                .clamp(-1.52, 1.52);
            let cos_p = pitch.cos();
            forward = [cos_p * yaw.sin(), pitch.sin(), cos_p * yaw.cos()];
        }

        let flat_fwd = normalize3([forward[0], 0.0, forward[2]]);
        let move_fwd = if cam.limit_up_move { flat_fwd } else { forward };
        let right = normalize3(cross3(flat_fwd, [0.0, 1.0, 0.0]));

        let mut wish = [0.0_f32; 3];
        if input.forward {
            wish = add3(wish, move_fwd);
        }
        if input.backward {
            wish = sub3(wish, move_fwd);
        }
        if input.right {
            wish = add3(wish, right);
        }
        if input.left {
            wish = sub3(wish, right);
        }
        if !cam.limit_up_move {
            if input.up {
                wish[1] += 1.0;
            }
            if input.down {
                wish[1] -= 1.0;
            }
        }
        let wish_len = len3(wish);
        let speed = cam.speed.max(0.1) * if input.sprint { 1.8 } else { 1.0 };
        let move_horiz = if wish_len > 1e-4 {
            mul3(wish, (speed * dt) / wish_len)
        } else {
            [0.0; 3]
        };

        let col = cam.collision.as_ref();
        let col_enabled = col.is_some_and(|c| c.enabled);
        let gravity_enabled = col.is_none_or(|c| c.gravity);
        let jump_enabled = col.is_none_or(|c| c.jump);
        let half_ext = col.map_or([0.4, 0.9, 0.4], |c| {
            [
                (c.size[0].abs() * 0.5).clamp(0.1, 10.0),
                (c.size[1].abs() * 0.5).clamp(0.2, 10.0),
                (c.size[2].abs() * 0.5).clamp(0.1, 10.0),
            ]
        });
        let eye_from_center = half_ext[1] * 0.7;

        let mut center = [
            self.pose.position[0],
            self.pose.position[1] - eye_from_center,
            self.pose.position[2],
        ];

        if gravity_enabled {
            self.vel_y -= GRAVITY_MPS2 * dt;
            if jump_enabled && input.jump_pressed && self.grounded {
                self.vel_y = JUMP_IMPULSE_MPS;
                self.grounded = false;
            }
        } else {
            self.vel_y = 0.0;
            self.grounded = true;
        }

        let colliders = if col_enabled {
            build_scene_colliders(board)
        } else {
            Vec::new()
        };
        let target_x = center[0] + move_horiz[0];
        let target_z = center[2] + move_horiz[2];
        let ground_y = resolve_effective_ground_floor(board, target_x, target_z, ground_sampler);
        let (next_center, next_vel_y, grounded) = resolve_body_motion_with_ground(
            center,
            [
                move_horiz[0],
                move_horiz[1] + self.vel_y * dt,
                move_horiz[2],
            ],
            half_ext,
            self.vel_y,
            &colliders,
            gravity_enabled || col_enabled,
            ground_y,
        );
        center = next_center;
        self.vel_y = next_vel_y;
        self.grounded = grounded;

        let next_pos = [center[0], center[1] + eye_from_center, center[2]];
        self.pose.position = next_pos;
        self.pose.target = add3(next_pos, mul3(forward, view_dist));
        self.sync_spherical_from_pose(self.pose);
    }

    fn step_third_person<F>(
        &mut self,
        cam: &TwinCameraDef,
        board: &BoardLayerStack,
        input: &CameraInputSnapshot,
        dt: f32,
        events: &mut Vec<CameraSolverEvent>,
        ground_sampler: &mut F,
    ) where
        F: FnMut(f32, f32) -> Option<f32>,
    {
        let meta_node = find_camera_meta_node(board, &cam.id);
        if let Some(n) = meta_node {
            self.third_person_vertical_speed = read_prop_f32(
                n,
                &["verticalAngularSpeed", "vertical-angular-speed"],
                cam.angular_speed,
            )
            .max(0.05);
        }
        if input.orbit_delta[0].abs() > 1e-4 || input.orbit_delta[1].abs() > 1e-4 {
            self.apply_orbit_impulse(
                input.orbit_delta[0] * 0.0035,
                input.orbit_delta[1] * 0.0035,
                Some(cam),
            );
        }
        let kind = parse_third_person_avatar(cam.preset_avatar.as_deref());
        let initial_model_pos =
            meta_node.and_then(|n| read_prop_vec3(n, &["modelPosition", "model-position"]));
        let default_y = default_third_person_initial_y(kind);
        let mut av = self.avatar.unwrap_or_else(|| AvatarRigState {
            kind,
            position: initial_model_pos
                .map(|p| [p[0], p[1].max(0.0), p[2]])
                .unwrap_or([self.pose.target[0], default_y, self.pose.target[2]]),
            yaw_rad: initial_third_person_yaw(self.pose),
            ..AvatarRigState::default()
        });
        if !av.position.iter().all(|v| v.is_finite()) {
            av.position = [
                if self.pose.target[0].is_finite() {
                    self.pose.target[0]
                } else {
                    0.0
                },
                0.0,
                if self.pose.target[2].is_finite() {
                    self.pose.target[2]
                } else {
                    0.0
                },
            ];
        }
        av.kind = kind;
        let is_vehicle = matches!(
            kind,
            ThirdPersonAvatarKind::Ambulance | ThirdPersonAvatarKind::BlackCar
        );
        let is_humanoid = matches!(
            kind,
            ThirdPersonAvatarKind::Robot | ThirdPersonAvatarKind::Worker
        );
        let rot_deg = clamp_opt_range(
            self.follow_rotation_override_deg.unwrap_or(0.0),
            cam.follow_rotation_limits,
        );

        if input.has_locomotion_input() {
            self.walk_patrol.active = false;
        }

        if self.walk_patrol.active && cam.walk_path.len() >= 2 {
            let total_len = walk_path_total_length(&cam.walk_path);
            if total_len > 1e-4 {
                let spd = cam.speed.max(0.1);
                self.walk_patrol.distance_m += spd * dt;
                let reached_end = self.walk_patrol.distance_m >= total_len;
                let sample_d = if self.walk_patrol.loop_patrol && reached_end {
                    self.walk_patrol.distance_m %= total_len;
                    self.walk_patrol.distance_m
                } else {
                    self.walk_patrol.distance_m.min(total_len)
                };
                let pos = sample_walk_path(&cam.walk_path, sample_d);
                let ahead = sample_walk_path(&cam.walk_path, (sample_d + 0.5).min(total_len));
                let dir = sub3(ahead, pos);
                if dir[0] * dir[0] + dir[2] * dir[2] > 1e-5 {
                    av.yaw_rad = dir[0].atan2(dir[2]);
                }
                self.third_person_camera_yaw_rad = Some(av.yaw_rad);
                av.position = pos;
                av.speed_mps = if reached_end && !self.walk_patrol.loop_patrol {
                    0.0
                } else {
                    spd
                };
                av.phase_rad = (av.phase_rad + spd * dt * 2.5).rem_euclid(TAU);
                if reached_end && !self.walk_patrol.loop_patrol {
                    self.walk_patrol.active = false;
                    if !self.walk_patrol.finished_emitted {
                        self.walk_patrol.finished_emitted = true;
                        events.push(CameraSolverEvent::WalkPatrolFinished {
                            camera_id: cam.id.clone(),
                        });
                    }
                }
            }
        } else {
            let base_cam_yaw = self
                .third_person_camera_yaw_rad
                .unwrap_or_else(|| initial_third_person_yaw(self.pose));
            self.third_person_camera_yaw_rad = Some(base_cam_yaw);

            let speed = cam.speed.max(0.1) * if input.sprint { 1.8 } else { 1.0 };
            let prev_speed = av.speed_mps;
            let move_xz = if is_vehicle {
                let throttle = match (input.forward, input.backward) {
                    (true, false) => 1.0_f32,
                    (false, true) => -0.68_f32,
                    _ => 0.0_f32,
                };
                let steer_cmd = match (input.left, input.right) {
                    (true, false) => 1.0_f32,
                    (false, true) => -1.0_f32,
                    _ => 0.0_f32,
                };
                let steer_blend = if dt <= 0.0 {
                    1.0
                } else {
                    1.0 - (-12.0 * dt).exp()
                };
                let steer_target = steer_cmd * 0.46;
                av.steer_rad += (steer_target - av.steer_rad) * steer_blend;

                if throttle.abs() > 1e-4 {
                    let target_speed = throttle * speed;
                    let braking = av.speed_mps * throttle < -0.05;
                    let rate = if braking { 14.0 } else { 7.5 };
                    let accel_blend = if dt <= 0.0 {
                        1.0
                    } else {
                        1.0 - (-rate * dt).exp()
                    };
                    av.speed_mps += (target_speed - av.speed_mps) * accel_blend;
                } else {
                    let decel_blend = if dt <= 0.0 {
                        1.0
                    } else {
                        1.0 - (-10.0 * dt).exp()
                    };
                    av.speed_mps *= 1.0 - decel_blend;
                    if av.speed_mps.abs() <= 0.06 {
                        av.speed_mps = 0.0;
                    }
                }

                let wheel_r = if kind == ThirdPersonAvatarKind::Ambulance {
                    0.38
                } else {
                    0.34
                };
                if av.speed_mps.abs() > 0.02 {
                    let wheelbase = if kind == ThirdPersonAvatarKind::Ambulance {
                        2.78
                    } else {
                        2.75
                    };
                    let turn_rate =
                        ((av.speed_mps / wheelbase) * av.steer_rad.tan() * 1.65).clamp(-3.4, 3.4);
                    av.yaw_rad = (av.yaw_rad + turn_rate * dt.max(0.0)).rem_euclid(TAU);
                    av.phase_rad =
                        (av.phase_rad + (av.speed_mps * dt) / wheel_r).rem_euclid(TAU);
                    self.third_person_camera_yaw_rad = Some(av.yaw_rad);
                    let move_dir = [av.yaw_rad.sin(), 0.0, av.yaw_rad.cos()];
                    mul3(move_dir, av.speed_mps * dt)
                } else {
                    if kind == ThirdPersonAvatarKind::Ambulance {
                        av.phase_rad = (av.phase_rad + dt * 1.4).rem_euclid(TAU);
                    }
                    self.third_person_camera_yaw_rad = Some(av.yaw_rad);
                    [0.0; 3]
                }
            } else {
                // World-stable camera orbit frame for humanoids & HotAirBalloon prevents
                // body-turn -> camera-orbit feedback spin loops on A / S / D movement.
                let cam_orbit_yaw = base_cam_yaw + rot_deg.to_radians();
                let fwd = [cam_orbit_yaw.sin(), 0.0, cam_orbit_yaw.cos()];
                let right = normalize3(cross3(fwd, [0.0, 1.0, 0.0]));
                let mut wish = [0.0_f32; 3];
                if input.forward {
                    wish = add3(wish, fwd);
                }
                if input.backward {
                    wish = sub3(wish, fwd);
                }
                if input.right {
                    wish = add3(wish, right);
                }
                if input.left {
                    wish = sub3(wish, right);
                }
                let wish_len = len3(wish);
                if wish_len > 1e-4 {
                    let dir = mul3(wish, 1.0 / wish_len);
                    let target_yaw = dir[0].atan2(dir[2]);
                    let yaw_diff = (target_yaw - av.yaw_rad + PI).rem_euclid(TAU) - PI;
                    let turn_rate = if kind == ThirdPersonAvatarKind::HotAirBalloon {
                        3.5
                    } else {
                        14.0
                    };
                    let turn_blend = if dt <= 0.0 {
                        1.0
                    } else {
                        1.0 - (-turn_rate * dt).exp()
                    };
                    av.yaw_rad = (av.yaw_rad + yaw_diff * turn_blend).rem_euclid(TAU);
                    av.speed_mps = speed;
                    let stride_freq = if is_humanoid { 2.65 } else { 2.0 };
                    av.phase_rad =
                        (av.phase_rad + av.speed_mps * dt * stride_freq).rem_euclid(TAU);
                    if kind == ThirdPersonAvatarKind::HotAirBalloon {
                        av.steer_rad = if input.up { 1.0 } else { 0.0 };
                    } else {
                        av.steer_rad = (yaw_diff * 0.35).clamp(-0.25, 0.25);
                    }
                    mul3(dir, speed * dt)
                } else {
                    let decel_blend = if dt <= 0.0 {
                        1.0
                    } else {
                        1.0 - (-10.0 * dt).exp()
                    };
                    av.speed_mps = 0.0;
                    av.steer_rad = if kind == ThirdPersonAvatarKind::HotAirBalloon && input.up {
                        1.0
                    } else {
                        av.steer_rad * (1.0 - decel_blend)
                    };
                    if kind == ThirdPersonAvatarKind::HotAirBalloon {
                        av.phase_rad = (av.phase_rad + dt * 1.4).rem_euclid(TAU);
                    }
                    [0.0; 3]
                }
            };

            let tilt_blend = if dt <= 0.0 {
                1.0
            } else {
                1.0 - (-9.0 * dt).exp()
            };
            if is_vehicle {
                let accel = if dt > 1e-4 {
                    (av.speed_mps - prev_speed) / dt
                } else {
                    0.0
                };
                let target_pitch = (-accel * 0.004).clamp(-0.032, 0.032);
                let target_roll =
                    (-av.steer_rad * (av.speed_mps.abs() / 9.0).clamp(0.0, 1.2) * 0.085)
                        .clamp(-0.045, 0.045);
                av.pitch_rad += (target_pitch - av.pitch_rad) * tilt_blend;
                av.roll_rad += (target_roll - av.roll_rad) * tilt_blend;
            } else if is_humanoid {
                let target_pitch = if av.speed_mps > 0.05 {
                    (0.045 * (av.speed_mps / 3.0).clamp(0.4, 1.6)).clamp(0.0, 0.085)
                } else {
                    0.0
                };
                let target_roll = (-av.steer_rad * 0.16).clamp(-0.05, 0.05);
                av.pitch_rad += (target_pitch - av.pitch_rad) * tilt_blend;
                av.roll_rad += (target_roll - av.roll_rad) * tilt_blend;
            } else {
                // HotAirBalloon gentle aerodynamic pendulum sway
                let target_pitch = if av.speed_mps > 0.05 { 0.055 } else { 0.0 }
                    + (self.elapsed_clock_sec * 1.1).sin() * 0.018;
                let target_roll = (self.elapsed_clock_sec * 0.85).cos() * 0.022;
                av.pitch_rad += (target_pitch - av.pitch_rad) * tilt_blend;
                av.roll_rad += (target_roll - av.roll_rad) * tilt_blend;
            }

            let col = cam.collision.as_ref();
            let col_enabled = col.is_some_and(|c| c.enabled);
            let gravity_enabled =
                kind != ThirdPersonAvatarKind::HotAirBalloon && col.is_none_or(|c| c.gravity);
            let jump_enabled = col.is_none_or(|c| c.jump);
            let half_ext = col.map_or([0.45, 0.9, 0.45], |c| {
                [
                    (c.size[0].abs() * 0.5).clamp(0.15, 25.0),
                    (c.size[1].abs() * 0.5).clamp(0.2, 25.0),
                    (c.size[2].abs() * 0.5).clamp(0.15, 25.0),
                ]
            });

            let target_x = av.position[0] + move_xz[0];
            let target_z = av.position[2] + move_xz[2];
            let ground_y = resolve_effective_ground_floor(board, target_x, target_z, ground_sampler);

            let mut vert_delta = 0.0_f32;
            if kind == ThirdPersonAvatarKind::HotAirBalloon {
                if input.up {
                    vert_delta += speed * dt;
                }
                if input.down {
                    vert_delta -= speed * dt;
                }
                av.bob_y = (self.elapsed_clock_sec * 1.8).sin() * 0.14;
                self.vel_y = 0.0;
                av.grounded = av.position[1] <= ground_y + 0.05;
            } else if gravity_enabled {
                av.bob_y = if is_humanoid && av.grounded {
                    if av.speed_mps > 0.05 {
                        (av.phase_rad * 2.0).cos().abs() * 0.026 - 0.012
                    } else {
                        (self.elapsed_clock_sec * 1.85).sin() * 0.005
                    }
                } else {
                    0.0
                };
                self.vel_y -= GRAVITY_MPS2 * dt;
                if jump_enabled && input.jump_pressed && av.grounded {
                    self.vel_y = JUMP_IMPULSE_MPS;
                    av.grounded = false;
                }
                vert_delta = self.vel_y * dt;
            } else {
                av.bob_y = 0.0;
                self.vel_y = 0.0;
                av.grounded = true;
            }

            let center = [av.position[0], av.position[1] + half_ext[1], av.position[2]];
            let colliders = if col_enabled {
                build_scene_colliders(board)
            } else {
                Vec::new()
            };
            let (next_center, next_vel_y, grounded) = resolve_body_motion_with_ground(
                center,
                [move_xz[0], vert_delta, move_xz[2]],
                half_ext,
                self.vel_y,
                &colliders,
                gravity_enabled || col_enabled || kind == ThirdPersonAvatarKind::HotAirBalloon,
                ground_y,
            );
            av.position = [
                next_center[0],
                (next_center[1] - half_ext[1]).max(ground_y),
                next_center[2],
            ];
            self.vel_y = next_vel_y;
            av.grounded = grounded;
        }

        self.avatar = Some(av);

        // Position third-person chase camera behind/above avatar.
        let dist = clamp_opt_range(
            self.follow_distance_override.unwrap_or(cam.follow_distance),
            cam.follow_distance_limits,
        )
        .max(1.2);
        let height = clamp_opt_range(
            self.follow_height_override
                .unwrap_or(cam.follow_height_offset),
            cam.follow_height_offset_limits,
        );
        let default_focus_y = match kind {
            ThirdPersonAvatarKind::Robot
            | ThirdPersonAvatarKind::Worker
            | ThirdPersonAvatarKind::Ambulance => 1.5,
            ThirdPersonAvatarKind::BlackCar => 1.3,
            ThirdPersonAvatarKind::HotAirBalloon => 2.0,
        };
        let focus_offset = meta_node
            .and_then(|n| read_prop_vec3(n, &["focusOffset", "focus-offset"]))
            .unwrap_or([0.0, default_focus_y, 0.0]);
        let focus = [
            av.position[0] + focus_offset[0],
            av.position[1] + av.bob_y + focus_offset[1],
            av.position[2] + focus_offset[2],
        ];
        let base_orbit_yaw = if is_vehicle {
            av.yaw_rad
        } else {
            self.third_person_camera_yaw_rad.unwrap_or(av.yaw_rad)
        };
        let orbit_yaw = base_orbit_yaw + rot_deg.to_radians();
        let desired_pos = [
            focus[0] - orbit_yaw.sin() * dist,
            (av.position[1] + av.bob_y + height).max(0.35),
            focus[2] - orbit_yaw.cos() * dist,
        ];
        let blend = if dt <= 0.0 {
            1.0
        } else {
            1.0 - (-10.0 * dt).exp()
        };
        self.pose.target = if self.pose.target.iter().all(|v| v.is_finite()) {
            lerp3(self.pose.target, focus, blend)
        } else {
            focus
        };
        self.pose.position = if self.pose.position.iter().all(|v| v.is_finite()) {
            lerp3(self.pose.position, desired_pos, blend)
        } else {
            desired_pos
        };
        self.sync_spherical_from_pose(self.pose);
    }

    fn init_walk_patrol_with_doc(
        &mut self,
        cam: &TwinCameraDef,
        twin_doc: Option<&TwinSceneDocument>,
    ) {
        let sig = hash_walk_path(&cam.walk_path);
        let has_patrol = matches!(cam.kind, TwinCameraKind::Walk | TwinCameraKind::ThirdPerson)
            && cam.walk_path.len() >= 2;
        let (active, loop_patrol) = if let Some(pn) = find_walk_patrol_in_doc(twin_doc, &cam.id) {
            let loop_p = read_prop_bool(
                pn,
                &["animationLoop", "animation-loop"],
                self.walk_patrol.loop_patrol,
            );
            let explicit_play = pn.extra_props.contains_key("playAnimation")
                || pn.extra_props.contains_key("play-animation");
            let play_p = if explicit_play {
                read_prop_bool(pn, &["playAnimation", "play-animation"], false)
            } else {
                true
            };
            (has_patrol && play_p, loop_p)
        } else {
            (has_patrol, self.walk_patrol.loop_patrol)
        };
        self.walk_patrol = WalkPatrolState {
            active,
            loop_patrol,
            finished_emitted: false,
            distance_m: 0.0,
            path_signature: sig,
        };
    }

    fn init_avatar_for_camera_at(&mut self, cam: &TwinCameraDef, model_pos: Option<[f32; 3]>) {
        let kind = parse_third_person_avatar(cam.preset_avatar.as_deref());
        let default_y = default_third_person_initial_y(kind);
        let start_pos = model_pos
            .or_else(|| cam.walk_path.first().copied())
            .unwrap_or([cam.pose.target[0], default_y, cam.pose.target[2]]);
        let yaw_rad = initial_third_person_yaw(cam.pose);
        self.third_person_camera_yaw_rad = Some(yaw_rad);
        self.avatar = Some(AvatarRigState {
            kind,
            position: [start_pos[0], start_pos[1].max(0.0), start_pos[2]],
            yaw_rad,
            ..AvatarRigState::default()
        });
    }

    fn sync_spherical_from_pose(&mut self, pose: CameraPose) {
        let offset = sub3(pose.position, pose.target);
        let r = len3(offset).max(MIN_DISTANCE);
        self.radius = r;
        self.beta_rad = (offset[1] / r).clamp(-1.0, 1.0).acos();
        if offset[0] * offset[0] + offset[2] * offset[2] > 1e-6 {
            self.alpha_rad = offset[2].atan2(offset[0]);
        }
    }

    fn clamp_arc_rotate(&mut self, cam: Option<&TwinCameraDef>) {
        if let Some(c) = cam {
            let min_r = c.limits.min_radius.max(0.05);
            let max_r = c.limits.max_radius.max(min_r);
            self.radius = self.radius.clamp(min_r, max_r);

            let min_b = c.limits.min_beta_deg.clamp(0.5, 179.5).to_radians();
            let max_b = c
                .limits
                .max_beta_deg
                .clamp(c.limits.min_beta_deg.clamp(0.5, 179.5), 179.5)
                .to_radians();
            self.beta_rad = self.beta_rad.clamp(min_b, max_b);

            let span_deg = c.limits.max_alpha_deg - c.limits.min_alpha_deg;
            if span_deg.is_finite() && span_deg > 0.0 && span_deg < 719.9 {
                let min_a = c.limits.min_alpha_deg.to_radians();
                let max_a = c.limits.max_alpha_deg.to_radians();
                self.alpha_rad = self.alpha_rad.clamp(min_a, max_a);
            }
        } else {
            self.radius = self.radius.clamp(0.5, 5_000.0);
            self.beta_rad = self.beta_rad.clamp(0.03, PI - 0.03);
        }
    }

    fn rebuild_pose_from_spherical(&mut self) {
        let sin_b = self.beta_rad.sin();
        let cos_b = self.beta_rad.cos();
        let (sin_a, cos_a) = self.alpha_rad.sin_cos();
        let offset = [
            self.radius * sin_b * cos_a,
            self.radius * cos_b,
            self.radius * sin_b * sin_a,
        ];
        self.pose.position = add3(self.pose.target, offset);
    }
}

/// Resolves the active [`TwinCameraDef`] from `twin_doc` and an optional override `camera_id`.
#[must_use]
pub fn resolve_active_camera<'a>(
    twin_doc: Option<&'a TwinSceneDocument>,
    active_override_id: Option<&str>,
) -> Option<&'a TwinCameraDef> {
    let doc = twin_doc?;
    if doc.cameras.is_empty() {
        return None;
    }
    if doc.scene_settings.use_cesium_camera
        && let Some(cesium_cam) = doc
            .cameras
            .iter()
            .find(|c| c.kind == TwinCameraKind::Cesium)
    {
        return Some(cesium_cam);
    }
    if let Some(id) = active_override_id
        && let Some(found) = doc.cameras.iter().find(|c| c.id == id)
    {
        return Some(found);
    }
    if let Some(id) = doc.scene_settings.main_camera_id.as_deref()
        && let Some(found) = doc.cameras.iter().find(|c| c.id == id)
    {
        return Some(found);
    }
    doc.cameras.first()
}

fn parse_float_tokens(segment: &str, max_count: usize) -> Vec<f32> {
    let mut values = Vec::with_capacity(max_count);
    let mut token_start: Option<usize> = None;
    for (idx, ch) in segment.char_indices() {
        let is_num_char = ch.is_ascii_digit() || matches!(ch, '+' | '-' | '.' | 'e' | 'E');
        if is_num_char {
            if token_start.is_none() {
                token_start = Some(idx);
            }
        } else if let Some(start) = token_start.take()
            && let Ok(v) = segment[start..idx].parse::<f32>()
            && v.is_finite()
        {
            values.push(v);
            if values.len() >= max_count {
                return values;
            }
        }
    }
    if let Some(start) = token_start
        && values.len() < max_count
        && let Ok(v) = segment[start..].parse::<f32>()
        && v.is_finite()
    {
        values.push(v);
    }
    values
}

fn extract_keyed_floats(raw: &str, key: &str, count: usize) -> Option<Vec<f32>> {
    let needle = format!("\"{key}\"");
    let key_pos = raw.find(&needle)?;
    let after_key = &raw[key_pos + needle.len()..];
    let colon_pos = after_key.find(':')?;
    let rest = after_key[colon_pos + 1..].trim_start();
    let slice = if let Some(inner) = rest.strip_prefix('[') {
        let end = inner.find(']').unwrap_or(inner.len());
        &inner[..end]
    } else {
        let end = rest.find([',', '}']).unwrap_or(rest.len());
        &rest[..end]
    };
    let parsed = parse_float_tokens(slice, count);
    (parsed.len() >= count).then_some(parsed)
}

/// Locked Light-3D snapshot pose paired with its optional perspective FOV (degrees).
pub type Fast3dViewpointPose = (CameraPose, Option<f32>);

/// Parses a Fast-3D / Light-3D snapshot `viewpoint` string (`"px,py,pz|tx,ty,tz|fov"` or
/// `'{"position":[x,y,z],"target":[tx,ty,tz],"fov":45}'`) into a [`CameraPose`] and optional FOV.
#[must_use]
pub fn parse_fast3d_viewpoint(raw: &str) -> Option<Fast3dViewpointPose> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.contains("\"position\"") && trimmed.contains("\"target\"") {
        let pos = extract_keyed_floats(trimmed, "position", 3)?;
        let tgt = extract_keyed_floats(trimmed, "target", 3)?;
        let position = [pos[0], pos[1], pos[2]];
        let target = [tgt[0], tgt[1], tgt[2]];
        if dist3(position, target) < MIN_DISTANCE {
            return None;
        }
        let fov = extract_keyed_floats(trimmed, "fov", 1)
            .and_then(|v| v.first().copied())
            .filter(|f| f.is_finite() && *f > 0.0)
            .map(|f| f.clamp(1.0, 179.0));
        return Some((CameraPose { position, target }, fov));
    }

    let nums = parse_float_tokens(trimmed, 7);
    if nums.len() < 6 {
        return None;
    }
    let position = [nums[0], nums[1], nums[2]];
    let target = [nums[3], nums[4], nums[5]];
    if dist3(position, target) < MIN_DISTANCE {
        return None;
    }
    let fov = nums
        .get(6)
        .copied()
        .filter(|f| f.is_finite() && *f > 0.0)
        .map(|f| f.clamp(1.0, 179.0));
    Some((CameraPose { position, target }, fov))
}

/// Known 1×1 transparent placeholder PNG previously written when Light-3D snapshot capture failed.
const TRANSPARENT_1X1_PLACEHOLDER_PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/// Returns `true` when `url` is a non-empty snapshot URL and not the 1×1 transparent placeholder.
#[must_use]
pub fn is_valid_light3d_snapshot_url(url: &str) -> bool {
    let trimmed = url.trim();
    !trimmed.is_empty() && trimmed != TRANSPARENT_1X1_PLACEHOLDER_PNG
}

/// Resolves the active Light-3D pre-rendered snapshot image URL and optional locked viewpoint pose.
#[must_use]
pub fn resolve_active_light3d_snapshot<'a>(
    twin_doc: Option<&'a TwinSceneDocument>,
    active_override_id: Option<&str>,
) -> Option<(&'a str, Option<Fast3dViewpointPose>)> {
    let cam = resolve_active_camera(twin_doc, active_override_id)?;
    let snap = if !cam.fast3d_snapshots.is_empty() {
        if let Some(idx) = cam.fast3d_index
            && idx >= 0
            && let Some(found) = cam.fast3d_snapshots.get(idx as usize)
        {
            Some(found)
        } else {
            cam.fast3d_snapshots.first()
        }
    } else {
        None
    };

    let image_url = snap
        .and_then(|s| {
            s.images
                .iter()
                .map(String::as_str)
                .map(str::trim)
                .find(|u| is_valid_light3d_snapshot_url(u))
        })
        .or_else(|| {
            cam.light3d_prerender_url
                .as_deref()
                .map(str::trim)
                .filter(|u| is_valid_light3d_snapshot_url(u))
        })?;
    let pose_fov = snap
        .and_then(|s| s.viewpoint.as_deref())
        .and_then(parse_fast3d_viewpoint);
    Some((image_url, pose_fov))
}

/// Returns `true` when `twin_doc` has at least one usable Light-3D pre-rendered snapshot image
/// for the active camera (or any camera when no override is supplied).
#[must_use]
pub fn twin_doc_has_valid_light3d_snapshot(
    twin_doc: &TwinSceneDocument,
    active_override_id: Option<&str>,
) -> bool {
    if resolve_active_light3d_snapshot(Some(twin_doc), active_override_id).is_some() {
        return true;
    }
    twin_doc.cameras.iter().any(|cam| {
        cam.fast3d_snapshots
            .iter()
            .any(|s| s.images.iter().any(|u| is_valid_light3d_snapshot_url(u)))
            || cam
                .light3d_prerender_url
                .as_deref()
                .is_some_and(is_valid_light3d_snapshot_url)
    })
}

/// Matches a [`TwinCameraDef`]'s `fast3d_snapshots` index (`0..N`) for a given `preset_id`.
#[must_use]
pub fn match_fast3d_snapshot_index_for_preset(cam: &TwinCameraDef, preset_id: &str) -> Option<i32> {
    if cam.fast3d_snapshots.is_empty() {
        return None;
    }
    let trimmed = preset_id.trim();
    if trimmed.is_empty() {
        return None;
    }
    let preset_entry = cam
        .presets
        .iter()
        .enumerate()
        .find(|(_, p)| p.id == trimmed || (!p.name.is_empty() && p.name == trimmed));

    // 1. Exact snapshot name match against `preset_id` or `preset.name`.
    for (idx, snap) in cam.fast3d_snapshots.iter().enumerate() {
        let sname = snap.name.trim();
        if !sname.is_empty()
            && (sname.eq_ignore_ascii_case(trimmed)
                || preset_entry.is_some_and(|(_, p)| !p.name.is_empty() && sname == p.name.trim()))
        {
            return i32::try_from(idx).ok();
        }
    }

    // 2. Viewpoint pose match within 1.5m tolerance of the target preset's position & target.
    if let Some((preset_idx, preset)) = preset_entry {
        let mut best: Option<(usize, f32)> = None;
        for (idx, snap) in cam.fast3d_snapshots.iter().enumerate() {
            if let Some((pose, _)) = snap.viewpoint.as_deref().and_then(parse_fast3d_viewpoint) {
                let err = dist3(pose.position, preset.position) + dist3(pose.target, preset.target);
                if err <= 3.0 && best.is_none_or(|(_, best_err)| err < best_err) {
                    best = Some((idx, err));
                }
            }
        }
        if let Some((idx, _)) = best {
            return i32::try_from(idx).ok();
        }

        // 3. Fallback to 1:1 ordinal index when snapshots align with preset order.
        if preset_idx < cam.fast3d_snapshots.len() {
            return i32::try_from(preset_idx).ok();
        }
    }

    None
}

/// Resolves a camera's world [`CameraPose`] from `earth_perspective` + `perspective_vector` (`DEF-TWIN-16`).
///
/// Supports both ShanHaiBi encodings:
/// - 3-element `[lon_deg, lat_deg, alt_m]` (when `earth_perspective == true`): converted via
///   WGS84 tangent-plane ENU offset relative to `twin_doc.scene_settings.world_origin` looking
///   downward toward ground beneath the viewpoint.
/// - 6-element `[alpha_rad, beta_rad, radius, tx, ty, tz]`: spherical orbit vector around `[tx, ty, tz]`.
#[must_use]
pub fn resolve_earth_or_vector_pose(
    cam: &TwinCameraDef,
    twin_doc: Option<&TwinSceneDocument>,
) -> Option<CameraPose> {
    let pv = &cam.perspective_vector;
    if pv.len() >= 6 && pv[0..6].iter().all(|v| v.is_finite()) {
        let alpha = pv[0] as f32;
        let beta = (pv[1] as f32).clamp(0.02, PI - 0.02);
        let radius = (pv[2] as f32).abs().clamp(0.1, 10_000_000.0);
        let target = [pv[3] as f32, pv[4] as f32, pv[5] as f32];
        let sin_b = beta.sin();
        let position = [
            target[0] + radius * sin_b * alpha.cos(),
            target[1] + radius * beta.cos(),
            target[2] + radius * sin_b * alpha.sin(),
        ];
        if position.iter().all(|v| v.is_finite()) {
            return Some(CameraPose { position, target });
        }
    }
    if cam.earth_perspective && pv.len() == 3 && pv.iter().all(|v| v.is_finite()) {
        let lon = pv[0];
        let lat = pv[1];
        let alt = pv[2];
        if (-180.0..=180.0).contains(&lon) && (-90.0..=90.0).contains(&lat) {
            let (origin_lon, origin_lat, origin_alt) = twin_doc
                .map(|d| {
                    let wo = &d.scene_settings.world_origin;
                    (wo.lon, wo.lat, wo.alt)
                })
                .unwrap_or((120.0, 30.28, 0.0));
            const METERS_PER_DEG_LAT: f64 = 111_320.0;
            let lat_rad = origin_lat.to_radians();
            let east_m = (lon - origin_lon) * METERS_PER_DEG_LAT * lat_rad.cos();
            let north_m = (lat - origin_lat) * METERS_PER_DEG_LAT;
            let up_m = (alt - origin_alt).max(1.0);
            let pos = [east_m as f32, up_m as f32, (-north_m) as f32];
            let target = [east_m as f32, 0.0, (-north_m - (up_m * 0.25)) as f32];
            if pos.iter().all(|v| v.is_finite()) && target.iter().all(|v| v.is_finite()) {
                return Some(CameraPose {
                    position: pos,
                    target,
                });
            }
        }
    }
    None
}

/// Resolves GPU/raycast projection parameters from `cam`, active `transition`, camera `distance`, and `viewport_wh`.
#[must_use]
pub fn resolve_projection_params(
    cam: Option<&TwinCameraDef>,
    transition: Option<&CameraTransitionState>,
    distance: f32,
    viewport_wh: [f32; 2],
) -> CameraProjectionParams {
    let vw = viewport_wh[0].max(1.0);
    let vh = viewport_wh[1].max(1.0);
    let aspect = (vw / vh).clamp(0.05, 50.0);
    let Some(c) = cam else {
        return CameraProjectionParams {
            aspect,
            ..CameraProjectionParams::default()
        };
    };

    let view_size = if c.view_size.is_finite() {
        c.view_size.clamp(0.01, 2.8)
    } else {
        0.8
    };
    let raw_fov = if let Some(t_fov) = transition.and_then(|t| t.current_fov_deg) {
        t_fov
    } else if matches!(c.kind, TwinCameraKind::Follow | TwinCameraKind::ThirdPerson) {
        c.fov * (view_size / 0.8)
    } else {
        c.fov
    };
    let fov_deg = if raw_fov.is_finite() {
        raw_fov.clamp(1.0, 179.0)
    } else {
        45.0
    };
    let z0 = if c.z_distance[0].is_finite() {
        c.z_distance[0]
    } else {
        0.1
    };
    let z1 = if c.z_distance[1].is_finite() {
        c.z_distance[1]
    } else {
        10_000.0
    };
    let c_near = if c.near.is_finite() { c.near } else { 0.1 };
    let c_far = if c.far.is_finite() { c.far } else { 10_000.0 };
    let near = z0.max(c_near).max(0.01);
    let far_raw = if (c_far - 10_000.0).abs() < 1e-3 && (z1 - 10_000.0).abs() >= 1e-3 {
        z1
    } else if (z1 - 10_000.0).abs() < 1e-3 && (c_far - 10_000.0).abs() >= 1e-3 {
        c_far
    } else {
        z1.min(c_far)
    };
    let mut far = far_raw.max(near + 1.0);
    // Earth-curvature horizon far-clip expansion when `earth_perspective` is enabled (`DEF-TWIN-16`).
    if c.earth_perspective {
        let alt_m = if c.perspective_vector.len() == 3 && c.perspective_vector[2].is_finite() {
            c.perspective_vector[2].abs() as f32
        } else {
            distance.max(10.0)
        };
        const EARTH_RADIUS_M: f32 = 6_378_137.0;
        let horizon_dist = (2.0 * EARTH_RADIUS_M * alt_m + alt_m * alt_m)
            .max(0.0)
            .sqrt();
        if horizon_dist.is_finite() {
            far = far.max((horizon_dist * 1.15).clamp(10_000.0, 5_000_000.0));
        }
    }

    let dist = if distance.is_finite() {
        distance.max(1.0)
    } else {
        18.0
    };
    let ortho_width = c
        .ortho_width
        .filter(|w| w.is_finite() && *w > 0.01)
        .unwrap_or_else(|| (dist * (fov_deg.to_radians() * 0.5).tan() * 2.0 * aspect).max(1.0));

    let ox = if c.screen_offset[0].is_finite() {
        c.screen_offset[0].clamp(-2.0, 2.0)
    } else {
        0.0
    };
    let oy = if c.screen_offset[1].is_finite() {
        c.screen_offset[1].clamp(-2.0, 2.0)
    } else {
        0.0
    };

    CameraProjectionParams {
        is_ortho: c.ortho,
        fov_deg,
        ortho_width,
        near,
        far,
        screen_offset: [ox, oy],
        aspect,
    }
}

/// Computes orthonormal `(right, up, forward)` camera basis vectors from `pose`,
/// guarding against collinear vertical (`±Y`) and zero-length view vectors.
#[must_use]
pub fn camera_basis_from_pose(pose: CameraPose) -> Option<([f32; 3], [f32; 3], [f32; 3])> {
    let raw = sub3(pose.target, pose.position);
    let len_sq = dot3(raw, raw);
    if !len_sq.is_finite() || len_sq < 1e-8 {
        return None;
    }
    let forward = mul3(raw, 1.0 / len_sq.sqrt());
    let world_up = if forward[1].abs() > 0.999 {
        if forward[1] < 0.0 {
            [0.0, 0.0, -1.0]
        } else {
            [0.0, 0.0, 1.0]
        }
    } else {
        [0.0, 1.0, 0.0]
    };
    let right = normalize3(cross3(forward, world_up));
    let up = normalize3(cross3(right, forward));
    Some((right, up, forward))
}

/// Unprojects logical viewport pixel `(x, y)` inside `rect = [x, y, w, h]` into a world-space ray
/// `(origin, dir)` matching both perspective and orthographic [`CameraProjectionParams`] and `screen_offset`.
#[must_use]
pub fn unproject_viewport_ray(
    rect: [f32; 4],
    pose: CameraPose,
    params: &CameraProjectionParams,
    x: f32,
    y: f32,
) -> Option<([f32; 3], [f32; 3])> {
    let vw = rect[2].max(1.0);
    let vh = rect[3].max(1.0);
    let (right, up, forward) = camera_basis_from_pose(pose)?;

    let u_full = ((x - rect[0]) / vw) + params.screen_offset[0];
    let v_full = ((y - rect[1]) / vh) + params.screen_offset[1];
    let ndc_x = (2.0 * u_full) - 1.0;
    let ndc_y = 1.0 - (2.0 * v_full);
    let aspect = (vw / vh).clamp(0.05, 50.0);

    if params.is_ortho {
        let half_w = params.ortho_width.max(0.01) * 0.5;
        let half_h = half_w / aspect;
        let origin = [
            pose.position[0] + right[0] * (ndc_x * half_w) + up[0] * (ndc_y * half_h),
            pose.position[1] + right[1] * (ndc_x * half_w) + up[1] * (ndc_y * half_h),
            pose.position[2] + right[2] * (ndc_x * half_w) + up[2] * (ndc_y * half_h),
        ];
        Some((origin, forward))
    } else {
        let half_tan = (params.fov_deg.clamp(1.0, 179.0).to_radians() * 0.5).tan();
        let raw_dir = [
            forward[0] + right[0] * (ndc_x * half_tan * aspect) + up[0] * (ndc_y * half_tan),
            forward[1] + right[1] * (ndc_x * half_tan * aspect) + up[1] * (ndc_y * half_tan),
            forward[2] + right[2] * (ndc_x * half_tan * aspect) + up[2] * (ndc_y * half_tan),
        ];
        let dir = normalize3(raw_dir);
        if dot3(dir, dir) < 1e-6 {
            return None;
        }
        Some((pose.position, dir))
    }
}

/// Projects a 3D world point into logical viewport coordinates matching [`CameraProjectionParams`].
#[must_use]
pub fn project_world_to_viewport(
    world: [f32; 3],
    pose: CameraPose,
    params: &CameraProjectionParams,
    viewport_wh: [f32; 2],
) -> Option<[f32; 2]> {
    let vw = viewport_wh[0].max(1.0);
    let vh = viewport_wh[1].max(1.0);
    let (right, up, forward) = camera_basis_from_pose(pose)?;
    let rel = sub3(world, pose.position);
    let lx = dot3(rel, right);
    let ly = dot3(rel, up);
    let depth = dot3(rel, forward);
    if depth <= params.near.min(0.05) {
        return None;
    }
    let aspect = (vw / vh).clamp(0.05, 50.0);
    let (ndc_x_full, ndc_y_full) = if params.is_ortho {
        let half_w = params.ortho_width.max(0.01) * 0.5;
        let half_h = half_w / aspect;
        (lx / half_w, ly / half_h)
    } else {
        let half_tan = (params.fov_deg.clamp(1.0, 179.0).to_radians() * 0.5).tan();
        (lx / (depth * half_tan * aspect), ly / (depth * half_tan))
    };
    let ndc_x = ndc_x_full - 2.0 * params.screen_offset[0];
    let ndc_y = ndc_y_full + 2.0 * params.screen_offset[1];
    if !ndc_x.is_finite() || !ndc_y.is_finite() {
        return None;
    }
    Some([(ndc_x + 1.0) * 0.5 * vw, (1.0 - ndc_y) * 0.5 * vh])
}

/// Rotates local half-extents `[hx, hy, hz]` by YXZ Euler `[rx_deg, ry_deg, rz_deg]` into a tight world AABB.
fn rotated_half_extents_yxz(half: [f32; 3], rot_deg: [f32; 3]) -> [f32; 3] {
    let rx = if rot_deg[0].is_finite() {
        rot_deg[0].to_radians()
    } else {
        0.0
    };
    let ry = if rot_deg[1].is_finite() {
        rot_deg[1].to_radians()
    } else {
        0.0
    };
    let rz = if rot_deg[2].is_finite() {
        rot_deg[2].to_radians()
    } else {
        0.0
    };
    if rx.abs() < 1e-4 && ry.abs() < 1e-4 && rz.abs() < 1e-4 {
        return half;
    }
    let (sx, cx) = rx.sin_cos();
    let (sy, cy) = ry.sin_cos();
    let (sz, cz) = rz.sin_cos();
    // R = Ry * Rx * Rz
    let r00 = cy * cz + sy * sx * sz;
    let r01 = -cy * sz + sy * sx * cz;
    let r02 = sy * cx;
    let r10 = cx * sz;
    let r11 = cx * cz;
    let r12 = -sx;
    let r20 = -sy * cz + cy * sx * sz;
    let r21 = sy * sz + cy * sx * cz;
    let r22 = cy * cx;
    [
        (r00.abs() * half[0] + r01.abs() * half[1] + r02.abs() * half[2]).max(0.05),
        (r10.abs() * half[0] + r11.abs() * half[1] + r12.abs() * half[2]).max(0.05),
        (r20.abs() * half[0] + r21.abs() * half[1] + r22.abs() * half[2]).max(0.05),
    ]
}

fn resolve_effective_ground_floor<F>(
    board: &BoardLayerStack,
    wx: f32,
    wz: f32,
    ground_sampler: &mut F,
) -> f32
where
    F: FnMut(f32, f32) -> Option<f32>,
{
    if let Some(sampled_y) = ground_sampler(wx, wz).filter(|y| y.is_finite()) {
        return sampled_y.max(0.0);
    }
    let Some(doc) = &board.twin_scene_doc else {
        return 0.0;
    };
    let mut best_y = 0.0_f32;
    for node in &doc.nodes {
        if !node.visible || node.kind != TwinNodeKind::Terrain {
            continue;
        }
        let Some(TwinNodePayload::Terrain { width, height, .. }) = &node.payload else {
            continue;
        };
        let hx = (width.abs() * 0.5 * node.scale[0].abs().max(0.05)).max(0.5);
        let hz = (height.abs() * 0.5 * node.scale[2].abs().max(0.05)).max(0.5);
        if (wx - node.position[0]).abs() <= hx && (wz - node.position[2]).abs() <= hz {
            best_y = best_y.max(node.position[1].max(0.0));
        }
    }
    best_y
}

/// Builds static solid AABB colliders from visible `TwinSceneNode`s (`collision == true`) and `LayerNode`s.
#[must_use]
pub fn build_scene_colliders(board: &BoardLayerStack) -> Vec<CameraColliderAabb> {
    let paired_layer_ids: std::collections::HashSet<&str> = board
        .twin_scene_doc
        .as_ref()
        .map(|doc| {
            doc.nodes
                .iter()
                .filter_map(|n| match n.extra_props.get("sourceLayerId") {
                    Some(TwinPropValue::Str(sid)) if !sid.is_empty() => Some(sid.as_str()),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default();

    let mut out = Vec::new();
    for layer in &board.layers {
        if layer.hidden || layer.is_whaletwin() || paired_layer_ids.contains(layer.id.as_str()) {
            continue;
        }
        if let Some(ext) = &layer.node_ext
            && (matches!(
                ext.extra_props.get("isRoom"),
                Some(TwinPropValue::Bool(true))
            ) || matches!(
                ext.extra_props.get("collision"),
                Some(TwinPropValue::Bool(false))
            ) || matches!(
                ext.extra_props.get("kitPieceType"),
                Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("ao-region")
            ))
        {
            continue;
        }
        let raw_half = [
            (layer.size[0].abs() * 0.5).max(0.05),
            (layer.size[1].abs() * 0.5).max(0.05),
            (layer.size[2].abs() * 0.5).max(0.05),
        ];
        let rot_deg = [
            layer.style.rotate_x_deg,
            -layer.style.rotation_deg,
            layer.style.rotate_y_deg,
        ];
        let [hx, hy, hz] = rotated_half_extents_yxz(raw_half, rot_deg);
        out.push(CameraColliderAabb {
            id: layer.id.clone(),
            min: [
                layer.center[0] - hx,
                layer.center[1] - hy,
                layer.center[2] - hz,
            ],
            max: [
                layer.center[0] + hx,
                layer.center[1] + hy,
                layer.center[2] + hz,
            ],
        });
    }
    if let Some(twin_doc) = &board.twin_scene_doc {
        let node_map: HashMap<&str, &TwinSceneNode> = twin_doc
            .nodes
            .iter()
            .filter(|n| !n.id.is_empty())
            .map(|n| (n.id.as_str(), n))
            .collect();
        for node in &twin_doc.nodes {
            if !node.visible
                || !node.collision
                || matches!(
                    node.kind,
                    TwinNodeKind::TransformGroup
                        | TwinNodeKind::Terrain
                        | TwinNodeKind::Water
                        | TwinNodeKind::ShallowWater
                        | TwinNodeKind::MaterialBrush
                        | TwinNodeKind::VolumetricCloud
                        | TwinNodeKind::Panorama
                        | TwinNodeKind::ParticleSystem
                        | TwinNodeKind::SpotLight
                        | TwinNodeKind::PointLight
                        | TwinNodeKind::PathAnimation
                        | TwinNodeKind::LayerAnimation
                        | TwinNodeKind::ExplodeAnimation
                        | TwinNodeKind::CarouselAnimation
                )
            {
                continue;
            }
            if matches!(
                node.extra_props.get("isRoom"),
                Some(TwinPropValue::Bool(true))
            ) || matches!(
                node.extra_props.get("kitPieceType"),
                Some(TwinPropValue::Str(s))
                    if s.eq_ignore_ascii_case("ao-region")
                        || s.eq_ignore_ascii_case("ground")
            ) || node.id == "node-ground-default"
            {
                continue;
            }
            let raw_half = v2_node_half_extents(node);
            let mut world_pos = node.position;
            let mut world_rot = node.rotation_deg;
            let mut cur_pid = node.parent_id.as_deref();
            for _ in 0..8 {
                let Some(pid) = cur_pid.filter(|p| !p.is_empty() && *p != node.id) else {
                    break;
                };
                let Some(parent) = node_map.get(pid).copied() else {
                    break;
                };
                world_pos = [
                    parent.position[0] + world_pos[0] * parent.scale[0],
                    parent.position[1] + world_pos[1] * parent.scale[1],
                    parent.position[2] + world_pos[2] * parent.scale[2],
                ];
                world_rot = add3(world_rot, parent.rotation_deg);
                cur_pid = parent.parent_id.as_deref();
            }
            if matches!(
                node.extra_props.get("originAtBase"),
                Some(TwinPropValue::Bool(true))
            ) {
                world_pos[1] += raw_half[1];
            }
            let half = rotated_half_extents_yxz(raw_half, world_rot);
            out.push(CameraColliderAabb {
                id: node.id.clone(),
                min: [
                    world_pos[0] - half[0],
                    world_pos[1] - half[1],
                    world_pos[2] - half[2],
                ],
                max: [
                    world_pos[0] + half[0],
                    world_pos[1] + half[1],
                    world_pos[2] + half[2],
                ],
            });
        }
    }
    out
}

fn v2_node_half_extents(node: &TwinSceneNode) -> [f32; 3] {
    let sx = node.scale[0].abs().max(0.2);
    let sy = node.scale[1].abs().max(0.2);
    let sz = node.scale[2].abs().max(0.2);
    match &node.payload {
        Some(TwinNodePayload::Primitive {
            width,
            height,
            depth,
            radius,
            ..
        }) => {
            if *radius > 0.0 {
                let r = (*radius).max(0.15);
                [r * sx, (height * 0.5).max(r) * sy, r * sz]
            } else {
                [
                    (width * 0.5 * sx).max(0.1),
                    (height * 0.5 * sy).max(0.1),
                    (depth * 0.5 * sz).max(0.1),
                ]
            }
        }
        Some(TwinNodePayload::Terrain { width, height, .. }) => [
            (width.abs() * 0.5 * sx).max(0.5),
            0.25,
            (height.abs() * 0.5 * sz).max(0.5),
        ],
        _ => {
            if let Some(sz_prop) = read_prop_vec3(node, &["aabbSize", "size"]) {
                [
                    (sz_prop[0].abs() * 0.5 * sx).max(0.15),
                    (sz_prop[1].abs() * 0.5 * sy).max(0.15),
                    (sz_prop[2].abs() * 0.5 * sz).max(0.15),
                ]
            } else {
                [sx * 0.5, sy * 0.5, sz * 0.5]
            }
        }
    }
}

/// Resolves the live 3D Editor helper world pose for any [`TwinCameraDef`] (notably resolving
/// `Follow` camera target-relative chase coordinates and `ThirdPerson` avatar chase coordinates).
#[must_use]
pub fn resolve_editor_camera_world_pose(
    cam: &TwinCameraDef,
    board: &BoardLayerStack,
) -> CameraPose {
    resolve_editor_camera_world_pose_with_live(cam, board, None)
}

/// Resolves the live 3D Editor helper world pose for any [`TwinCameraDef`], incorporating live
/// per-frame animated target `(world_position, yaw_rad)` poses when provided.
#[must_use]
pub fn resolve_editor_camera_world_pose_with_live(
    cam: &TwinCameraDef,
    board: &BoardLayerStack,
    live_targets: Option<&HashMap<String, ([f32; 3], f32)>>,
) -> CameraPose {
    let sanitize_pose = |p: CameraPose| -> CameraPose {
        if poses_finite(p) && dist3(p.position, p.target) >= MIN_DISTANCE {
            p
        } else {
            CameraPose::default()
        }
    };
    match cam.kind {
        TwinCameraKind::Follow => {
            let resolved = cam
                .follow_target_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .and_then(|id| live_targets.and_then(|m| m.get(id).copied()))
                .or_else(|| resolve_follow_target(board, cam.follow_target_id.as_deref()));
            let (target_pos, target_yaw_rad) = resolved.unwrap_or_else(|| {
                let t = if cam.pose.target.iter().all(|v| v.is_finite()) {
                    cam.pose.target
                } else {
                    [0.0, 0.0, 0.0]
                };
                (t, 0.0)
            });
            let dist = clamp_opt_range(cam.follow_distance, cam.follow_distance_limits).max(0.5);
            let height =
                clamp_opt_range(cam.follow_height_offset, cam.follow_height_offset_limits);
            let rot_deg = clamp_opt_range(cam.follow_rotation_deg, cam.follow_rotation_limits);
            let sync_target_rot = find_camera_meta_node(board, &cam.id).is_some_and(|n| {
                read_prop_bool(n, &["syncTargetRotation", "sync-target-rotation"], false)
            });
            let total_yaw = if sync_target_rot {
                target_yaw_rad + rot_deg.to_radians()
            } else {
                rot_deg.to_radians()
            };
            let position = [
                target_pos[0] - total_yaw.sin() * dist,
                target_pos[1] + height,
                target_pos[2] - total_yaw.cos() * dist,
            ];
            sanitize_pose(CameraPose {
                position,
                target: target_pos,
            })
        }
        TwinCameraKind::ThirdPerson => {
            let kind = parse_third_person_avatar(cam.preset_avatar.as_deref());
            let meta = find_camera_meta_node(board, &cam.id);
            let model_pos = meta
                .and_then(|n| read_prop_vec3(n, &["modelPosition", "model-position"]))
                .unwrap_or([0.0, default_third_person_initial_y(kind), 0.0]);
            let default_focus_y = match kind {
                ThirdPersonAvatarKind::Robot
                | ThirdPersonAvatarKind::Worker
                | ThirdPersonAvatarKind::Ambulance => 1.5,
                ThirdPersonAvatarKind::BlackCar => 1.3,
                ThirdPersonAvatarKind::HotAirBalloon => 2.0,
            };
            let focus_off = meta
                .and_then(|n| read_prop_vec3(n, &["focusOffset", "focus-offset"]))
                .unwrap_or([0.0, default_focus_y, 0.0]);
            let target = [
                model_pos[0] + focus_off[0],
                model_pos[1].max(0.0) + focus_off[1],
                model_pos[2] + focus_off[2],
            ];
            let dist = clamp_opt_range(cam.follow_distance, cam.follow_distance_limits).max(1.2);
            let height =
                clamp_opt_range(cam.follow_height_offset, cam.follow_height_offset_limits);
            let yaw = initial_third_person_yaw(cam.pose);
            let position = [
                target[0] - yaw.sin() * dist,
                (model_pos[1].max(0.0) + height).max(0.35),
                target[2] - yaw.cos() * dist,
            ];
            sanitize_pose(CameraPose { position, target })
        }
        _ => sanitize_pose(cam.pose),
    }
}

fn initial_third_person_yaw(pose: CameraPose) -> f32 {
    let dx = pose.target[0] - pose.position[0];
    let dz = pose.target[2] - pose.position[2];
    if dx.is_finite() && dz.is_finite() && (dx * dx + dz * dz) > 1e-6 {
        dx.atan2(dz).rem_euclid(TAU)
    } else {
        0.0
    }
}

/// Resolves the stationary / idle [`AvatarRigState`] for a non-active `ThirdPerson` camera in the scene.
#[must_use]
pub fn resolve_stationary_third_person_avatar(
    cam: &TwinCameraDef,
    twin_doc: &TwinSceneDocument,
    time_sec: f32,
) -> AvatarRigState {
    let kind = parse_third_person_avatar(cam.preset_avatar.as_deref());
    let model_pos = find_camera_meta_in_doc(Some(twin_doc), &cam.id)
        .and_then(|n| read_prop_vec3(n, &["modelPosition", "model-position"]))
        .or_else(|| cam.walk_path.first().copied())
        .unwrap_or([0.0, default_third_person_initial_y(kind), 0.0]);
    let safe_t = if time_sec.is_finite() { time_sec } else { 0.0 };
    let bob_y = match kind {
        ThirdPersonAvatarKind::HotAirBalloon => (safe_t * 1.8).sin() * 0.14,
        ThirdPersonAvatarKind::Robot | ThirdPersonAvatarKind::Worker => {
            (safe_t * 1.85).sin() * 0.005
        }
        ThirdPersonAvatarKind::Ambulance | ThirdPersonAvatarKind::BlackCar => 0.0,
    };
    let phase_rad = match kind {
        ThirdPersonAvatarKind::HotAirBalloon | ThirdPersonAvatarKind::Ambulance => {
            (safe_t * 1.4).rem_euclid(TAU)
        }
        _ => 0.0,
    };
    AvatarRigState {
        kind,
        position: [
            if model_pos[0].is_finite() {
                model_pos[0]
            } else {
                0.0
            },
            if model_pos[1].is_finite() {
                model_pos[1].max(0.0)
            } else {
                0.0
            },
            if model_pos[2].is_finite() {
                model_pos[2]
            } else {
                0.0
            },
        ],
        yaw_rad: initial_third_person_yaw(cam.pose),
        speed_mps: 0.0,
        phase_rad,
        bob_y,
        grounded: kind != ThirdPersonAvatarKind::HotAirBalloon || model_pos[1] <= 0.05,
        steer_rad: 0.0,
        pitch_rad: 0.0,
        roll_rad: 0.0,
    }
}

fn resolve_body_motion_with_ground(
    start_center: [f32; 3],
    delta: [f32; 3],
    half_ext: [f32; 3],
    mut vel_y: f32,
    colliders: &[CameraColliderAabb],
    ground_clamp: bool,
    ground_floor_y: f32,
) -> ([f32; 3], f32, bool) {
    const MAX_STEP_UP_M: f32 = 0.38;
    let safe_ground = if ground_floor_y.is_finite() {
        ground_floor_y.max(0.0)
    } else {
        0.0
    };
    if !start_center.iter().all(|v| v.is_finite()) || !delta.iter().all(|v| v.is_finite()) {
        let safe_c = [
            if start_center[0].is_finite() {
                start_center[0]
            } else {
                0.0
            },
            if start_center[1].is_finite() {
                start_center[1]
            } else {
                safe_ground + half_ext[1].max(0.5)
            },
            if start_center[2].is_finite() {
                start_center[2]
            } else {
                0.0
            },
        ];
        return (safe_c, 0.0, false);
    }
    let mut c = start_center;
    let active_colliders: Vec<&CameraColliderAabb> = colliders
        .iter()
        .filter(|box_col| !aabb_overlaps(start_center, half_ext, box_col))
        .collect();
    let mut stepped_up = false;

    let try_step_up = |cand: &mut [f32; 3], box_col: &CameraColliderAabb| -> bool {
        if !ground_clamp {
            return false;
        }
        let foot_y = cand[1] - half_ext[1];
        let step_h = box_col.max[1] - foot_y;
        if !(0.0..=MAX_STEP_UP_M).contains(&step_h) {
            return false;
        }
        let stepped = [cand[0], box_col.max[1] + half_ext[1] + 1e-4, cand[2]];
        if active_colliders
            .iter()
            .any(|other| aabb_overlaps(stepped, half_ext, other))
        {
            return false;
        }
        cand[1] = stepped[1];
        true
    };

    // Axis-separated slide along X -> Z -> Y (with smooth curb/step climbing <= 0.38m).
    c[0] += delta[0];
    for box_col in &active_colliders {
        if aabb_overlaps(c, half_ext, box_col) {
            if try_step_up(&mut c, box_col) {
                stepped_up = true;
            } else if delta[0] > 0.0 {
                c[0] = box_col.min[0] - half_ext[0] - 1e-4;
            } else if delta[0] < 0.0 {
                c[0] = box_col.max[0] + half_ext[0] + 1e-4;
            }
        }
    }

    c[2] += delta[2];
    for box_col in &active_colliders {
        if aabb_overlaps(c, half_ext, box_col) {
            if try_step_up(&mut c, box_col) {
                stepped_up = true;
            } else if delta[2] > 0.0 {
                c[2] = box_col.min[2] - half_ext[2] - 1e-4;
            } else if delta[2] < 0.0 {
                c[2] = box_col.max[2] + half_ext[2] + 1e-4;
            }
        }
    }

    let mut grounded = stepped_up;
    if stepped_up && vel_y < 0.0 {
        vel_y = 0.0;
    }
    c[1] += delta[1];
    for box_col in &active_colliders {
        if aabb_overlaps(c, half_ext, box_col) {
            if delta[1] <= 0.0 {
                c[1] = box_col.max[1] + half_ext[1] + 1e-4;
                vel_y = 0.0;
                grounded = true;
            } else {
                c[1] = box_col.min[1] - half_ext[1] - 1e-4;
                vel_y = 0.0;
            }
        }
    }

    if ground_clamp && c[1] - half_ext[1] <= safe_ground {
        c[1] = safe_ground + half_ext[1];
        if vel_y < 0.0 {
            vel_y = 0.0;
        }
        grounded = true;
    }

    (c, vel_y, grounded)
}

fn aabb_overlaps(center: [f32; 3], half: [f32; 3], box_col: &CameraColliderAabb) -> bool {
    (center[0] + half[0]) > box_col.min[0]
        && (center[0] - half[0]) < box_col.max[0]
        && (center[1] + half[1]) > box_col.min[1]
        && (center[1] - half[1]) < box_col.max[1]
        && (center[2] + half[2]) > box_col.min[2]
        && (center[2] - half[2]) < box_col.max[2]
}

fn find_camera_meta_in_doc<'a>(
    doc: Option<&'a TwinSceneDocument>,
    camera_id: &str,
) -> Option<&'a TwinSceneNode> {
    let d = doc?;
    let meta_id = format!("__cam_meta_{camera_id}");
    d.nodes.iter().find(|n| n.id == meta_id)
}

fn find_walk_patrol_in_doc<'a>(
    doc: Option<&'a TwinSceneDocument>,
    camera_id: &str,
) -> Option<&'a TwinSceneNode> {
    let d = doc?;
    d.nodes.iter().find(|n| {
        matches!(
            n.extra_props.get("kitPieceType"),
            Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("walk-patrol")
        ) && matches!(
            n.extra_props
                .get("cameraId")
                .or_else(|| n.extra_props.get("camera-id")),
            Some(TwinPropValue::Str(cid)) if cid == camera_id
        )
    })
}

fn find_camera_meta_node<'a>(
    board: &'a BoardLayerStack,
    camera_id: &str,
) -> Option<&'a TwinSceneNode> {
    find_camera_meta_in_doc(board.twin_scene_doc.as_ref(), camera_id)
}

fn find_walk_patrol_node<'a>(
    board: &'a BoardLayerStack,
    camera_id: &str,
) -> Option<&'a TwinSceneNode> {
    find_walk_patrol_in_doc(board.twin_scene_doc.as_ref(), camera_id)
}

fn read_prop_vec3(node: &TwinSceneNode, keys: &[&str]) -> Option<[f32; 3]> {
    for key in keys {
        match node.extra_props.get(*key) {
            Some(TwinPropValue::Vec3(v)) if v.iter().all(|c| c.is_finite()) => return Some(*v),
            Some(TwinPropValue::FloatList(vals)) if vals.len() >= 3 => {
                let v = [vals[0] as f32, vals[1] as f32, vals[2] as f32];
                if v.iter().all(|c| c.is_finite()) {
                    return Some(v);
                }
            }
            _ => {}
        }
    }
    None
}

fn read_prop_bool(node: &TwinSceneNode, keys: &[&str], default_val: bool) -> bool {
    for key in keys {
        match node.extra_props.get(*key) {
            Some(TwinPropValue::Bool(b)) => return *b,
            Some(TwinPropValue::Int(i)) => return *i != 0,
            Some(TwinPropValue::Str(s)) => {
                let norm = s.trim().to_ascii_lowercase();
                if matches!(norm.as_str(), "true" | "1") {
                    return true;
                }
                if matches!(norm.as_str(), "false" | "0") {
                    return false;
                }
            }
            _ => {}
        }
    }
    default_val
}

fn read_prop_f32(node: &TwinSceneNode, keys: &[&str], default_val: f32) -> f32 {
    for key in keys {
        match node.extra_props.get(*key) {
            Some(TwinPropValue::Float(v)) if v.is_finite() => return *v as f32,
            Some(TwinPropValue::Int(i)) => return *i as f32,
            Some(TwinPropValue::Str(s)) => {
                if let Ok(parsed) = s.trim().parse::<f32>()
                    && parsed.is_finite()
                {
                    return parsed;
                }
            }
            _ => {}
        }
    }
    default_val
}

fn resolve_follow_target(
    board: &BoardLayerStack,
    target_id: Option<&str>,
) -> Option<([f32; 3], f32)> {
    let id = target_id.map(str::trim).filter(|s| !s.is_empty())?;
    if let Some(twin_doc) = &board.twin_scene_doc {
        if let Some(node) = twin_doc.nodes.iter().find(|n| n.id == id && n.visible) {
            return Some((node.position, node.rotation_deg[1].to_radians()));
        }
        if let Some(cam) = twin_doc.cameras.iter().find(|c| c.id == id) {
            let dir = sub3(cam.pose.target, cam.pose.position);
            let yaw = if dir[0] * dir[0] + dir[2] * dir[2] > 1e-6 {
                dir[0].atan2(dir[2])
            } else {
                0.0
            };
            let pos = if cam.kind == TwinCameraKind::ThirdPerson {
                let kind = parse_third_person_avatar(cam.preset_avatar.as_deref());
                find_camera_meta_in_doc(Some(twin_doc), &cam.id)
                    .and_then(|n| read_prop_vec3(n, &["modelPosition", "model-position"]))
                    .unwrap_or([
                        cam.pose.target[0],
                        default_third_person_initial_y(kind),
                        cam.pose.target[2],
                    ])
            } else {
                cam.pose.position
            };
            return Some((pos, yaw));
        }
    }
    board
        .layers
        .iter()
        .find(|l| l.id == id && !l.hidden)
        .map(|l| (l.center, l.style.rotation_deg.to_radians()))
}

fn walk_path_total_length(path: &[[f32; 3]]) -> f32 {
    if path.len() < 2 {
        return 0.0;
    }
    let mut total = 0.0_f32;
    for pair in path.windows(2) {
        total += dist3(pair[0], pair[1]);
    }
    total
}

fn sample_walk_path(path: &[[f32; 3]], distance_m: f32) -> [f32; 3] {
    if path.is_empty() {
        return [0.0; 3];
    }
    if path.len() == 1 {
        return path[0];
    }
    let mut accum = 0.0_f32;
    let seg_count = path.len() - 1;
    for i in 0..seg_count {
        let seg_len = dist3(path[i], path[i + 1]);
        if seg_len < 1e-6 {
            continue;
        }
        if distance_m <= accum + seg_len || i + 1 == seg_count {
            let u = ((distance_m - accum) / seg_len).clamp(0.0, 1.0);
            if path.len() == 2 {
                return lerp3(path[0], path[1], u);
            }
            let p0 = if i == 0 {
                sub3(mul3(path[0], 2.0), path[1])
            } else {
                path[i - 1]
            };
            let p1 = path[i];
            let p2 = path[i + 1];
            let p3 = if i + 2 >= path.len() {
                sub3(mul3(path[i + 1], 2.0), path[i])
            } else {
                path[i + 2]
            };
            return catmull_rom(p0, p1, p2, p3, u);
        }
        accum += seg_len;
    }
    *path.last().unwrap_or(&path[0])
}

fn catmull_rom(p0: [f32; 3], p1: [f32; 3], p2: [f32; 3], p3: [f32; 3], t: f32) -> [f32; 3] {
    let t2 = t * t;
    let t3 = t2 * t;
    let mut out = [0.0_f32; 3];
    for i in 0..3 {
        out[i] = 0.5
            * ((2.0 * p1[i])
                + (-p0[i] + p2[i]) * t
                + (2.0 * p0[i] - 5.0 * p1[i] + 4.0 * p2[i] - p3[i]) * t2
                + (-p0[i] + 3.0 * p1[i] - 3.0 * p2[i] + p3[i]) * t3);
    }
    out
}

fn hash_walk_path(path: &[[f32; 3]]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325 ^ (path.len() as u64);
    for pt in path {
        for v in pt {
            h ^= u64::from(v.to_bits());
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
    }
    h
}

fn clamp_opt_range(val: f32, range: Option<[f32; 2]>) -> f32 {
    if let Some([a, b]) = range
        && a.is_finite()
        && b.is_finite()
    {
        val.clamp(a.min(b), a.max(b))
    } else {
        val
    }
}

fn poses_approx_equal(a: CameraPose, b: CameraPose) -> bool {
    dist3(a.position, b.position) < 1e-4 && dist3(a.target, b.target) < 1e-4
}

fn poses_finite(p: CameraPose) -> bool {
    p.position.into_iter().chain(p.target).all(f32::is_finite)
}

fn add3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

fn sub3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn mul3(a: [f32; 3], s: f32) -> [f32; 3] {
    [a[0] * s, a[1] * s, a[2] * s]
}

fn dot3(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn len3(a: [f32; 3]) -> f32 {
    dot3(a, a).sqrt()
}

fn dist3(a: [f32; 3], b: [f32; 3]) -> f32 {
    len3(sub3(a, b))
}

fn normalize3(a: [f32; 3]) -> [f32; 3] {
    let l = len3(a);
    if l < 1e-6 || !l.is_finite() {
        [0.0, 0.0, 0.0]
    } else {
        [a[0] / l, a[1] / l, a[2] / l]
    }
}

fn lerp3(a: [f32; 3], b: [f32; 3], t: f32) -> [f32; 3] {
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

/// Ensures `FRAC_PI_2` remains referenced cleanly without warnings if unused in some target configs.
const _: f32 = FRAC_PI_2;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        BoardSettings, LayerNode, SceneView, TwinCameraCollision, TwinCameraLimits, TwinNodeKind,
        TwinSceneSettings, TwinSkySettings, WidgetCategory, WidgetConfig, WidgetStyle,
    };

    fn board_with_camera(cam: TwinCameraDef) -> BoardLayerStack {
        let settings = TwinSceneSettings {
            main_camera_id: Some(cam.id.clone()),
            ..TwinSceneSettings::default()
        };
        BoardLayerStack {
            id: "b1".into(),
            name: "3D".into(),
            view: SceneView::Scene,
            camera: cam.pose,
            settings: BoardSettings::default(),
            layers: Vec::new(),
            twin_scene_doc: Some(TwinSceneDocument {
                schema_version: 2,
                scene_settings: settings,
                sky: TwinSkySettings::default(),
                cameras: vec![cam],
                ..TwinSceneDocument::default()
            }),
        }
    }

    #[test]
    fn resolves_projection_clip_ortho_and_screen_offset() {
        let cam = TwinCameraDef {
            ortho: true,
            ortho_width: Some(24.0),
            near: 0.1,
            far: 10_000.0,
            z_distance: [2.0, 2500.0],
            screen_offset: [0.15, -0.1],
            ..TwinCameraDef::default()
        };

        let params = resolve_projection_params(Some(&cam), None, 20.0, [1280.0, 720.0]);
        assert!(params.is_ortho);
        assert!((params.ortho_width - 24.0).abs() < 1e-5);
        assert!((params.near - 2.0).abs() < 1e-5);
        assert!((params.far - 2500.0).abs() < 1e-5);
        assert_eq!(params.screen_offset, [0.15, -0.1]);

        let world = [3.0, 1.5, -2.0];
        let pt = project_world_to_viewport(world, cam.pose, &params, [1280.0, 720.0]).unwrap();
        let (ro, rd) =
            unproject_viewport_ray([0.0, 0.0, 1280.0, 720.0], cam.pose, &params, pt[0], pt[1])
                .unwrap();
        let rel = sub3(world, ro);
        let perp = sub3(rel, mul3(rd, dot3(rel, rd)));
        assert!(
            len3(perp) < 1e-3,
            "ortho ray must pass through projected point: {perp:?}"
        );
    }

    #[test]
    fn arc_rotate_enforces_limits_inertia_auto_rotate_and_wheel_fov() {
        let mut cam = TwinCameraDef {
            limits: TwinCameraLimits {
                min_radius: 5.0,
                max_radius: 25.0,
                min_beta_deg: 15.0,
                max_beta_deg: 60.0,
                min_alpha_deg: -360.0,
                max_alpha_deg: 360.0,
            },
            ..TwinCameraDef::default()
        };
        cam.auto_rotate.enabled = true;
        cam.auto_rotate.speed = 0.5;
        let board = board_with_camera(cam.clone());
        let mut solver = CameraSolverState::new(cam.pose);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);

        solver.apply_orbit_impulse(0.2, 4.0, Some(&cam));
        solver.apply_wheel_delta(5000.0, Some(&cam));
        let r = dist3(solver.pose.position, solver.pose.target);
        assert!((4.99..=25.01).contains(&r));
        let beta_deg = ((solver.pose.position[1] - solver.pose.target[1]) / r)
            .clamp(-1.0, 1.0)
            .acos()
            .to_degrees();
        assert!(
            (14.5..=60.5).contains(&beta_deg),
            "beta clamped: {beta_deg}"
        );

        let pos_before = solver.pose.position;
        let out = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 0.5,
                user_interacting: false,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        assert!(
            dist3(out.pose.position, pos_before) > 0.05,
            "auto-rotate + inertia must advance pose"
        );

        cam.wheel_fov = true;
        solver.apply_wheel_delta(-200.0, Some(&cam));
        let out_fov = solver.step(&board, &CameraInputSnapshot::default(), [1280.0, 720.0]);
        assert!(out_fov.projection.fov_deg < 45.0);
    }

    #[test]
    fn fly_to_interpolates_pose_and_fov_and_emits_reached_once() {
        let mut cam = TwinCameraDef::default();
        cam.presets.push(TwinCameraPresetView {
            id: "p1".into(),
            name: "近景".into(),
            position: [0.0, 5.0, 10.0],
            target: [0.0, 1.0, 0.0],
            duration_sec: 1.0,
            fov: Some(30.0),
            rotation_deg: None,
        });
        let board = board_with_camera(cam.clone());
        let mut solver = CameraSolverState::new(cam.pose);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);
        let start_ev =
            solver.start_fly_to("cam-main".into(), &cam.presets[0], None, None, Some(&cam));
        assert!(start_ev.is_empty());

        let mid = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 0.25,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        // t = 0.25 -> smoothstep(0.25) = 0.15625; 45 + (30 - 45) * 0.15625 = 42.65625
        assert!((mid.projection.fov_deg - 42.65625).abs() < 0.2);
        assert!(matches!(
            mid.events.as_slice(),
            [CameraSolverEvent::CameraChanged { commit: false, .. }]
        ));

        let mut end = mid;
        let mut reached_count = 0_usize;
        for _ in 0..4 {
            end = solver.step(
                &board,
                &CameraInputSnapshot {
                    dt_sec: 0.25,
                    ..CameraInputSnapshot::default()
                },
                [1280.0, 720.0],
            );
            reached_count += end
                .events
                .iter()
                .filter(|e| {
                    matches!(
                        e,
                        CameraSolverEvent::PresetViewReached { preset_id, .. } if preset_id == "p1"
                    )
                })
                .count();
        }
        assert!((end.projection.fov_deg - 30.0).abs() < 1e-4);
        assert_eq!(reached_count, 1);
    }

    #[test]
    fn walk_spline_handles_under_two_waypoints_and_emits_finished() {
        let cam_short = TwinCameraDef {
            kind: TwinCameraKind::Walk,
            walk_path: vec![[1.0, 1.8, 1.0]],
            ..TwinCameraDef::default()
        };
        let board_short = board_with_camera(cam_short.clone());
        let mut solver_short = CameraSolverState::new(cam_short.pose);
        solver_short.sync_with_document(
            board_short.twin_scene_doc.as_ref(),
            board_short.camera,
            true,
        );
        let out_short = solver_short.step(
            &board_short,
            &CameraInputSnapshot {
                dt_sec: 0.1,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        assert!(poses_finite(out_short.pose));
        assert!(
            !out_short
                .events
                .iter()
                .any(|e| matches!(e, CameraSolverEvent::WalkPatrolFinished { .. }))
        );

        let cam = TwinCameraDef {
            kind: TwinCameraKind::Walk,
            speed: 10.0,
            walk_path: vec![
                [0.0, 1.8, 0.0],
                [5.0, 1.8, 0.0],
                [10.0, 1.8, 5.0],
                [10.0, 1.8, 10.0],
            ],
            ..TwinCameraDef::default()
        };
        let board = board_with_camera(cam.clone());
        let mut solver = CameraSolverState::new(cam.pose);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);
        let mut finished_count = 0_usize;
        for _ in 0..40 {
            let out = solver.step(
                &board,
                &CameraInputSnapshot {
                    dt_sec: 0.1,
                    ..CameraInputSnapshot::default()
                },
                [1280.0, 720.0],
            );
            assert!(poses_finite(out.pose));
            finished_count += out
                .events
                .iter()
                .filter(|e| matches!(e, CameraSolverEvent::WalkPatrolFinished { .. }))
                .count();
        }
        assert_eq!(finished_count, 1);
        assert!(dist3(solver.pose.position, [10.0, 1.8, 10.0]) < 0.1);
    }

    #[test]
    fn fps_gravity_jump_and_wall_collision_slide() {
        let cam = TwinCameraDef {
            kind: TwinCameraKind::Fps,
            speed: 6.0,
            pose: CameraPose {
                position: [0.0, 1.53, 5.0],
                target: [0.0, 1.53, 0.0],
            },
            collision: Some(TwinCameraCollision {
                enabled: true,
                size: [0.8, 1.8, 0.8],
                gravity: true,
                jump: true,
                lock_pointer: true,
            }),
            ..TwinCameraDef::default()
        };
        let mut board = board_with_camera(cam.clone());
        board.layers.push(LayerNode {
            id: "wall".into(),
            name: "Wall".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::ThreeD,
            preset_id: Some("3d-cube".into()),
            center: [0.0, 1.5, 2.0],
            size: [6.0, 3.0, 1.0],
            color: [0.5, 0.5, 0.5],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        });

        let mut solver = CameraSolverState::new(cam.pose);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);

        // Jump upward and walk toward wall at Z = 2.5 (box Z in [1.5, 2.5]).
        let out_jump = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 0.05,
                jump_pressed: true,
                forward: true,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        assert!(out_jump.pose.position[1] > 1.53, "jump should lift FPS eye");

        for _ in 0..30 {
            let out = solver.step(
                &board,
                &CameraInputSnapshot {
                    dt_sec: 0.05,
                    forward: true,
                    ..CameraInputSnapshot::default()
                },
                [1280.0, 720.0],
            );
            assert!(
                out.pose.position[2] >= 2.89,
                "wall collider should block penetration: {}",
                out.pose.position[2]
            );
            assert!(
                out.pose.position[1] >= 1.52,
                "ground Y=0 must prevent falling through"
            );
        }
    }

    #[test]
    fn follow_tracks_node_and_falls_back_cleanly_when_deleted() {
        let cam = TwinCameraDef {
            kind: TwinCameraKind::Follow,
            follow_target_id: Some("truck-1".into()),
            follow_distance: 10.0,
            follow_height_offset: 4.0,
            ..TwinCameraDef::default()
        };
        let mut board = board_with_camera(cam.clone());
        if let Some(doc) = board.twin_scene_doc.as_mut() {
            doc.nodes.push(TwinSceneNode {
                id: "truck-1".into(),
                name: "Truck".into(),
                kind: TwinNodeKind::Primitive,
                position: [20.0, 0.0, 15.0],
                ..TwinSceneNode::default()
            });
        }
        let mut solver = CameraSolverState::new(cam.pose);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);
        let mut out1 = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 0.1,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        for _ in 0..9 {
            out1 = solver.step(
                &board,
                &CameraInputSnapshot {
                    dt_sec: 0.1,
                    ..CameraInputSnapshot::default()
                },
                [1280.0, 720.0],
            );
        }
        assert!(dist3(out1.pose.target, [20.0, 0.0, 15.0]) < 1.0);

        // Delete target node -> graceful fallback without panic/NaN.
        if let Some(doc) = board.twin_scene_doc.as_mut() {
            doc.nodes.clear();
        }
        let out2 = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 0.2,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        assert!(poses_finite(out2.pose));
        assert!(dist3(out2.pose.target, [20.0, 0.0, 15.0]) < 1.0);
    }

    #[test]
    fn parses_all_five_third_person_presets_and_cesium_override() {
        assert_eq!(
            parse_third_person_avatar(Some("机器人(第3人称)")),
            ThirdPersonAvatarKind::Robot
        );
        assert_eq!(
            parse_third_person_avatar(Some("救护车(第3人称)")),
            ThirdPersonAvatarKind::Ambulance
        );
        assert_eq!(
            parse_third_person_avatar(Some("黑色轿车(第3人称)")),
            ThirdPersonAvatarKind::BlackCar
        );
        assert_eq!(
            parse_third_person_avatar(Some("热气球(第3人称)")),
            ThirdPersonAvatarKind::HotAirBalloon
        );
        assert_eq!(
            parse_third_person_avatar(Some("工作人员(第3人称)")),
            ThirdPersonAvatarKind::Worker
        );

        let cam = TwinCameraDef {
            kind: TwinCameraKind::ThirdPerson,
            preset_avatar: Some("热气球(第3人称)".into()),
            ..TwinCameraDef::default()
        };
        let mut board = board_with_camera(cam.clone());
        let doc = board
            .twin_scene_doc
            .as_ref()
            .expect("board_with_camera populates twin_scene_doc");
        let stationary_av = resolve_stationary_third_person_avatar(&cam, doc, 0.0);
        assert!(
            (stationary_av.position[1] - DEFAULT_BALLOON_INITIAL_ALTITUDE_M).abs() <= 1e-4,
            "hot air balloon should spawn at default airborne altitude, got {}",
            stationary_av.position[1]
        );
        assert!(
            !stationary_av.grounded,
            "hot air balloon spawned airborne should not report grounded"
        );

        let mut solver = CameraSolverState::new(cam.pose);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);
        let out_tp = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 0.1,
                forward: true,
                up: true,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        let av = out_tp.avatar.expect("third person avatar rig expected");
        assert_eq!(av.kind, ThirdPersonAvatarKind::HotAirBalloon);
        assert!(
            av.position[1] > DEFAULT_BALLOON_INITIAL_ALTITUDE_M,
            "hot air balloon should ascend above initial altitude {} with up input, got {}",
            DEFAULT_BALLOON_INITIAL_ALTITUDE_M,
            av.position[1]
        );
        let out_down = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 0.25,
                down: true,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        let av_down = out_down.avatar.expect("third person avatar rig expected");
        assert!(
            av_down.position[1] < av.position[1],
            "hot air balloon should descend with down input"
        );

        if let Some(doc) = board.twin_scene_doc.as_mut() {
            doc.scene_settings.use_cesium_camera = true;
        }
        let cesium_pose = CameraPose {
            position: [120.0, 45.0, -80.0],
            target: [10.0, 0.0, 0.0],
        };
        solver.cesium_override_pose = Some(cesium_pose);
        let out_cesium = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 0.1,
                forward: true,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        assert_eq!(out_cesium.pose, cesium_pose);
        assert!(out_cesium.avatar.is_none());
    }

    #[test]
    fn cesium_camera_persists_interactive_navigation_when_no_override_active() {
        let cam = TwinCameraDef {
            id: "cam-cesium".into(),
            kind: TwinCameraKind::Cesium,
            pose: CameraPose {
                position: [20.0, 15.0, 20.0],
                target: [0.0, 0.0, 0.0],
            },
            ..TwinCameraDef::default()
        };
        let board = board_with_camera(cam.clone());
        let mut solver = CameraSolverState::new(cam.pose);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);
        assert!(solver.cesium_override_pose.is_none());

        solver.apply_orbit_impulse(0.35, -0.15, Some(&cam));
        solver.apply_pan_delta(12.0, -8.0, Some(&cam));
        solver.apply_wheel_delta(-180.0, Some(&cam));
        let navigated_pose = solver.pose;
        assert!(
            !poses_approx_equal(navigated_pose, cam.pose),
            "interactive orbit/pan/wheel must move Cesium camera pose"
        );

        let out = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 0.05,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        assert!(
            poses_approx_equal(out.pose, navigated_pose),
            "Cesium step must preserve interactive pose when cesium_override_pose is None"
        );
    }

    #[test]
    fn sync_with_document_preserves_navigated_pose_and_initial_preset() {
        let mut cam = TwinCameraDef {
            id: "cam-main".into(),
            initial_preset_id: Some("p-init".into()),
            pose: CameraPose {
                position: [15.0, 10.0, 15.0],
                target: [0.0, 0.0, 0.0],
            },
            ..TwinCameraDef::default()
        };
        let preset_pose = CameraPose {
            position: [-8.0, 4.0, -12.0],
            target: [1.0, 2.0, 3.0],
        };
        cam.presets.push(TwinCameraPresetView {
            id: "p-init".into(),
            name: "初始".into(),
            position: preset_pose.position,
            target: preset_pose.target,
            duration_sec: 0.5,
            fov: Some(32.0),
            rotation_deg: None,
        });
        let board = board_with_camera(cam.clone());
        let mut solver = CameraSolverState::new(board.camera);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);
        assert_eq!(solver.pose, preset_pose);
        assert!(solver.has_fov_override());

        // Second sync with unchanged board_pose must keep initial_preset_id pose and FOV.
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, false);
        assert_eq!(solver.pose, preset_pose);
        assert!(solver.has_fov_override());

        // Orbit/pan/step moves camera; subsequent sync with unchanged board_pose must NOT snap back.
        solver.apply_orbit_impulse(0.35, -0.1, Some(&cam));
        solver.apply_pan_delta(20.0, -10.0, Some(&cam));
        let navigated_pose = solver.pose;
        assert_ne!(navigated_pose, preset_pose);
        assert_ne!(navigated_pose, board.camera);

        let stepped = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 0.05,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        let after_step_pose = stepped.pose;
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, false);
        assert_eq!(solver.pose, after_step_pose);
    }

    #[test]
    fn fps_and_walk_orbit_impulse_rotates_target_in_place_without_moving_position() {
        for kind in [TwinCameraKind::Fps, TwinCameraKind::Walk] {
            let cam = TwinCameraDef {
                kind,
                pose: CameraPose {
                    position: [0.0, 1.6, 4.0],
                    target: [0.0, 1.6, -6.0],
                },
                ..TwinCameraDef::default()
            };
            let mut solver = CameraSolverState::new(cam.pose);
            solver.apply_orbit_impulse(0.25, -0.3, Some(&cam));
            assert_eq!(solver.pose.position, [0.0, 1.6, 4.0]);
            assert!(
                solver.pose.target[0] > 0.5,
                "positive yaw impulse should turn target right (+X)"
            );
            assert!(
                solver.pose.target[1] > 1.6,
                "negative dy pitch impulse should pitch target upward (+Y) past ArcRotate max_beta"
            );

            // Extreme pitch should clamp cleanly inside [-1.52, 1.52] without NaN.
            solver.apply_orbit_impulse(0.0, -10.0, Some(&cam));
            assert_eq!(solver.pose.position, [0.0, 1.6, 4.0]);
            assert!(poses_finite(solver.pose));
            assert!(solver.pose.target[1] > 1.6);
        }
    }

    #[test]
    fn fly_to_retains_preset_fov_after_settle_and_resets_on_camera_or_doc_fov_change() {
        let mut cam1 = TwinCameraDef {
            id: "cam-1".into(),
            fov: 45.0,
            wheel_fov: false,
            initial_preset_id: None,
            ..TwinCameraDef::default()
        };
        cam1.presets.push(TwinCameraPresetView {
            id: "preset-zoom".into(),
            name: "特写".into(),
            position: [-14.0, 12.0, -10.0],
            target: [0.0, 1.0, 0.0],
            duration_sec: 0.4,
            fov: Some(25.0),
            rotation_deg: None,
        });
        let cam2 = TwinCameraDef {
            id: "cam-2".into(),
            fov: 60.0,
            ..TwinCameraDef::default()
        };
        let mut board = board_with_camera(cam1.clone());
        board
            .twin_scene_doc
            .as_mut()
            .expect("doc")
            .cameras
            .push(cam2.clone());

        let mut solver = CameraSolverState::new(cam1.pose);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);
        assert!(!solver.has_fov_override());

        solver.start_fly_to(
            "cam-1".into(),
            &cam1.presets[0],
            None,
            Some(0.4),
            Some(&cam1),
        );
        for _ in 0..3 {
            let _ = solver.step(
                &board,
                &CameraInputSnapshot {
                    dt_sec: 0.2,
                    ..CameraInputSnapshot::default()
                },
                [1280.0, 720.0],
            );
        }
        assert!(solver.transition.is_none());
        assert!(solver.has_fov_override());
        assert!((solver.projection.fov_deg - 25.0).abs() < 1e-4);

        // Additional steps and unchanged document sync must retain preset fov 25.0.
        let post_settle = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 0.05,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        assert!((post_settle.projection.fov_deg - 25.0).abs() < 1e-4);
        assert!(solver.has_fov_override());

        // Changing document cam1.fov clears override.
        if let Some(doc) = board.twin_scene_doc.as_mut() {
            doc.cameras[0].fov = 55.0;
        }
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, false);
        assert!(!solver.has_fov_override());

        // Switching camera clears override as well.
        solver.start_fly_to(
            "cam-1".into(),
            &cam1.presets[0],
            None,
            Some(0.0),
            Some(&cam1),
        );
        assert!(solver.has_fov_override());
        assert!((solver.projection.fov_deg - 25.0).abs() < 1e-4);
        solver.switch_camera(board.twin_scene_doc.as_ref(), "cam-2", cam2.pose);
        assert!(!solver.has_fov_override());
        assert_eq!(solver.active_camera_id.as_deref(), Some("cam-2"));
    }

    #[test]
    fn follow_view_size_scales_framing_fov() {
        let cam_default = TwinCameraDef {
            kind: TwinCameraKind::Follow,
            fov: 45.0,
            view_size: 0.8,
            ..TwinCameraDef::default()
        };
        let cam_narrow = TwinCameraDef {
            view_size: 0.4,
            ..cam_default.clone()
        };
        let cam_wide = TwinCameraDef {
            view_size: 1.6,
            ..cam_default.clone()
        };
        let p_def = resolve_projection_params(Some(&cam_default), None, 10.0, [1280.0, 720.0]);
        let p_narrow = resolve_projection_params(Some(&cam_narrow), None, 10.0, [1280.0, 720.0]);
        let p_wide = resolve_projection_params(Some(&cam_wide), None, 10.0, [1280.0, 720.0]);
        assert!((p_def.fov_deg - 45.0).abs() < 1e-4);
        assert!((p_narrow.fov_deg - 22.5).abs() < 1e-4);
        assert!((p_wide.fov_deg - 90.0).abs() < 1e-4);
    }

    #[test]
    fn resolve_projection_far_handles_z_distance_and_explicit_far() {
        let cam_4200 = TwinCameraDef {
            z_distance: [1.5, 4200.0],
            ..TwinCameraDef::default()
        };
        let cam_25000 = TwinCameraDef {
            z_distance: [1.0, 25_000.0],
            ..TwinCameraDef::default()
        };
        let cam_explicit_far = TwinCameraDef {
            far: 500.0,
            ..TwinCameraDef::default()
        };
        let cam_both = TwinCameraDef {
            far: 500.0,
            z_distance: [1.5, 4200.0],
            ..TwinCameraDef::default()
        };
        assert!(
            (resolve_projection_params(Some(&cam_4200), None, 10.0, [1280.0, 720.0]).far - 4200.0)
                .abs()
                < 1e-3
        );
        assert!(
            (resolve_projection_params(Some(&cam_25000), None, 10.0, [1280.0, 720.0]).far
                - 25_000.0)
                .abs()
                < 1e-3
        );
        assert!(
            (resolve_projection_params(Some(&cam_explicit_far), None, 10.0, [1280.0, 720.0]).far
                - 500.0)
                .abs()
                < 1e-3
        );
        assert!(
            (resolve_projection_params(Some(&cam_both), None, 10.0, [1280.0, 720.0]).far - 500.0)
                .abs()
                < 1e-3
        );
    }

    #[test]
    fn sync_with_document_activates_changed_main_camera_id_and_keeps_explicit_switch_sticky() {
        let cam_arc = TwinCameraDef {
            id: "cam-main".into(),
            kind: TwinCameraKind::ArcRotate,
            ..TwinCameraDef::default()
        };
        let cam_walk = TwinCameraDef {
            id: "cam-walk".into(),
            kind: TwinCameraKind::Walk,
            walk_path: vec![[0.0, 1.8, 0.0], [10.0, 1.8, 0.0]],
            ..TwinCameraDef::default()
        };
        let cam_fps = TwinCameraDef {
            id: "cam-fps".into(),
            kind: TwinCameraKind::Fps,
            ..TwinCameraDef::default()
        };
        let mut board = board_with_camera(cam_arc.clone());
        {
            let doc = board.twin_scene_doc.as_mut().expect("doc");
            doc.cameras.push(cam_walk);
            doc.cameras.push(cam_fps);
        }

        let mut solver = CameraSolverState::new(board.camera);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);
        assert_eq!(solver.active_camera_id.as_deref(), Some("cam-main"));

        // Switching doc.scene_settings.main_camera_id activates the new main camera.
        board
            .twin_scene_doc
            .as_mut()
            .expect("doc")
            .scene_settings
            .main_camera_id = Some("cam-walk".into());
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, false);
        assert_eq!(solver.active_camera_id.as_deref(), Some("cam-walk"));

        // Explicit switch_camera stays sticky across unrelated sync_with_document calls.
        solver.switch_camera(
            board.twin_scene_doc.as_ref(),
            "cam-fps",
            CameraPose::default(),
        );
        assert_eq!(solver.active_camera_id.as_deref(), Some("cam-fps"));
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, false);
        assert_eq!(solver.active_camera_id.as_deref(), Some("cam-fps"));

        // Another main_camera_id change overrides again.
        board
            .twin_scene_doc
            .as_mut()
            .expect("doc")
            .scene_settings
            .main_camera_id = Some("cam-main".into());
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, false);
        assert_eq!(solver.active_camera_id.as_deref(), Some("cam-main"));
    }

    #[test]
    fn start_walk_patrol_loops_continuously_and_restarts_from_zero() {
        let cam = TwinCameraDef {
            id: "cam-walk".into(),
            kind: TwinCameraKind::Walk,
            speed: 5.0,
            walk_path: vec![[0.0, 1.8, 0.0], [10.0, 1.8, 0.0]],
            ..TwinCameraDef::default()
        };
        let board = board_with_camera(cam.clone());
        let mut solver = CameraSolverState::new(cam.pose);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);

        // Exhaust initial non-looping patrol.
        for _ in 0..30 {
            let _ = solver.step(
                &board,
                &CameraInputSnapshot {
                    dt_sec: 0.1,
                    ..CameraInputSnapshot::default()
                },
                [1280.0, 720.0],
            );
        }
        assert!(!solver.walk_patrol.active);

        // Restart with loop_patrol = true: wraps distance_m and never stops.
        solver.start_walk_patrol(Some("cam-walk"), true);
        assert!(solver.walk_patrol.active);
        assert!(solver.walk_patrol.loop_patrol);
        assert!((solver.walk_patrol.distance_m - 0.0).abs() < 1e-6);

        let mut finished_events = 0_usize;
        let mut min_x = f32::INFINITY;
        let mut max_x = f32::NEG_INFINITY;
        for _ in 0..50 {
            let out = solver.step(
                &board,
                &CameraInputSnapshot {
                    dt_sec: 0.1,
                    ..CameraInputSnapshot::default()
                },
                [1280.0, 720.0],
            );
            min_x = min_x.min(out.pose.position[0]);
            max_x = max_x.max(out.pose.position[0]);
            finished_events += out
                .events
                .iter()
                .filter(|e| matches!(e, CameraSolverEvent::WalkPatrolFinished { .. }))
                .count();
        }
        assert!(solver.walk_patrol.active);
        assert_eq!(finished_events, 0);
        assert!(max_x > 8.0 && min_x < 2.0);
    }

    #[test]
    fn fps_camera_starts_at_eye_height_moves_with_key_w_and_jumps_on_space() {
        let cam = TwinCameraDef {
            id: "cam-fps".into(),
            kind: TwinCameraKind::Fps,
            speed: 5.0,
            pose: CameraPose {
                position: [0.0, 1.7, 5.0],
                target: [0.0, 1.7, 0.0],
            },
            collision: Some(TwinCameraCollision {
                enabled: true,
                size: [0.8, 1.8, 0.8],
                gravity: true,
                jump: true,
                lock_pointer: false,
            }),
            ..TwinCameraDef::default()
        };
        let board = board_with_camera(cam.clone());
        let mut solver = CameraSolverState::new(cam.pose);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);

        let start_z = solver.pose.position[2];
        for _ in 0..25 {
            let _ = solver.step(
                &board,
                &CameraInputSnapshot {
                    dt_sec: 0.02,
                    forward: true,
                    ..CameraInputSnapshot::default()
                },
                [1280.0, 720.0],
            );
        }
        assert!(
            solver.pose.position[2] < start_z - 1.5,
            "KeyW must move FPS camera forward"
        );
        assert!(solver.grounded, "FPS camera must settle grounded on floor");

        let pre_jump_y = solver.pose.position[1];
        let out_jump = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 0.02,
                jump_pressed: true,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        assert!(
            out_jump.pose.position[1] > pre_jump_y + 0.05,
            "Space jump must apply JUMP_IMPULSE_MPS and raise eye Y"
        );
        assert!(
            out_jump
                .events
                .iter()
                .any(|e| matches!(e, CameraSolverEvent::CameraChanged { .. }))
        );
    }

    #[test]
    fn tier5_adversarial_camera_nan_collision_zero_walk_spline_and_zero_fly_to() {
        // 1. ThirdPerson with NaN pose/ray origin + wall collider remains finite
        let wall_layer = LayerNode {
            id: "wall-1".into(),
            name: "Wall".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::ThreeD,
            preset_id: Some("3d-cube".into()),
            center: [0.0, 1.0, 0.0],
            size: [4.0, 3.0, 1.0],
            color: [0.5, 0.5, 0.5],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };
        let tp_cam = TwinCameraDef {
            id: "cam-tp".into(),
            kind: TwinCameraKind::ThirdPerson,
            collision: Some(TwinCameraCollision {
                enabled: true,
                size: [0.8, 1.8, 0.8],
                gravity: true,
                jump: false,
                lock_pointer: false,
            }),
            ..TwinCameraDef::default()
        };
        let mut board = board_with_camera(tp_cam.clone());
        board.layers.push(wall_layer);
        let mut solver = CameraSolverState::new(CameraPose {
            position: [f32::NAN, 2.0, 5.0],
            target: [0.0, 1.0, 0.0],
        });
        solver.avatar = Some(AvatarRigState {
            kind: ThirdPersonAvatarKind::Robot,
            position: [f32::NAN, 0.0, 2.0],
            ..AvatarRigState::default()
        });
        let out_tp = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 0.02,
                forward: true,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        assert!(poses_finite(out_tp.pose));
        assert!(
            unproject_viewport_ray(
                [0.0, 0.0, 1280.0, 720.0],
                CameraPose {
                    position: [f32::NAN, 0.0, 0.0],
                    target: [0.0, 0.0, 0.0],
                },
                &out_tp.projection,
                640.0,
                360.0,
            )
            .is_none()
        );

        // 2. Zero-length WalkSpline does not NaN or divide by zero
        let zero_walk = TwinCameraDef {
            id: "cam-walk-zero".into(),
            kind: TwinCameraKind::Walk,
            walk_path: vec![[1.0, 1.8, 2.0], [1.0, 1.8, 2.0]],
            ..TwinCameraDef::default()
        };
        let walk_board = board_with_camera(zero_walk.clone());
        let mut walk_solver = CameraSolverState::new(zero_walk.pose);
        walk_solver.sync_with_document(walk_board.twin_scene_doc.as_ref(), walk_board.camera, true);
        let out_walk = walk_solver.step(
            &walk_board,
            &CameraInputSnapshot {
                dt_sec: 0.1,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        assert!(poses_finite(out_walk.pose));
        assert!(!walk_solver.walk_patrol.active);

        // 3. fly_to with duration = 0.0 settles immediately and emits PresetViewReached once
        let mut fly_cam = TwinCameraDef::default();
        fly_cam.presets.push(TwinCameraPresetView {
            id: "instant".into(),
            name: "Instant".into(),
            position: [4.0, 5.0, 6.0],
            target: [1.0, 0.0, -1.0],
            duration_sec: 0.0,
            fov: Some(33.0),
            rotation_deg: None,
        });
        let fly_board = board_with_camera(fly_cam.clone());
        let mut fly_solver = CameraSolverState::new(fly_cam.pose);
        let evs = fly_solver.start_fly_to(
            "cam-main".into(),
            &fly_cam.presets[0],
            None,
            Some(0.0),
            Some(&fly_cam),
        );
        assert!(
            evs.iter()
                .any(|e| matches!(e, CameraSolverEvent::PresetViewReached { .. }))
        );
        assert_eq!(fly_solver.pose.position, [4.0, 5.0, 6.0]);
        assert!(fly_solver.transition.is_none());
        let _ = fly_board;
    }

    #[test]
    fn third_person_avatar_maps_all_five_official_presets() {
        assert_eq!(
            parse_third_person_avatar(Some("robot")),
            ThirdPersonAvatarKind::Robot
        );
        assert_eq!(
            parse_third_person_avatar(Some("ambulance")),
            ThirdPersonAvatarKind::Ambulance
        );
        assert_eq!(
            parse_third_person_avatar(Some("sedan-black")),
            ThirdPersonAvatarKind::BlackCar
        );
        assert_eq!(
            parse_third_person_avatar(Some("balloon")),
            ThirdPersonAvatarKind::HotAirBalloon
        );
        assert_eq!(
            parse_third_person_avatar(Some("staff")),
            ThirdPersonAvatarKind::Worker
        );
    }

    #[test]
    fn follow_camera_interactive_drag_clamps_limits_and_respects_sync_target_rotation_false() {
        let cam = TwinCameraDef {
            id: "cam-follow-drag".into(),
            kind: TwinCameraKind::Follow,
            follow_target_id: Some("car-1".into()),
            follow_distance: 10.0,
            follow_height_offset: 3.0,
            follow_height_offset_limits: Some([1.0, 8.0]),
            follow_rotation_deg: 0.0,
            follow_rotation_limits: Some([-45.0, 45.0]),
            panning_speed: 2.0,
            ..TwinCameraDef::default()
        };
        let mut board = board_with_camera(cam);
        if let Some(doc) = board.twin_scene_doc.as_mut() {
            doc.nodes.push(TwinSceneNode {
                id: "car-1".into(),
                kind: TwinNodeKind::Primitive,
                visible: true,
                position: [0.0, 0.0, 0.0],
                rotation_deg: [0.0, 90.0, 0.0],
                ..TwinSceneNode::default()
            });
            doc.nodes.push(TwinSceneNode {
                id: "__cam_meta_cam-follow-drag".into(),
                kind: TwinNodeKind::TransformGroup,
                visible: false,
                extra_props: std::collections::BTreeMap::from([(
                    "syncTargetRotation".to_owned(),
                    TwinPropValue::Bool(false),
                )]),
                ..TwinSceneNode::default()
            });
        }

        let mut solver = CameraSolverState::new(CameraPose::default());
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);

        // Large drag + pan should clamp rotation to [-45, 45] and height to [1, 8].
        // With syncTargetRotation = false, target's 90° yaw is ignored so -45° rotation places camera at (+X, +Y, -Z).
        let mut out = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 0.25,
                orbit_delta: [400.0, 400.0],
                pan_delta: [0.0, 200.0],
                user_interacting: true,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        for _ in 0..5 {
            out = solver.step(
                &board,
                &CameraInputSnapshot {
                    dt_sec: 0.25,
                    ..CameraInputSnapshot::default()
                },
                [1280.0, 720.0],
            );
        }
        assert!(poses_finite(out.pose));
        assert!(
            out.pose.position[0] > 4.0,
            "expected clamped -45° yaw -> +X, got {:?}",
            out.pose.position
        );
        assert!(out.pose.position[1] <= 8.05 && out.pose.position[1] >= 7.5);
        assert!(
            out.pose.position[2] < -4.0,
            "expected ignored target yaw -> -Z, got {:?}",
            out.pose.position
        );
    }

    #[test]
    fn walk_camera_patrol_respects_sync_rotation_false_and_frame_subrange() {
        let cam = TwinCameraDef {
            id: "cam-walk-sub".into(),
            kind: TwinCameraKind::Walk,
            speed: 5.0,
            pose: CameraPose {
                position: [0.0, 2.0, 0.0],
                target: [0.0, 2.0, 10.0],
            },
            walk_path: vec![[0.0, 2.0, 0.0], [10.0, 2.0, 0.0]],
            ..TwinCameraDef::default()
        };
        let mut board = board_with_camera(cam);
        if let Some(doc) = board.twin_scene_doc.as_mut() {
            doc.nodes.push(TwinSceneNode {
                id: "patrol-cam-walk-sub".into(),
                kind: TwinNodeKind::TransformGroup,
                visible: true,
                extra_props: std::collections::BTreeMap::from([
                    (
                        "kitPieceType".to_owned(),
                        TwinPropValue::Str("walk-patrol".into()),
                    ),
                    (
                        "cameraId".to_owned(),
                        TwinPropValue::Str("cam-walk-sub".into()),
                    ),
                    ("syncRotation".to_owned(), TwinPropValue::Bool(false)),
                    ("startFrame".to_owned(), TwinPropValue::Float(20.0)),
                    ("endFrame".to_owned(), TwinPropValue::Float(60.0)),
                    ("totalFrames".to_owned(), TwinPropValue::Float(100.0)),
                ]),
                ..TwinSceneNode::default()
            });
        }

        let mut solver = CameraSolverState::new(CameraPose {
            position: [0.0, 2.0, 0.0],
            target: [0.0, 2.0, 10.0],
        });
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);

        // First small step starts at start_ratio (0.2 -> x=2.0) and finishes at end_ratio (0.6 -> x=6.0)
        let first = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 0.01,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        assert!((first.pose.position[0] - 2.05).abs() < 0.05);
        // syncRotation=false preserves the +Z look offset of +10.0
        assert!((first.pose.target[2] - (first.pose.position[2] + 10.0)).abs() < 1e-4);

        let mut finished = false;
        for _ in 0..20 {
            let out = solver.step(
                &board,
                &CameraInputSnapshot {
                    dt_sec: 0.1,
                    ..CameraInputSnapshot::default()
                },
                [1280.0, 720.0],
            );
            if out
                .events
                .iter()
                .any(|e| matches!(e, CameraSolverEvent::WalkPatrolFinished { .. }))
            {
                finished = true;
                assert!((out.pose.position[0] - 6.0).abs() < 0.05);
            }
        }
        assert!(
            finished,
            "expected walk patrol to stop at endFrame=60 (x=6.0)"
        );
    }

    #[test]
    fn sync_with_document_never_rolls_back_active_orbit_or_coasting_echoes() {
        let mut cam = TwinCameraDef {
            id: "cam-main".into(),
            kind: TwinCameraKind::ArcRotate,
            ..TwinCameraDef::default()
        };
        cam.inertia.rotation_damping_x = 0.9;
        cam.inertia.rotation_damping_y = 0.9;
        let board = board_with_camera(cam.clone());
        let mut solver = CameraSolverState::new(board.camera);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);

        // Step 1: User orbits twice: Pose 1 -> Pose 2.
        solver.apply_orbit_impulse(0.08, 0.02, Some(&cam));
        let pose_1 = solver.pose;
        solver.apply_orbit_impulse(0.08, 0.02, Some(&cam));
        let pose_2 = solver.pose;
        assert!(!poses_approx_equal(pose_1, pose_2));
        assert!(solver.has_active_inertia());

        // Stale echo of Pose 1 arriving during an active drag must NOT roll back Pose 2.
        solver.sync_with_document_preserving_gesture(
            board.twin_scene_doc.as_ref(),
            pose_1,
            false,
            true,
        );
        assert!(poses_approx_equal(solver.pose, pose_2));
        assert!(solver.has_active_inertia());

        // After mouse-up, inertia advances Pose 2 -> Pose 3; a delayed echo of Pose 2 must NOT
        // snap backward or cancel inertia.
        let step_out = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 1.0 / 60.0,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        let pose_3 = step_out.pose;
        assert!(!poses_approx_equal(pose_2, pose_3));
        solver.sync_with_document_preserving_gesture(
            board.twin_scene_doc.as_ref(),
            pose_2,
            false,
            false,
        );
        assert!(poses_approx_equal(solver.pose, pose_3));
        assert!(solver.has_active_inertia());

        // Genuine external pose change (e.g. `定位` or Inspector edit) still applies immediately.
        let external_pose = CameraPose {
            position: [0.0, 14.0, 12.0],
            target: [0.0, 0.0, 0.0],
        };
        solver.sync_with_document_preserving_gesture(
            board.twin_scene_doc.as_ref(),
            external_pose,
            false,
            false,
        );
        assert!(poses_approx_equal(solver.pose, external_pose));
        assert!(!solver.has_active_inertia());
    }

    #[test]
    fn fast3d_viewpoint_parsing_and_preset_matching_cover_json_pipe_and_proximity() {
        let (pose_pipe, fov_pipe) =
            parse_fast3d_viewpoint("12.5,24.0,-18.0|0.0,1.5,0.0|48.0").expect("pipe viewpoint");
        assert_eq!(pose_pipe.position, [12.5, 24.0, -18.0]);
        assert_eq!(pose_pipe.target, [0.0, 1.5, 0.0]);
        assert_eq!(fov_pipe, Some(48.0));

        let (pose_json, fov_json) = parse_fast3d_viewpoint(
            r#"{"position":[100.0, 80.0, 60.0],"target":[10.0, 0.0, -5.0],"fov":42.5}"#,
        )
        .expect("json viewpoint");
        assert_eq!(pose_json.position, [100.0, 80.0, 60.0]);
        assert_eq!(pose_json.target, [10.0, 0.0, -5.0]);
        assert_eq!(fov_json, Some(42.5));

        assert!(parse_fast3d_viewpoint("1,1,1|1,1,1|45").is_none());

        let cam = TwinCameraDef {
            id: "cam-bird".to_owned(),
            fast3d_index: Some(1),
            fast3d_snapshots: vec![
                TwinFast3dSnapshot {
                    name: "正门全景".to_owned(),
                    images: vec!["/snap/front.webp".to_owned()],
                    viewpoint: Some("0,30,50|0,0,0|45".to_owned()),
                },
                TwinFast3dSnapshot {
                    name: "鸟瞰视角B".to_owned(),
                    images: vec!["/snap/bird-b.webp".to_owned()],
                    viewpoint: Some("80,120,90|10,0,-5|40".to_owned()),
                },
            ],
            presets: vec![
                TwinCameraPresetView {
                    id: "p-front".to_owned(),
                    name: "正门全景".to_owned(),
                    position: [0.0, 30.0, 50.0],
                    target: [0.0, 0.0, 0.0],
                    ..TwinCameraPresetView::default()
                },
                TwinCameraPresetView {
                    id: "p-close-pose".to_owned(),
                    name: "园区高空".to_owned(),
                    position: [80.4, 120.2, 89.8],
                    target: [10.1, 0.0, -5.0],
                    ..TwinCameraPresetView::default()
                },
            ],
            ..TwinCameraDef::default()
        };

        // Name match (`正门全景` -> index 0) and pose proximity match (`p-close-pose` -> index 1).
        assert_eq!(
            match_fast3d_snapshot_index_for_preset(&cam, "p-front"),
            Some(0)
        );
        assert_eq!(
            match_fast3d_snapshot_index_for_preset(&cam, "p-close-pose"),
            Some(1)
        );

        let doc = TwinSceneDocument {
            cameras: vec![cam],
            ..TwinSceneDocument::default()
        };
        let (active_url, locked_vp) =
            resolve_active_light3d_snapshot(Some(&doc), Some("cam-bird")).expect("active snap");
        assert_eq!(active_url, "/snap/bird-b.webp");
        let (locked_pose, locked_fov) = locked_vp.expect("locked viewpoint");
        assert_eq!(locked_pose.position, [80.0, 120.0, 90.0]);
        assert_eq!(locked_fov, Some(40.0));
    }

    #[test]
    fn ortho_camera_with_explicit_width_zooms_on_wheel_and_inertia() {
        let mut cam = TwinCameraDef {
            ortho: true,
            ortho_width: Some(24.0),
            ..TwinCameraDef::default()
        };
        cam.inertia.zoom_inertia = 0.85;
        let mut board = board_with_camera(cam.clone());
        let mut solver = CameraSolverState::new(board.camera);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);

        solver.apply_wheel_delta(-200.0, Some(&cam));
        let out_zoom_in = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 1.0 / 60.0,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        assert!(out_zoom_in.projection.is_ortho);
        assert!(
            out_zoom_in.projection.ortho_width < 24.0,
            "negative wheel dy must shrink ortho_width: {}",
            out_zoom_in.projection.ortho_width
        );

        let mid_w = out_zoom_in.projection.ortho_width;
        let out_inertia = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 1.0 / 60.0,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );
        assert!(
            out_inertia.projection.ortho_width < mid_w,
            "zoom inertia must continue shrinking ortho_width"
        );

        // Positive wheel dy zooms out (grows ortho_width).
        for _ in 0..5 {
            solver.apply_wheel_delta(200.0, Some(&cam));
        }
        let out_zoom_out = solver.step(&board, &CameraInputSnapshot::default(), [1280.0, 720.0]);
        assert!(out_zoom_out.projection.ortho_width > 24.0);

        // Explicit document ortho_width edit clears the interactive override.
        if let Some(doc) = board.twin_scene_doc.as_mut() {
            doc.cameras[0].ortho_width = Some(36.0);
        }
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, false);
        let out_doc_reset = solver.step(&board, &CameraInputSnapshot::default(), [1280.0, 720.0]);
        assert!((out_doc_reset.projection.ortho_width - 36.0).abs() < 1e-4);
    }

    #[test]
    fn sync_with_document_preserves_settled_wheel_pose_against_delayed_echo() {
        let mut cam = TwinCameraDef {
            id: "cam-main".into(),
            kind: TwinCameraKind::ArcRotate,
            ..TwinCameraDef::default()
        };
        cam.inertia.zoom_inertia = 0.0;
        let board = board_with_camera(cam.clone());
        let mut solver = CameraSolverState::new(board.camera);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);

        solver.apply_wheel_delta(-120.0, Some(&cam));
        let pose_after_first = solver.pose;
        solver.apply_wheel_delta(-120.0, Some(&cam));
        let pose_settled = solver.pose;
        assert!(!poses_approx_equal(pose_after_first, pose_settled));
        assert!(!solver.has_active_inertia());

        // Advance one idle frame; recent_engine_poses must keep the 1.0s settling TTL.
        let _ = solver.step(
            &board,
            &CameraInputSnapshot {
                dt_sec: 1.0 / 60.0,
                ..CameraInputSnapshot::default()
            },
            [1280.0, 720.0],
        );

        // Delayed echo of earlier wheel pose arriving after inertia settled must NOT snap backward.
        solver.sync_with_document_preserving_gesture(
            board.twin_scene_doc.as_ref(),
            pose_after_first,
            false,
            false,
        );
        assert!(poses_approx_equal(solver.pose, pose_settled));

        // Genuine external pose (e.g. framing/inspector edit) still applies immediately.
        let external_pose = CameraPose {
            position: [0.0, 14.0, 12.0],
            target: [0.0, 0.0, 0.0],
        };
        solver.sync_with_document_preserving_gesture(
            board.twin_scene_doc.as_ref(),
            external_pose,
            false,
            false,
        );
        assert!(poses_approx_equal(solver.pose, external_pose));
    }

    #[test]
    fn wheel_delta_around_pivot_focuses_and_zooms_around_selected_model_center() {
        let mut cam = TwinCameraDef {
            id: "cam-main".into(),
            kind: TwinCameraKind::ArcRotate,
            ..TwinCameraDef::default()
        };
        cam.limits.min_radius = 0.5;
        cam.limits.max_radius = 500.0;
        let initial = CameraPose {
            position: [11.0, 8.5, 13.0],
            target: [0.0, 0.7, 0.0],
        };
        let mut solver = CameraSolverState::new(initial);
        let pivot = [-8.0_f32, 1.5, 6.0];
        let initial_cam_dist = dist3(solver.pose.position, pivot);
        let initial_tgt_dist = dist3(solver.pose.target, pivot);

        // Zoom in toward the off-center selected model.
        for _ in 0..8 {
            solver.apply_wheel_delta_around_pivot(-120.0, Some(pivot), Some(&cam));
        }
        let zoomed_in_cam_dist = dist3(solver.pose.position, pivot);
        let zoomed_in_tgt_dist = dist3(solver.pose.target, pivot);
        assert!(
            zoomed_in_cam_dist < initial_cam_dist * 0.4,
            "camera should dolly substantially closer to pivot ({zoomed_in_cam_dist} vs {initial_cam_dist})"
        );
        assert!(
            zoomed_in_tgt_dist < initial_tgt_dist * 0.05,
            "camera target should converge onto selected model center ({zoomed_in_tgt_dist})"
        );

        // Zoom out while keeping the selected model as the center.
        solver.apply_wheel_delta_around_pivot(120.0, Some(pivot), Some(&cam));
        let zoomed_out_cam_dist = dist3(solver.pose.position, pivot);
        assert!(
            zoomed_out_cam_dist > zoomed_in_cam_dist * 1.1,
            "zooming out should pull back away from selected model center"
        );
        assert!(
            dist3(solver.pose.target, pivot) <= zoomed_in_tgt_dist + 1e-4,
            "zooming out must keep camera target centered on selected model"
        );
    }

    #[test]
    fn fly_to_easing_supports_all_four_curves_and_parses_chinese_labels() {
        assert_eq!(FlyToEasing::from_str_opt(Some("无")), FlyToEasing::None);
        assert_eq!(
            FlyToEasing::from_str_opt(Some("指数进入")),
            FlyToEasing::EaseIn
        );
        assert_eq!(
            FlyToEasing::from_str_opt(Some("指数离开")),
            FlyToEasing::EaseOut
        );
        assert_eq!(
            FlyToEasing::from_str_opt(Some("指数进入并离开")),
            FlyToEasing::EaseInOut
        );
        assert_eq!(FlyToEasing::from_str_opt(None), FlyToEasing::EaseOut);

        assert!((FlyToEasing::None.eval(0.25) - 0.25).abs() < 1e-4);
        assert!(FlyToEasing::EaseIn.eval(0.25) < 0.25);
        assert!(FlyToEasing::EaseOut.eval(0.25) > 0.75);
        assert!((FlyToEasing::EaseInOut.eval(0.5) - 0.5).abs() < 1e-4);
    }

    #[test]
    fn follow_defaults_sync_target_rotation_false_and_tracks_third_person_camera() {
        let mut cam_tp = TwinCameraDef {
            id: "cam-tp-1".into(),
            kind: TwinCameraKind::ThirdPerson,
            preset_avatar: Some("机器人(第3人称)".into()),
            pose: CameraPose {
                position: [0.0, 4.0, -6.0],
                target: [12.0, 1.5, -8.0],
            },
            ..TwinCameraDef::default()
        };
        cam_tp.follow_distance = 6.0;
        let cam_follow = TwinCameraDef {
            id: "cam-follow-2".into(),
            kind: TwinCameraKind::Follow,
            follow_target_id: Some("cam-tp-1".into()),
            follow_distance: 10.0,
            follow_height_offset: 10.0,
            follow_rotation_deg: 180.0,
            ..TwinCameraDef::default()
        };
        let mut board = board_with_camera(cam_follow.clone());
        if let Some(doc) = board.twin_scene_doc.as_mut() {
            doc.cameras.push(cam_tp);
            doc.nodes.push(TwinSceneNode {
                id: "__cam_meta_cam-tp-1".into(),
                kind: TwinNodeKind::TransformGroup,
                visible: false,
                extra_props: std::collections::BTreeMap::from([(
                    "modelPosition".to_owned(),
                    TwinPropValue::Vec3([12.0, 0.0, -8.0]),
                )]),
                ..TwinSceneNode::default()
            });
            doc.nodes.push(TwinSceneNode {
                id: "rotated-box".into(),
                kind: TwinNodeKind::Primitive,
                visible: true,
                position: [0.0, 0.0, 0.0],
                rotation_deg: [0.0, 90.0, 0.0],
                ..TwinSceneNode::default()
            });
        }
        let mut solver = CameraSolverState::new(cam_follow.pose);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);
        let out = solver.step(&board, &CameraInputSnapshot::default(), [1280.0, 720.0]);
        assert!(
            dist3(out.pose.target, [12.0, 0.0, -8.0]) < 1e-3,
            "follow camera must resolve ThirdPerson avatar modelPosition when targeted, got {:?}",
            out.pose.target
        );

        // Verify Follow default syncTargetRotation is FALSE even without __cam_meta node.
        if let Some(doc) = board.twin_scene_doc.as_mut() {
            doc.cameras[0].follow_target_id = Some("rotated-box".into());
            doc.cameras[0].follow_rotation_deg = 0.0;
        }
        let out2 = solver.step(&board, &CameraInputSnapshot::default(), [1280.0, 720.0]);
        assert!(
            out2.pose.position[0].abs() < 1e-3 && out2.pose.position[2] < -5.0,
            "default sync_target_rot=false must ignore target 90deg yaw, got {:?}",
            out2.pose.position
        );
    }

    #[test]
    fn third_person_respects_model_position_focus_offset_vertical_speed_and_radial_lock() {
        let mut cam = TwinCameraDef {
            id: "cam-tp-custom".into(),
            kind: TwinCameraKind::ThirdPerson,
            preset_avatar: Some("机器人(第3人称)".into()),
            follow_distance: 6.0,
            follow_height_offset: 3.0,
            angular_speed: 1.0,
            ..TwinCameraDef::default()
        };
        cam.collision = Some(TwinCameraCollision {
            enabled: false,
            gravity: false,
            jump: false,
            lock_pointer: false,
            size: [0.4, 2.0, 0.4],
        });
        let mut board = board_with_camera(cam.clone());
        if let Some(doc) = board.twin_scene_doc.as_mut() {
            doc.nodes.push(TwinSceneNode {
                id: "__cam_meta_cam-tp-custom".into(),
                kind: TwinNodeKind::TransformGroup,
                visible: false,
                extra_props: std::collections::BTreeMap::from([
                    (
                        "modelPosition".to_owned(),
                        TwinPropValue::Vec3([5.0, 0.0, -4.0]),
                    ),
                    (
                        "focusOffset".to_owned(),
                        TwinPropValue::Vec3([1.0, 2.5, 0.0]),
                    ),
                    ("radialLock".to_owned(), TwinPropValue::Bool(true)),
                    ("verticalAngularSpeed".to_owned(), TwinPropValue::Float(4.0)),
                ]),
                ..TwinSceneNode::default()
            });
        }

        let mut solver = CameraSolverState::new(cam.pose);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);
        let out = solver.step(&board, &CameraInputSnapshot::default(), [1280.0, 720.0]);
        let av = out.avatar.expect("third person avatar");
        assert!((av.position[0] - 5.0).abs() < 1e-4 && (av.position[2] + 4.0).abs() < 1e-4);
        assert!(
            dist3(out.pose.target, [6.0, 2.5, -4.0]) < 1e-3,
            "focusOffset [1, 2.5, 0] must shift target to [6, 2.5, -4], got {:?}",
            out.pose.target
        );

        let before_dist = dist3(solver.pose.position, solver.pose.target);
        solver.apply_wheel_delta(-240.0, Some(&cam));
        let out_locked = solver.step(&board, &CameraInputSnapshot::default(), [1280.0, 720.0]);
        let after_dist = dist3(out_locked.pose.position, out_locked.pose.target);
        assert!(
            (after_dist - before_dist).abs() < 1e-3,
            "radialLock=true must block thirdPerson zoom changes"
        );
    }

    #[test]
    fn third_person_orbit_persists_and_scales_with_angular_and_vertical_speeds() {
        let make_board = |ang_speed: f32, vert_speed: f32| {
            let mut cam = TwinCameraDef {
                id: "cam-tp-orbit".into(),
                kind: TwinCameraKind::ThirdPerson,
                preset_avatar: Some("机器人(第3人称)".into()),
                follow_distance: 6.0,
                follow_height_offset: 3.0,
                angular_speed: ang_speed,
                ..TwinCameraDef::default()
            };
            cam.collision = Some(TwinCameraCollision {
                enabled: false,
                gravity: false,
                jump: false,
                lock_pointer: false,
                size: [0.4, 2.0, 0.4],
            });
            let mut board = board_with_camera(cam);
            if let Some(doc) = board.twin_scene_doc.as_mut() {
                doc.nodes.push(TwinSceneNode {
                    id: "__cam_meta_cam-tp-orbit".into(),
                    kind: TwinNodeKind::TransformGroup,
                    visible: false,
                    extra_props: std::collections::BTreeMap::from([(
                        "verticalAngularSpeed".to_owned(),
                        TwinPropValue::Float(f64::from(vert_speed)),
                    )]),
                    ..TwinSceneNode::default()
                });
            }
            board
        };

        let board_slow = make_board(1.0, 1.0);
        let board_fast = make_board(3.0, 4.0);
        let cam_slow = board_slow.twin_scene_doc.as_ref().unwrap().cameras[0].clone();
        let cam_fast = board_fast.twin_scene_doc.as_ref().unwrap().cameras[0].clone();

        let mut s_slow = CameraSolverState::new(cam_slow.pose);
        s_slow.sync_with_document(board_slow.twin_scene_doc.as_ref(), board_slow.camera, true);
        let base_slow = s_slow.step(
            &board_slow,
            &CameraInputSnapshot::default(),
            [1280.0, 720.0],
        );

        let mut s_fast = CameraSolverState::new(cam_fast.pose);
        s_fast.sync_with_document(board_fast.twin_scene_doc.as_ref(), board_fast.camera, true);
        let base_fast = s_fast.step(
            &board_fast,
            &CameraInputSnapshot::default(),
            [1280.0, 720.0],
        );

        let drag = CameraInputSnapshot {
            orbit_delta: [60.0, 40.0],
            dt_sec: 1.0 / 60.0,
            user_interacting: true,
            ..Default::default()
        };
        let drag_slow = s_slow.step(&board_slow, &drag, [1280.0, 720.0]);
        let drag_fast = s_fast.step(&board_fast, &drag, [1280.0, 720.0]);

        let dy_slow = drag_slow.pose.position[1] - base_slow.pose.position[1];
        let dy_fast = drag_fast.pose.position[1] - base_fast.pose.position[1];
        assert!(
            dy_fast > dy_slow * 2.5,
            "verticalAngularSpeed=4 must raise camera faster than 1: fast={dy_fast}, slow={dy_slow}"
        );
        let dxz_slow = ((drag_slow.pose.position[0] - base_slow.pose.position[0]).powi(2)
            + (drag_slow.pose.position[2] - base_slow.pose.position[2]).powi(2))
        .sqrt();
        let dxz_fast = ((drag_fast.pose.position[0] - base_fast.pose.position[0]).powi(2)
            + (drag_fast.pose.position[2] - base_fast.pose.position[2]).powi(2))
        .sqrt();
        assert!(
            dxz_fast > dxz_slow * 2.0,
            "angular_speed=3 must orbit XZ faster than 1: fast={dxz_fast}, slow={dxz_slow}"
        );

        // Next idle frame must continue converging cleanly rather than snapping back to initial pose.
        let idle = CameraInputSnapshot {
            dt_sec: 1.0 / 60.0,
            ..Default::default()
        };
        let after_idle = s_fast.step(&board_fast, &idle, [1280.0, 720.0]);
        assert!(after_idle.pose.position[1] > drag_fast.pose.position[1]);
    }

    #[test]
    fn walk_patrol_preserves_loop_prop_when_walk_path_changes() {
        let mut cam = TwinCameraDef {
            id: "cam-walk-loop".into(),
            kind: TwinCameraKind::Walk,
            walk_path: vec![[0.0, 2.0, 0.0], [10.0, 2.0, 0.0]],
            ..TwinCameraDef::default()
        };
        let mut board = board_with_camera(cam.clone());
        board
            .twin_scene_doc
            .as_mut()
            .unwrap()
            .nodes
            .push(TwinSceneNode {
                id: "patrol-1".into(),
                kind: TwinNodeKind::TransformGroup,
                parent_id: Some("cam-walk-loop".into()),
                extra_props: std::collections::BTreeMap::from([
                    (
                        "kitPieceType".to_owned(),
                        TwinPropValue::Str("walk-patrol".into()),
                    ),
                    (
                        "cameraId".to_owned(),
                        TwinPropValue::Str("cam-walk-loop".into()),
                    ),
                    ("playAnimation".to_owned(), TwinPropValue::Bool(true)),
                    ("animationLoop".to_owned(), TwinPropValue::Bool(true)),
                ]),
                ..TwinSceneNode::default()
            });
        let mut solver = CameraSolverState::new(cam.pose);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);
        assert!(solver.walk_patrol.loop_patrol);

        // Update walk_path while animationLoop stays true -> loop_patrol must NOT reset to false.
        cam.walk_path.push([10.0, 2.0, 10.0]);
        board.twin_scene_doc.as_mut().unwrap().cameras[0] = cam;
        solver.sync_with_document(board.twin_scene_doc.as_ref(), board.camera, true);
        assert!(solver.walk_patrol.loop_patrol);
    }

    #[test]
    fn locomotion_settle_emits_single_commit_and_third_person_resists_stale_doc_echo() {
        let tp_cam = TwinCameraDef {
            id: "cam-amb".into(),
            kind: TwinCameraKind::ThirdPerson,
            preset_avatar: Some("ambulance".into()),
            follow_distance: 7.8,
            follow_height_offset: 3.1,
            follow_rotation_deg: 180.0,
            speed: 10.0,
            collision: Some(TwinCameraCollision {
                enabled: true,
                size: [5.495, 2.426, 5.495],
                gravity: true,
                jump: true,
                lock_pointer: false,
            }),
            pose: CameraPose {
                position: [0.0, 3.1, 7.8],
                target: [0.0, 1.5, 0.0],
            },
            ..TwinCameraDef::default()
        };
        let mut board = board_with_camera(tp_cam.clone());
        // Invisible TransformGroup / ao-region at [0,0,0] must NOT block avatar motion at origin.
        board
            .twin_scene_doc
            .as_mut()
            .unwrap()
            .nodes
            .push(TwinSceneNode {
                id: "ao-origin".into(),
                kind: TwinNodeKind::TransformGroup,
                visible: true,
                collision: true,
                extra_props: std::collections::BTreeMap::from([(
                    "kitPieceType".to_owned(),
                    TwinPropValue::Str("ao-region".into()),
                )]),
                ..TwinSceneNode::default()
            });
        assert!(
            build_scene_colliders(&board).is_empty(),
            "TransformGroup / ao-region must not generate solid camera colliders"
        );

        let initial_pose = tp_cam.pose;
        let start_yaw = initial_third_person_yaw(initial_pose);
        assert!(
            (start_yaw - PI).abs() < 1e-3,
            "ambulance chase camera at +Z looking -Z must spawn avatar facing -Z (PI), got {start_yaw}"
        );
        let mut solver = CameraSolverState::new(initial_pose);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), initial_pose, true);

        // Drive forward + right for 15 frames: vehicle turns smoothly (no 0ms 90-deg snap) and steers > 0.
        let mut first_yaw = 0.0_f32;
        for step_idx in 0..15 {
            let out = solver.step(
                &board,
                &CameraInputSnapshot {
                    dt_sec: 1.0 / 60.0,
                    forward: true,
                    right: true,
                    ..CameraInputSnapshot::default()
                },
                [1280.0, 720.0],
            );
            let av = out.avatar.expect("ambulance avatar");
            if step_idx == 0 {
                first_yaw = av.yaw_rad;
                let yaw_delta = (av.yaw_rad - start_yaw + PI).rem_euclid(TAU) - PI;
                assert!(
                    yaw_delta.abs() < 0.2,
                    "vehicle must not snap 45 deg in 1 frame: delta={yaw_delta}"
                );
            }
        }
        let moved_av = solver.avatar.expect("moved avatar");
        assert!(
            len3(moved_av.position) > 0.4,
            "ambulance should move away from origin: {:?}",
            moved_av.position
        );
        assert!(moved_av.phase_rad > 0.0);
        assert!(moved_av.yaw_rad != first_yaw);

        // Let vehicle coast to a stop and verify a single settled `commit: true` event is emitted.
        let mut commit_count = 0_usize;
        for _ in 0..90 {
            let out = solver.step(
                &board,
                &CameraInputSnapshot {
                    dt_sec: 1.0 / 60.0,
                    ..CameraInputSnapshot::default()
                },
                [1280.0, 720.0],
            );
            commit_count += out
                .events
                .iter()
                .filter(|e| matches!(e, CameraSolverEvent::CameraChanged { commit: true, .. }))
                .count();
        }
        assert_eq!(
            commit_count, 1,
            "expected exactly 1 settle commit event after releasing WASD"
        );
        let settled_pose = solver.pose;
        let settled_av_pos = solver.avatar.expect("settled avatar").position;

        // Simulate inspector property edit echoing stale initial_pose after >3 seconds idle:
        // dynamic ThirdPerson chase camera MUST NOT teleport back to initial_pose!
        solver.elapsed_clock_sec += 5.0;
        solver.sync_with_document(board.twin_scene_doc.as_ref(), initial_pose, false);
        assert!(
            poses_approx_equal(solver.pose, settled_pose),
            "ThirdPerson pose teleported back on stale board_pose echo: {:?} vs {:?}",
            solver.pose,
            settled_pose
        );
        assert_eq!(solver.avatar.expect("avatar").position, settled_av_pos);

        // Verify resolve_editor_camera_world_pose dynamically computes Follow camera chase pose.
        board
            .twin_scene_doc
            .as_mut()
            .unwrap()
            .nodes
            .push(TwinSceneNode {
                id: "car-node".into(),
                kind: TwinNodeKind::GltfModel,
                visible: true,
                position: [20.0, 0.0, -15.0],
                ..TwinSceneNode::default()
            });
        let follow_cam = TwinCameraDef {
            id: "cam-follow".into(),
            kind: TwinCameraKind::Follow,
            follow_target_id: Some("car-node".into()),
            follow_distance: 12.0,
            follow_height_offset: 8.0,
            follow_rotation_deg: 180.0,
            ..TwinCameraDef::default()
        };
        let editor_pose = resolve_editor_camera_world_pose(&follow_cam, &board);
        assert_eq!(editor_pose.target, [20.0, 0.0, -15.0]);
        assert!((editor_pose.position[0] - 20.0).abs() < 1e-3);
        assert!((editor_pose.position[1] - 8.0).abs() < 1e-3);
        assert!((editor_pose.position[2] - (-3.0)).abs() < 1e-3);
    }

    #[test]
    fn third_person_vehicle_reverses_straight_and_humanoid_strafe_never_spins_camera_in_circle() {
        // 1. Ambulance facing -Z (yaw = PI, camera at +Z): holding KeyS must reverse along +Z without 180° U-turn.
        let amb_cam = TwinCameraDef {
            id: "cam-amb-rev".into(),
            kind: TwinCameraKind::ThirdPerson,
            preset_avatar: Some("ambulance".into()),
            follow_distance: 7.8,
            follow_height_offset: 3.1,
            speed: 10.0,
            pose: CameraPose {
                position: [0.0, 3.1, 7.8],
                target: [0.0, 1.5, 0.0],
            },
            ..TwinCameraDef::default()
        };
        let amb_board = board_with_camera(amb_cam.clone());
        let mut amb_solver = CameraSolverState::new(amb_cam.pose);
        amb_solver.sync_with_document(amb_board.twin_scene_doc.as_ref(), amb_cam.pose, true);

        for _ in 0..30 {
            amb_solver.step(
                &amb_board,
                &CameraInputSnapshot {
                    dt_sec: 1.0 / 60.0,
                    backward: true,
                    ..CameraInputSnapshot::default()
                },
                [1280.0, 720.0],
            );
        }
        let rev_av = amb_solver.avatar.expect("reversed ambulance");
        assert!(
            rev_av.speed_mps < -2.0,
            "ambulance KeyS must reverse with negative signed speed, got {}",
            rev_av.speed_mps
        );
        assert!(
            rev_av.position[2] > 1.5 && rev_av.position[0].abs() < 1e-3,
            "ambulance facing -Z must back up straight along +Z without U-turn, got {:?}",
            rev_av.position
        );
        let yaw_err = (rev_av.yaw_rad - PI).abs();
        assert!(
            yaw_err < 1e-3,
            "straight reverse must keep vehicle yaw at PI, got {}",
            rev_av.yaw_rad
        );

        // 2. Robot facing -Z (camera at +Z): holding KeyD for 1 full second must walk straight right (+X)
        // without spinning the camera in a tornado circle!
        let robot_cam = TwinCameraDef {
            id: "cam-robot-strafe".into(),
            kind: TwinCameraKind::ThirdPerson,
            preset_avatar: Some("robot".into()),
            follow_distance: 4.8,
            follow_height_offset: 2.4,
            speed: 3.0,
            pose: CameraPose {
                position: [0.0, 2.4, 4.8],
                target: [0.0, 1.5, 0.0],
            },
            ..TwinCameraDef::default()
        };
        let robot_board = board_with_camera(robot_cam.clone());
        let mut robot_solver = CameraSolverState::new(robot_cam.pose);
        robot_solver.sync_with_document(
            robot_board.twin_scene_doc.as_ref(),
            robot_cam.pose,
            true,
        );

        for _ in 0..60 {
            robot_solver.step(
                &robot_board,
                &CameraInputSnapshot {
                    dt_sec: 1.0 / 60.0,
                    right: true,
                    ..CameraInputSnapshot::default()
                },
                [1280.0, 720.0],
            );
        }
        let strafe_av = robot_solver.avatar.expect("strafed robot");
        assert!(
            strafe_av.position[0] > 2.8 && strafe_av.position[2].abs() < 1e-2,
            "holding KeyD for 1s must walk robot straight along +X (~3m) without circling, got {:?}",
            strafe_av.position
        );
        assert!(
            robot_solver.pose.position[2] > robot_solver.pose.target[2] + 4.0,
            "chase camera must stay stable on +Z behind target instead of orbiting wildly: {:?}",
            robot_solver.pose
        );
    }

    #[test]
    fn terrain_slope_step_up_rotated_wall_patrol_pause_and_live_follow_pose_work() {
        let mut tp_cam = TwinCameraDef {
            id: "cam-staff-col".into(),
            kind: TwinCameraKind::ThirdPerson,
            preset_avatar: Some("staff".into()),
            speed: 4.0,
            collision: Some(TwinCameraCollision {
                enabled: true,
                size: [0.4, 1.8, 0.4],
                gravity: true,
                jump: true,
                lock_pointer: false,
            }),
            pose: CameraPose {
                position: [0.0, 2.3, -4.6],
                target: [0.0, 1.5, 0.0],
            },
            ..TwinCameraDef::default()
        };
        tp_cam.follow_distance = 4.6;
        tp_cam.follow_height_offset = 2.3;

        let mut board = board_with_camera(tp_cam.clone());
        if let Some(doc) = board.twin_scene_doc.as_mut() {
            // Low 0.25m curb at z = 1.2..2.2 (must step over smoothly!)
            doc.nodes.push(TwinSceneNode {
                id: "curb-step".into(),
                kind: TwinNodeKind::Primitive,
                visible: true,
                collision: true,
                position: [0.0, 0.125, 1.7],
                extra_props: std::collections::BTreeMap::from([(
                    "size".to_owned(),
                    TwinPropValue::Vec3([4.0, 0.25, 1.0]),
                )]),
                ..TwinSceneNode::default()
            });
            // Tall 45°-rotated building wall at z = 6.0 (rotated extent must block avatar before z = 6.0!)
            doc.nodes.push(TwinSceneNode {
                id: "wall-rot45".into(),
                kind: TwinNodeKind::Primitive,
                visible: true,
                collision: true,
                position: [0.0, 1.5, 6.0],
                rotation_deg: [0.0, 45.0, 0.0],
                extra_props: std::collections::BTreeMap::from([(
                    "size".to_owned(),
                    TwinPropValue::Vec3([4.0, 3.0, 1.0]),
                )]),
                ..TwinSceneNode::default()
            });
        }

        let mut solver = CameraSolverState::new(tp_cam.pose);
        solver.sync_with_document(board.twin_scene_doc.as_ref(), tp_cam.pose, true);

        // Walk forward (+Z) over a rising terrain ramp (`ground_y = (z - 2.2) * 0.4` after curb)
        for _ in 0..90 {
            solver.step_with_ground_sampler(
                &board,
                &CameraInputSnapshot {
                    dt_sec: 1.0 / 60.0,
                    forward: true,
                    ..CameraInputSnapshot::default()
                },
                [1280.0, 720.0],
                |_wx, wz| Some(((wz - 2.2).max(0.0)) * 0.4),
            );
        }
        let av = solver.avatar.expect("staff avatar");
        // Must have climbed past the z=1.7 curb AND stopped against the 45°-rotated wall (rotated half-Z = (4*0.7071 + 1*0.7071)/2 ≈ 1.768 -> wall front at z ≈ 4.23, minus 0.2 avatar half-ext ≈ 4.03)!
        assert!(
            av.position[2] > 2.5 && av.position[2] < 4.15,
            "avatar must climb 0.25m curb and stop at rotated 45° wall front (~4.03m), got z={}",
            av.position[2]
        );
        assert!(
            av.position[1] > 0.5,
            "avatar must follow sloped terrain elevation upward, got y={}",
            av.position[1]
        );

        // Editing walk_path while walk-patrol playAnimation is false must NOT auto-start patrol.
        let mut walk_cam = TwinCameraDef {
            id: "cam-walk-paused".into(),
            kind: TwinCameraKind::Walk,
            walk_path: vec![[0.0, 2.0, 0.0], [10.0, 2.0, 0.0]],
            ..TwinCameraDef::default()
        };
        let mut walk_board = board_with_camera(walk_cam.clone());
        walk_board
            .twin_scene_doc
            .as_mut()
            .unwrap()
            .nodes
            .push(TwinSceneNode {
                id: "patrol-paused".into(),
                kind: TwinNodeKind::PathAnimation,
                extra_props: std::collections::BTreeMap::from([
                    (
                        "kitPieceType".to_owned(),
                        TwinPropValue::Str("walk-patrol".into()),
                    ),
                    (
                        "cameraId".to_owned(),
                        TwinPropValue::Str("cam-walk-paused".into()),
                    ),
                    ("playAnimation".to_owned(), TwinPropValue::Bool(false)),
                ]),
                ..TwinSceneNode::default()
            });
        let mut walk_solver = CameraSolverState::new(walk_cam.pose);
        walk_solver.sync_with_document(
            walk_board.twin_scene_doc.as_ref(),
            walk_board.camera,
            true,
        );
        assert!(!walk_solver.walk_patrol.active);
        walk_cam.walk_path.push([15.0, 2.0, -5.0]);
        walk_board.twin_scene_doc.as_mut().unwrap().cameras[0] = walk_cam;
        walk_solver.sync_with_document(
            walk_board.twin_scene_doc.as_ref(),
            walk_board.camera,
            false,
        );
        assert!(
            !walk_solver.walk_patrol.active,
            "dragging a patrol waypoint while playAnimation=false must not auto-start patrol"
        );

        // Live animated follow target pose must drive resolve_editor_camera_world_pose_with_live.
        let follow_cam = TwinCameraDef {
            id: "cam-follow-live".into(),
            kind: TwinCameraKind::Follow,
            follow_target_id: Some("moving-drone".into()),
            follow_distance: 10.0,
            follow_height_offset: 5.0,
            follow_rotation_deg: 0.0,
            ..TwinCameraDef::default()
        };
        let live_map = HashMap::from([("moving-drone".to_owned(), ([42.0_f32, 8.0, -16.0], 0.0))]);
        let live_pose =
            resolve_editor_camera_world_pose_with_live(&follow_cam, &board, Some(&live_map));
        assert_eq!(live_pose.target, [42.0, 8.0, -16.0]);
        assert!((live_pose.position[1] - 13.0).abs() < 1e-3);
    }

    #[test]
    fn def_twin_02_16_light3d_snapshot_guard_preheat_earth_perspective_and_vector_pose() {
        // 1. DEF-TWIN-02: placeholder 1x1 transparent PNG and blank URLs are rejected
        assert!(!is_valid_light3d_snapshot_url(""));
        assert!(!is_valid_light3d_snapshot_url("   "));
        assert!(!is_valid_light3d_snapshot_url(
            "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
        ));
        assert!(is_valid_light3d_snapshot_url("/api/project-assets/snap1.webp"));

        let mut doc = TwinSceneDocument::default();
        doc.cameras.push(TwinCameraDef {
            id: "cam-a".into(),
            kind: TwinCameraKind::ArcRotate,
            light3d_prerender_url: Some(
                "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
                    .into(),
            ),
            ..TwinCameraDef::default()
        });
        assert!(!twin_doc_has_valid_light3d_snapshot(&doc, None));
        doc.cameras[0].light3d_prerender_url = Some("/api/project-assets/real-snap.webp".into());
        assert!(twin_doc_has_valid_light3d_snapshot(&doc, None));

        // 2. DEF-TWIN-16: 6-element spherical perspectiveVector + 3-element earthPerspective ENU
        let vec6_cam = TwinCameraDef {
            id: "cam-vec6".into(),
            perspective_vector: vec![0.0, std::f64::consts::FRAC_PI_2, 20.0, 1.0, 2.0, 3.0],
            ..TwinCameraDef::default()
        };
        let p6 = resolve_earth_or_vector_pose(&vec6_cam, Some(&doc))
            .expect("6-element perspective_vector pose");
        assert!((p6.position[0] - 21.0).abs() < 1e-3);
        assert!((p6.position[1] - 2.0).abs() < 1e-3);
        assert!((p6.target[2] - 3.0).abs() < 1e-3);

        let mut earth_doc = TwinSceneDocument::default();
        earth_doc.scene_settings.world_origin.lon = 120.0;
        earth_doc.scene_settings.world_origin.lat = 30.0;
        earth_doc.scene_settings.world_origin.alt = 0.0;
        let earth_cam = TwinCameraDef {
            id: "cam-earth".into(),
            earth_perspective: true,
            preheat_on_init: true,
            perspective_vector: vec![120.01, 30.01, 5000.0],
            far: 1000.0,
            ..TwinCameraDef::default()
        };
        let pe = resolve_earth_or_vector_pose(&earth_cam, Some(&earth_doc))
            .expect("earth_perspective 3-element lon/lat/alt pose");
        assert!(pe.position[0] > 500.0, "east offset should be positive: {:?}", pe.position);
        assert!((pe.position[1] - 5000.0).abs() < 1.0);
        assert!(pe.position[2] < -500.0, "north offset maps to -Z: {:?}", pe.position);

        let proj_earth = resolve_projection_params(Some(&earth_cam), None, 5000.0, [1280.0, 720.0]);
        assert!(
            proj_earth.far > 100_000.0,
            "earth_perspective at 5km alt must expand far clip to Earth horizon, got {}",
            proj_earth.far
        );

        // 3. DEF-TWIN-16: preheat_on_init warms camera poses eagerly on document sync
        earth_doc.cameras.push(earth_cam);
        let mut solver = CameraSolverState::new(CameraPose::default());
        solver.sync_with_document(Some(&earth_doc), CameraPose::default(), true);
        assert!(
            solver.preheated_cameras.contains("cam-earth"),
            "preheat_on_init camera must be cached eagerly in preheated_cameras"
        );
    }
}
