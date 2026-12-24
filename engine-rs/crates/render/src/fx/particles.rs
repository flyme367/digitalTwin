//! Billboarded dynamic particle emitter subsystem (`F14.6`, `P31`, `P32`).
//!
//! Supports all 6 emitter volume shapes (`Box`, `Cone`, `Cylinder`, `Hemisphere`, `Point`, `Sphere`)
//! plus mesh emission, `only-once` manual burst vs `per-second` continuous emission, `color_dead`,
//! `min_scale`/`max_scale`, multi-stop color/ramp/speed-limit/size gradient curves, sprite-sheet
//! flipbook UV animation, `fluid_render` sphere-impostor approximation (not full screen-space
//! SPH), and `WeatherRuntimeState` wind coupling.

use std::sync::Arc;

use bevy::{
    asset::RenderAssetUsages,
    camera::visibility::{NoFrustumCulling, RenderLayers},
    ecs::system::SystemParam,
    image::{ImageSampler, ImageSamplerDescriptor},
    light::{NotShadowCaster, NotShadowReceiver},
    mesh::{Indices, MeshVertexAttribute, PrimitiveTopology, VertexAttributeValues},
    prelude::*,
    render::render_resource::{Extent3d, TextureDimension, TextureFormat},
};
use digitaltwin_scene::{
    TwinAlphaBlendMode, TwinEmitterShape, TwinNodeKind, TwinNodePayload, TwinPropValue,
    TwinSceneNode,
};

use crate::{
    asset_hub::BinaryAssetHub,
    env::WeatherRuntimeState,
    postfx::parse_hex_color,
    registry::NodeVisualRegistry,
    scene3d::{NodeSpawnContext, NodeSpawnOutcome, TwinSceneEntity},
};

use super::{
    FxDiagnosticCode, FxDiagnostics, prop_bool, prop_f32, prop_str, prop_str_list, prop_vec3,
};

fn prop_u64(node: &TwinSceneNode, keys: &[&str]) -> u64 {
    for key in keys {
        match node.extra_props.get(*key) {
            Some(TwinPropValue::Int(v)) if *v >= 0 => return *v as u64,
            Some(TwinPropValue::Float(v)) if v.is_finite() && *v >= 0.0 => {
                return v.round() as u64;
            }
            _ => {}
        }
    }
    0
}

#[derive(Debug, Clone)]
struct ParticleInstance {
    pos: Vec3,
    vel: Vec3,
    age: f32,
    max_life: f32,
    size: f32,
    end_scale: Vec2,
    initial_rotation: f32,
    seed: f32,
    sprite_offset: u32,
}

/// Sprite-sheet flipbook animation parameters parsed from particle body props.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SpriteSheetConfig {
    /// First cell index (`spriteStartCell`).
    pub start: u32,
    /// Last cell index (`spriteEndCell`).
    pub end: u32,
    /// Square tile size fallback in pixels (`spriteCellSize`).
    pub cell_size: u32,
    /// Cell tile width in pixels (`spriteCell[0]`).
    pub cell_width: u32,
    /// Cell tile height in pixels (`spriteCell[1]`).
    pub cell_height: u32,
    /// Playback speed multiplier (`spriteCellSpeed`).
    pub speed: f32,
    /// Randomize starting cell per particle (`spriteRandomStart`).
    pub random_start: bool,
}

/// Billboard facing behavior for particle quads.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ParticleBillboardMode {
    /// Always orient both right and up toward the active 3D camera.
    #[default]
    Always,
    /// Keep quad up-axis vertical (`Vec3::Y`) and face camera horizontally.
    Vertical,
    /// Stretch quad lengthwise along each particle's instantaneous velocity vector.
    Stretch,
}

impl ParticleBillboardMode {
    #[must_use]
    pub fn from_prop_str(raw: &str) -> Self {
        let norm = raw.trim().to_ascii_lowercase();
        if norm.contains("stretch") || norm.contains("拉伸") {
            Self::Stretch
        } else if norm.contains("vertical") || norm.contains("垂直") {
            Self::Vertical
        } else {
            Self::Always
        }
    }
}

/// Emission trigger mode (`per-second` vs `only-once`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ParticleEmitMode {
    /// Continuously spawn particles at `emit_rate` per second.
    #[default]
    PerSecond,
    /// Emit `manual_emit_count` once per trigger.
    OnlyOnce,
}

/// Area-weighted triangle surface sampler built from a target [`Mesh`]'s actual vertex positions
/// and triangle indices so `emit_from_mesh` emits uniformly across real 3D mesh surfaces along
/// face normals (`DEF-TWIN-09`).
#[derive(Debug, Clone)]
pub struct MeshSurfaceSampler {
    /// Sampled triangles as `([v0, v1, v2], unit_face_normal)` in local emitter space.
    pub triangles: Vec<([Vec3; 3], Vec3)>,
    /// Strictly non-decreasing cumulative area CDF normalized to `[0.0, 1.0]`.
    pub cdf: Vec<f32>,
}

impl MeshSurfaceSampler {
    /// Builds an area-weighted triangle surface sampler from `mesh` scaled by `scale`.
    /// Returns `None` if `mesh` has no finite triangle positions or zero total surface area.
    #[must_use]
    pub fn from_mesh(mesh: &Mesh, scale: Vec3) -> Option<Self> {
        let VertexAttributeValues::Float32x3(positions) =
            mesh.attribute(Mesh::ATTRIBUTE_POSITION)?
        else {
            return None;
        };
        if positions.len() < 3 {
            return None;
        }
        let s = Vec3::new(
            if scale.x.is_finite() && scale.x.abs() > 1e-4 {
                scale.x
            } else {
                1.0
            },
            if scale.y.is_finite() && scale.y.abs() > 1e-4 {
                scale.y
            } else {
                1.0
            },
            if scale.z.is_finite() && scale.z.abs() > 1e-4 {
                scale.z
            } else {
                1.0
            },
        );
        let raw_tri_count = match mesh.indices() {
            Some(Indices::U16(idx)) => idx.len() / 3,
            Some(Indices::U32(idx)) => idx.len() / 3,
            None => positions.len() / 3,
        };
        if raw_tri_count == 0 {
            return None;
        }
        const MAX_SAMPLED_TRIS: usize = 32_768;
        let stride = (raw_tri_count / MAX_SAMPLED_TRIS).max(1);
        let mut triangles = Vec::with_capacity((raw_tri_count / stride).min(MAX_SAMPLED_TRIS));
        let mut areas = Vec::with_capacity(triangles.capacity());
        let mut total_area = 0.0_f64;

        let flip_normal = (s.x * s.y * s.z) < 0.0;
        let mut push_tri = |i0: usize, i1: usize, i2: usize| {
            let (Some(p0), Some(p1), Some(p2)) =
                (positions.get(i0), positions.get(i1), positions.get(i2))
            else {
                return;
            };
            let v0 = Vec3::from_array(*p0) * s;
            let v1 = Vec3::from_array(*p1) * s;
            let v2 = Vec3::from_array(*p2) * s;
            if !v0.is_finite() || !v1.is_finite() || !v2.is_finite() {
                return;
            }
            let cross = (v1 - v0).cross(v2 - v0);
            let area = cross.length() * 0.5;
            if !area.is_finite() || area <= 1e-8 {
                return;
            }
            let mut normal = cross.normalize_or(Vec3::Y);
            if flip_normal {
                normal = -normal;
            }
            total_area += f64::from(area);
            triangles.push(([v0, v1, v2], normal));
            areas.push(total_area);
        };

        match mesh.indices() {
            Some(Indices::U16(idx)) => {
                for t in (0..raw_tri_count).step_by(stride) {
                    push_tri(
                        usize::from(idx[t * 3]),
                        usize::from(idx[t * 3 + 1]),
                        usize::from(idx[t * 3 + 2]),
                    );
                }
            }
            Some(Indices::U32(idx)) => {
                for t in (0..raw_tri_count).step_by(stride) {
                    push_tri(
                        idx[t * 3] as usize,
                        idx[t * 3 + 1] as usize,
                        idx[t * 3 + 2] as usize,
                    );
                }
            }
            None => {
                for t in (0..raw_tri_count).step_by(stride) {
                    push_tri(t * 3, t * 3 + 1, t * 3 + 2);
                }
            }
        }

        if triangles.is_empty() || total_area <= 1e-8 {
            return None;
        }
        let inv_total = 1.0 / total_area;
        let cdf: Vec<f32> = areas
            .into_iter()
            .map(|a| (a * inv_total).clamp(0.0, 1.0) as f32)
            .collect();
        Some(Self { triangles, cdf })
    }

    /// Samples a uniformly area-distributed `(position, face_normal)` on the mesh surface using
    /// three `[0, 1]` random variates `(r_tri, r1, r2)`.
    #[must_use]
    pub fn sample(&self, r_tri: f32, r1: f32, r2: f32) -> (Vec3, Vec3) {
        if self.triangles.is_empty() {
            return (Vec3::ZERO, Vec3::Y);
        }
        let target = r_tri.clamp(0.0, 1.0);
        let idx = self
            .cdf
            .partition_point(|&c| c < target)
            .min(self.triangles.len() - 1);
        let ([v0, v1, v2], normal) = self.triangles[idx];
        let s1 = r1.clamp(0.0, 1.0).sqrt();
        let u = 1.0 - s1;
        let v = s1 * (1.0 - r2.clamp(0.0, 1.0));
        let w = s1 * r2.clamp(0.0, 1.0);
        (v0 * u + v1 * v + v2 * w, normal)
    }
}

/// Active particle emitter state driving dynamic billboard quads on both WebGPU & WebGL2 (`F14.6`).
#[derive(Component, Debug, Clone)]
pub struct ParticleEmitterRunner {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Particle node ID.
    pub node_id: String,
    /// GPU vs CPU simulation hint from node payload (`useGpu`).
    pub use_gpu: bool,
    /// Role in ShanHaiBi hierarchy (`0 = manager`, `1 = particle`, `2 = particle-data`).
    pub particle_role: u8,
    /// Whether this emitter actively spawns new particles (`emitting`).
    pub emitting: bool,
    /// Optional target scene node ID whose world translation this emitter follows (`followMeshId`).
    pub follow_mesh_id: Option<String>,
    /// Emitter geometry shape.
    pub emitter_shape: TwinEmitterShape,
    /// Optional mesh emission bounds half-extents (`emit-from-mesh`).
    pub emit_from_mesh: bool,
    /// Optional triangle-surface area-weighted CDF sampler resolved from target mesh (`DEF-TWIN-09`).
    pub emit_mesh_sampler: Option<Arc<MeshSurfaceSampler>>,
    /// Maximum pool capacity.
    pub capacity: usize,
    /// Time multiplier (`update_speed`).
    pub update_speed: f32,
    /// Gravity vector in m/s^2.
    pub gravity: Vec3,
    /// Emission mode (`PerSecond` or `OnlyOnce`).
    pub emit_mode: ParticleEmitMode,
    /// Continuous spawn rate (`emit_rate`).
    pub emit_rate: f32,
    /// One-shot emission count (`manual-emit-count`).
    pub manual_emit_count: u32,
    /// True once `OnlyOnce` burst has fired.
    pub only_once_fired: bool,
    /// Speed bounds (`min_power..=max_power`).
    pub min_power: f32,
    /// Upper initial speed bound.
    pub max_power: f32,
    /// Size bounds (`min_size..=max_size`).
    pub min_size: f32,
    /// Upper initial particle quad size.
    pub max_size: f32,
    /// End-of-life 2D size multiplier lower bound (`minScale` `[x, y]`).
    pub min_scale: Vec2,
    /// End-of-life 2D size multiplier upper bound (`maxScale` `[x, y]`).
    pub max_scale: Vec2,
    /// Initial billboard quad rotation lower bound in radians (`minInitialRotation`).
    pub min_initial_rotation: f32,
    /// Initial billboard quad rotation upper bound in radians (`maxInitialRotation`).
    pub max_initial_rotation: f32,
    /// Lifetime bounds (`min_life..=max_life`).
    pub min_life: f32,
    /// Upper particle lifetime in seconds.
    pub max_life: f32,
    /// Linear RGBA color at birth.
    pub color_start: [f32; 4],
    /// Linear RGBA color mid-life.
    pub color_end: [f32; 4],
    /// Linear RGBA color at death.
    pub color_dead: [f32; 4],
    /// Emitter local scale / volume dimensions.
    pub emitter_extent: Vec3,
    /// Cone base radius in meters (`cone-radius`).
    pub cone_radius: f32,
    /// Cone aperture angle in degrees (`0..=360`, `cone-angle`).
    pub cone_angle_deg: f32,
    /// Fraction along cone radius eligible for spawning (`coneRadiusRange`, `0..=1`).
    pub cone_radius_range: f32,
    /// Fraction along cone height eligible for spawning (`coneHeightRange`, `0..=1`).
    pub cone_height_range: f32,
    /// Spawn strictly at the emitter base/origin (`emitFromSpawnPointOnly`).
    pub emit_from_spawn_point_only: bool,
    /// Random directional jitter weight (`directionRandomizer`, `0..=1`).
    pub direction_randomizer: f32,
    /// Number of pre-warm ticks executed on spawn (`preWarmCycles`).
    pub pre_warm_cycles: u32,
    /// Cylinder base radius in meters (`cylinder-radius`).
    pub cylinder_radius: f32,
    /// Cylinder height in meters (`cylinder-height`).
    pub cylinder_height: f32,
    /// Fraction along cylinder radius eligible for spawning (`cylinderRadiusRange`, `0..=1`).
    pub cylinder_radius_range: f32,
    /// Sphere emitter radius in meters (`sphere-radius`).
    pub sphere_radius: f32,
    /// Fraction along sphere radius eligible for spawning (`sphereRadiusRange`, `0..=1`).
    pub sphere_radius_range: f32,
    /// Hemisphere emitter radius in meters (`hemispheric-radius`).
    pub hemispheric_radius: f32,
    /// Fraction along hemisphere radius eligible for spawning (`hemisphericRadiusRange`, `0..=1`).
    pub hemispheric_radius_range: f32,
    /// Local offset applied to spawned particle origins (`emitterPosition`).
    pub emitter_local_offset: Vec3,
    /// Box emitter min offset (`minEmitBox`).
    pub min_emit_box: Vec3,
    /// Box emitter max offset (`maxEmitBox`).
    pub max_emit_box: Vec3,
    /// Directional emitter lower velocity bound (`minDirection`).
    pub min_direction: Vec3,
    /// Directional emitter upper velocity bound (`maxDirection`).
    pub max_direction: Vec3,
    /// Whether billboard camera orientation is enabled (`isBillboardBased`).
    pub is_billboard_based: bool,
    /// Quad billboard facing mode (`Always`, `Vertical`, `Stretch`).
    pub billboard_mode: ParticleBillboardMode,
    /// Whether UV V coordinates should be inverted vertically (`yInvert`).
    pub y_invert: bool,
    /// Whether exponential velocity drag damping is enabled (`speedLimitEnabled`).
    pub speed_limit_enabled: bool,
    /// Drag damping coefficient when `speed_limit_enabled` is true (`speedLimitDamping`).
    pub speed_limit_damping: f32,
    /// Per-axis deterministic turbulence acceleration strength (`noiseStrength`).
    pub noise_strength: Vec3,
    /// Randomizes birth color per particle between `color_start` and `color_end` (`multiColor`).
    pub multi_color: bool,
    /// Multi-stop normalized age-to-linear-RGBA stops (`useColorGradient` + `colorGradientSteps`).
    pub color_steps: Vec<(f32, [f32; 4])>,
    /// Pre-warm time step multiplier (`preWarmStepOffset`).
    pub pre_warm_step_offset: f32,
    /// Monotonic reset revision parsed from `particleResetRevision` / `fxResetRevision`.
    pub reset_revision: u64,
    /// Optional color gradient ramp stops (`rampColorSteps`) evaluated alongside `ramp_color`.
    pub ramp_color_steps: Vec<(f32, [f32; 4])>,
    /// Linear RGBA ramp tint (`rampColor`) applied when `ramp_active` is true.
    pub ramp_color: [f32; 4],
    /// Whether ramp tint/alpha curve (`useRampGradient`) is enabled.
    pub ramp_active: bool,
    /// Normalized age-to-min/max alpha multiplier stops (`rampGradientSteps`).
    pub ramp_steps: Vec<(f32, f32, f32)>,
    /// Normalized age-to-[min, max] ramp coordinate remap stops (`colorRemapGradients`).
    pub color_remap_steps: Vec<(f32, f32, f32)>,
    /// Normalized age-to-min/max speed ceiling stops (`speedLimitSteps`).
    pub speed_limit_steps: Vec<(f32, f32, f32)>,
    /// Normalized age-to-min/max size multiplier stops (`sizeGradientSteps`).
    pub size_steps: Vec<(f32, f32, f32)>,
    /// Whether procedural noise turbulence (`noiseType == "procedural"`) is enabled.
    pub noise_procedural: bool,
    /// Procedural noise brightness (`0..=2`).
    pub noise_brightness: f32,
    /// Procedural noise octaves (`1..=8`).
    pub noise_octaves: i32,
    /// Procedural noise persistence (`0..=1`).
    pub noise_persistence: f32,
    /// Procedural noise animation speed multiplier.
    pub noise_animation_speed: f32,
    /// Optional sprite-sheet flipbook animation config.
    pub sprite: Option<SpriteSheetConfig>,
    /// Material texture handle used for lazy sprite grid resolution.
    pub texture: Option<Handle<Image>>,
    /// Cached sprite-sheet grid `(cols, rows)` computed once texture loads.
    pub sprite_grid: Option<(u32, u32)>,
    /// Sphere-impostor fluid render mode (`fluidRender`, scales quads ×1.5).
    pub fluid_render: bool,
    /// Deferred creation flag for procedural sphere-impostor fluid texture when explicit texture is absent.
    pub needs_fluid_impostor: bool,
    /// Live particles.
    particles: Vec<ParticleInstance>,
    /// Fractional emission accumulator.
    emit_accum: f32,
    /// True while the mesh currently holds >0 rendered particles.
    has_rendered_particles: bool,
    /// Deterministic xorshift PRNG state.
    rng_state: u32,
}

fn finite_or(val: f32, fallback: f32) -> f32 {
    if val.is_finite() { val } else { fallback }
}

impl ParticleEmitterRunner {
    fn next_rand01(&mut self) -> f32 {
        let mut x = self.rng_state;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        if x == 0 {
            x = 0x9E37_79B9;
        }
        self.rng_state = x;
        (x as f32) / (u32::MAX as f32)
    }

    fn rand_range(&mut self, lo: f32, hi: f32) -> f32 {
        let a = lo.min(hi);
        let b = lo.max(hi);
        a + (b - a) * self.next_rand01()
    }

    fn spawn_particle(&mut self) {
        if self.particles.len() >= self.capacity {
            return;
        }
        let ext = self.emitter_extent.max(Vec3::splat(0.15));
        let (pos, dir) = if self.emit_from_mesh {
            if let Some(sampler) = self.emit_mesh_sampler.clone() {
                let r_tri = self.next_rand01();
                let r1 = self.next_rand01();
                let r2 = self.next_rand01();
                sampler.sample(r_tri, r1, r2)
            } else {
                let p = Vec3::new(
                    self.rand_range(-ext.x, ext.x),
                    self.rand_range(-ext.y * 0.5, ext.y * 0.5),
                    self.rand_range(-ext.z, ext.z),
                );
                (p, p.normalize_or(Vec3::Y))
            }
        } else {
            match self.emitter_shape {
                TwinEmitterShape::Point => {
                    let d = Vec3::new(
                        self.rand_range(self.min_direction.x, self.max_direction.x),
                        self.rand_range(self.min_direction.y, self.max_direction.y),
                        self.rand_range(self.min_direction.z, self.max_direction.z),
                    )
                    .normalize_or(Vec3::Y);
                    (Vec3::ZERO, d)
                }
                TwinEmitterShape::Box => {
                    let lo = self.min_emit_box * ext;
                    let hi = self.max_emit_box * ext;
                    let p = Vec3::new(
                        self.rand_range(lo.x, hi.x),
                        self.rand_range(lo.y, hi.y),
                        self.rand_range(lo.z, hi.z),
                    );
                    let d = Vec3::new(
                        self.rand_range(self.min_direction.x, self.max_direction.x),
                        self.rand_range(self.min_direction.y, self.max_direction.y),
                        self.rand_range(self.min_direction.z, self.max_direction.z),
                    )
                    .normalize_or(Vec3::Y);
                    (p, d)
                }
                TwinEmitterShape::Cone => {
                    let ang = self.next_rand01() * std::f32::consts::TAU;
                    let radius = (self.cone_radius.max(0.05)) * ext.x.min(ext.z).max(1.0);
                    let r = if self.emit_from_spawn_point_only {
                        0.0
                    } else {
                        let min_r = (1.0 - self.cone_radius_range.clamp(0.0, 1.0)) * radius;
                        min_r + self.next_rand01().sqrt() * (radius - min_r)
                    };
                    let y = if self.emit_from_spawn_point_only {
                        0.0
                    } else {
                        self.next_rand01() * self.cone_height_range.clamp(0.0, 1.0) * ext.y.max(0.5)
                    };
                    let half_angle = (self.cone_angle_deg.clamp(0.0, 360.0) * 0.5).to_radians();
                    let cos_theta = 1.0 - self.next_rand01() * (1.0 - half_angle.cos());
                    let sin_theta = (1.0 - cos_theta * cos_theta).max(0.0).sqrt();
                    let d = Vec3::new(ang.cos() * sin_theta, cos_theta, ang.sin() * sin_theta)
                        .normalize_or(Vec3::Y);
                    (Vec3::new(ang.cos() * r, y, ang.sin() * r), d)
                }
                TwinEmitterShape::Cylinder => {
                    let ang = self.next_rand01() * std::f32::consts::TAU;
                    let radius = self.cylinder_radius.max(0.05) * ext.x.min(ext.z).max(1.0);
                    let min_r = (1.0 - self.cylinder_radius_range.clamp(0.0, 1.0)) * radius;
                    let r = min_r + self.next_rand01().sqrt() * (radius - min_r);
                    let half_h = (self.cylinder_height * 0.5).max(0.1) * ext.y.max(1.0);
                    let y = self.rand_range(-half_h, half_h);
                    (Vec3::new(ang.cos() * r, y, ang.sin() * r), Vec3::Y)
                }
                TwinEmitterShape::Hemisphere => {
                    let theta = self.next_rand01() * std::f32::consts::TAU;
                    let u = self.next_rand01();
                    let s = (1.0 - u * u).max(0.0).sqrt();
                    let d = Vec3::new(theta.cos() * s, u, theta.sin() * s).normalize_or(Vec3::Y);
                    let radius = self.hemispheric_radius.max(0.05) * ext.length().max(0.3) * 0.5;
                    let min_r = (1.0 - self.hemispheric_radius_range.clamp(0.0, 1.0)) * radius;
                    let rad = min_r + self.next_rand01().cbrt() * (radius - min_r);
                    (d * rad, d)
                }
                TwinEmitterShape::Sphere => {
                    let theta = self.next_rand01() * std::f32::consts::TAU;
                    let z = self.rand_range(-1.0, 1.0);
                    let s = (1.0 - z * z).max(0.0).sqrt();
                    let d = Vec3::new(theta.cos() * s, z, theta.sin() * s).normalize_or(Vec3::Y);
                    let radius = self.sphere_radius.max(0.05) * ext.length().max(0.3) * 0.5;
                    let min_r = (1.0 - self.sphere_radius_range.clamp(0.0, 1.0)) * radius;
                    let rad = min_r + self.next_rand01().cbrt() * (radius - min_r);
                    (d * rad, d)
                }
            }
        };

        let dir = if self.direction_randomizer > 1e-4 {
            let jitter_w = self.direction_randomizer.clamp(0.0, 1.0);
            let jitter = Vec3::new(
                self.rand_range(-1.0, 1.0),
                self.rand_range(-1.0, 1.0),
                self.rand_range(-1.0, 1.0),
            ) * jitter_w;
            (dir + jitter).normalize_or(dir)
        } else {
            dir
        };
        let pos = if self.emit_from_spawn_point_only {
            self.emitter_local_offset
        } else {
            pos + self.emitter_local_offset
        };

        let speed = self.rand_range(self.min_power, self.max_power);
        let size = self.rand_range(self.min_size, self.max_size).max(0.02);
        let end_scale = Vec2::new(
            self.rand_range(self.min_scale.x, self.max_scale.x)
                .max(0.05),
            self.rand_range(self.min_scale.y, self.max_scale.y)
                .max(0.05),
        );
        let initial_rotation =
            self.rand_range(self.min_initial_rotation, self.max_initial_rotation);
        let max_life = self.rand_range(self.min_life, self.max_life).max(0.05);
        let seed = self.next_rand01();
        let sprite_offset = (self.next_rand01() * 1024.0) as u32;
        self.particles.push(ParticleInstance {
            pos,
            vel: dir * speed,
            age: 0.0,
            max_life,
            size,
            end_scale,
            initial_rotation,
            seed,
            sprite_offset,
        });
    }

    /// Returns the number of currently alive particles.
    #[must_use]
    pub fn alive_count(&self) -> usize {
        self.particles.len()
    }

    /// Resets live particle state (`重置粒子动画`) and replays configured pre-warm cycles.
    pub fn reset_simulation(&mut self) {
        self.particles.clear();
        self.emit_accum = 0.0;
        self.only_once_fired = false;
        self.has_rendered_particles = false;
        run_particle_prewarm(self);
    }
}

fn color_to_linear_array(hex: &str, fallback: [f32; 4]) -> [f32; 4] {
    parse_hex_color(hex).map_or(fallback, |c| {
        let l = c.to_linear();
        [l.red, l.green, l.blue, l.alpha]
    })
}

/// Parses `"<pos>|<#rrggbb or #rrggbbaa>"` step strings into sorted `(pos, linear_rgba)` pairs.
#[must_use]
pub fn parse_color_steps(raw: &[String]) -> Vec<(f32, [f32; 4])> {
    let mut parsed = Vec::new();
    for entry in raw {
        let mut parts = entry.split('|');
        let (Some(pos_s), Some(col_s), None) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        let Ok(pos) = pos_s.trim().parse::<f32>() else {
            continue;
        };
        if !pos.is_finite() {
            continue;
        }
        let Some(col) = parse_hex_color(col_s.trim()) else {
            continue;
        };
        let l = col.to_linear();
        parsed.push((pos.clamp(0.0, 1.0), [l.red, l.green, l.blue, l.alpha]));
    }
    parsed.sort_by(|a, b| a.0.total_cmp(&b.0));
    parsed
}

/// Parses `"<pos>|<min>|<max>"` step strings into sorted `(pos, min, max)` tuples.
#[must_use]
pub fn parse_range_steps(raw: &[String]) -> Vec<(f32, f32, f32)> {
    let mut parsed = Vec::new();
    for entry in raw {
        let mut parts = entry.split('|');
        let (Some(pos_s), Some(min_s), Some(max_s), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let (Ok(pos), Ok(min), Ok(max)) = (
            pos_s.trim().parse::<f32>(),
            min_s.trim().parse::<f32>(),
            max_s.trim().parse::<f32>(),
        ) else {
            continue;
        };
        if !pos.is_finite() || !min.is_finite() || !max.is_finite() {
            continue;
        }
        parsed.push((pos.clamp(0.0, 1.0), min, max));
    }
    parsed.sort_by(|a, b| a.0.total_cmp(&b.0));
    parsed
}

/// Samples a sorted linear-RGBA gradient stop list at normalized lifetime `t` in `[0, 1]`.
#[must_use]
pub fn sample_color_steps(steps: &[(f32, [f32; 4])], t: f32) -> [f32; 4] {
    if steps.is_empty() {
        return [1.0, 1.0, 1.0, 1.0];
    }
    let t = t.clamp(0.0, 1.0);
    if t <= steps[0].0 {
        return steps[0].1;
    }
    let last = steps[steps.len() - 1];
    if t >= last.0 {
        return last.1;
    }
    for win in steps.windows(2) {
        let (p0, c0) = win[0];
        let (p1, c1) = win[1];
        if t <= p1 {
            let span = (p1 - p0).max(1e-6);
            let k = ((t - p0) / span).clamp(0.0, 1.0);
            return [
                c0[0] + (c1[0] - c0[0]) * k,
                c0[1] + (c1[1] - c0[1]) * k,
                c0[2] + (c1[2] - c0[2]) * k,
                c0[3] + (c1[3] - c0[3]) * k,
            ];
        }
    }
    last.1
}

/// Samples a sorted `(pos, min, max)` range stop list at normalized lifetime `t` with per-particle `seed`.
#[must_use]
pub fn sample_range_steps(steps: &[(f32, f32, f32)], t: f32, seed: f32) -> f32 {
    if steps.is_empty() {
        return 1.0;
    }
    let seed = seed.clamp(0.0, 1.0);
    let eval_step = |step: (f32, f32, f32)| -> f32 { step.1 + (step.2 - step.1) * seed };
    let t = t.clamp(0.0, 1.0);
    if t <= steps[0].0 {
        return eval_step(steps[0]);
    }
    let last = steps[steps.len() - 1];
    if t >= last.0 {
        return eval_step(last);
    }
    for win in steps.windows(2) {
        let (p0, _, _) = win[0];
        let (p1, _, _) = win[1];
        if t <= p1 {
            let v0 = eval_step(win[0]);
            let v1 = eval_step(win[1]);
            let span = (p1 - p0).max(1e-6);
            let k = ((t - p0) / span).clamp(0.0, 1.0);
            return v0 + (v1 - v0) * k;
        }
    }
    eval_step(last)
}

/// Evaluates sorted `(pos, min, max)` range stop bounds at normalized lifetime `t` without randomness.
#[must_use]
pub fn sample_range_bounds(steps: &[(f32, f32, f32)], t: f32) -> (f32, f32) {
    if steps.is_empty() {
        return (0.0, 1.0);
    }
    let t = t.clamp(0.0, 1.0);
    if t <= steps[0].0 {
        return (steps[0].1, steps[0].2);
    }
    let last = steps[steps.len() - 1];
    if t >= last.0 {
        return (last.1, last.2);
    }
    for win in steps.windows(2) {
        let (p0, min0, max0) = win[0];
        let (p1, min1, max1) = win[1];
        if t <= p1 {
            let span = (p1 - p0).max(1e-6);
            let k = ((t - p0) / span).clamp(0.0, 1.0);
            return (min0 + (min1 - min0) * k, max0 + (max1 - max0) * k);
        }
    }
    (last.1, last.2)
}

/// Computes `(uv_bottom_left, uv_top_right)` for `cell` in a `cols × rows` sprite sheet.
#[must_use]
pub fn sprite_cell_uv(cell: u32, cols: u32, rows: u32, y_invert: bool) -> ([f32; 2], [f32; 2]) {
    let cols = cols.max(1);
    let rows = rows.max(1);
    let total = cols * rows;
    let wrapped = cell % total;
    let col = wrapped % cols;
    let row = wrapped / cols;
    let u0 = col as f32 / cols as f32;
    let u1 = (col + 1) as f32 / cols as f32;
    let top_v = row as f32 / rows as f32;
    let bot_v = (row + 1) as f32 / rows as f32;
    if y_invert {
        ([u0, bot_v], [u1, top_v])
    } else {
        ([u0, top_v], [u1, bot_v])
    }
}

/// Deferred texture binder polling [`BinaryAssetHub`] when a particle sprite `.webp`/`.png`
/// arrives asynchronously after emitter spawn.
#[derive(Component, Debug, Clone)]
pub struct PendingParticleTexture {
    /// Requested texture asset URL key.
    pub url: String,
}

/// Generates a 64×64 soft radial Gaussian glow sprite texture so untextured or `.p.di` builtin
/// particle bodies render smooth glowing sparks/smoke puffs instead of harsh solid squares.
#[must_use]
pub fn soft_radial_spark_image() -> Image {
    const DIM: u32 = 64;
    let mut pixels = vec![0_u8; (DIM * DIM * 4) as usize];
    for py in 0..DIM {
        for px in 0..DIM {
            let nx = ((px as f32 + 0.5) / 32.0) - 1.0;
            let ny = ((py as f32 + 0.5) / 32.0) - 1.0;
            let r = (nx * nx + ny * ny).sqrt();
            let idx = ((py * DIM + px) * 4) as usize;
            if r >= 1.0 {
                continue;
            }
            let falloff = (1.0 - r).clamp(0.0, 1.0);
            let smooth = falloff * falloff * (3.0 - 2.0 * falloff);
            let core = (-r * r * 5.5).exp();
            let lum = (0.68 + 0.32 * core).clamp(0.0, 1.0);
            let alpha = (smooth * 0.72 + core * 0.28).clamp(0.0, 1.0);
            let c = (lum * 255.0).round() as u8;
            let a = (alpha * 255.0).round() as u8;
            pixels[idx] = c;
            pixels[idx + 1] = c;
            pixels[idx + 2] = c;
            pixels[idx + 3] = a;
        }
    }
    let mut img = Image::new(
        Extent3d {
            width: DIM,
            height: DIM,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        pixels,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::default(),
    );
    img.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor::linear());
    img
}

/// Generates a 128×128 physically shaded fluid droplet impostor sprite texture with spherical
/// Beer-Lambert thickness absorption, Schlick Fresnel grazing highlight, and crisp specular
/// reflection for smooth metaball-like overlap under `fluidRender` (`DEF-TWIN-09`).
#[must_use]
pub fn fluid_impostor_image() -> Image {
    const DIM: u32 = 64;
    const HALF: f32 = (DIM as f32) * 0.5;
    let mut pixels = vec![0_u8; (DIM * DIM * 4) as usize];
    let light_dir = Vec3::new(-0.35, -0.5, 0.8).normalize();
    let half_vec = (light_dir + Vec3::Z).normalize();
    for py in 0..DIM {
        for px in 0..DIM {
            let nx = ((px as f32 + 0.5) / HALF) - 1.0;
            let ny = ((py as f32 + 0.5) / HALF) - 1.0;
            let r2 = nx * nx + ny * ny;
            let r = r2.sqrt();
            let idx = ((py * DIM + px) * 4) as usize;
            if r >= 1.0 {
                pixels[idx..idx + 4].copy_from_slice(&[0, 0, 0, 0]);
                continue;
            }
            let nz = (1.0 - r2).max(0.0).sqrt();
            let normal = Vec3::new(nx, ny, nz).normalize_or(Vec3::Z);
            // Smooth Gaussian-tapered metaball edge for coherent droplet overlap.
            let edge = ((r - 0.58) / 0.42).clamp(0.0, 1.0);
            let alpha = (1.0 - edge * edge * (3.0 - 2.0 * edge)) * (0.55 + 0.45 * nz);
            let ndotl = normal.dot(light_dir).max(0.0);
            // Beer-Lambert spherical depth thickness absorption + Schlick Fresnel rim + specular.
            let thickness = 2.0 * nz;
            let beer_r = (-thickness * 0.28).exp();
            let beer_g = (-thickness * 0.12).exp();
            let beer_b = (-thickness * 0.04).exp();
            let fresnel = 0.04 + 0.96 * (1.0 - nz).powi(5);
            let spec = normal.dot(half_vec).max(0.0).powi(48) * 0.85;
            let diffuse = 0.48 + 0.52 * ndotl;
            let rr = (diffuse * beer_r + fresnel * 0.45 + spec).clamp(0.0, 1.0);
            let gg = (diffuse * beer_g + fresnel * 0.52 + spec).clamp(0.0, 1.0);
            let bb = (diffuse * beer_b + fresnel * 0.60 + spec).clamp(0.0, 1.0);
            pixels[idx] = (rr * 255.0).round() as u8;
            pixels[idx + 1] = (gg * 255.0).round() as u8;
            pixels[idx + 2] = (bb * 255.0).round() as u8;
            pixels[idx + 3] = (alpha.clamp(0.0, 1.0) * 255.0).round() as u8;
        }
    }
    let mut img = Image::new(
        Extent3d {
            width: DIM,
            height: DIM,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        pixels,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::default(),
    );
    img.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor::linear());
    img
}

fn map_blend_mode(mode: TwinAlphaBlendMode) -> AlphaMode {
    match mode {
        TwinAlphaBlendMode::Add | TwinAlphaBlendMode::OneOne => AlphaMode::Add,
        TwinAlphaBlendMode::Multiply => AlphaMode::Multiply,
        TwinAlphaBlendMode::Disable => AlphaMode::Opaque,
        _ => AlphaMode::Blend,
    }
}

fn take_attr_f32x3(mesh: &mut Mesh, attr: MeshVertexAttribute, cap: usize) -> Vec<[f32; 3]> {
    if let Some(VertexAttributeValues::Float32x3(v)) = mesh.attribute_mut(attr) {
        let mut out = std::mem::take(v);
        out.clear();
        if out.capacity() < cap {
            out.reserve(cap - out.len());
        }
        out
    } else {
        Vec::with_capacity(cap)
    }
}

fn take_attr_f32x2(mesh: &mut Mesh, attr: MeshVertexAttribute, cap: usize) -> Vec<[f32; 2]> {
    if let Some(VertexAttributeValues::Float32x2(v)) = mesh.attribute_mut(attr) {
        let mut out = std::mem::take(v);
        out.clear();
        if out.capacity() < cap {
            out.reserve(cap - out.len());
        }
        out
    } else {
        Vec::with_capacity(cap)
    }
}

fn take_attr_f32x4(mesh: &mut Mesh, attr: MeshVertexAttribute, cap: usize) -> Vec<[f32; 4]> {
    if let Some(VertexAttributeValues::Float32x4(v)) = mesh.attribute_mut(attr) {
        let mut out = std::mem::take(v);
        out.clear();
        if out.capacity() < cap {
            out.reserve(cap - out.len());
        }
        out
    } else {
        Vec::with_capacity(cap)
    }
}

fn take_u32_indices(mesh: &mut Mesh, cap: usize) -> Vec<u32> {
    if let Some(Indices::U32(v)) = mesh.indices_mut() {
        let mut out = std::mem::take(v);
        out.clear();
        if out.capacity() < cap {
            out.reserve(cap - out.len());
        }
        out
    } else {
        Vec::with_capacity(cap)
    }
}

#[allow(clippy::too_many_arguments)]
fn fill_particle_mesh_buffers(
    runner: &ParticleEmitterRunner,
    right: Vec3,
    up: Vec3,
    cam_fwd: Vec3,
    positions: &mut Vec<[f32; 3]>,
    normals: &mut Vec<[f32; 3]>,
    uvs: &mut Vec<[f32; 2]>,
    colors: &mut Vec<[f32; 4]>,
    indices: &mut Vec<u32>,
) {
    let particles = &runner.particles;
    let c0 = runner.color_start;
    let c1 = runner.color_end;
    let c2 = runner.color_dead;
    let normal: [f32; 3] = right.cross(up).normalize_or(Vec3::Z).into();
    let fluid_mul = if runner.fluid_render { 1.5 } else { 1.0 };

    for (i, p) in particles.iter().enumerate() {
        let t = (p.age / p.max_life).clamp(0.0, 1.0);
        let (half_x, half_y) = if runner.size_steps.is_empty() {
            let sx = 1.0 + (p.end_scale.x - 1.0) * t;
            let sy = 1.0 + (p.end_scale.y - 1.0) * t;
            (p.size * sx * fluid_mul * 0.5, p.size * sy * fluid_mul * 0.5)
        } else {
            let step_mul = sample_range_steps(&runner.size_steps, t, p.seed).max(0.01);
            let h = p.size * step_mul * fluid_mul * 0.5;
            (h, h)
        };

        let mut col = if !runner.color_steps.is_empty() {
            sample_color_steps(&runner.color_steps, t)
        } else if runner.multi_color {
            let birth = [
                c0[0] + (c1[0] - c0[0]) * p.seed,
                c0[1] + (c1[1] - c0[1]) * p.seed,
                c0[2] + (c1[2] - c0[2]) * p.seed,
                c0[3] + (c1[3] - c0[3]) * p.seed,
            ];
            [
                birth[0] + (c2[0] - birth[0]) * t,
                birth[1] + (c2[1] - birth[1]) * t,
                birth[2] + (c2[2] - birth[2]) * t,
                birth[3] + (c2[3] - birth[3]) * t,
            ]
        } else if t < 0.5 {
            let k = t * 2.0;
            [
                c0[0] + (c1[0] - c0[0]) * k,
                c0[1] + (c1[1] - c0[1]) * k,
                c0[2] + (c1[2] - c0[2]) * k,
                c0[3] + (c1[3] - c0[3]) * k,
            ]
        } else {
            let k = (t - 0.5) * 2.0;
            [
                c1[0] + (c2[0] - c1[0]) * k,
                c1[1] + (c2[1] - c1[1]) * k,
                c1[2] + (c2[2] - c1[2]) * k,
                c1[3] + (c2[3] - c1[3]) * k,
            ]
        };

        if runner.ramp_active {
            let ramp_t = if runner.color_remap_steps.is_empty() {
                t
            } else {
                let (min_r, max_r) = sample_range_bounds(&runner.color_remap_steps, t);
                let span = max_r - min_r;
                if span.abs() <= 1e-4 {
                    if t >= min_r { 1.0 } else { 0.0 }
                } else {
                    ((t - min_r) / span).clamp(0.0, 1.0)
                }
            };
            let ramp_alpha = if runner.ramp_steps.is_empty() {
                1.0
            } else {
                sample_range_steps(&runner.ramp_steps, t, p.seed).clamp(0.0, 4.0)
            };
            let ramp_tint = if runner.ramp_color_steps.is_empty() {
                runner.ramp_color
            } else {
                let s = sample_color_steps(&runner.ramp_color_steps, ramp_t);
                [
                    s[0] * runner.ramp_color[0],
                    s[1] * runner.ramp_color[1],
                    s[2] * runner.ramp_color[2],
                    s[3] * runner.ramp_color[3],
                ]
            };
            col[0] *= ramp_tint[0];
            col[1] *= ramp_tint[1];
            col[2] *= ramp_tint[2];
            col[3] = (col[3] * ramp_tint[3] * ramp_alpha).clamp(0.0, 1.0);
        }

        let (base_dx, base_dy) = match runner.billboard_mode {
            ParticleBillboardMode::Stretch if runner.is_billboard_based => {
                let vel_dir = p.vel.try_normalize().unwrap_or(up);
                let stretch_side = vel_dir.cross(cam_fwd).normalize_or(right);
                let stretch_factor = (1.0 + p.vel.length() * 0.15).clamp(1.0, 3.0);
                (stretch_side * half_x, vel_dir * (half_y * stretch_factor))
            }
            ParticleBillboardMode::Vertical if runner.is_billboard_based => {
                let flat_up = Vec3::Y;
                let flat_right = cam_fwd.cross(flat_up).normalize_or(right);
                (flat_right * half_x, flat_up * half_y)
            }
            _ => (right * half_x, up * half_y),
        };
        let (dx, dy) = if p.initial_rotation.abs() > 1e-4 {
            let (sin_r, cos_r) = p.initial_rotation.sin_cos();
            (
                base_dx * cos_r + base_dy * sin_r,
                -base_dx * sin_r + base_dy * cos_r,
            )
        } else {
            (base_dx, base_dy)
        };
        positions.push((p.pos - dx - dy).into());
        positions.push((p.pos + dx - dy).into());
        positions.push((p.pos + dx + dy).into());
        positions.push((p.pos - dx + dy).into());
        for _ in 0..4 {
            normals.push(normal);
            colors.push(col);
        }

        let (uv_lo, uv_hi) =
            if let (Some(sprite), Some((cols, rows))) = (runner.sprite, runner.sprite_grid) {
                let lo = sprite.start.min(sprite.end);
                let hi = sprite.start.max(sprite.end);
                let span = hi - lo + 1;
                let prog = (t * sprite.speed.max(0.0)).clamp(0.0, 1.0);
                let rel = ((prog * span as f32).floor() as u32).min(span - 1);
                let offset = if sprite.random_start {
                    p.sprite_offset % span
                } else {
                    0
                };
                let cell = lo + ((rel + offset) % span);
                sprite_cell_uv(cell, cols, rows, runner.y_invert)
            } else if runner.y_invert {
                ([0.0, 1.0], [1.0, 0.0])
            } else {
                ([0.0, 0.0], [1.0, 1.0])
            };
        uvs.push([uv_lo[0], uv_lo[1]]);
        uvs.push([uv_hi[0], uv_lo[1]]);
        uvs.push([uv_hi[0], uv_hi[1]]);
        uvs.push([uv_lo[0], uv_hi[1]]);

        let base = (i * 4) as u32;
        indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }
}

fn update_particle_mesh_in_place(
    mesh: &mut Mesh,
    runner: &ParticleEmitterRunner,
    right: Vec3,
    up: Vec3,
    cam_fwd: Vec3,
) {
    let count = runner.particles.len();
    let v_cap = count * 4;
    let i_cap = count * 6;
    let mut positions = take_attr_f32x3(mesh, Mesh::ATTRIBUTE_POSITION, v_cap);
    let mut normals = take_attr_f32x3(mesh, Mesh::ATTRIBUTE_NORMAL, v_cap);
    let mut uvs = take_attr_f32x2(mesh, Mesh::ATTRIBUTE_UV_0, v_cap);
    let mut colors = take_attr_f32x4(mesh, Mesh::ATTRIBUTE_COLOR, v_cap);
    let mut indices = take_u32_indices(mesh, i_cap);

    fill_particle_mesh_buffers(
        runner,
        right,
        up,
        cam_fwd,
        &mut positions,
        &mut normals,
        &mut uvs,
        &mut colors,
        &mut indices,
    );

    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, colors);
    mesh.insert_indices(Indices::U32(indices));
}

fn build_particle_mesh(
    runner: &ParticleEmitterRunner,
    right: Vec3,
    up: Vec3,
    cam_fwd: Vec3,
) -> Mesh {
    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    update_particle_mesh_in_place(&mut mesh, runner, right, up, cam_fwd);
    mesh
}

fn prop_vec2_or_scalar(node: &TwinSceneNode, keys: &[&str], fallback: Vec2) -> Option<Vec2> {
    for key in keys {
        match node.extra_props.get(*key) {
            Some(TwinPropValue::Float(v)) if v.is_finite() => return Some(Vec2::splat(*v as f32)),
            Some(TwinPropValue::Int(v)) => return Some(Vec2::splat(*v as f32)),
            Some(TwinPropValue::Vec3(v)) if v[0].is_finite() && v[1].is_finite() => {
                return Some(Vec2::new(v[0], v[1]));
            }
            Some(TwinPropValue::FloatList(items)) if !items.is_empty() && items[0].is_finite() => {
                let x = items[0] as f32;
                let y = items
                    .get(1)
                    .copied()
                    .filter(|v| v.is_finite())
                    .map_or(x, |v| v as f32);
                return Some(Vec2::new(x, y));
            }
            Some(TwinPropValue::Str(s)) => {
                let parts: Vec<f32> = s
                    .split([',', '|'])
                    .filter_map(|p| p.trim().parse::<f32>().ok())
                    .filter(|v| v.is_finite())
                    .collect();
                if let Some(&x) = parts.first() {
                    let y = parts.get(1).copied().unwrap_or(x);
                    return Some(Vec2::new(x, y));
                }
            }
            _ => {}
        }
    }
    let _ = fallback;
    None
}

fn prop_vec3_or_scalar(node: &TwinSceneNode, keys: &[&str]) -> Option<Vec3> {
    for key in keys {
        match node.extra_props.get(*key) {
            Some(TwinPropValue::Float(v)) if v.is_finite() => return Some(Vec3::splat(*v as f32)),
            Some(TwinPropValue::Int(v)) => return Some(Vec3::splat(*v as f32)),
            Some(TwinPropValue::Vec3(v))
                if v[0].is_finite() && v[1].is_finite() && v[2].is_finite() =>
            {
                return Some(Vec3::from_array(*v));
            }
            Some(TwinPropValue::FloatList(items))
                if items.len() >= 3
                    && items[0].is_finite()
                    && items[1].is_finite()
                    && items[2].is_finite() =>
            {
                return Some(Vec3::new(items[0] as f32, items[1] as f32, items[2] as f32));
            }
            _ => {}
        }
    }
    None
}

fn run_particle_prewarm(runner: &mut ParticleEmitterRunner) {
    if !runner.emitting || runner.pre_warm_cycles == 0 {
        return;
    }
    let cycles = runner.pre_warm_cycles.min(120);
    // BabylonJS `updateSpeed` is sim-seconds per 1/60s tick (`0.0167` ≈ 1x real time).
    let base_dt = if runner.update_speed.is_finite() {
        runner.update_speed.clamp(0.0005, 10.0 / 60.0)
    } else {
        1.0_f32 / 60.0
    };
    let step_mul = if runner.pre_warm_step_offset.is_finite() && runner.pre_warm_step_offset > 0.0 {
        runner.pre_warm_step_offset.clamp(0.01, 60.0)
    } else {
        1.0
    };
    let pre_dt = (base_dt * step_mul).clamp(0.0005, 1.0);
    let rate = if runner.emit_rate.is_finite() {
        runner.emit_rate.clamp(0.0, 5_000.0)
    } else {
        0.0
    };
    for _ in 0..cycles {
        if rate > 0.0 && runner.emit_mode == ParticleEmitMode::PerSecond {
            runner.emit_accum += pre_dt * rate;
            let to_spawn = (runner.emit_accum.floor() as usize).min(runner.capacity);
            runner.emit_accum -= to_spawn as f32;
            for _ in 0..to_spawn {
                runner.spawn_particle();
            }
        }
        let mut write_idx = 0;
        for read_idx in 0..runner.particles.len() {
            let mut p = runner.particles[read_idx].clone();
            p.age += pre_dt;
            if p.age < p.max_life {
                p.vel += runner.gravity * pre_dt;
                p.pos += p.vel * pre_dt;
                runner.particles[write_idx] = p;
                write_idx += 1;
            }
        }
        runner.particles.truncate(write_idx);

        // O(N) spatial-grid SPH-lite fluid pressure separation & viscosity cohesion pass when
        // `fluid_render` is active (`DEF-TWIN-09`).
        if runner.fluid_render && runner.particles.len() >= 2 && runner.particles.len() <= 2_000 {
            let h = (runner.max_size * 1.4).clamp(0.15, 4.0);
            let inv_h = 1.0 / h;
            let mut grid: bevy::platform::collections::HashMap<(i32, i32, i32), Vec<usize>> =
                bevy::platform::collections::HashMap::with_capacity(runner.particles.len());
            for (idx, p) in runner.particles.iter().enumerate() {
                let cell = (
                    (p.pos.x * inv_h).floor() as i32,
                    (p.pos.y * inv_h).floor() as i32,
                    (p.pos.z * inv_h).floor() as i32,
                );
                grid.entry(cell).or_default().push(idx);
            }
            let n = runner.particles.len();
            let mut dv = vec![Vec3::ZERO; n];
            let mut dp = vec![Vec3::ZERO; n];
            for (i, pi) in runner.particles.iter().enumerate() {
                let cx = (pi.pos.x * inv_h).floor() as i32;
                let cy = (pi.pos.y * inv_h).floor() as i32;
                let cz = (pi.pos.z * inv_h).floor() as i32;
                let mut pressure_push = Vec3::ZERO;
                let mut vel_avg = Vec3::ZERO;
                let mut nbr_count = 0_u32;
                for ox in -1..=1 {
                    for oy in -1..=1 {
                        for oz in -1..=1 {
                            let Some(bucket) = grid.get(&(cx + ox, cy + oy, cz + oz)) else {
                                continue;
                            };
                            for &j in bucket {
                                if j == i {
                                    continue;
                                }
                                let pj = &runner.particles[j];
                                let diff = pi.pos - pj.pos;
                                let d2 = diff.length_squared();
                                if d2 < h * h {
                                    let d = d2.sqrt().max(1e-4);
                                    let w = 1.0 - d / h;
                                    let dir = if d > 1e-4 { diff / d } else { Vec3::Y };
                                    pressure_push += dir * (w * w);
                                    vel_avg += pj.vel;
                                    nbr_count += 1;
                                    if nbr_count >= 12 {
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
                if nbr_count > 0 {
                    let inv_n = 1.0 / nbr_count as f32;
                    let visc = (vel_avg * inv_n - pi.vel) * 0.18;
                    dv[i] = (pressure_push * 4.5 + visc) * pre_dt;
                    dp[i] = pressure_push * (h * 0.08 * pre_dt);
                }
            }
            for i in 0..n {
                runner.particles[i].vel += dv[i];
                runner.particles[i].pos += dp[i];
            }
        }
    }
}

struct BuiltParticleBody {
    runner: ParticleEmitterRunner,
    material: StandardMaterial,
    pending_tex_url: Option<String>,
    local_transform: Transform,
    visibility: Visibility,
}

#[allow(clippy::too_many_lines)]
fn build_particle_bodies(
    ctx: &NodeSpawnContext<'_, '_, '_>,
    diagnostics: Option<&mut FxDiagnostics>,
) -> Option<Vec<BuiltParticleBody>> {
    let Some(TwinNodePayload::ParticleSystem { ext: node_ext, .. }) = &ctx.node.payload else {
        return None;
    };

    let particle_role = node_ext.particle_role;
    let template_node: &TwinSceneNode = if particle_role == 1 || particle_role == 2 {
        ctx.node
            .parent_id
            .as_deref()
            .and_then(|pid| ctx.twin_doc.nodes.iter().find(|n| n.id == pid))
            .filter(|parent| matches!(parent.payload, Some(TwinNodePayload::ParticleSystem { .. })))
            .unwrap_or(ctx.node)
    } else {
        ctx.node
    };
    let Some(TwinNodePayload::ParticleSystem {
        use_gpu,
        capacity,
        texture_url,
        update_speed,
        gravity,
        blend_mode,
        emitter_shape,
        emit_rate,
        min_power,
        max_power,
        min_size,
        max_size,
        min_life,
        max_life,
        color_start,
        color_end,
        fluid_render,
        ext: template_ext,
    }) = &template_node.payload
    else {
        return None;
    };

    let has_child_emitters = particle_role == 0
        && ctx.twin_doc.nodes.iter().any(|n| {
            n.parent_id.as_deref() == Some(ctx.node.id.as_str())
                && n.kind == TwinNodeKind::ParticleSystem
        });
    let effective_emitting = if has_child_emitters {
        false
    } else {
        node_ext.emitting && prop_bool(ctx.node, &["emitting"], true)
    };
    let follow_mesh_id = node_ext
        .follow_mesh_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            prop_str(ctx.node, &["followMeshId", "follow-mesh"])
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        });
    let node_reset_rev = prop_u64(ctx.node, &["particleResetRevision", "fxResetRevision"]);
    let template_reset_rev = if template_node.id != ctx.node.id {
        prop_u64(template_node, &["particleResetRevision", "fxResetRevision"])
    } else {
        0
    };
    let reset_revision = node_reset_rev.wrapping_add(template_reset_rev);

    let clamped_cap = if *capacity == 0 || *capacity > 20_000 {
        if let Some(diag) = diagnostics {
            diag.record(
                ctx.slot,
                &ctx.node.id,
                FxDiagnosticCode::ParticleInvalidCapacity,
                format!(
                    "ParticleSystem '{}' capacity {} clamped to 1..=20000",
                    ctx.node.id, capacity
                ),
            );
        }
        (*capacity).clamp(1, 20_000) as usize
    } else {
        *capacity as usize
    };

    let emit_mode = if template_ext.emit_mode == 1 {
        ParticleEmitMode::OnlyOnce
    } else {
        match prop_str(template_node, &["emit-mode", "emitMode"]) {
            Some(m)
                if m.eq_ignore_ascii_case("only-once")
                    || m.eq_ignore_ascii_case("onlyOnce")
                    || m.eq_ignore_ascii_case("once") =>
            {
                ParticleEmitMode::OnlyOnce
            }
            _ => ParticleEmitMode::PerSecond,
        }
    };
    let raw_manual_emit = if template_node.extra_props.contains_key("manual-emit-count")
        || template_node.extra_props.contains_key("manualEmitCount")
    {
        prop_f32(
            template_node,
            &["manual-emit-count", "manualEmitCount"],
            (*emit_rate).max(16) as f32,
        )
    } else if template_ext.emit_mode == 1
        || (template_ext.manual_emit_count > 0 && template_ext.manual_emit_count != 10)
    {
        template_ext.manual_emit_count as f32
    } else {
        (*emit_rate).max(16) as f32
    };
    let min_manual_emit = if emit_mode == ParticleEmitMode::OnlyOnce {
        0.0
    } else {
        1.0
    };
    let manual_emit_count = finite_or(raw_manual_emit, (*emit_rate).max(16) as f32)
        .clamp(min_manual_emit, clamped_cap as f32) as u32;

    let ext_min_scale = Vec2::new(
        finite_or(template_ext.min_scale[0], 1.0).max(0.05),
        finite_or(template_ext.min_scale[1], 1.0).max(0.05),
    );
    let ext_max_scale = Vec2::new(
        finite_or(template_ext.max_scale[0], ext_min_scale.x).max(ext_min_scale.x),
        finite_or(template_ext.max_scale[1], ext_min_scale.y).max(ext_min_scale.y),
    );
    let min_scale = prop_vec2_or_scalar(template_node, &["min-scale", "minScale"], ext_min_scale)
        .unwrap_or(ext_min_scale)
        .max(Vec2::splat(0.05));
    let max_scale = prop_vec2_or_scalar(template_node, &["max-scale", "maxScale"], ext_max_scale)
        .unwrap_or(ext_max_scale)
        .max(min_scale);

    let safe_update_speed = finite_or(*update_speed, 0.01).clamp(0.0005, 10.0);
    let safe_gravity = Vec3::new(
        finite_or(gravity[0], 0.0),
        finite_or(gravity[1], -9.8),
        finite_or(gravity[2], 0.0),
    );
    let safe_emit_rate = (*emit_rate).min(5_000) as f32;
    let safe_min_power = finite_or(*min_power, 0.0).max(0.0);
    let safe_max_power = finite_or(*max_power, safe_min_power).max(safe_min_power);
    let safe_min_size = finite_or(*min_size, 0.2).max(0.02);
    let safe_max_size = finite_or(*max_size, safe_min_size).max(safe_min_size);
    let safe_min_life = finite_or(*min_life, 1.0).max(0.05);
    let safe_max_life = finite_or(*max_life, safe_min_life).max(safe_min_life);
    let safe_extent = Vec3::new(
        finite_or(ctx.node.scale[0], 1.0).abs().max(0.5),
        finite_or(ctx.node.scale[1], 1.0).abs().max(0.5),
        finite_or(ctx.node.scale[2], 1.0).abs().max(0.5),
    );
    let color_dead_hex =
        if !template_ext.color_dead.trim().is_empty() && template_ext.color_dead != "#00000000" {
            template_ext.color_dead.as_str()
        } else {
            prop_str(template_node, &["color-dead", "colorDead"])
                .unwrap_or(template_ext.color_dead.as_str())
        };
    let fluid_hex_default = if !template_ext.fluid_color.trim().is_empty()
        && !template_ext.fluid_color.eq_ignore_ascii_case("#D0D2D7")
    {
        template_ext.fluid_color.as_str()
    } else {
        prop_str(template_node, &["fluid-color", "fluidColor"]).unwrap_or("#38bdf8")
    };

    let mut c_start = color_to_linear_array(color_start, [1.0, 0.7, 0.25, 1.0]);
    let mut c_end = color_to_linear_array(color_end, [1.0, 0.25, 0.05, 0.65]);
    let c_dead = color_to_linear_array(color_dead_hex, [c_end[0], c_end[1], c_end[2], 0.0]);
    if *fluid_render {
        let fc = color_to_linear_array(fluid_hex_default, [0.22, 0.74, 0.97, 0.9]);
        c_start = fc;
        c_end = [fc[0], fc[1], fc[2], fc[3] * 0.6];
    }

    let tex = texture_url
        .as_deref()
        .filter(|u| !u.is_empty())
        .and_then(|u| ctx.binary_hub.and_then(|hub| hub.resolve_image(u, false)));

    let hash_seed = ctx.node.id.bytes().fold(0x1357_2468_u32, |acc, b| {
        acc.wrapping_mul(31).wrapping_add(u32::from(b))
    });

    let body_count = (prop_f32(template_node, &["bodyCount"], 1.0).round() as usize).clamp(1, 16);
    let primary_shape = *emitter_shape;
    let raw_pre_warm_step = prop_f32(
        template_node,
        &["preWarmStepOffset", "pre-warm-step-offset"],
        1.0,
    );
    let ext_pre_warm_step_offset = if raw_pre_warm_step.is_finite() && raw_pre_warm_step > 1e-4 {
        raw_pre_warm_step
    } else {
        1.0
    };
    let visibility = if ctx.node.visible {
        Visibility::Inherited
    } else {
        Visibility::Hidden
    };

    let mut out = Vec::with_capacity(body_count);
    for body_idx in 0..body_count {
        let prefix = format!("body:{}:", body_idx + 1);
        let p_str = |k1: &str, k2: &str| -> Option<&str> {
            let pk1 = format!("{prefix}{k1}");
            let pk2 = format!("{prefix}{k2}");
            if body_idx == 0 {
                prop_str(template_node, &[&pk1, &pk2, k1, k2])
            } else {
                prop_str(template_node, &[&pk1, &pk2])
            }
        };
        let p_bool = |k1: &str, k2: &str, fallback: bool| -> bool {
            let pk1 = format!("{prefix}{k1}");
            let pk2 = format!("{prefix}{k2}");
            if body_idx == 0 {
                prop_bool(template_node, &[&pk1, &pk2, k1, k2], fallback)
            } else {
                prop_bool(template_node, &[&pk1, &pk2], fallback)
            }
        };
        let p_f32 = |k1: &str, k2: &str, fallback: f32| -> f32 {
            let pk1 = format!("{prefix}{k1}");
            let pk2 = format!("{prefix}{k2}");
            if body_idx == 0 {
                prop_f32(template_node, &[&pk1, &pk2, k1, k2], fallback)
            } else {
                prop_f32(template_node, &[&pk1, &pk2], fallback)
            }
        };
        let p_vec3 = |k1: &str, k2: &str, fallback: Vec3| -> Vec3 {
            let pk1 = format!("{prefix}{k1}");
            let pk2 = format!("{prefix}{k2}");
            if body_idx == 0 {
                prop_vec3(template_node, &[&pk1, &pk2, k1, k2], fallback)
            } else {
                prop_vec3(template_node, &[&pk1, &pk2], fallback)
            }
        };
        let p_str_list = |k1: &str, k2: &str| -> Vec<String> {
            let pk1 = format!("{prefix}{k1}");
            let pk2 = format!("{prefix}{k2}");
            if body_idx == 0 {
                prop_str_list(template_node, &[&pk1, &pk2, k1, k2]).unwrap_or_default()
            } else {
                prop_str_list(template_node, &[&pk1, &pk2]).unwrap_or_default()
            }
        };

        let body_shape = p_str("emitterShape", "emitter-type").map_or(primary_shape, |s| {
            match s.to_ascii_lowercase().as_str() {
                "point" => TwinEmitterShape::Point,
                "box" => TwinEmitterShape::Box,
                "cylinder" => TwinEmitterShape::Cylinder,
                "hemisphere" => TwinEmitterShape::Hemisphere,
                "sphere" => TwinEmitterShape::Sphere,
                _ => TwinEmitterShape::Cone,
            }
        });
        let body_cap = if body_idx == 0 {
            clamped_cap
        } else {
            (p_f32("capacity", "capacity", clamped_cap as f32).round() as usize).clamp(1, 20_000)
        };
        let body_emit_rate = if body_idx == 0 {
            safe_emit_rate
        } else {
            p_f32("emitRate", "emit-rate", safe_emit_rate).clamp(0.0, 5_000.0)
        };
        let body_gravity = if body_idx == 0 {
            safe_gravity
        } else {
            p_vec3("gravity", "gravity", safe_gravity)
        };
        let body_fluid = if body_idx == 0 {
            *fluid_render
        } else {
            p_bool("fluidRender", "fluid-render", *fluid_render)
        };
        let mut body_c_start = color_to_linear_array(
            p_str("color1", "colorStart").unwrap_or(color_start),
            c_start,
        );
        let mut body_c_end =
            color_to_linear_array(p_str("color2", "colorEnd").unwrap_or(color_end), c_end);
        let body_c_dead = color_to_linear_array(
            p_str("colorDead", "color-dead").unwrap_or(color_dead_hex),
            c_dead,
        );
        if body_fluid {
            let fluid_hex = p_str("fluidColor", "fluid-color").unwrap_or("#38bdf8");
            let fc = color_to_linear_array(fluid_hex, [0.22, 0.74, 0.97, 0.9]);
            body_c_start = fc;
            body_c_end = [fc[0], fc[1], fc[2], fc[3] * 0.6];
        }
        let requested_tex_url = p_str("textureUrl", "texture-url")
            .or(texture_url.as_deref())
            .map(str::trim)
            .filter(|u| !u.is_empty() && !u.ends_with(".p.di") && !u.ends_with(".d.di"))
            .map(str::to_owned);
        let body_tex = requested_tex_url
            .as_deref()
            .and_then(|u| ctx.binary_hub.and_then(|hub| hub.resolve_image(u, false)))
            .or_else(|| tex.clone());
        let pending_tex_url = if body_tex.is_none() {
            requested_tex_url
        } else {
            None
        };
        let body_blend = match p_str("blendMode", "blend-mode") {
            Some("add") | Some("multiplyAdd") | Some("multiplyadd") | Some("oneOne")
            | Some("0") | Some("2") | Some("4") => TwinAlphaBlendMode::Add,
            Some("multiply") | Some("3") => TwinAlphaBlendMode::Multiply,
            Some("standard") | Some("combine") | Some("1") => TwinAlphaBlendMode::Combine,
            _ => *blend_mode,
        };
        let material = StandardMaterial {
            base_color: Color::WHITE,
            base_color_texture: body_tex.clone(),
            unlit: true,
            cull_mode: None,
            alpha_mode: if body_fluid {
                AlphaMode::Blend
            } else {
                map_blend_mode(body_blend)
            },
            ..default()
        };
        let body_emitter_pos = p_vec3("emitterPosition", "emitter-position", Vec3::ZERO);
        let emitter_offset = if body_idx == 0 {
            ctx.local_transform
        } else {
            Transform::IDENTITY
        };
        let body_update_speed = finite_or(
            p_f32("updateSpeed", "update-speed", safe_update_speed),
            safe_update_speed,
        )
        .clamp(0.0005, 10.0);
        let body_emit_mode = match p_str("emitMode", "emit-mode") {
            Some(s)
                if s.eq_ignore_ascii_case("once")
                    || s.eq_ignore_ascii_case("only-once")
                    || s.eq_ignore_ascii_case("onlyOnce")
                    || s == "1" =>
            {
                ParticleEmitMode::OnlyOnce
            }
            Some(s)
                if s.eq_ignore_ascii_case("continuous")
                    || s.eq_ignore_ascii_case("per-second")
                    || s.eq_ignore_ascii_case("perSecond")
                    || s == "0" =>
            {
                ParticleEmitMode::PerSecond
            }
            _ => emit_mode,
        };
        let body_manual_emit_count = p_f32(
            "manualEmitCount",
            "manual-emit-count",
            manual_emit_count as f32,
        )
        .clamp(0.0, 20_000.0) as u32;
        let body_min_scale = {
            let pk_vec = format!("{prefix}minScaleVec2");
            let pk_sc = format!("{prefix}minScale");
            let pk_dash = format!("{prefix}min-scale");
            let keys: &[&str] = if body_idx == 0 {
                &[
                    &pk_vec,
                    &pk_sc,
                    &pk_dash,
                    "minScaleVec2",
                    "minScale",
                    "min-scale",
                ]
            } else {
                &[&pk_vec, &pk_sc, &pk_dash]
            };
            prop_vec2_or_scalar(template_node, keys, min_scale)
                .unwrap_or(min_scale)
                .max(Vec2::splat(0.05))
        };
        let body_max_scale = {
            let pk_vec = format!("{prefix}maxScaleVec2");
            let pk_sc = format!("{prefix}maxScale");
            let pk_dash = format!("{prefix}max-scale");
            let keys: &[&str] = if body_idx == 0 {
                &[
                    &pk_vec,
                    &pk_sc,
                    &pk_dash,
                    "maxScaleVec2",
                    "maxScale",
                    "max-scale",
                ]
            } else {
                &[&pk_vec, &pk_sc, &pk_dash]
            };
            prop_vec2_or_scalar(template_node, keys, max_scale)
                .unwrap_or(max_scale)
                .max(body_min_scale)
        };
        let use_color_gradient = p_bool("useColorGradient", "use-color-gradient", false);
        let color_steps = if use_color_gradient {
            parse_color_steps(&p_str_list("colorGradientSteps", "color-gradient-steps"))
        } else {
            Vec::new()
        };
        let ramp_active = p_bool("useRampGradient", "use-ramp-gradient", false);
        let ramp_color_steps = if ramp_active {
            parse_color_steps(&p_str_list("rampColorSteps", "ramp-color-steps"))
        } else {
            Vec::new()
        };
        let ramp_color = color_to_linear_array(
            p_str("rampColor", "ramp-color").unwrap_or("#ffffff"),
            [1.0, 1.0, 1.0, 1.0],
        );
        let ramp_steps = if ramp_active {
            parse_range_steps(&p_str_list("rampGradientSteps", "ramp-gradient-steps"))
        } else {
            Vec::new()
        };
        let color_remap_steps = if ramp_active {
            parse_range_steps(&p_str_list("colorRemapGradients", "color-remap-gradients"))
        } else {
            Vec::new()
        };
        let speed_limit_steps =
            parse_range_steps(&p_str_list("speedLimitSteps", "speed-limit-steps"));
        let size_steps = parse_range_steps(&p_str_list("sizeGradientSteps", "size-gradient-steps"));
        let use_sprite = p_bool("useSpriteAnimation", "use-sprite-animation", false);
        let sprite = use_sprite.then(|| {
            let cell_fallback = Vec2::new(
                p_f32(
                    "spriteCellSize",
                    "sprite-cell-size",
                    template_ext.sprite_cell[0].max(4.0),
                )
                .max(4.0),
                p_f32(
                    "spriteCellSize",
                    "sprite-cell-size",
                    template_ext.sprite_cell[1].max(4.0),
                )
                .max(4.0),
            );
            let sprite_cell = {
                let pk_c = format!("{prefix}spriteCell");
                let pk_dash = format!("{prefix}sprite-cell");
                let keys: &[&str] = if body_idx == 0 {
                    &[&pk_c, &pk_dash, "spriteCell", "sprite-cell"]
                } else {
                    &[&pk_c, &pk_dash]
                };
                prop_vec2_or_scalar(template_node, keys, cell_fallback).unwrap_or(cell_fallback)
            };
            let cell_w = sprite_cell.x.max(4.0).round() as u32;
            let cell_h = sprite_cell.y.max(4.0).round() as u32;
            let fallback_size = cell_w.max(cell_h);
            SpriteSheetConfig {
                start: p_f32("spriteStartCell", "sprite-start-cell", 0.0).max(0.0) as u32,
                end: p_f32("spriteEndCell", "sprite-end-cell", 15.0).max(0.0) as u32,
                cell_size: fallback_size,
                cell_width: cell_w,
                cell_height: cell_h,
                speed: p_f32("spriteCellSpeed", "sprite-cell-speed", 1.0).clamp(0.0, 60.0),
                random_start: p_bool("spriteRandomStart", "sprite-random-start", false),
            }
        });
        let noise_type_opt = p_str("noiseType", "noise-type").map(str::trim);
        let has_noise_strength_key = template_node.extra_props.contains_key("noiseStrength")
            || template_node.extra_props.contains_key("noise-strength")
            || template_node.extra_props.contains_key("noiseStrengthVec3")
            || template_node
                .extra_props
                .contains_key(&format!("{prefix}noiseStrength"))
            || template_node
                .extra_props
                .contains_key(&format!("{prefix}noiseStrengthVec3"));
        let noise_active = match noise_type_opt {
            Some(t) if t.eq_ignore_ascii_case("none") => false,
            Some(t) if t.eq_ignore_ascii_case("procedural") => true,
            _ => {
                has_noise_strength_key
                    || (template_ext.noise_strength[0] - 10.0).abs() > 1e-4
                    || (template_ext.noise_strength[1] - 10.0).abs() > 1e-4
                    || (template_ext.noise_strength[2] - 10.0).abs() > 1e-4
            }
        };
        let resolved_noise = if !noise_active {
            Vec3::ZERO
        } else if let Some(v) = prop_vec3_or_scalar(
            template_node,
            &[
                &format!("{prefix}noiseStrengthVec3"),
                &format!("{prefix}noiseStrength"),
                "noiseStrengthVec3",
                "noiseStrength",
                "noise-strength",
            ],
        ) {
            v.max(Vec3::ZERO)
        } else {
            Vec3::new(
                finite_or(template_ext.noise_strength[0], 0.0).max(0.0),
                finite_or(template_ext.noise_strength[1], 0.0).max(0.0),
                finite_or(template_ext.noise_strength[2], 0.0).max(0.0),
            )
        };
        let noise_brightness =
            finite_or(p_f32("noiseBrightness", "brightness", 0.5), 0.5).clamp(0.0, 2.0);
        let noise_octaves =
            (finite_or(p_f32("noiseOctaves", "octaves", 4.0), 4.0).round() as i32).clamp(1, 8);
        let noise_persistence =
            finite_or(p_f32("noisePersistence", "persistence", 0.2), 0.2).clamp(0.0, 1.0);
        let noise_animation_speed = finite_or(
            p_f32("noiseAnimationSpeed", "animation-speed-factor", 1.0),
            1.0,
        )
        .clamp(0.0, 10.0);
        let read_init_rot_rad = |rad_key: &str, deg_key: &str, fallback_rad: f32| -> f32 {
            let pk_rad = format!("{prefix}{rad_key}");
            let pk_deg = format!("{prefix}{deg_key}");
            let rad_keys: &[&str] = if body_idx == 0 {
                &[&pk_rad, rad_key]
            } else {
                &[&pk_rad]
            };
            for key in rad_keys {
                if let Some(v) = template_node.extra_props.get(*key) {
                    let parsed = match v {
                        digitaltwin_scene::TwinPropValue::Float(f) if f.is_finite() => {
                            Some(*f as f32)
                        }
                        digitaltwin_scene::TwinPropValue::Int(i) => Some(*i as f32),
                        _ => None,
                    };
                    if let Some(rad) = parsed {
                        return rad;
                    }
                }
            }
            let deg_keys: &[&str] = if body_idx == 0 {
                &[&pk_deg, deg_key]
            } else {
                &[&pk_deg]
            };
            for key in deg_keys {
                if let Some(v) = template_node.extra_props.get(*key) {
                    let parsed = match v {
                        digitaltwin_scene::TwinPropValue::Float(f) if f.is_finite() => {
                            Some(*f as f32)
                        }
                        digitaltwin_scene::TwinPropValue::Int(i) => Some(*i as f32),
                        _ => None,
                    };
                    if let Some(deg) = parsed {
                        return deg.to_radians();
                    }
                }
            }
            fallback_rad
        };
        let min_init_rot = read_init_rot_rad(
            "minInitialRotation",
            "minAngle",
            template_ext.min_initial_rotation,
        );
        let max_init_rot = read_init_rot_rad(
            "maxInitialRotation",
            "maxAngle",
            template_ext.max_initial_rotation,
        );
        let body_billboard_based = p_bool(
            "isBillboardBased",
            "is-billboard-based",
            template_ext.is_billboard_based,
        );
        let body_billboard_str = p_str("billboardMode", "billboard-mode")
            .unwrap_or(template_ext.billboard_mode.as_str());
        let needs_fluid_impostor = body_fluid && body_tex.is_none();
        let pre_warm_step_offset = finite_or(
            p_f32(
                "preWarmStepOffset",
                "pre-warm-step-offset",
                ext_pre_warm_step_offset,
            ),
            ext_pre_warm_step_offset,
        )
        .clamp(0.01, 60.0);
        let runner = ParticleEmitterRunner {
            slot: ctx.slot,
            node_id: ctx.node.id.clone(),
            use_gpu: *use_gpu,
            particle_role,
            emitting: effective_emitting,
            follow_mesh_id: follow_mesh_id.clone(),
            emitter_shape: body_shape,
            emit_from_mesh: p_bool("emitFromMesh", "emit-from-mesh", false),
            emit_mesh_sampler: None,
            capacity: body_cap,
            update_speed: body_update_speed,
            gravity: if body_gravity.is_finite() {
                body_gravity
            } else {
                safe_gravity
            },
            emit_mode: body_emit_mode,
            emit_rate: body_emit_rate,
            manual_emit_count: body_manual_emit_count,
            only_once_fired: false,
            min_power: p_f32("minPower", "min-power", safe_min_power).max(0.0),
            max_power: p_f32("maxPower", "max-power", safe_max_power).max(safe_min_power),
            min_size: p_f32("minSize", "min-size", safe_min_size).max(0.02),
            max_size: p_f32("maxSize", "max-size", safe_max_size).max(safe_min_size),
            min_scale: body_min_scale,
            max_scale: body_max_scale,
            min_initial_rotation: finite_or(min_init_rot, 0.0),
            max_initial_rotation: finite_or(max_init_rot, min_init_rot).max(min_init_rot),
            min_life: p_f32("minLife", "min-life", safe_min_life).max(0.05),
            max_life: p_f32("maxLife", "max-life", safe_max_life).max(safe_min_life),
            color_start: body_c_start,
            color_end: body_c_end,
            color_dead: body_c_dead,
            emitter_extent: safe_extent,
            cone_radius: p_f32("coneRadius", "cone-radius", template_ext.cone_radius).max(0.05),
            cone_angle_deg: p_f32("coneAngle", "cone-angle", template_ext.cone_angle)
                .clamp(0.0, 360.0),
            cone_radius_range: p_f32(
                "coneRadiusRange",
                "cone-radius-range",
                template_ext.cone_radius_range,
            )
            .clamp(0.0, 1.0),
            cone_height_range: p_f32(
                "coneHeightRange",
                "cone-height-range",
                template_ext.cone_height_range,
            )
            .clamp(0.0, 1.0),
            emit_from_spawn_point_only: p_bool(
                "emitFromSpawnPointOnly",
                "emit-from-spawn-point-only",
                template_ext.emit_from_spawn_point_only,
            ),
            direction_randomizer: p_f32(
                "directionRandomizer",
                "direction-randomizer",
                template_ext.direction_randomizer,
            )
            .clamp(0.0, 1.0),
            pre_warm_cycles: if effective_emitting {
                p_f32(
                    "preWarmCycles",
                    "pre-warm-cycles",
                    template_ext.pre_warm_cycles as f32,
                )
                .clamp(0.0, 1000.0) as u32
            } else {
                0
            },
            pre_warm_step_offset,
            reset_revision,
            cylinder_radius: p_f32("cylinderRadius", "cylinder-radius", 1.0).max(0.05),
            cylinder_height: p_f32("cylinderHeight", "cylinder-height", 1.0).max(0.05),
            cylinder_radius_range: p_f32("cylinderRadiusRange", "cylinder-radius-range", 1.0)
                .clamp(0.0, 1.0),
            sphere_radius: p_f32("sphereRadius", "sphere-radius", 1.0).max(0.05),
            sphere_radius_range: p_f32("sphereRadiusRange", "sphere-radius-range", 1.0)
                .clamp(0.0, 1.0),
            hemispheric_radius: p_f32("hemisphericRadius", "hemispheric-radius", 1.0).max(0.05),
            hemispheric_radius_range: p_f32(
                "hemisphericRadiusRange",
                "hemispheric-radius-range",
                1.0,
            )
            .clamp(0.0, 1.0),
            emitter_local_offset: if body_emitter_pos.is_finite() {
                body_emitter_pos
            } else {
                Vec3::ZERO
            },
            min_emit_box: p_vec3("minEmitBox", "box-min-pos", Vec3::new(-0.5, 0.0, -0.5)),
            max_emit_box: p_vec3("maxEmitBox", "box-max-pos", Vec3::new(0.5, 0.2, 0.5)),
            min_direction: p_vec3(
                "minDirection",
                "min-direction",
                Vec3::new(-0.35, 1.0, -0.35),
            ),
            max_direction: p_vec3("maxDirection", "max-direction", Vec3::new(0.35, 1.0, 0.35)),
            is_billboard_based: body_billboard_based,
            billboard_mode: ParticleBillboardMode::from_prop_str(body_billboard_str),
            y_invert: p_bool("yInvert", "y-invert", true),
            speed_limit_enabled: p_bool("speedLimitEnabled", "speed-limit", false),
            speed_limit_damping: p_f32("speedLimitDamping", "speed-limit-damping", 0.5)
                .clamp(0.0, 0.99),
            noise_strength: resolved_noise,
            noise_procedural: noise_active,
            noise_brightness,
            noise_octaves,
            noise_persistence,
            noise_animation_speed,
            multi_color: p_bool("multiColor", "multi-color", false),
            color_steps,
            ramp_color_steps,
            ramp_color,
            ramp_active,
            ramp_steps,
            color_remap_steps,
            speed_limit_steps,
            size_steps,
            sprite,
            texture: body_tex,
            sprite_grid: None,
            fluid_render: body_fluid,
            needs_fluid_impostor,
            particles: Vec::new(),
            emit_accum: 0.0,
            has_rendered_particles: false,
            rng_state: (hash_seed.wrapping_add((body_idx as u32) * 1013)) | 1,
        };
        out.push(BuiltParticleBody {
            runner,
            material,
            pending_tex_url,
            local_transform: emitter_offset,
            visibility,
        });
    }
    Some(out)
}

/// Spawns a billboarded dynamic [`ParticleEmitterRunner`] entity (`F14.6`, `P31`, `P32`).
pub fn spawn_particle_system_node(
    ctx: &mut NodeSpawnContext<'_, '_, '_>,
    diagnostics: Option<&mut FxDiagnostics>,
) -> NodeSpawnOutcome {
    let Some(bodies) = build_particle_bodies(ctx, diagnostics) else {
        return NodeSpawnOutcome::FallbackProxy;
    };

    let mut primary_entity: Option<Entity> = None;
    for (body_idx, mut body) in bodies.into_iter().enumerate() {
        run_particle_prewarm(&mut body.runner);
        let body_mat = ctx.materials.add(body.material);
        let mut ecmd = ctx.commands.spawn((
            MeshMaterial3d(body_mat),
            body.local_transform,
            body.visibility,
            ctx.render_layer.clone(),
            NoFrustumCulling,
            NotShadowCaster,
            NotShadowReceiver,
            TwinSceneEntity {
                slot: ctx.slot,
                layer_id: ctx.node.id.clone(),
                is_root: body_idx == 0,
            },
            body.runner,
        ));
        if let Some(url) = body.pending_tex_url {
            ecmd.insert(PendingParticleTexture { url });
        }
        if body_idx == 0 {
            if let Some(parent) = ctx.parent_entity {
                ecmd.insert(ChildOf(parent));
            }
            let entity = ecmd.id();
            ctx.visual_registry
                .register_root(ctx.slot, &ctx.node.id, entity);
            primary_entity = Some(entity);
        } else if let Some(parent_e) = primary_entity {
            ecmd.insert(ChildOf(parent_e));
            let entity = ecmd.id();
            ctx.visual_registry
                .register_child(ctx.slot, &ctx.node.id, entity);
        }
    }
    NodeSpawnOutcome::Handled
}

/// Queues a zero-despawn in-place update for an already spawned [`TwinNodeKind::ParticleSystem`].
///
/// Returns `false` when structural arity (`bodyCount` vs live entities) changed and incremental
/// leaf respawn must recreate the entity tree.
pub(crate) fn queue_particle_in_place_update(
    entities: Vec<Entity>,
    ctx: &mut NodeSpawnContext<'_, '_, '_>,
) -> bool {
    let Some(bodies) = build_particle_bodies(ctx, None) else {
        return false;
    };
    if bodies.len() != entities.len() {
        return false;
    }

    ctx.commands.queue(move |world: &mut World| {
        for (idx, (entity, body)) in entities.into_iter().zip(bodies).enumerate() {
            let (mat_handle, pending_url) = match world.get_entity_mut(entity) {
                Ok(mut e_mut) => {
                    let prev_pending_url =
                        e_mut.get::<PendingParticleTexture>().map(|p| p.url.clone());
                    let prev_state = e_mut.get::<ParticleEmitterRunner>().map(|prev| {
                        (
                            prev.reset_revision,
                            prev.emitting,
                            prev.emit_mode,
                            prev.fluid_render,
                            prev.needs_fluid_impostor,
                            prev.sprite
                                .map(|s| (s.cell_width, s.cell_height, s.cell_size)),
                            prev.texture.clone(),
                            prev.sprite_grid,
                            prev.particles.clone(),
                            prev.emit_accum,
                            prev.only_once_fired,
                            prev.has_rendered_particles,
                            prev.rng_state,
                        )
                    });
                    let mut next_runner = body.runner;
                    let mut clear_mat_tex = false;
                    if let Some((
                        prev_reset,
                        prev_emitting,
                        prev_mode,
                        prev_fluid,
                        _prev_needs_fluid,
                        prev_sprite_dims,
                        prev_tex,
                        prev_sprite_grid,
                        mut prev_particles,
                        prev_accum,
                        prev_fired,
                        prev_rendered,
                        prev_rng,
                    )) = prev_state
                    {
                        let should_reset = next_runner.reset_revision != prev_reset
                            || (!prev_emitting && next_runner.emitting)
                            || prev_mode != next_runner.emit_mode;
                        let same_pending = prev_pending_url == body.pending_tex_url;
                        let next_sprite_dims = next_runner
                            .sprite
                            .map(|s| (s.cell_width, s.cell_height, s.cell_size));
                        if next_runner.texture.is_none()
                            && same_pending
                            && body.pending_tex_url.is_none()
                            && next_runner.fluid_render == prev_fluid
                            && prev_tex.is_some()
                        {
                            next_runner.texture = prev_tex.clone();
                            next_runner.needs_fluid_impostor = false;
                            if prev_sprite_dims == next_sprite_dims {
                                next_runner.sprite_grid = prev_sprite_grid;
                            }
                        } else if next_runner.texture.is_some() {
                            if prev_tex == next_runner.texture
                                && prev_sprite_dims == next_sprite_dims
                            {
                                next_runner.sprite_grid = prev_sprite_grid;
                            }
                        } else if !same_pending || next_runner.fluid_render != prev_fluid {
                            clear_mat_tex = true;
                        }

                        if should_reset {
                            next_runner.particles.clear();
                            next_runner.emit_accum = 0.0;
                            next_runner.only_once_fired = false;
                            next_runner.has_rendered_particles = false;
                            next_runner.rng_state = prev_rng;
                            run_particle_prewarm(&mut next_runner);
                        } else {
                            if prev_particles.len() > next_runner.capacity {
                                prev_particles.truncate(next_runner.capacity);
                            }
                            next_runner.particles = prev_particles;
                            next_runner.emit_accum = prev_accum;
                            next_runner.only_once_fired = prev_fired;
                            next_runner.has_rendered_particles = prev_rendered;
                            next_runner.rng_state = prev_rng;
                        }
                    } else {
                        run_particle_prewarm(&mut next_runner);
                    }

                    let follow_empty = next_runner.follow_mesh_id.is_none();
                    e_mut.insert(next_runner);
                    if idx == 0 && follow_empty {
                        e_mut.insert(body.local_transform);
                    }
                    e_mut.insert(body.visibility);
                    if let Some(url) = body.pending_tex_url.clone() {
                        e_mut.insert(PendingParticleTexture { url });
                    } else {
                        e_mut.remove::<PendingParticleTexture>();
                    }
                    let mat_h = e_mut
                        .get::<MeshMaterial3d<StandardMaterial>>()
                        .map(|m| m.0.clone());
                    (mat_h, (clear_mat_tex, body.material))
                }
                Err(_) => continue,
            };
            let (clear_mat_tex, next_mat_def) = pending_url;
            if let Some(handle) = mat_handle
                && let Some(mut mats) = world.get_resource_mut::<Assets<StandardMaterial>>()
                && let Some(mut mat) = mats.get_mut(&handle)
            {
                mat.alpha_mode = next_mat_def.alpha_mode;
                if next_mat_def.base_color_texture.is_some() {
                    mat.base_color_texture = next_mat_def.base_color_texture;
                } else if clear_mat_tex {
                    mat.base_color_texture = None;
                }
            }
        }
    });
    true
}

type ParticleEmitterQueryData = (
    Entity,
    &'static mut ParticleEmitterRunner,
    Option<&'static Mesh3d>,
    Option<&'static MeshMaterial3d<StandardMaterial>>,
    &'static mut Transform,
    Option<&'static Visibility>,
    Option<&'static ChildOf>,
    Option<&'static PendingParticleTexture>,
);

type ParticleQueries<'w, 's> = ParamSet<
    'w,
    's,
    (
        Query<'w, 's, (&'static GlobalTransform, Option<&'static Mesh3d>)>,
        Query<'w, 's, ParticleEmitterQueryData>,
    ),
>;

/// Grouped ECS resources and queries for [`step_particle_systems`].
#[derive(SystemParam)]
pub struct StepParticleSystemsParams<'w, 's> {
    commands: Commands<'w, 's>,
    time: Res<'w, Time>,
    weather: Option<Res<'w, WeatherRuntimeState>>,
    registry: Option<Res<'w, NodeVisualRegistry>>,
    binary_hub: Option<Res<'w, BinaryAssetHub>>,
    cameras_q: Query<
        'w,
        's,
        (
            &'static Camera,
            &'static GlobalTransform,
            Option<&'static RenderLayers>,
        ),
        With<Camera3d>,
    >,
    meshes: ResMut<'w, Assets<Mesh>>,
    images: Option<ResMut<'w, Assets<Image>>>,
    std_materials: Option<ResMut<'w, Assets<StandardMaterial>>>,
    fluid_impostor_cache: Local<'s, Option<Handle<Image>>>,
    spark_fallback_cache: Local<'s, Option<Handle<Image>>>,
    queries: ParticleQueries<'w, 's>,
}

/// Steps all [`ParticleEmitterRunner`] pools, integrates wind + gravity, and updates billboarded
/// vertex meshes in `PostUpdate`.
pub fn step_particle_systems(mut params: StepParticleSystemsParams<'_, '_>) {
    let base_dt = params.time.delta_secs().clamp(0.0, 0.1);
    let follow_targets: Vec<(Entity, Entity, Option<Entity>)> = params
        .registry
        .as_deref()
        .map(|reg| {
            params
                .queries
                .p1()
                .iter()
                .filter_map(|(entity, runner, _, _, _, _, child_of, _)| {
                    let fid = runner.follow_mesh_id.as_deref()?.trim();
                    if fid.is_empty() {
                        return None;
                    }
                    let target_e = reg.get(runner.slot, fid).and_then(|rec| rec.root_entity)?;
                    Some((entity, target_e, child_of.map(|c| c.0)))
                })
                .collect()
        })
        .unwrap_or_default();

    let mut follow_local_tfs: Vec<(Entity, Vec3, Quat)> = Vec::with_capacity(follow_targets.len());
    let mut resolved_mesh_samplers: bevy::platform::collections::HashMap<Entity, Arc<MeshSurfaceSampler>> =
        bevy::platform::collections::HashMap::new();
    if !follow_targets.is_empty() {
        let gt_q = params.queries.p0();
        for (emitter_e, target_e, parent_opt) in &follow_targets {
            let Ok((target_gt, _)) = gt_q.get(*target_e) else {
                continue;
            };
            let (_, world_rot, world_pos) = target_gt.to_scale_rotation_translation();
            let (local_pos, local_rot) = if let Some(parent_e) = *parent_opt
                && let Ok((parent_gt, _)) = gt_q.get(parent_e)
            {
                let parent_rot = parent_gt.to_scale_rotation_translation().1;
                (
                    parent_gt.affine().inverse().transform_point3(world_pos),
                    (parent_rot.inverse() * world_rot).normalize(),
                )
            } else {
                (world_pos, world_rot)
            };
            if local_pos.is_finite() && local_rot.is_finite() {
                follow_local_tfs.push((*emitter_e, local_pos, local_rot));
            }
        }
    }

    // Resolve triangle-surface samplers for `emit_from_mesh` emitters targeting a scene mesh (`DEF-TWIN-09`).
    let mesh_emit_requests: Vec<(Entity, usize, Option<String>, Option<Entity>)> = params
        .queries
        .p1()
        .iter()
        .filter_map(|(entity, runner, _, _, _, _, child_of, _)| {
            if runner.emit_from_mesh && runner.emit_mesh_sampler.is_none() {
                Some((
                    entity,
                    runner.slot,
                    runner.follow_mesh_id.clone(),
                    child_of.map(|c| c.0),
                ))
            } else {
                None
            }
        })
        .collect();
    if !mesh_emit_requests.is_empty() {
        let gt_q = params.queries.p0();
        for (emitter_e, slot, follow_id, parent_opt) in mesh_emit_requests {
            let mut candidate_entities: Vec<Entity> = Vec::new();
            if let Some(fid) = follow_id.as_deref().map(str::trim).filter(|s| !s.is_empty())
                && let Some(reg) = params.registry.as_deref()
                && let Some(rec) = reg.get(slot, fid)
            {
                if let Some(root_e) = rec.root_entity {
                    candidate_entities.push(root_e);
                }
                candidate_entities.extend(rec.child_entities.iter().copied());
            } else if let Some(parent_e) = parent_opt {
                candidate_entities.push(parent_e);
            }
            for cand_e in candidate_entities {
                if let Ok((cand_gt, Some(mesh_cmp))) = gt_q.get(cand_e)
                    && let Some(mesh) = params.meshes.get(&mesh_cmp.0)
                {
                    let (scale, _, _) = cand_gt.to_scale_rotation_translation();
                    if let Some(sampler) = MeshSurfaceSampler::from_mesh(mesh, scale) {
                        resolved_mesh_samplers.insert(emitter_e, Arc::new(sampler));
                        break;
                    }
                }
            }
        }
    }

    let mut emitter_rotations: bevy::platform::collections::HashMap<Entity, Quat> =
        bevy::platform::collections::HashMap::new();
    let emitter_ids: Vec<Entity> = params.queries.p1().iter().map(|(e, ..)| e).collect();
    {
        let gt_q = params.queries.p0();
        for e in emitter_ids {
            if let Ok((gt, _)) = gt_q.get(e) {
                emitter_rotations.insert(e, gt.to_scale_rotation_translation().1);
            }
        }
    }

    let mut emitters_q = params.queries.p1();
    for (entity, mut runner, mesh3d, mat_h, mut tf, visibility, _, pending_tex) in &mut emitters_q {
        if let Some(sampler) = resolved_mesh_samplers.remove(&entity) {
            runner.emit_mesh_sampler = Some(sampler);
        }
        if let Some((_, next_pos, next_rot)) =
            follow_local_tfs.iter().find(|(e, _, _)| *e == entity)
        {
            tf.translation = *next_pos;
            tf.rotation = *next_rot;
            emitter_rotations.insert(entity, *next_rot);
        }
        if let (Some(pending), Some(hub)) = (pending_tex, params.binary_hub.as_deref())
            && let Some(tex_h) = hub.resolve_image(&pending.url, false)
        {
            if let (Some(mats), Some(mat_cmp)) = (params.std_materials.as_deref_mut(), mat_h)
                && let Some(mut mat) = mats.get_mut(&mat_cmp.0)
            {
                mat.base_color_texture = Some(tex_h.clone());
            }
            runner.texture = Some(tex_h);
            runner.sprite_grid = None;
            runner.needs_fluid_impostor = false;
            params
                .commands
                .entity(entity)
                .remove::<PendingParticleTexture>();
        }
        if runner.needs_fluid_impostor
            && runner.texture.is_none()
            && let (Some(imgs), Some(mats), Some(mat_cmp)) = (
                params.images.as_deref_mut(),
                params.std_materials.as_deref_mut(),
                mat_h,
            )
        {
            let handle = params
                .fluid_impostor_cache
                .get_or_insert_with(|| imgs.add(fluid_impostor_image()))
                .clone();
            if let Some(mut mat) = mats.get_mut(&mat_cmp.0)
                && mat.base_color_texture.is_none()
            {
                mat.base_color_texture = Some(handle.clone());
            }
            runner.texture = Some(handle);
            runner.sprite_grid = None;
            runner.needs_fluid_impostor = false;
        } else if !runner.fluid_render
            && runner.texture.is_none()
            && let (Some(imgs), Some(mats), Some(mat_cmp)) = (
                params.images.as_deref_mut(),
                params.std_materials.as_deref_mut(),
                mat_h,
            )
        {
            let handle = params
                .spark_fallback_cache
                .get_or_insert_with(|| imgs.add(soft_radial_spark_image()))
                .clone();
            if let Some(mut mat) = mats.get_mut(&mat_cmp.0)
                && mat.base_color_texture.is_none()
            {
                mat.base_color_texture = Some(handle.clone());
            }
            if pending_tex.is_none() {
                runner.texture = Some(handle);
                runner.sprite_grid = None;
            }
        }
        if runner.sprite_grid.is_none()
            && let (Some(sprite), Some(tex_h), Some(imgs)) = (
                runner.sprite,
                runner.texture.as_ref(),
                params.images.as_deref(),
            )
            && let Some(img) = imgs.get(tex_h)
        {
            let sz = img.size();
            let cw = sprite.cell_width.max(1);
            let ch = sprite.cell_height.max(1);
            runner.sprite_grid = Some(((sz.x / cw).max(1), (sz.y / ch).max(1)));
        }

        if visibility.is_some_and(|v| *v == Visibility::Hidden) {
            if !runner.particles.is_empty() || runner.has_rendered_particles || mesh3d.is_some() {
                runner.particles.clear();
                runner.emit_accum = 0.0;
                runner.has_rendered_particles = false;
                if mesh3d.is_some() {
                    params.commands.entity(entity).remove::<Mesh3d>();
                }
            }
            continue;
        }

        // BabylonJS `updateSpeed` defines simulation delta per 1/60s frame (`0.0167` ≈ 1.0x real time).
        let safe_speed = if runner.update_speed.is_finite() {
            (runner.update_speed * 60.0).clamp(0.0, 10.0)
        } else {
            1.0
        };
        let dt = base_dt * safe_speed;
        let wind_2d = params
            .weather
            .as_deref()
            .map_or(Vec2::ZERO, |w| w.wind_vec(runner.slot));
        let wind = Vec3::new(wind_2d.x, 0.0, wind_2d.y);
        let gravity = if runner.gravity.is_finite() {
            runner.gravity
        } else {
            Vec3::new(0.0, -9.8, 0.0)
        };

        // Age & integrate existing particles
        let noise_strength = runner.noise_strength.max(Vec3::ZERO);
        let damping_coef = runner.speed_limit_damping.clamp(0.0, 0.99);
        let damping_factor = if runner.speed_limit_enabled {
            (1.0 - damping_coef * dt).max(0.0)
        } else {
            1.0
        };
        let mut write_idx = 0;
        for read_idx in 0..runner.particles.len() {
            let mut p = runner.particles[read_idx].clone();
            p.age += dt;
            if p.age < p.max_life {
                p.vel += (gravity + wind * 0.4) * dt;
                if runner.noise_procedural && noise_strength.length_squared() > 1e-6 {
                    let octaves = runner.noise_octaves.clamp(1, 8);
                    let persistence = runner.noise_persistence.clamp(0.0, 1.0);
                    let brightness = runner.noise_brightness.clamp(0.0, 2.0);
                    let anim_speed = runner.noise_animation_speed.clamp(0.0, 10.0);
                    let t_noise = p.age * anim_speed;
                    let mut acc = Vec3::ZERO;
                    let mut amp = (0.4 + 0.6 * brightness).clamp(0.0, 2.0);
                    let mut freq = 1.0_f32;
                    let mut norm = 0.0_f32;
                    for oct in 0..octaves {
                        let o = oct as f32 * 0.73;
                        let px = (read_idx as f32 * 1.618
                            + t_noise * 7.3 * freq
                            + p.pos.y * 0.37 * freq
                            + o)
                            .sin();
                        let py = (read_idx as f32 * 1.941
                            + t_noise * 6.4 * freq
                            + p.pos.z * 0.41 * freq
                            + o)
                            .sin();
                        let pz = (read_idx as f32 * 2.317
                            + t_noise * 5.9 * freq
                            + p.pos.x * 0.43 * freq
                            + o)
                            .cos();
                        acc += Vec3::new(px, py, pz) * amp;
                        norm += amp;
                        amp *= persistence;
                        freq *= 2.0;
                    }
                    let sample = if norm > 1e-5 { acc / norm } else { Vec3::ZERO };
                    p.vel += sample * noise_strength * (brightness * 2.0) * dt;
                }
                if runner.speed_limit_enabled {
                    if runner.speed_limit_steps.is_empty() {
                        p.vel *= damping_factor;
                    } else {
                        let t = (p.age / p.max_life).clamp(0.0, 1.0);
                        let limit =
                            sample_range_steps(&runner.speed_limit_steps, t, p.seed).max(0.0);
                        let mag = p.vel.length();
                        if mag > limit && mag > 1e-5 {
                            let target = mag + (limit - mag) * damping_coef;
                            p.vel = (p.vel / mag) * target;
                        }
                    }
                }
                p.pos += p.vel * dt;
                runner.particles[write_idx] = p;
                write_idx += 1;
            }
        }
        runner.particles.truncate(write_idx);

        // O(N) spatial-grid SPH-lite fluid pressure separation & viscosity cohesion pass when
        // `fluid_render` is active (`DEF-TWIN-09`).
        if runner.fluid_render && runner.particles.len() >= 2 && runner.particles.len() <= 2_000 {
            let h = (runner.max_size * 1.4).clamp(0.15, 4.0);
            let inv_h = 1.0 / h;
            let mut grid: bevy::platform::collections::HashMap<(i32, i32, i32), Vec<usize>> =
                bevy::platform::collections::HashMap::with_capacity(runner.particles.len());
            for (idx, p) in runner.particles.iter().enumerate() {
                let cell = (
                    (p.pos.x * inv_h).floor() as i32,
                    (p.pos.y * inv_h).floor() as i32,
                    (p.pos.z * inv_h).floor() as i32,
                );
                grid.entry(cell).or_default().push(idx);
            }
            let n = runner.particles.len();
            let mut dv = vec![Vec3::ZERO; n];
            let mut dp = vec![Vec3::ZERO; n];
            for (i, pi) in runner.particles.iter().enumerate() {
                let cx = (pi.pos.x * inv_h).floor() as i32;
                let cy = (pi.pos.y * inv_h).floor() as i32;
                let cz = (pi.pos.z * inv_h).floor() as i32;
                let mut pressure_push = Vec3::ZERO;
                let mut vel_avg = Vec3::ZERO;
                let mut nbr_count = 0_u32;
                for ox in -1..=1 {
                    for oy in -1..=1 {
                        for oz in -1..=1 {
                            let Some(bucket) = grid.get(&(cx + ox, cy + oy, cz + oz)) else {
                                continue;
                            };
                            for &j in bucket {
                                if j == i {
                                    continue;
                                }
                                let pj = &runner.particles[j];
                                let diff = pi.pos - pj.pos;
                                let d2 = diff.length_squared();
                                if d2 < h * h {
                                    let d = d2.sqrt().max(1e-4);
                                    let w = 1.0 - d / h;
                                    let dir = if d > 1e-4 { diff / d } else { Vec3::Y };
                                    pressure_push += dir * (w * w);
                                    vel_avg += pj.vel;
                                    nbr_count += 1;
                                    if nbr_count >= 12 {
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
                if nbr_count > 0 {
                    let inv_n = 1.0 / nbr_count as f32;
                    let visc = (vel_avg * inv_n - pi.vel) * 0.18;
                    dv[i] = (pressure_push * 4.5 + visc) * dt;
                    dp[i] = pressure_push * (h * 0.08 * dt);
                }
            }
            for i in 0..n {
                runner.particles[i].vel += dv[i];
                runner.particles[i].pos += dp[i];
            }
        }

        // Emit new particles only when `emitting` is true
        if runner.emitting {
            match runner.emit_mode {
                ParticleEmitMode::OnlyOnce => {
                    if !runner.only_once_fired {
                        runner.only_once_fired = true;
                        let burst = (runner.manual_emit_count as usize).min(runner.capacity);
                        for _ in 0..burst {
                            runner.spawn_particle();
                        }
                    }
                }
                ParticleEmitMode::PerSecond => {
                    let rate = if runner.emit_rate.is_finite() {
                        runner.emit_rate.clamp(0.0, 5_000.0)
                    } else {
                        0.0
                    };
                    if rate > 0.0 {
                        runner.emit_accum += dt * rate;
                        let to_spawn = (runner.emit_accum.floor() as usize).min(runner.capacity);
                        runner.emit_accum -= to_spawn as f32;
                        for _ in 0..to_spawn {
                            runner.spawn_particle();
                        }
                    }
                }
            }
        }

        if runner.particles.is_empty() {
            if mesh3d.is_some() {
                params.commands.entity(entity).remove::<Mesh3d>();
            }
            runner.has_rendered_particles = false;
            continue;
        }
        runner.has_rendered_particles = true;

        // Camera billboard basis in emitter-local space (or fixed local plane when `is_billboard_based == false`)
        let (right, up, cam_fwd) = if runner.is_billboard_based {
            let emitter_rot = emitter_rotations
                .get(&entity)
                .copied()
                .unwrap_or(tf.rotation);
            let emitter_inv = emitter_rot.inverse();
            params
                .cameras_q
                .iter()
                .find(|(cam, _, rl)| {
                    cam.is_active
                        && rl.is_none_or(|layers| {
                            layers.intersects(&RenderLayers::layer(runner.slot))
                        })
                })
                .map_or((Vec3::X, Vec3::Y, Vec3::NEG_Z), |(_, cgt, _)| {
                    (
                        (emitter_inv * cgt.right().as_vec3()).normalize_or(Vec3::X),
                        (emitter_inv * cgt.up().as_vec3()).normalize_or(Vec3::Y),
                        (emitter_inv * cgt.forward().as_vec3()).normalize_or(Vec3::NEG_Z),
                    )
                })
        } else {
            (Vec3::X, Vec3::Y, Vec3::Z)
        };

        if let Some(existing_mesh3d) = mesh3d
            && let Some(mut mesh) = params.meshes.get_mut(&existing_mesh3d.0)
        {
            update_particle_mesh_in_place(&mut mesh, &runner, right, up, cam_fwd);
        } else {
            let next_mesh = build_particle_mesh(&runner, right, up, cam_fwd);
            params
                .commands
                .entity(entity)
                .insert(Mesh3d(params.meshes.add(next_mesh)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{ParticleEmitterRunner, spawn_particle_system_node, step_particle_systems};
    use crate::env::{SlotSurfaceModifiers, WeatherRuntimeState};
    use crate::registry::NodeVisualRegistry;
    use crate::scene3d::{NodeSpawnContext, NodeSpawnOutcome};
    use bevy::asset::RenderAssetUsages;
    use bevy::camera::visibility::RenderLayers;
    use bevy::prelude::*;
    use bevy::render::render_resource::{Extent3d, TextureDimension, TextureFormat};
    use digitaltwin_scene::{
        TwinAlphaBlendMode, TwinEmitterShape, TwinNodeKind, TwinNodePayload, TwinPropValue,
        TwinSceneDocument, TwinSceneNode,
    };
    use bevy::platform::collections::HashMap;
    use std::time::Duration;

    #[test]
    fn supports_all_six_emitter_shapes_and_only_once_burst_mode() {
        let shapes = [
            TwinEmitterShape::Box,
            TwinEmitterShape::Cone,
            TwinEmitterShape::Cylinder,
            TwinEmitterShape::Hemisphere,
            TwinEmitterShape::Point,
            TwinEmitterShape::Sphere,
        ];
        for shape in shapes {
            let mut node = TwinSceneNode {
                id: format!("ps-{shape:?}"),
                kind: TwinNodeKind::ParticleSystem,
                payload: Some(TwinNodePayload::ParticleSystem {
                    use_gpu: true,
                    capacity: 120,
                    texture_url: None,
                    update_speed: 0.01,
                    gravity: [0.0, -9.8, 0.0],
                    blend_mode: TwinAlphaBlendMode::Add,
                    emitter_shape: shape,
                    emit_rate: 40,
                    min_power: 1.0,
                    max_power: 3.0,
                    min_size: 0.2,
                    max_size: 0.5,
                    min_life: 0.5,
                    max_life: 1.5,
                    color_start: "#ffab40".to_owned(),
                    color_end: "#ff3d00".to_owned(),
                    fluid_render: false,
                    ext: Default::default(),
                }),
                ..TwinSceneNode::default()
            };
            if shape == TwinEmitterShape::Box {
                node.extra_props.insert(
                    "emit-mode".to_owned(),
                    TwinPropValue::Str("only-once".to_owned()),
                );
                node.extra_props
                    .insert("manual-emit-count".to_owned(), TwinPropValue::Int(24));
            }

            let doc = TwinSceneDocument {
                nodes: vec![node.clone()],
                ..TwinSceneDocument::default()
            };
            let mut app = App::new();
            app.add_plugins(MinimalPlugins);
            app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
                Duration::from_secs_f32(0.05),
            ));
            app.init_resource::<Assets<Mesh>>();
            app.init_resource::<Assets<StandardMaterial>>();
            app.init_resource::<NodeVisualRegistry>();
            app.init_resource::<WeatherRuntimeState>();
            app.add_systems(Update, step_particle_systems);

            let mat_map = HashMap::new();
            {
                let world = app.world_mut();
                world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                    world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                        world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                            let mut cmds = world.commands();
                            let mut ctx = NodeSpawnContext {
                                slot: 0,
                                render_layer: RenderLayers::layer(0),
                                node: &node,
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
                                spawn_particle_system_node(&mut ctx, None),
                                NodeSpawnOutcome::Handled
                            );
                        });
                    });
                });
                app.world_mut().flush();
            }

            // First frame initializes Time; second frame advances by ManualDuration(0.05).
            assert!(
                app.world()
                    .entity(
                        app.world()
                            .resource::<NodeVisualRegistry>()
                            .get(0, &node.id)
                            .and_then(|r| r.root_entity)
                            .expect("particle entity")
                    )
                    .get::<Mesh3d>()
                    .is_none(),
                "0-vertex Mesh3d must NOT be attached before particles emit"
            );
            app.update();
            app.update();

            let e = app
                .world()
                .resource::<NodeVisualRegistry>()
                .get(0, &node.id)
                .and_then(|r| r.root_entity)
                .expect("particle entity");
            assert!(
                app.world()
                    .entity(e)
                    .contains::<bevy::camera::visibility::NoFrustumCulling>(),
                "particle entity must disable frustum culling because initial mesh starts empty"
            );
            let runner = app
                .world()
                .entity(e)
                .get::<ParticleEmitterRunner>()
                .expect("runner");
            assert!(
                runner.alive_count() > 0,
                "{shape:?} failed to emit particles"
            );
            let mesh3d = app
                .world()
                .entity(e)
                .get::<Mesh3d>()
                .expect("Mesh3d attached once particles are alive");
            let mesh_asset = app
                .world()
                .resource::<Assets<Mesh>>()
                .get(&mesh3d.0)
                .expect("particle mesh asset");
            assert!(mesh_asset.count_vertices() > 0);
            if shape == TwinEmitterShape::Box {
                assert_eq!(runner.alive_count(), 24);
            }
        }
    }

    #[test]
    fn particle_system_sanitizes_nan_respects_zero_emit_rate_and_skips_hidden() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.05),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<WeatherRuntimeState>();
        app.add_systems(Update, step_particle_systems);

        let nan_zero_node = TwinSceneNode {
            id: "ps-zero".into(),
            kind: TwinNodeKind::ParticleSystem,
            payload: Some(TwinNodePayload::ParticleSystem {
                use_gpu: true,
                capacity: 64,
                texture_url: None,
                update_speed: f32::NAN,
                gravity: [f32::NAN, f32::INFINITY, 0.0],
                blend_mode: TwinAlphaBlendMode::Add,
                emitter_shape: TwinEmitterShape::Point,
                emit_rate: 0,
                min_power: f32::NAN,
                max_power: 2.0,
                min_size: f32::NAN,
                max_size: 0.4,
                min_life: f32::NAN,
                max_life: 1.0,
                color_start: "#ffffff".into(),
                color_end: "#ffffff".into(),
                fluid_render: false,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        };
        let mut hidden_node = TwinSceneNode {
            id: "ps-hidden".into(),
            kind: TwinNodeKind::ParticleSystem,
            visible: false,
            payload: Some(TwinNodePayload::ParticleSystem {
                use_gpu: true,
                capacity: 64,
                texture_url: None,
                update_speed: 0.01,
                gravity: [0.0, 0.0, 0.0],
                blend_mode: TwinAlphaBlendMode::Add,
                emitter_shape: TwinEmitterShape::Point,
                emit_rate: 50,
                min_power: 0.5,
                max_power: 1.0,
                min_size: 0.2,
                max_size: 0.3,
                min_life: 1.0,
                max_life: 2.0,
                color_start: "#ffffff".into(),
                color_end: "#ffffff".into(),
                fluid_render: false,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        };
        hidden_node
            .extra_props
            .insert("min-scale".into(), TwinPropValue::Float(f64::NAN));
        let doc = TwinSceneDocument {
            nodes: vec![nan_zero_node.clone(), hidden_node.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        for node in [&nan_zero_node, &hidden_node] {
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
                                spawn_particle_system_node(&mut ctx, None),
                                NodeSpawnOutcome::Handled
                            );
                        }
                    });
                });
            });
            app.world_mut().flush();
        }

        app.update();
        app.update();

        let reg = app.world().resource::<NodeVisualRegistry>();
        let zero_e = reg.get(0, "ps-zero").and_then(|r| r.root_entity).unwrap();
        let zero_runner = app
            .world()
            .entity(zero_e)
            .get::<ParticleEmitterRunner>()
            .unwrap();
        assert!(zero_runner.update_speed.is_finite());
        assert!(zero_runner.gravity.is_finite());
        assert_eq!(zero_runner.emit_rate, 0.0);
        assert_eq!(zero_runner.alive_count(), 0);

        let hidden_e = reg.get(0, "ps-hidden").and_then(|r| r.root_entity).unwrap();
        let hidden_runner = app
            .world()
            .entity(hidden_e)
            .get::<ParticleEmitterRunner>()
            .unwrap();
        assert!(hidden_runner.min_scale.is_finite());
        assert_eq!(hidden_runner.alive_count(), 0);
        assert!(app.world().entity(zero_e).get::<Mesh3d>().is_none());
        assert!(app.world().entity(hidden_e).get::<Mesh3d>().is_none());
        assert!(
            app.world()
                .resource::<Assets<Mesh>>()
                .iter()
                .all(|(_, m)| m.count_vertices() > 0),
            "must never allocate 0-vertex Mesh assets"
        );
    }

    #[test]
    fn supports_multi_body_sub_emitters_and_speed_limit_damping() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.05),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<WeatherRuntimeState>();
        app.add_systems(Update, step_particle_systems);

        let mut node = TwinSceneNode {
            id: "ps-multi".into(),
            kind: TwinNodeKind::ParticleSystem,
            payload: Some(TwinNodePayload::ParticleSystem {
                use_gpu: true,
                capacity: 64,
                texture_url: None,
                update_speed: 0.01,
                gravity: [0.0, 0.0, 0.0],
                blend_mode: TwinAlphaBlendMode::Add,
                emitter_shape: TwinEmitterShape::Cone,
                emit_rate: 40,
                min_power: 10.0,
                max_power: 10.0,
                min_size: 0.2,
                max_size: 0.2,
                min_life: 1.0,
                max_life: 1.0,
                color_start: "#ffffff".into(),
                color_end: "#38bdf8".into(),
                fluid_render: false,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        };
        node.extra_props
            .insert("bodyCount".into(), TwinPropValue::Int(2));
        node.extra_props
            .insert("speed-limit".into(), TwinPropValue::Bool(true));
        node.extra_props
            .insert("speed-limit-damping".into(), TwinPropValue::Float(0.8));
        node.extra_props.insert(
            "billboard-mode".into(),
            TwinPropValue::Str("stretch".into()),
        );
        node.extra_props.insert(
            "body:2:emitterShape".into(),
            TwinPropValue::Str("sphere".into()),
        );
        node.extra_props.insert(
            "body:2:emitterPosition".into(),
            TwinPropValue::Vec3([0.0, 2.0, 0.0]),
        );

        let doc = TwinSceneDocument {
            nodes: vec![node.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: bevy::camera::visibility::RenderLayers::layer(0),
                            node: &node,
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
                            spawn_particle_system_node(&mut ctx, None),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
            app.world_mut().flush();
        }
        app.update();
        app.update();

        let reg = app.world().resource::<NodeVisualRegistry>();
        let rec = reg.get(0, "ps-multi").expect("multi body registered");
        assert_eq!(rec.child_entities.len(), 1);
        let child_e = rec.child_entities[0];
        let child_runner = app
            .world()
            .entity(child_e)
            .get::<ParticleEmitterRunner>()
            .unwrap();
        assert_eq!(child_runner.emitter_shape, TwinEmitterShape::Sphere);
    }

    #[test]
    fn gradient_step_parsers_and_samplers_interpolate_and_clamp() {
        let color_stops = super::parse_color_steps(&[
            "invalid".to_owned(),
            "1|#0000ff".to_owned(),
            "0|#ff0000".to_owned(),
        ]);
        assert_eq!(color_stops.len(), 2);
        let c_lo = super::sample_color_steps(&color_stops, -0.2);
        assert!((c_lo[0] - 1.0).abs() < 1e-4 && c_lo[2] < 1e-4);
        let c_mid = super::sample_color_steps(&color_stops, 0.5);
        assert!((c_mid[0] - 0.5).abs() < 1e-3 && (c_mid[2] - 0.5).abs() < 1e-3);
        let c_hi = super::sample_color_steps(&color_stops, 1.5);
        assert!(c_hi[0] < 1e-4 && (c_hi[2] - 1.0).abs() < 1e-4);

        let range_stops = super::parse_range_steps(&[
            "bad".to_owned(),
            "1|2.0|4.0".to_owned(),
            "0|0.0|2.0".to_owned(),
        ]);
        assert_eq!(range_stops.len(), 2);
        assert!((super::sample_range_steps(&range_stops, 0.5, 0.0) - 1.0).abs() < 1e-4);
        assert!((super::sample_range_steps(&range_stops, 0.5, 0.5) - 2.0).abs() < 1e-4);
        assert!((super::sample_range_steps(&range_stops, 1.4, 1.0) - 4.0).abs() < 1e-4);
    }

    #[test]
    fn sprite_cell_uv_and_fluid_impostor_pixels_match_spec() {
        let (lo_n, hi_n) = super::sprite_cell_uv(5, 4, 4, false);
        assert!((lo_n[0] - 0.25).abs() < 1e-5 && (lo_n[1] - 0.25).abs() < 1e-5);
        assert!((hi_n[0] - 0.50).abs() < 1e-5 && (hi_n[1] - 0.50).abs() < 1e-5);

        let (lo_i, hi_i) = super::sprite_cell_uv(5, 4, 4, true);
        assert!((lo_i[0] - 0.25).abs() < 1e-5 && (lo_i[1] - 0.50).abs() < 1e-5);
        assert!((hi_i[0] - 0.50).abs() < 1e-5 && (hi_i[1] - 0.25).abs() < 1e-5);

        let img = super::fluid_impostor_image();
        assert_eq!(img.size(), UVec2::new(64, 64));
        let data = img.data.as_ref().expect("impostor pixel buffer");
        let corner_alpha = data[3];
        let center_idx = (32 * 64 + 32) * 4;
        let center_alpha = data[center_idx + 3];
        assert_eq!(corner_alpha, 0);
        assert_eq!(center_alpha, 255);
    }

    #[test]
    fn spawned_emitter_honors_size_gradient_steps_within_bounds() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.05),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<WeatherRuntimeState>();
        app.add_systems(Update, step_particle_systems);

        let mut node = TwinSceneNode {
            id: "ps-size-grad".into(),
            kind: TwinNodeKind::ParticleSystem,
            payload: Some(TwinNodePayload::ParticleSystem {
                use_gpu: true,
                capacity: 32,
                texture_url: None,
                update_speed: 1.0,
                gravity: [0.0, 0.0, 0.0],
                blend_mode: TwinAlphaBlendMode::Combine,
                emitter_shape: TwinEmitterShape::Point,
                emit_rate: 100,
                min_power: 0.0,
                max_power: 0.0,
                min_size: 1.0,
                max_size: 1.0,
                min_life: 1.0,
                max_life: 1.0,
                color_start: "#ffffff".into(),
                color_end: "#ffffff".into(),
                fluid_render: false,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        };
        node.extra_props.insert(
            "body:1:sizeGradientSteps".into(),
            TwinPropValue::StrList(vec!["0|0.4|0.6".into(), "1|0.7|0.9".into()]),
        );

        let doc = TwinSceneDocument {
            nodes: vec![node.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &node,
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
                            spawn_particle_system_node(&mut ctx, None),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
            app.world_mut().flush();
        }
        app.update();
        app.update();
        app.update();

        let e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "ps-size-grad")
            .and_then(|r| r.root_entity)
            .unwrap();
        let mesh3d = app.world().entity(e).get::<Mesh3d>().unwrap();
        let mesh = app
            .world()
            .resource::<Assets<Mesh>>()
            .get(&mesh3d.0)
            .unwrap();
        let Some(bevy::mesh::VertexAttributeValues::Float32x3(pos)) =
            mesh.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing particle positions");
        };
        assert!(pos.len() >= 4);
        let width = Vec3::from_array(pos[1]).distance(Vec3::from_array(pos[0]));
        assert!(
            (0.39..=0.91).contains(&width),
            "quad width {width} outside [0.4, 0.9]"
        );
    }

    #[test]
    fn particle_manager_child_inherits_template_follows_mesh_and_supports_ext_fields() {
        use digitaltwin_scene::TwinParticleSystemExt;
        use std::time::Duration;

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.05),
        ));
        app.init_resource::<WeatherRuntimeState>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.add_systems(PostUpdate, step_particle_systems);

        let follow_target_e = app
            .world_mut()
            .spawn((
                Transform::from_xyz(12.0, 3.0, -4.0),
                GlobalTransform::from(Transform::from_xyz(12.0, 3.0, -4.0)),
            ))
            .id();

        let manager_node = TwinSceneNode {
            id: "ps-mgr".into(),
            kind: TwinNodeKind::ParticleSystem,
            payload: Some(TwinNodePayload::ParticleSystem {
                use_gpu: false,
                capacity: 64,
                texture_url: None,
                update_speed: 0.01,
                gravity: [0.0, 0.0, 0.0],
                blend_mode: TwinAlphaBlendMode::Add,
                emitter_shape: TwinEmitterShape::Cone,
                emit_rate: 120,
                min_power: 1.0,
                max_power: 1.0,
                min_size: 1.0,
                max_size: 1.0,
                min_life: 1.0,
                max_life: 1.0,
                color_start: "#ff0000".into(),
                color_end: "#00ff00".into(),
                fluid_render: false,
                ext: Box::new(TwinParticleSystemExt {
                    particle_role: 0,
                    emitting: true,
                    cone_angle: 360.0,
                    pre_warm_cycles: 5,
                    min_scale: [1.5, 0.5],
                    max_scale: [2.0, 0.5],
                    min_initial_rotation: 0.5,
                    max_initial_rotation: 0.5,
                    is_billboard_based: false,
                    noise_strength: [2.0, 3.0, 4.0],
                    ..TwinParticleSystemExt::default()
                }),
            }),
            ..TwinSceneNode::default()
        };
        let child_emitting = TwinSceneNode {
            id: "ps-child-active".into(),
            parent_id: Some("ps-mgr".into()),
            kind: TwinNodeKind::ParticleSystem,
            payload: Some(TwinNodePayload::ParticleSystem {
                use_gpu: true,
                capacity: 10,
                texture_url: None,
                update_speed: 0.01,
                gravity: [0.0, 0.0, 0.0],
                blend_mode: TwinAlphaBlendMode::Combine,
                emitter_shape: TwinEmitterShape::Point,
                emit_rate: 1,
                min_power: 0.0,
                max_power: 0.0,
                min_size: 0.1,
                max_size: 0.1,
                min_life: 0.2,
                max_life: 0.2,
                color_start: "#ffffff".into(),
                color_end: "#ffffff".into(),
                fluid_render: false,
                ext: Box::new(TwinParticleSystemExt {
                    particle_role: 1,
                    emitting: true,
                    follow_mesh_id: Some("target-box".into()),
                    ..TwinParticleSystemExt::default()
                }),
            }),
            ..TwinSceneNode::default()
        };
        let child_paused = TwinSceneNode {
            id: "ps-child-paused".into(),
            parent_id: Some("ps-mgr".into()),
            kind: TwinNodeKind::ParticleSystem,
            payload: Some(TwinNodePayload::ParticleSystem {
                use_gpu: true,
                capacity: 10,
                texture_url: None,
                update_speed: 0.01,
                gravity: [0.0, 0.0, 0.0],
                blend_mode: TwinAlphaBlendMode::Combine,
                emitter_shape: TwinEmitterShape::Point,
                emit_rate: 1,
                min_power: 0.0,
                max_power: 0.0,
                min_size: 0.1,
                max_size: 0.1,
                min_life: 0.2,
                max_life: 0.2,
                color_start: "#ffffff".into(),
                color_end: "#ffffff".into(),
                fluid_render: false,
                ext: Box::new(TwinParticleSystemExt {
                    particle_role: 1,
                    emitting: false,
                    ..TwinParticleSystemExt::default()
                }),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![
                manager_node.clone(),
                child_emitting.clone(),
                child_paused.clone(),
            ],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "target-box", follow_target_e);
                        let mut cmds = world.commands();
                        for node in [&manager_node, &child_emitting, &child_paused] {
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
                                spawn_particle_system_node(&mut ctx, None),
                                NodeSpawnOutcome::Handled
                            );
                        }
                    });
                });
            });
        app.world_mut().flush();

        let reg = app.world().resource::<NodeVisualRegistry>();
        let e_mgr = reg.get(0, "ps-mgr").unwrap().root_entity.unwrap();
        let e_act = reg.get(0, "ps-child-active").unwrap().root_entity.unwrap();
        let e_paused = reg.get(0, "ps-child-paused").unwrap().root_entity.unwrap();

        // Manager suppresses emitting when child particle nodes exist.
        let r_mgr = app
            .world()
            .entity(e_mgr)
            .get::<ParticleEmitterRunner>()
            .unwrap();
        assert!(!r_mgr.emitting);
        assert_eq!(r_mgr.alive_count(), 0);

        // Active child inherits template from parent, pre-warms immediately, and captures ext props.
        let r_act = app
            .world()
            .entity(e_act)
            .get::<ParticleEmitterRunner>()
            .unwrap();
        assert!(r_act.emitting);
        assert!(!r_act.use_gpu);
        assert!(
            r_act.alive_count() > 0,
            "pre_warm_cycles should pre-populate particles"
        );
        assert!((r_act.cone_angle_deg - 360.0).abs() < 1e-4);
        assert!((r_act.min_scale - Vec2::new(1.5, 0.5)).length() < 1e-4);
        assert!(!r_act.is_billboard_based);
        assert!((r_act.noise_strength - Vec3::new(2.0, 3.0, 4.0)).length() < 1e-4);

        // Paused child inherits template without emitting or pre-warming.
        let r_paused = app
            .world()
            .entity(e_paused)
            .get::<ParticleEmitterRunner>()
            .unwrap();
        assert!(!r_paused.emitting);
        assert_eq!(r_paused.alive_count(), 0);

        // Step updates follow_mesh_id transform toward target-box without Bevy aliasing panic.
        app.update();
        app.update();
        let tf_act = *app.world().entity(e_act).get::<Transform>().unwrap();
        assert!(tf_act.translation.distance(Vec3::new(12.0, 3.0, -4.0)) < 1e-4);
        let r_paused_after = app
            .world()
            .entity(e_paused)
            .get::<ParticleEmitterRunner>()
            .unwrap();
        assert_eq!(r_paused_after.alive_count(), 0);
    }

    #[test]
    fn multi_body_emitter_offset_per_body_props_and_radius_ranges_work() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();

        let mut extra = std::collections::BTreeMap::new();
        extra.insert("bodyCount".into(), TwinPropValue::Int(2));
        extra.insert(
            "body:1:emitterShape".into(),
            TwinPropValue::Str("cylinder".into()),
        );
        extra.insert(
            "body:1:emitterPosition".into(),
            TwinPropValue::Vec3([0.0, 2.5, 0.0]),
        );
        extra.insert("body:1:cylinderRadius".into(), TwinPropValue::Float(4.0));
        extra.insert(
            "body:1:cylinderRadiusRange".into(),
            TwinPropValue::Float(0.25),
        );
        extra.insert("body:1:minAngle".into(), TwinPropValue::Float(90.0));
        extra.insert("body:1:maxAngle".into(), TwinPropValue::Float(90.0));
        extra.insert(
            "body:2:emitterShape".into(),
            TwinPropValue::Str("sphere".into()),
        );
        extra.insert(
            "body:2:emitterPosition".into(),
            TwinPropValue::Vec3([3.0, 1.2, -2.0]),
        );
        extra.insert("body:2:updateSpeed".into(), TwinPropValue::Float(0.04));
        extra.insert("body:2:minScale".into(), TwinPropValue::Float(2.0));
        extra.insert("body:2:maxScale".into(), TwinPropValue::Float(3.5));
        extra.insert("body:2:sphereRadius".into(), TwinPropValue::Float(5.0));
        extra.insert("body:2:sphereRadiusRange".into(), TwinPropValue::Float(0.1));

        let node = TwinSceneNode {
            id: "ps-multi".into(),
            kind: TwinNodeKind::ParticleSystem,
            visible: true,
            position: [10.0, 0.0, 5.0],
            scale: [1.0, 1.0, 1.0],
            extra_props: extra,
            payload: Some(TwinNodePayload::ParticleSystem {
                use_gpu: true,
                capacity: 64,
                texture_url: None,
                update_speed: 0.01,
                gravity: [0.0, 0.0, 0.0],
                blend_mode: TwinAlphaBlendMode::Add,
                emitter_shape: TwinEmitterShape::Cylinder,
                emit_rate: 20,
                min_power: 0.0,
                max_power: 0.0,
                min_size: 0.5,
                max_size: 0.5,
                min_life: 2.0,
                max_life: 2.0,
                color_start: "#ffffff".into(),
                color_end: "#ffffff".into(),
                fluid_render: false,
                ext: Box::new(digitaltwin_scene::TwinParticleSystemExt {
                    emitting: true,
                    ..digitaltwin_scene::TwinParticleSystemExt::default()
                }),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![node.clone()],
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
                            node: &node,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: None,
                            local_transform: Transform::from_xyz(10.0, 0.0, 5.0),
                            world_transform: Transform::from_xyz(10.0, 0.0, 5.0),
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
                            spawn_particle_system_node(&mut ctx, None),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
        app.world_mut().flush();

        let reg = app.world().resource::<NodeVisualRegistry>();
        let rec = reg.get(0, "ps-multi").unwrap();
        let e1 = rec.root_entity.unwrap();
        let e2 = rec.child_entities[0];

        // Body 1 keeps root transform intact while applying body:1:emitterPosition to spawned particles
        let tf1 = *app.world().entity(e1).get::<Transform>().unwrap();
        assert!(tf1.translation.distance(Vec3::new(10.0, 0.0, 5.0)) < 1e-4);
        let mut r1 = app
            .world()
            .entity(e1)
            .get::<ParticleEmitterRunner>()
            .unwrap()
            .clone();
        assert!((r1.emitter_local_offset - Vec3::new(0.0, 2.5, 0.0)).length() < 1e-4);
        assert!((r1.cylinder_radius_range - 0.25).abs() < 1e-4);
        assert!((r1.min_initial_rotation - std::f32::consts::FRAC_PI_2).abs() < 1e-4);
        for _ in 0..16 {
            r1.spawn_particle();
        }
        for p in &r1.particles {
            let radial = Vec2::new(p.pos.x, p.pos.z).length();
            assert!(
                (2.99..=4.01).contains(&radial),
                "cylinderRadiusRange=0.25 must keep spawns in [3.0, 4.0], got {radial}"
            );
            assert!(
                (p.pos.y - 2.5).abs() <= 0.55,
                "body:1:emitterPosition.y=2.5 must offset particle spawns, got {}",
                p.pos.y
            );
        }

        // Body 2 sits at identity under root and honors per-body updateSpeed/minScale/maxScale/offset/sphereRadiusRange
        let tf2 = *app.world().entity(e2).get::<Transform>().unwrap();
        assert!(tf2.translation.length() < 1e-4);
        let r2 = app
            .world()
            .entity(e2)
            .get::<ParticleEmitterRunner>()
            .unwrap();
        assert!((r2.emitter_local_offset - Vec3::new(3.0, 1.2, -2.0)).length() < 1e-4);
        assert!((r2.update_speed - 0.04).abs() < 1e-4);
        assert!((r2.min_scale - Vec2::splat(2.0)).length() < 1e-4);
        assert!((r2.max_scale - Vec2::splat(3.5)).length() < 1e-4);
        assert!((r2.sphere_radius_range - 0.1).abs() < 1e-4);
    }

    #[test]
    fn reset_prewarm_ramp_sprite_noise_rotation_and_in_place_update_work() {
        use digitaltwin_scene::TwinParticleSystemExt;
        use std::time::Duration;

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.05),
        ));
        app.init_resource::<WeatherRuntimeState>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.add_systems(PostUpdate, step_particle_systems);

        // Rotated follow target (90 deg around Y).
        let target_rot = Quat::from_rotation_y(std::f32::consts::FRAC_PI_2);
        let follow_target_e = app
            .world_mut()
            .spawn((
                Transform::from_xyz(3.0, 1.0, -2.0).with_rotation(target_rot),
                GlobalTransform::from(
                    Transform::from_xyz(3.0, 1.0, -2.0).with_rotation(target_rot),
                ),
            ))
            .id();

        let mut extra = std::collections::BTreeMap::new();
        extra.insert("emitMode".into(), TwinPropValue::Str("once".into()));
        extra.insert("manualEmitCount".into(), TwinPropValue::Int(6));
        extra.insert("preWarmCycles".into(), TwinPropValue::Int(10));
        extra.insert("preWarmStepOffset".into(), TwinPropValue::Float(2.0));
        extra.insert("useRampGradient".into(), TwinPropValue::Bool(true));
        extra.insert(
            "rampColorSteps".into(),
            TwinPropValue::StrList(vec!["0|#ff0000".into(), "1|#0000ff".into()]),
        );
        extra.insert(
            "rampGradientSteps".into(),
            TwinPropValue::StrList(vec!["0|1|1".into(), "1|0.5|0.5".into()]),
        );
        extra.insert("useSpriteAnimation".into(), TwinPropValue::Bool(true));
        extra.insert(
            "spriteCell".into(),
            TwinPropValue::FloatList(vec![64.0, 128.0]),
        );
        extra.insert("spriteCellSize".into(), TwinPropValue::Float(128.0));
        extra.insert("noiseType".into(), TwinPropValue::Str("none".into()));
        extra.insert("noiseStrength".into(), TwinPropValue::Float(10.0));
        extra.insert("particleResetRevision".into(), TwinPropValue::Int(0));

        let node = TwinSceneNode {
            id: "ps-parity".into(),
            kind: TwinNodeKind::ParticleSystem,
            visible: true,
            extra_props: extra,
            payload: Some(TwinNodePayload::ParticleSystem {
                use_gpu: false,
                capacity: 64,
                texture_url: None,
                update_speed: 0.0167,
                gravity: [0.0, 0.0, 0.0],
                blend_mode: TwinAlphaBlendMode::Add,
                emitter_shape: TwinEmitterShape::Point,
                emit_rate: 100,
                min_power: 1.0,
                max_power: 1.0,
                min_size: 1.0,
                max_size: 1.0,
                min_life: 5.0,
                max_life: 5.0,
                color_start: "#ffffff".into(),
                color_end: "#ffffff".into(),
                fluid_render: false,
                ext: Box::new(TwinParticleSystemExt {
                    emitting: true,
                    follow_mesh_id: Some("rot-box".into()),
                    emit_mode: 1,
                    manual_emit_count: 6,
                    ..TwinParticleSystemExt::default()
                }),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![node.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "rot-box", follow_target_e);
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &node,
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
                            spawn_particle_system_node(&mut ctx, None),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
        app.world_mut().flush();

        let e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "ps-parity")
            .unwrap()
            .root_entity
            .unwrap();
        {
            let r = app
                .world()
                .entity(e)
                .get::<ParticleEmitterRunner>()
                .unwrap();
            assert!(
                !r.noise_procedural,
                "noiseType=none must disable procedural noise"
            );
            assert_eq!(r.noise_strength, Vec3::ZERO);
            assert_eq!(r.ramp_color_steps.len(), 2);
            let sp = r.sprite.expect("sprite config");
            assert_eq!((sp.cell_width, sp.cell_height), (64, 128));
            assert!((r.pre_warm_step_offset - 2.0).abs() < 1e-4);
        }

        // First step fires one-shot burst (6 particles), copies target translation+rotation,
        // and builds billboard mesh with ramp tinting.
        app.update();
        let tf_after = *app.world().entity(e).get::<Transform>().unwrap();
        assert!(tf_after.translation.distance(Vec3::new(3.0, 1.0, -2.0)) < 1e-4);
        assert!(
            (tf_after.rotation * Vec3::Z).distance(target_rot * Vec3::Z) < 1e-4
                && tf_after.rotation.angle_between(target_rot) < 2e-3,
            "rot mismatch: after={:?} target={:?} angle={}",
            tf_after.rotation,
            target_rot,
            tf_after.rotation.angle_between(target_rot)
        );
        {
            let r = app
                .world()
                .entity(e)
                .get::<ParticleEmitterRunner>()
                .unwrap();
            assert!(r.only_once_fired);
            assert_eq!(r.alive_count(), 6);
            let mut cols = Vec::new();
            let mut pos = Vec::new();
            let mut nrm = Vec::new();
            let mut uv = Vec::new();
            let mut idx = Vec::new();
            super::fill_particle_mesh_buffers(
                r,
                Vec3::X,
                Vec3::Y,
                Vec3::NEG_Z,
                &mut pos,
                &mut nrm,
                &mut uv,
                &mut cols,
                &mut idx,
            );
            assert!(
                cols[0][0] > 0.9 && cols[0][2] < 0.1,
                "rampColorSteps at t≈0 should tint red"
            );
        }
        // Non-square sprite tile grid must NOT clobber cell_width=64 to cell_size=128
        let sprite_tex_h = app
            .world_mut()
            .resource_mut::<Assets<Image>>()
            .add(Image::new_fill(
                Extent3d {
                    width: 256,
                    height: 256,
                    depth_or_array_layers: 1,
                },
                TextureDimension::D2,
                &[255, 255, 255, 255],
                TextureFormat::Rgba8UnormSrgb,
                RenderAssetUsages::default(),
            ));
        {
            let mut entity_mut = app.world_mut().entity_mut(e);
            let mut runner_mut = entity_mut.get_mut::<ParticleEmitterRunner>().unwrap();
            runner_mut.texture = Some(sprite_tex_h);
            runner_mut.sprite_grid = None;
        }
        app.update();
        assert_eq!(
            app.world()
                .entity(e)
                .get::<ParticleEmitterRunner>()
                .unwrap()
                .sprite_grid,
            Some((4, 2)),
            "rectangular spriteCell [64, 128] on 256x256 image must produce 4x2 grid"
        );

        // Step until OnlyOnce particles expire and test in-place procedural-noise + reset update.
        for _ in 0..100 {
            app.update();
        }
        {
            let r = app
                .world()
                .entity(e)
                .get::<ParticleEmitterRunner>()
                .unwrap();
            assert!(r.only_once_fired);
        }

        // Mutate in place with bumped resetRevision & procedural noise on same Entity `e`.
        let mut updated_node = node;
        updated_node
            .extra_props
            .insert("particleResetRevision".into(), TwinPropValue::Int(1));
        updated_node
            .extra_props
            .insert("noiseType".into(), TwinPropValue::Str("procedural".into()));
        updated_node
            .extra_props
            .insert("noiseBrightness".into(), TwinPropValue::Float(1.2));
        updated_node
            .extra_props
            .insert("noiseOctaves".into(), TwinPropValue::Int(6));
        updated_node
            .extra_props
            .insert("noisePersistence".into(), TwinPropValue::Float(0.4));
        updated_node
            .extra_props
            .insert("noiseAnimationSpeed".into(), TwinPropValue::Float(2.0));
        let updated_doc = TwinSceneDocument {
            nodes: vec![updated_node.clone()],
            ..TwinSceneDocument::default()
        };
        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &updated_node,
                            twin_doc: &updated_doc,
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
                        assert!(super::queue_particle_in_place_update(vec![e], &mut ctx));
                    });
                });
            });
        app.world_mut().flush();
        {
            let r = app
                .world()
                .entity(e)
                .get::<ParticleEmitterRunner>()
                .unwrap();
            assert!(
                !r.only_once_fired,
                "bumped resetRevision must re-arm OnlyOnce"
            );
            assert!(r.noise_procedural);
            assert_eq!(r.noise_octaves, 6);
            assert!((r.noise_brightness - 1.2).abs() < 1e-4);
            assert!((r.noise_persistence - 0.4).abs() < 1e-4);
            assert!((r.noise_animation_speed - 2.0).abs() < 1e-4);
        }
        app.update();
        let r_rearmed = app
            .world()
            .entity(e)
            .get::<ParticleEmitterRunner>()
            .unwrap();
        assert_eq!(
            r_rearmed.alive_count(),
            6,
            "OnlyOnce must fire again after reset"
        );

        // Regression checks: multi-body `only-once` emitMode alias, `manual_emit_count == 0`,
        // `colorRemapGradients` coordinate remapping, and final sprite frame `hi` visibility.
        let mut multi_node = TwinSceneNode {
            id: "ps-multi-edge".into(),
            kind: TwinNodeKind::ParticleSystem,
            visible: true,
            payload: Some(TwinNodePayload::ParticleSystem {
                use_gpu: false,
                capacity: 64,
                texture_url: None,
                update_speed: 1.0 / 60.0,
                gravity: [0.0, 0.0, 0.0],
                blend_mode: TwinAlphaBlendMode::Add,
                emitter_shape: TwinEmitterShape::Cone,
                emit_rate: 50,
                min_power: 0.0,
                max_power: 0.0,
                min_size: 0.4,
                max_size: 0.4,
                min_life: 1.0,
                max_life: 1.0,
                color_start: "#ffffffff".into(),
                color_end: "#ffffffff".into(),
                fluid_render: false,
                ext: Box::new(digitaltwin_scene::TwinParticleSystemExt {
                    emit_mode: 1,
                    manual_emit_count: 0,
                    ..Default::default()
                }),
            }),
            ..TwinSceneNode::default()
        };
        multi_node
            .extra_props
            .insert("colorDead".into(), TwinPropValue::Str("#ffffffff".into()));
        multi_node
            .extra_props
            .insert("bodyCount".into(), TwinPropValue::Int(2));
        multi_node.extra_props.insert(
            "body:2:emitMode".into(),
            TwinPropValue::Str("only-once".into()),
        );
        multi_node
            .extra_props
            .insert("body:2:manualEmitCount".into(), TwinPropValue::Int(4));
        multi_node
            .extra_props
            .insert("useRampGradient".into(), TwinPropValue::Bool(true));
        multi_node.extra_props.insert(
            "rampColorSteps".into(),
            TwinPropValue::StrList(vec!["0|#ff0000ff".into(), "1|#0000ffff".into()]),
        );
        multi_node.extra_props.insert(
            "colorRemapGradients".into(),
            TwinPropValue::StrList(vec!["0|0.4|0.8".into()]),
        );
        let multi_doc = TwinSceneDocument {
            nodes: vec![multi_node.clone()],
            ..TwinSceneDocument::default()
        };
        let mut multi_app = App::new();
        multi_app.add_plugins(MinimalPlugins);
        multi_app.init_resource::<Assets<Mesh>>();
        multi_app.init_resource::<Assets<StandardMaterial>>();
        multi_app.init_resource::<NodeVisualRegistry>();
        let multi_e =
            multi_app
                .world_mut()
                .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                    world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                        world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                            let mut cmds = world.commands();
                            let mut ctx = NodeSpawnContext {
                                slot: 0,
                                render_layer: RenderLayers::layer(0),
                                node: &multi_node,
                                twin_doc: &multi_doc,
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
                            let _ = spawn_particle_system_node(&mut ctx, None);
                            reg.get(0, "ps-multi-edge").unwrap().clone()
                        })
                    })
                });
        multi_app.world_mut().flush();
        let root_r = multi_app
            .world()
            .entity(multi_e.root_entity.unwrap())
            .get::<ParticleEmitterRunner>()
            .unwrap();
        assert_eq!(
            root_r.manual_emit_count, 0,
            "OnlyOnce with manualEmitCount=0 must stay 0"
        );
        assert_eq!(root_r.color_remap_steps.len(), 1);
        let child_r = multi_app
            .world()
            .entity(multi_e.child_entities[0])
            .get::<ParticleEmitterRunner>()
            .unwrap();
        assert_eq!(child_r.emit_mode, super::ParticleEmitMode::OnlyOnce);
        assert_eq!(child_r.manual_emit_count, 4);

        // Check colorRemap `[0.4, 0.8]` clamps `t <= 0.4` to pure red and `t >= 0.8` to pure blue,
        // and sprite progression reaches final frame `3` before particle expiration (`t = 0.9`).
        let mut remap_runner = root_r.clone();
        remap_runner.sprite = Some(super::SpriteSheetConfig {
            start: 0,
            end: 3,
            cell_size: 64,
            cell_width: 64,
            cell_height: 64,
            speed: 1.0,
            random_start: false,
        });
        remap_runner.sprite_grid = Some((2, 2));
        remap_runner.y_invert = false;
        remap_runner.particles = vec![
            super::ParticleInstance {
                pos: Vec3::ZERO,
                vel: Vec3::ZERO,
                age: 0.35,
                max_life: 1.0,
                size: 1.0,
                end_scale: Vec2::ONE,
                initial_rotation: 0.0,
                seed: 0.5,
                sprite_offset: 0,
            },
            super::ParticleInstance {
                pos: Vec3::ZERO,
                vel: Vec3::ZERO,
                age: 0.85,
                max_life: 1.0,
                size: 1.0,
                end_scale: Vec2::ONE,
                initial_rotation: 0.0,
                seed: 0.5,
                sprite_offset: 0,
            },
        ];
        let (mut p_pos, mut p_nrm, mut p_uv, mut p_col, mut p_idx) =
            (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
        super::fill_particle_mesh_buffers(
            &remap_runner,
            Vec3::X,
            Vec3::Y,
            Vec3::NEG_Z,
            &mut p_pos,
            &mut p_nrm,
            &mut p_uv,
            &mut p_col,
            &mut p_idx,
        );
        assert!(
            p_col[0][0] > 0.99 && p_col[0][2] < 0.01,
            "colorRemap [0.4, 0.8] at t=0.35 must clamp to red"
        );
        assert!(
            p_col[4][2] > 0.99 && p_col[4][0] < 0.01,
            "colorRemap [0.4, 0.8] at t=0.85 must clamp to blue"
        );
        assert!(
            (p_uv[4][0] - 0.5).abs() < 1e-4 && (p_uv[4][1] - 0.5).abs() < 1e-4,
            "sprite frame 3 of 2x2 must start at u=0.5, v=0.5 before lifetime ends, got {:?}",
            p_uv[4]
        );
    }

    #[test]
    fn def_twin_09_mesh_surface_sampler_fluid_impostor_and_sph_pressure() {
        // 1. MeshSurfaceSampler produces points lying strictly on a sloped triangle with exact face normal
        let mut tri = Mesh::new(
            bevy::mesh::PrimitiveTopology::TriangleList,
            RenderAssetUsages::MAIN_WORLD,
        );
        tri.insert_attribute(
            Mesh::ATTRIBUTE_POSITION,
            vec![[0.0_f32, 0.0, 0.0], [4.0, 0.0, 0.0], [0.0, 0.0, 4.0]],
        );
        tri.insert_indices(bevy::mesh::Indices::U32(vec![0, 2, 1]));
        let sampler =
            super::MeshSurfaceSampler::from_mesh(&tri, Vec3::ONE).expect("mesh surface sampler");
        for i in 0..16 {
            let s = i as f32 / 16.0;
            let (p, n) = sampler.sample(s, (s * 0.7).fract(), (s * 0.3).fract());
            assert!(p.y.abs() < 1e-4, "sample must lie on Y=0 triangle plane: {p:?}");
            assert!(p.x >= -1e-4 && p.z >= -1e-4 && p.x + p.z <= 4.001);
            assert!(n.y > 0.99, "face normal must point +Y: {n:?}");
        }

        // 2. Fluid impostor texture is 64x64 with Beer-Lambert/Fresnel/specular shading and opaque core
        let img = super::fluid_impostor_image();
        assert_eq!(img.texture_descriptor.size.width, 64);
        assert_eq!(img.texture_descriptor.size.height, 64);
        let data = img.data.as_deref().expect("impostor RGBA data");
        let center_idx = (32 * 64 + 32) * 4;
        assert_eq!(data[center_idx + 3], 255, "fluid sphere core should have full alpha");
        assert!(
            data[center_idx + 2] >= data[center_idx],
            "Beer-Lambert water absorption must keep blue >= red at core"
        );
        assert_eq!(data[3], 0, "fluid corner pixel must be transparent");

        // 3. SPH-lite fluid solver pushes closely overlapping particles apart when fluid_render == true
        let node = TwinSceneNode {
            id: "ps-fluid".into(),
            kind: TwinNodeKind::ParticleSystem,
            visible: true,
            payload: Some(TwinNodePayload::ParticleSystem {
                use_gpu: false,
                capacity: 16,
                texture_url: None,
                update_speed: 0.0167,
                gravity: [0.0, 0.0, 0.0],
                blend_mode: TwinAlphaBlendMode::Combine,
                emitter_shape: TwinEmitterShape::Point,
                emit_rate: 0,
                min_power: 0.0,
                max_power: 0.0,
                min_size: 0.5,
                max_size: 0.5,
                min_life: 5.0,
                max_life: 5.0,
                color_start: "#ffffff".into(),
                color_end: "#ffffff".into(),
                fluid_render: true,
                ext: Box::new(digitaltwin_scene::TwinParticleSystemExt {
                    emitting: true,
                    ..digitaltwin_scene::TwinParticleSystemExt::default()
                }),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument::default();
        let mut app = App::new();
        app.insert_resource(Time::<()>::default());
        app.insert_resource(Assets::<Mesh>::default());
        app.insert_resource(Assets::<Image>::default());
        app.insert_resource(Assets::<StandardMaterial>::default());
        app.insert_resource(NodeVisualRegistry::default());
        let mut meshes_res = app.world_mut().remove_resource::<Assets<Mesh>>().unwrap();
        let mut mats_res = app
            .world_mut()
            .remove_resource::<Assets<StandardMaterial>>()
            .unwrap();
        let mut reg = app
            .world_mut()
            .remove_resource::<NodeVisualRegistry>()
            .unwrap();
        {
            let empty_mat_map = bevy::platform::collections::HashMap::new();
            let mut cmds = app.world_mut().commands();
            let mut ctx = NodeSpawnContext {
                slot: 0,
                render_layer: RenderLayers::layer(0),
                node: &node,
                twin_doc: &doc,
                material_map: &empty_mat_map,
                parent_entity: None,
                local_transform: Transform::IDENTITY,
                world_transform: Transform::IDENTITY,
                is_night: false,
                weather_mods: crate::env::SlotSurfaceModifiers::default(),
                selected: false,
                hovered: false,
                binary_hub: None,
                plot_scale: 1.0,
                commands: &mut cmds,
                meshes: &mut meshes_res,
                materials: &mut mats_res,
                visual_registry: &mut reg,
                fx_diagnostics: None,
            };
            assert_eq!(
                spawn_particle_system_node(&mut ctx, None),
                NodeSpawnOutcome::Handled
            );
        }
        app.world_mut().flush();
        let e = reg.get(0, "ps-fluid").unwrap().root_entity.unwrap();
        app.insert_resource(meshes_res);
        app.insert_resource(mats_res);
        app.insert_resource(reg);
        {
            let mut em = app.world_mut().entity_mut(e);
            let mut r = em.get_mut::<ParticleEmitterRunner>().unwrap();
            r.pre_warm_cycles = 3;
            r.pre_warm_step_offset = 2.0;
            r.particles = vec![
                super::ParticleInstance {
                    pos: Vec3::new(-0.05, 0.0, 0.0),
                    vel: Vec3::ZERO,
                    age: 0.0,
                    max_life: 5.0,
                    size: 0.5,
                    end_scale: Vec2::ONE,
                    initial_rotation: 0.0,
                    seed: 0.1,
                    sprite_offset: 0,
                },
                super::ParticleInstance {
                    pos: Vec3::new(0.05, 0.0, 0.0),
                    vel: Vec3::ZERO,
                    age: 0.0,
                    max_life: 5.0,
                    size: 0.5,
                    end_scale: Vec2::ONE,
                    initial_rotation: 0.0,
                    seed: 0.2,
                    sprite_offset: 0,
                },
            ];
            super::run_particle_prewarm(&mut r);
        }
        let after = app
            .world()
            .entity(e)
            .get::<ParticleEmitterRunner>()
            .expect("runner");
        let after_sep = after.particles[0].pos.distance(after.particles[1].pos);
        assert!(
            after_sep > 0.11,
            "SPH-lite fluid pressure must separate overlapping particles from 0.10: got {after_sep}"
        );
    }
}
