//! Weather precipitation (`weather.wgsl`), ground wetness/snow modifiers, lightning modulation,
//! and procedural Boid bird flock simulation (`F6.5`, `F7.4`).

use bevy::{
    asset::{RenderAssetUsages, uuid_handle},
    camera::visibility::{NoFrustumCulling, RenderLayers},
    ecs::query::QueryFilter,
    light::{NotShadowCaster, NotShadowReceiver},
    mesh::{Indices, MeshVertexBufferLayoutRef, PrimitiveTopology},
    pbr::{MaterialPipeline, MaterialPipelineKey},
    platform::collections::HashMap,
    prelude::*,
    render::render_resource::{
        AsBindGroup, RenderPipelineDescriptor, ShaderType, SpecializedMeshPipelineError,
    },
    shader::ShaderRef,
};
use digitaltwin_scene::{
    TwinBirdFlockSettings, TwinSkySettings, TwinWeatherKind, TwinWeatherSettings,
};

/// Internal handle to `weather.wgsl` registered by [`super::EnvAtmospherePlugin`].
pub const WEATHER_SHADER_HANDLE: Handle<Shader> =
    uuid_handle!("5d41f8c2-910b-4e3a-8c1e-77a21d08e301");

const PRECIP_PARTICLE_COUNT: usize = 1_200;
const PRECIP_BOX_HALF_XZ: f32 = 22.0;
const PRECIP_BOX_HALF_Y: f32 = 13.0;
const MAX_BOID_COUNT: usize = 200;

/// GPU uniform driving `weather.wgsl`.
#[derive(ShaderType, Debug, Clone, Copy, PartialEq)]
pub struct WeatherUniform {
    /// `(wind_x, wind_z, time_sec, kind: 0=none, 1=rain, 2=snow)`.
    pub wind_time_kind: Vec4,
    /// `(normalized_intensity, box_half_xz, box_half_y, particle_scale)`.
    pub density_box: Vec4,
    /// `(r, g, b, alpha_mul)`.
    pub tint_color: Vec4,
}

impl Default for WeatherUniform {
    fn default() -> Self {
        Self {
            wind_time_kind: Vec4::ZERO,
            density_box: Vec4::new(0.0, PRECIP_BOX_HALF_XZ, PRECIP_BOX_HALF_Y, 1.0),
            tint_color: Vec4::new(0.85, 0.92, 1.0, 1.0),
        }
    }
}

/// Custom shader material for camera-wrapped rain streaks and snowflakes.
#[derive(Asset, TypePath, AsBindGroup, Debug, Clone)]
pub struct WeatherPrecipitationMaterial {
    /// Uniform parameters read by `weather.wgsl`.
    #[uniform(0)]
    pub uniforms: WeatherUniform,
}

impl Material for WeatherPrecipitationMaterial {
    fn vertex_shader() -> ShaderRef {
        WEATHER_SHADER_HANDLE.into()
    }

    fn fragment_shader() -> ShaderRef {
        WEATHER_SHADER_HANDLE.into()
    }

    fn alpha_mode(&self) -> AlphaMode {
        AlphaMode::Blend
    }

    fn enable_prepass() -> bool {
        false
    }

    fn enable_shadows() -> bool {
        false
    }

    fn specialize(
        _pipeline: &MaterialPipeline,
        descriptor: &mut RenderPipelineDescriptor,
        layout: &MeshVertexBufferLayoutRef,
        _key: MaterialPipelineKey<Self>,
    ) -> Result<(), SpecializedMeshPipelineError> {
        let vertex_layout = layout.0.get_layout(&[
            Mesh::ATTRIBUTE_POSITION.at_shader_location(0),
            Mesh::ATTRIBUTE_UV_0.at_shader_location(1),
            Mesh::ATTRIBUTE_COLOR.at_shader_location(2),
        ])?;
        descriptor.vertex.buffers = vec![vertex_layout];
        descriptor.primitive.cull_mode = None;
        Ok(())
    }
}

/// Marker on the per-slot camera-wrapped weather precipitation mesh entity.
#[derive(Component)]
pub struct WeatherParticleEntity {
    /// Canvas slot index.
    pub slot: usize,
}

/// Marker on each spawned procedural Boid bird entity.
#[derive(Component)]
pub struct BirdAgentEntity {
    /// Canvas slot index.
    pub slot: usize,
    /// Boid index within the slot flock.
    pub index: usize,
}

/// Weather-derived surface appearance modifiers read by `scene3d.rs` for ground/receiving meshes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SlotSurfaceModifiers {
    /// Puddle wetness factor `[0.0, 1.0]` lowering roughness and darkening wet ground/surfaces.
    pub wetness: f32,
    /// Snow accumulation blend `[0.0, 1.0]` tinting snow-receiving surfaces white.
    pub snow_cover: f32,
    /// Instantaneous lightning flash boost `[0.0, 1.0]`.
    pub lightning_flash: f32,
    /// Wind vector `(x, z)` in m/s.
    pub wind_vec: Vec2,
    /// Weather type active on this slot.
    pub weather_type: TwinWeatherKind,
}

impl Default for SlotSurfaceModifiers {
    fn default() -> Self {
        Self {
            wetness: 0.0,
            snow_cover: 0.0,
            lightning_flash: 0.0,
            wind_vec: Vec2::ZERO,
            weather_type: TwinWeatherKind::None,
        }
    }
}

#[derive(Debug, Clone)]
struct BoidAgent {
    pos: Vec3,
    vel: Vec3,
    wing_phase: f32,
    speed_scale: f32,
}

#[derive(Debug, Clone, Default)]
struct SlotBirdFlock {
    center: Vec3,
    bounds: Vec3,
    agents: Vec<BoidAgent>,
}

#[derive(Debug, Clone, Default)]
struct SlotWeatherState {
    elapsed_sec: f32,
    lightning_flash: f32,
    lightning_cooldown_sec: f32,
    lightning_seed: u32,
    modifiers: SlotSurfaceModifiers,
    flock: SlotBirdFlock,
}

/// Runtime weather, lightning, wetness/snow modifiers, and Boid bird flock state across slots.
#[derive(Resource, Default)]
pub struct WeatherRuntimeState {
    slots: HashMap<usize, SlotWeatherState>,
    precip_mesh: Option<Handle<Mesh>>,
    bird_mesh: Option<Handle<Mesh>>,
    bird_material: Option<Handle<StandardMaterial>>,
}

impl WeatherRuntimeState {
    /// Returns the active weather surface modifiers for `slot` (`wetness`, `snow_cover`, `lightning`).
    #[must_use]
    pub fn slot_surface_modifiers(&self, slot: usize) -> SlotSurfaceModifiers {
        self.slots
            .get(&slot)
            .map(|s| s.modifiers)
            .unwrap_or_default()
    }

    /// Returns the active wind vector `(x, z)` for `slot`.
    #[must_use]
    pub fn wind_vec(&self, slot: usize) -> Vec2 {
        self.slot_surface_modifiers(slot).wind_vec
    }

    /// Advances weather timers, lightning modulation, and Boid physics for `slot` by `dt_sec`.
    pub fn step_slot(
        &mut self,
        slot: usize,
        weather: &TwinWeatherSettings,
        birds: &TwinBirdFlockSettings,
        dt_sec: f32,
    ) -> SlotSurfaceModifiers {
        let dt = if dt_sec.is_finite() {
            dt_sec.clamp(0.0, 0.25)
        } else {
            0.0
        };
        let state = self.slots.entry(slot).or_insert_with(|| SlotWeatherState {
            lightning_seed: (slot as u32).wrapping_mul(747_796_405).wrapping_add(1),
            ..SlotWeatherState::default()
        });
        state.elapsed_sec += dt;

        let wind_speed = if weather.wind_speed.is_finite() {
            weather.wind_speed.clamp(0.0, 50.0)
        } else {
            0.0
        };
        let wind_rad = weather.wind_dir_deg.to_radians();
        let wind_vec = Vec2::new(wind_rad.sin(), wind_rad.cos()) * wind_speed;

        // Lightning simulation during rain when `lightning_frequency > 0`.
        let freq = if weather.weather_type == TwinWeatherKind::Rain
            && weather.lightning_frequency.is_finite()
        {
            weather.lightning_frequency.clamp(0.0, 100.0)
        } else {
            0.0
        };
        if freq > 0.001 {
            if dt > 0.0 {
                state.lightning_flash = (state.lightning_flash * (-dt * 8.5).exp()).clamp(0.0, 1.0);
                state.lightning_cooldown_sec -= dt;
                if state.lightning_cooldown_sec <= 0.0 {
                    state.lightning_seed = next_lcg(state.lightning_seed);
                    let u = ((state.lightning_seed >> 8) as f32) / 16_777_216.0;
                    // Trigger a bright flash and schedule next interval scaled by frequency.
                    state.lightning_flash = 0.65 + 0.35 * u;
                    let base_interval = (4.5 / freq.clamp(0.05, 10.0)).clamp(0.35, 18.0);
                    state.lightning_cooldown_sec = base_interval * (0.5 + u);
                }
            }
        } else {
            state.lightning_flash = 0.0;
            state.lightning_cooldown_sec = 0.0;
        }

        let wetness = match weather.weather_type {
            TwinWeatherKind::Rain => weather.puddle_intensity.clamp(0.0, 1.0),
            _ => 0.0,
        };
        let snow_cover = match weather.weather_type {
            TwinWeatherKind::Snow => weather.snow_accumulation.clamp(0.0, 1.0),
            _ => 0.0,
        };

        state.modifiers = SlotSurfaceModifiers {
            wetness,
            snow_cover,
            lightning_flash: state.lightning_flash,
            wind_vec,
            weather_type: weather.weather_type,
        };

        step_bird_flock(&mut state.flock, birds, wind_vec, dt);
        state.modifiers
    }

    /// Returns the elapsed weather clock in seconds for `slot`.
    #[must_use]
    pub fn elapsed_sec(&self, slot: usize) -> f32 {
        self.slots.get(&slot).map_or(0.0, |s| s.elapsed_sec)
    }

    /// Returns active boid transforms `(pos, rotation, flap_scale_y)` for `slot`.
    #[must_use]
    pub fn bird_transforms(&self, slot: usize) -> Vec<(Vec3, Quat, f32)> {
        let Some(state) = self.slots.get(&slot) else {
            return Vec::new();
        };
        state
            .flock
            .agents
            .iter()
            .map(|agent| {
                let dir = agent.vel.normalize_or(Vec3::Z);
                let rot = Transform::IDENTITY.looking_to(dir, Vec3::Y).rotation;
                let flap = 0.35 + 0.65 * agent.wing_phase.sin().abs();
                (agent.pos, rot, flap)
            })
            .collect()
    }
}

/// Normalizes `rain_intensity` / `snow_intensity` (`0..=10` in kit schema, or `0..=1` legacy)
/// into a smooth shader intensity `[0.0, 1.0]`.
#[must_use]
pub fn normalize_precip_intensity(raw: f32) -> f32 {
    if !raw.is_finite() || raw <= 0.0 {
        return 0.0;
    }
    if raw <= 1.0 {
        raw.clamp(0.0, 1.0)
    } else {
        (0.35 + (raw / 10.0) * 0.65).clamp(0.0, 1.0)
    }
}

/// Synchronizes precipitation mesh/material and procedural Boid bird entities for `slot`.
#[allow(clippy::too_many_arguments)]
pub fn sync_weather_and_birds<F: QueryFilter>(
    slot: usize,
    active_3d: bool,
    sky: &TwinSkySettings,
    light3d_active: bool,
    dt_sec: f32,
    weather_state: &mut WeatherRuntimeState,
    commands: &mut Commands,
    meshes: &mut Assets<Mesh>,
    std_materials: &mut Assets<StandardMaterial>,
    precip_materials: &mut Assets<WeatherPrecipitationMaterial>,
    precip_query: &mut Query<(
        Entity,
        &WeatherParticleEntity,
        &MeshMaterial3d<WeatherPrecipitationMaterial>,
    )>,
    bird_query: &mut Query<(Entity, &BirdAgentEntity, &mut Transform), F>,
) -> SlotSurfaceModifiers {
    let modifiers = weather_state.step_slot(slot, &sky.weather, &sky.birds, dt_sec);
    let render_layer = RenderLayers::layer(slot);

    // 1. Precipitation particle system (`Rain` / `Snow`).
    let (kind_f, norm_intensity, tint) = if !active_3d || light3d_active {
        (0.0, 0.0, Vec4::ZERO)
    } else {
        match sky.weather.weather_type {
            TwinWeatherKind::None => (0.0, 0.0, Vec4::ZERO),
            TwinWeatherKind::Rain => (
                1.0,
                normalize_precip_intensity(sky.weather.rain_intensity),
                Vec4::new(0.76, 0.86, 0.98, 0.72),
            ),
            TwinWeatherKind::Snow => (
                2.0,
                normalize_precip_intensity(sky.weather.snow_intensity),
                Vec4::new(0.95, 0.97, 1.0, 0.88),
            ),
        }
    };

    let existing_precip: Vec<(Entity, Handle<WeatherPrecipitationMaterial>)> = precip_query
        .iter()
        .filter(|(_, m, _)| m.slot == slot)
        .map(|(e, _, mat)| (e, mat.0.clone()))
        .collect();

    if kind_f > 0.5 && norm_intensity > 0.001 {
        let uniform = WeatherUniform {
            wind_time_kind: Vec4::new(
                modifiers.wind_vec.x,
                modifiers.wind_vec.y,
                weather_state.elapsed_sec(slot),
                kind_f,
            ),
            density_box: Vec4::new(
                norm_intensity,
                PRECIP_BOX_HALF_XZ,
                PRECIP_BOX_HALF_Y,
                if kind_f < 1.5 {
                    0.85 + 0.45 * norm_intensity
                } else {
                    0.9 + 0.55 * norm_intensity
                },
            ),
            tint_color: tint,
        };
        if let Some((_, mat_handle)) = existing_precip.first() {
            if let Some(mut mat) = precip_materials.get_mut(mat_handle) {
                mat.uniforms = uniform;
            }
        } else {
            let mesh_handle = weather_state
                .precip_mesh
                .get_or_insert_with(|| meshes.add(build_precipitation_mesh(PRECIP_PARTICLE_COUNT)))
                .clone();
            let mat_handle =
                precip_materials.add(WeatherPrecipitationMaterial { uniforms: uniform });
            commands.spawn((
                Mesh3d(mesh_handle),
                MeshMaterial3d(mat_handle),
                Transform::IDENTITY,
                render_layer.clone(),
                NotShadowCaster,
                NotShadowReceiver,
                NoFrustumCulling,
                WeatherParticleEntity { slot },
            ));
        }
    } else {
        for (e, _) in existing_precip {
            commands.entity(e).despawn();
        }
    }

    // 2. Boid bird flock entities.
    let target_birds = if active_3d && !light3d_active && sky.birds.enabled {
        weather_state
            .slots
            .get(&slot)
            .map_or(0, |s| s.flock.agents.len())
    } else {
        0
    };

    let mut existing_birds: Vec<(Entity, usize)> = bird_query
        .iter()
        .filter(|(_, b, _)| b.slot == slot)
        .map(|(e, b, _)| (e, b.index))
        .collect();
    existing_birds.sort_by_key(|(_, idx)| *idx);

    if existing_birds.len() != target_birds {
        for (e, _) in existing_birds {
            commands.entity(e).despawn();
        }
        if target_birds > 0 {
            let bird_mesh = weather_state
                .bird_mesh
                .get_or_insert_with(|| meshes.add(build_bird_mesh()))
                .clone();
            let bird_mat = weather_state
                .bird_material
                .get_or_insert_with(|| {
                    std_materials.add(StandardMaterial {
                        base_color: Color::srgb(0.16, 0.18, 0.22),
                        perceptual_roughness: 0.75,
                        metallic: 0.05,
                        cull_mode: None,
                        ..default()
                    })
                })
                .clone();
            let poses = weather_state.bird_transforms(slot);
            for (index, (pos, rot, flap)) in poses.into_iter().enumerate() {
                commands.spawn((
                    Mesh3d(bird_mesh.clone()),
                    MeshMaterial3d(bird_mat.clone()),
                    Transform::from_translation(pos)
                        .with_rotation(rot)
                        .with_scale(Vec3::new(1.0, flap, 1.0)),
                    render_layer.clone(),
                    NotShadowCaster,
                    BirdAgentEntity { slot, index },
                ));
            }
        }
    } else if target_birds > 0 {
        let poses = weather_state.bird_transforms(slot);
        for (_, bird, mut tf) in bird_query.iter_mut() {
            if bird.slot == slot
                && let Some((pos, rot, flap)) = poses.get(bird.index)
            {
                tf.translation = *pos;
                tf.rotation = *rot;
                tf.scale = Vec3::new(1.0, *flap, 1.0);
            }
        }
    }

    modifiers
}

fn next_lcg(seed: u32) -> u32 {
    seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223)
}

fn rand_01(seed: &mut u32) -> f32 {
    *seed = next_lcg(*seed);
    ((*seed >> 8) as f32) / 16_777_216.0
}

fn resolve_bird_bounds(birds: &TwinBirdFlockSettings) -> Vec3 {
    let min_r = if birds.range.is_finite() {
        birds.range.max(1.0)
    } else {
        1.0
    };
    let rx = if birds.position_range[0].is_finite() && birds.position_range[0] > 0.5 {
        birds.position_range[0] * 0.5
    } else {
        min_r
    };
    let ry = if birds.position_range[1].is_finite() && birds.position_range[1] > 0.5 {
        birds.position_range[1] * 0.5
    } else {
        (min_r * 0.35).max(1.0)
    };
    let rz = if birds.position_range[2].is_finite() && birds.position_range[2] > 0.5 {
        birds.position_range[2] * 0.5
    } else {
        min_r
    };
    Vec3::new(
        rx.clamp(1.0, 2_000.0),
        ry.clamp(1.0, 500.0),
        rz.clamp(1.0, 2_000.0),
    )
}

fn step_bird_flock(
    flock: &mut SlotBirdFlock,
    birds: &TwinBirdFlockSettings,
    wind_vec: Vec2,
    dt: f32,
) {
    let target_count = if birds.enabled {
        usize::from(birds.count).min(MAX_BOID_COUNT)
    } else {
        0
    };
    if target_count == 0 {
        flock.agents.clear();
        return;
    }

    let center = Vec3::from_array(birds.position);
    let center = if center.is_finite() {
        center
    } else {
        Vec3::new(0.0, 40.0, 0.0)
    };
    let bounds = resolve_bird_bounds(birds);
    flock.center = center;
    flock.bounds = bounds;

    if flock.agents.len() != target_count {
        flock.agents.clear();
        flock.agents.reserve(target_count);
        let mut rng = (target_count as u32)
            .wrapping_mul(2_654_435_761)
            .wrapping_add(17);
        for i in 0..target_count {
            let angle = (i as f32 / target_count as f32) * std::f32::consts::TAU;
            let rad_frac = 0.25 + 0.65 * rand_01(&mut rng);
            let offset = Vec3::new(
                angle.cos() * bounds.x * rad_frac,
                (rand_01(&mut rng) * 2.0 - 1.0) * bounds.y * 0.5,
                angle.sin() * bounds.z * rad_frac,
            );
            let tangent = Vec3::new(-angle.sin(), 0.0, angle.cos()).normalize_or(Vec3::X);
            let speed = 7.5 + 4.0 * rand_01(&mut rng);
            flock.agents.push(BoidAgent {
                pos: center + offset,
                vel: tangent * speed,
                wing_phase: rand_01(&mut rng) * std::f32::consts::TAU,
                speed_scale: 0.85 + 0.35 * rand_01(&mut rng),
            });
        }
    }

    if dt <= 0.0 {
        return;
    }

    let n = flock.agents.len();
    let mut new_vels = Vec::with_capacity(n);
    let wind_3d = Vec3::new(wind_vec.x * 0.08, 0.0, wind_vec.y * 0.08);

    for i in 0..n {
        let me = &flock.agents[i];
        let mut sep = Vec3::ZERO;
        let mut ali = Vec3::ZERO;
        let mut coh = Vec3::ZERO;
        let mut neighbor_count = 0.0_f32;

        // Sample up to 24 neighbors with stride so O(N^2) stays trivial even at N=200.
        let stride = (n / 24).max(1);
        for (j, other) in flock.agents.iter().enumerate().step_by(stride) {
            if i == j {
                continue;
            }
            let diff = other.pos - me.pos;
            let d2 = diff.length_squared();
            if d2 > 1e-4 && d2 < 225.0 {
                let d = d2.sqrt();
                if d < 5.0 {
                    sep -= diff / (d * d).max(0.25);
                }
                ali += other.vel;
                coh += other.pos;
                neighbor_count += 1.0;
            }
        }

        let mut steer = Vec3::ZERO;
        if neighbor_count > 0.0 {
            let inv = 1.0 / neighbor_count;
            steer += sep * 3.2;
            steer += ((ali * inv) - me.vel) * 0.55;
            steer += ((coh * inv) - me.pos) * 0.35;
        }

        // Ellipsoid boundary tether + subtle tangential circling so birds glide in loops.
        let rel = me.pos - center;
        let norm_rel = Vec3::new(rel.x / bounds.x, rel.y / bounds.y, rel.z / bounds.z);
        let norm_len = norm_rel.length();
        if norm_len > 0.72 {
            let pull = (norm_len - 0.72) * 14.0;
            steer -= norm_rel.normalize_or(Vec3::Y) * pull;
        }
        let swirl = Vec3::new(-rel.z, 0.0, rel.x).normalize_or(Vec3::X) * 2.5;
        steer += swirl + wind_3d;

        let base_speed = 9.0 * me.speed_scale;
        let mut vel = me.vel + steer * dt;
        let speed = vel.length().clamp(base_speed * 0.6, base_speed * 1.6);
        vel = vel.normalize_or(Vec3::X) * speed;
        new_vels.push(vel);
    }

    for (agent, vel) in flock.agents.iter_mut().zip(new_vels) {
        agent.vel = vel;
        agent.pos += vel * dt;
        // Hard clamp inside 1.2x ellipsoid bounds to guarantee boundedness even on range=0.
        let rel = agent.pos - center;
        let clamped_rel = Vec3::new(
            rel.x.clamp(-bounds.x * 1.2, bounds.x * 1.2),
            rel.y.clamp(-bounds.y * 1.2, bounds.y * 1.2),
            rel.z.clamp(-bounds.z * 1.2, bounds.z * 1.2),
        );
        agent.pos = center + clamped_rel;
        agent.wing_phase =
            (agent.wing_phase + dt * 11.0 * agent.speed_scale) % std::f32::consts::TAU;
    }
}

fn build_precipitation_mesh(count: usize) -> Mesh {
    let mut positions = Vec::with_capacity(count * 4);
    let mut uvs = Vec::with_capacity(count * 4);
    let mut seeds = Vec::with_capacity(count * 4);
    let mut indices = Vec::with_capacity(count * 6);

    let mut rng = 0x9E37_79B9_u32;
    let corners = [[-1.0_f32, -1.0], [1.0, -1.0], [1.0, 1.0], [-1.0, 1.0]];

    for i in 0..count {
        let px = (rand_01(&mut rng) * 2.0 - 1.0) * PRECIP_BOX_HALF_XZ;
        let py = (rand_01(&mut rng) * 2.0 - 1.0) * PRECIP_BOX_HALF_Y;
        let pz = (rand_01(&mut rng) * 2.0 - 1.0) * PRECIP_BOX_HALF_XZ;
        let s0 = rand_01(&mut rng);
        let s1 = rand_01(&mut rng);
        let s2 = rand_01(&mut rng);
        let threshold = (i as f32) / (count as f32);

        let base = (i * 4) as u32;
        for c in corners {
            positions.push([px, py, pz]);
            uvs.push(c);
            seeds.push([s0, s1, s2, threshold]);
        }
        indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }

    Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD,
    )
    .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, positions)
    .with_inserted_attribute(Mesh::ATTRIBUTE_UV_0, uvs)
    .with_inserted_attribute(Mesh::ATTRIBUTE_COLOR, seeds)
    .with_inserted_indices(Indices::U32(indices))
}

fn build_bird_mesh() -> Mesh {
    // Low-poly V-wing glider (4 triangles: left wing, right wing, tail fin).
    let positions = vec![
        [0.0, 0.0, -0.45],   // 0: nose (-Z forward)
        [0.0, 0.0, 0.35],    // 1: tail
        [-0.75, 0.22, 0.1],  // 2: left wingtip
        [0.75, 0.22, 0.1],   // 3: right wingtip
        [-0.22, 0.05, 0.42], // 4: tail left
        [0.22, 0.05, 0.42],  // 5: tail right
    ];
    let normals = vec![[0.0, 1.0, 0.0]; 6];
    let uvs = vec![[0.0, 0.0]; 6];
    let indices = vec![0, 2, 1, 0, 1, 3, 1, 4, 5];

    Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD,
    )
    .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, positions)
    .with_inserted_attribute(Mesh::ATTRIBUTE_NORMAL, normals)
    .with_inserted_attribute(Mesh::ATTRIBUTE_UV_0, uvs)
    .with_inserted_indices(Indices::U32(indices))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weather_step_computes_wind_puddle_snow_and_lightning_decay() {
        let mut state = WeatherRuntimeState::default();
        let weather = TwinWeatherSettings {
            wind_speed: 20.0,
            wind_dir_deg: 90.0,
            weather_type: TwinWeatherKind::Rain,
            rain_intensity: 8.5,
            puddle_intensity: 0.75,
            lightning_frequency: 1.0,
            snow_intensity: 0.0,
            snow_accumulation: 0.0,
        };
        let birds = TwinBirdFlockSettings::default();

        let m0 = state.step_slot(0, &weather, &birds, 0.05);
        assert!((m0.wind_vec.x - 20.0).abs() < 1e-3);
        assert!(m0.wind_vec.y.abs() < 1e-3);
        assert!((m0.wetness - 0.75).abs() < 1e-4);
        assert!(m0.lightning_flash > 0.5);

        // Next frame without lightning frequency decays flash to zero.
        let mut calm = weather.clone();
        calm.lightning_frequency = 0.0;
        let m1 = state.step_slot(0, &calm, &birds, 0.05);
        assert_eq!(m1.lightning_flash, 0.0);

        // Snow mode enables snow_cover and clears wetness.
        let snow = TwinWeatherSettings {
            weather_type: TwinWeatherKind::Snow,
            snow_intensity: 10.0,
            snow_accumulation: 0.9,
            ..TwinWeatherSettings::default()
        };
        let m2 = state.step_slot(0, &snow, &birds, 0.05);
        assert_eq!(m2.wetness, 0.0);
        assert!((m2.snow_cover - 0.9).abs() < 1e-4);
        assert!((normalize_precip_intensity(10.0) - 1.0).abs() < 1e-4);
    }

    #[test]
    fn bird_flock_handles_zero_and_500_count_and_zero_range_safely() {
        let mut state = WeatherRuntimeState::default();
        let weather = TwinWeatherSettings::default();

        // count = 0 -> 0 agents.
        let zero_birds = TwinBirdFlockSettings {
            enabled: true,
            position: [0.0, 50.0, 0.0],
            range: 20.0,
            count: 0,
            position_range: [100.0, 20.0, 100.0],
        };
        state.step_slot(0, &weather, &zero_birds, 0.016);
        assert!(state.bird_transforms(0).is_empty());

        // count = 500, range = 0 -> safely capped at MAX_BOID_COUNT and finite positions.
        let extreme_birds = TwinBirdFlockSettings {
            enabled: true,
            position: [10.0, 60.0, -5.0],
            range: 0.0,
            count: 500,
            position_range: [0.0, 0.0, 0.0],
        };
        state.step_slot(0, &weather, &extreme_birds, 0.05);
        let poses = state.bird_transforms(0);
        assert_eq!(poses.len(), MAX_BOID_COUNT);
        for (pos, rot, flap) in poses {
            assert!(pos.is_finite());
            assert!(rot.is_finite());
            assert!(flap.is_finite());
            assert!((pos - Vec3::new(10.0, 60.0, -5.0)).length() < 5.0);
        }
    }
}
