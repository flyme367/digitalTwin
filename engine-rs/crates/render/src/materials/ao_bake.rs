//! Horizon-based heightfield Ambient Occlusion baking for `AoRegion` volumes.

use std::hash::{Hash, Hasher};

use bevy::{
    asset::RenderAssetUsages,
    camera::{primitives::Aabb, visibility::RenderLayers},
    image::{ImageSampler, ImageSamplerDescriptor},
    platform::collections::{HashMap, hash_map::EntryRef},
    prelude::*,
    render::render_resource::{Extent3d, TextureDimension, TextureFormat},
};

use crate::{
    camera3d::{TwinAvatarMesh, TwinEditorCameraGizmo},
    env::{
        sky_ibl::ProceduralSkyDome,
        weather_birds::{BirdAgentEntity, WeatherParticleEntity},
    },
    fx::{FxLightEditorGizmo, ParticleEmitterRunner},
    key_ref::SlotKeyRef,
};

use super::ao_region::{AoRegionRegistry, AoRegionVolume};

/// Cached baked heightfield AO texture and world bounds for a single `AoRegion` volume.
#[derive(Debug, Clone)]
pub struct AoBakeEntry {
    /// Timestamp stamp from the `lastBakedAt` prop when this texture was baked (`0.0` for auto-baked).
    pub stamp: f64,
    /// Deterministic volume + scene-occluder signature used for automatic re-baking on edits.
    pub signature: u64,
    /// `Rgba8Unorm` texture handle (`r = g = b = ao, a = 255`).
    pub image: Handle<Image>,
    /// Square bake grid resolution in texels (`res × res`).
    pub res: u32,
    /// Minimum `(x, z)` corner in world space.
    pub min_xz: Vec2,
    /// World `(width_x, depth_z)` extent across XZ.
    pub size_xz: Vec2,
    /// Active vertical `[min_y, max_y]` range in world space.
    pub y_range: Vec2,
}

/// Zero-sized marker for translucent editor AO-region visualization boxes so
/// `bake_ao_regions` never treats the helper box itself as a solid occluder.
#[derive(Component, Debug, Clone, Copy, Default)]
pub struct AoRegionHelperMesh;

/// Runtime visibility controller ensuring translucent AO-region helper boxes appear ONLY when
/// selected in `RenderMode::Editor` (never tinting Preview or `/publish/` scenes).
#[derive(Component, Debug, Clone)]
pub struct AoRegionHelperVolume {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Owning AO-region node ID.
    pub node_id: String,
    /// Optional paired `sourceLayerId`.
    pub source_layer_id: Option<String>,
}

/// Packed `4 × 2` (`512 × 256`, `128 × 128` per tile) multi-volume baked AO atlas for a canvas slot,
/// enabling up to `MAX_AO_REGIONS = 8` simultaneous `AO区域` volumes to sample baked heightfield contact AO.
#[derive(Debug, Clone)]
pub struct AoSlotAtlasEntry {
    /// Combined signature of the active ordered `0..=8` volumes in this slot.
    pub signature: u64,
    /// Number of active volumes packed into tiles `0..volume_count` (`1..=8`).
    pub volume_count: usize,
    /// Per-tile square resolution in texels (`128`).
    pub tile_res: u32,
    /// `Rgba8Unorm` `512 × 256` atlas handle (`RenderAssetUsages::RENDER_WORLD`).
    pub image: Handle<Image>,
}

const AO_ATLAS_COLS: u32 = 4;
const AO_ATLAS_ROWS: u32 = 2;
const AO_ATLAS_TILE_RES: u32 = 128;

type RawAoFloorGrid = (u32, Vec<[u8; 2]>);

/// Resource storing baked heightfield AO maps keyed by `(slot, volume_id)` plus per-slot `4 × 2` atlases.
#[derive(Resource, Default, Debug)]
pub struct AoBakeCache {
    entries: HashMap<(usize, String), AoBakeEntry>,
    raw_grids: HashMap<(usize, String), RawAoFloorGrid>,
    slot_atlases: HashMap<usize, AoSlotAtlasEntry>,
}

impl AoBakeCache {
    /// Returns the packed `4 × 2` multi-volume baked AO atlas for `slot` when active.
    #[must_use]
    pub fn slot_atlas(&self, slot: usize) -> Option<&AoSlotAtlasEntry> {
        self.slot_atlases.get(&slot)
    }

    /// Returns the deterministic first baked entry for `slot`.
    #[must_use]
    pub fn first_for_slot(&self, slot: usize) -> Option<&AoBakeEntry> {
        let mut best: Option<(&str, &AoBakeEntry)> = None;
        for ((s, id), entry) in &self.entries {
            if *s != slot {
                continue;
            }
            if best.is_none_or(|(best_id, _)| id.as_str() < best_id) {
                best = Some((id.as_str(), entry));
            }
        }
        best.map(|(_, entry)| entry)
    }

    /// Returns a specific baked entry if present.
    #[must_use]
    pub fn get(&self, slot: usize, id: &str) -> Option<&AoBakeEntry> {
        self.entries.get(&SlotKeyRef(slot, id))
    }

    /// Invalidates all cached heightfield AO maps for `slot` so `bake_ao_regions` re-bakes them
    /// against updated occluder `Aabb`s (such as asynchronous terrain heightfield upgrades).
    pub fn invalidate_slot(&mut self, slot: usize) {
        self.entries.retain(|(s, _), _| *s != slot);
        self.raw_grids.retain(|(s, _), _| *s != slot);
        self.slot_atlases.remove(&slot);
    }
}

/// Computes square texel resolution `round(max_texture_limit * precision / 4).clamp(16, 256)`.
#[must_use]
pub fn bake_resolution(v: &AoRegionVolume) -> u32 {
    let precision = if v.precision.is_finite() {
        v.precision.clamp(0.01, 1.0)
    } else {
        0.5
    };
    let limit = v.max_texture_limit.max(16);
    let raw = (limit as f32 * precision) / 4.0;
    raw.round().clamp(16.0, 256.0) as u32
}

/// Bakes a top-down horizon-based heightfield AO grid over `v` against world-space `occluders`
/// (`(aabb_min, aabb_max)` pairs). Returns `res * res` values in `[0.08, 1.0]`.
#[must_use]
pub fn bake_heightfield_ao(v: &AoRegionVolume, occluders: &[(Vec3, Vec3)], res: u32) -> Vec<f32> {
    bake_heightfield_ao_with_floors(v, occluders, res).0
}

fn bake_heightfield_ao_with_floors(
    v: &AoRegionVolume,
    occluders: &[(Vec3, Vec3)],
    res: u32,
) -> (Vec<f32>, Vec<f32>) {
    let res_u = res.clamp(2, 256) as usize;
    let safe_center = if v.center.is_finite() {
        v.center
    } else {
        Vec3::ZERO
    };
    let safe_half = Vec3::new(
        if v.half_extents.x.is_finite() {
            v.half_extents.x.abs().max(0.05)
        } else {
            5.0
        },
        if v.half_extents.y.is_finite() {
            v.half_extents.y.abs().max(0.05)
        } else {
            5.0
        },
        if v.half_extents.z.is_finite() {
            v.half_extents.z.abs().max(0.05)
        } else {
            5.0
        },
    );
    let min_x = safe_center.x - safe_half.x;
    let size_x = (safe_half.x * 2.0).max(0.1);
    let min_z = safe_center.z - safe_half.z;
    let size_z = (safe_half.z * 2.0).max(0.1);
    let base_y = safe_center.y - safe_half.y;
    let default_ground_y = base_y.max(0.0);

    // Sort finite occluders bottom-up so stacked grounded solids (ground -> podium -> building)
    // raise receiver surface height cleanly while airborne objects (`omin.y > top_y + 0.45`) do not
    // punch un-occluded cutout holes in the ground beneath them.
    let mut valid_occluders: Vec<(Vec3, Vec3)> = occluders
        .iter()
        .copied()
        .filter(|(omin, omax)| omin.is_finite() && omax.is_finite() && omax.y >= omin.y)
        .collect();
    valid_occluders.sort_by(|a, b| a.0.y.total_cmp(&b.0.y));

    let mut heights = vec![base_y; res_u * res_u];
    for gz in 0..res_u {
        let cz = min_z + ((gz as f32 + 0.5) / res_u as f32) * size_z;
        for gx in 0..res_u {
            let cx = min_x + ((gx as f32 + 0.5) / res_u as f32) * size_x;
            let mut top_y = base_y;
            let mut floor_ref = default_ground_y;
            for &(omin, omax) in &valid_occluders {
                if cx >= omin.x && cx <= omax.x && cz >= omin.z && cz <= omax.z {
                    let grounded_to_current = omin.y <= top_y + 0.45 || omin.y <= floor_ref + 0.45;
                    if grounded_to_current && omax.y > top_y {
                        top_y = omax.y;
                        floor_ref = floor_ref.max(top_y);
                    }
                }
            }
            heights[gz * res_u + gx] = top_y;
        }
    }

    let cell_step = (size_x / res_u as f32).min(size_z / res_u as f32).max(0.05);
    let max_dist = if v.radius.is_finite() {
        v.radius.max(1.5)
    } else {
        2.0
    };
    let steps = ((max_dist / cell_step).ceil() as usize).clamp(1, 128);
    let safe_intensity = if v.intensity.is_finite() {
        v.intensity.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let intensity_scale = safe_intensity * 1.18;
    let contact_radius = (max_dist * 0.55).clamp(1.15, 2.35);

    let mut out = vec![1.0_f32; res_u * res_u];
    for gz in 0..res_u {
        let cz = min_z + ((gz as f32 + 0.5) / res_u as f32) * size_z;
        for gx in 0..res_u {
            let cx = min_x + ((gx as f32 + 0.5) / res_u as f32) * size_x;
            let h_c = heights[gz * res_u + gx];
            let eval_floor_y = h_c.max(default_ground_y);
            let mut sin_sum = 0.0_f32;
            let mut best_wall_contact = 0.0_f32;
            let mut overhead_occl = 0.0_f32;

            for &(omin, omax) in &valid_occluders {
                if omax.y <= eval_floor_y + 0.20 {
                    continue;
                }
                let dx = (omin.x - cx).max(0.0).max(cx - omax.x);
                let dz = (omin.z - cz).max(0.0).max(cz - omax.z);
                let dist_2d = dx.hypot(dz);
                let vertical_gap = (omin.y - eval_floor_y).max(0.0);

                if dist_2d < 1e-4 && vertical_gap > 0.45 {
                    let span_w = (omax.x - omin.x).min(omax.z - omin.z).max(0.2);
                    let solid_factor = (span_w / (span_w + vertical_gap * 1.6)).clamp(0.0, 1.0);
                    overhead_occl = overhead_occl.max(0.28 * solid_factor);
                    continue;
                }

                let gap_atten = (1.0 - vertical_gap / 0.65).clamp(0.0, 1.0);
                if gap_atten > 0.001 && dist_2d < contact_radius {
                    let wall_h = (omax.y - eval_floor_y).max(0.0);
                    let h_gain = (wall_h / 1.8).clamp(0.25, 1.0);
                    let t = (1.0 - dist_2d / contact_radius).clamp(0.0, 1.0);
                    let smooth = t * t * (3.0 - 2.0 * t);
                    let candidate = smooth.powf(1.35) * 0.64 * gap_atten * h_gain;
                    if candidate > best_wall_contact {
                        best_wall_contact = candidate;
                    }
                }
            }

            for az in 0..16 {
                let theta = (az as f32) * std::f32::consts::TAU / 16.0;
                let dir_x = theta.cos();
                let dir_z = theta.sin();
                let mut max_sin = 0.0_f32;

                for step in 1..=steps {
                    let d = (step as f32) * cell_step;
                    if d > max_dist {
                        break;
                    }
                    let sx = cx + dir_x * d;
                    let sz = cz + dir_z * d;
                    if sx < min_x || sx > min_x + size_x || sz < min_z || sz > min_z + size_z {
                        break;
                    }
                    let sgx = (((sx - min_x) / size_x) * res_u as f32)
                        .floor()
                        .clamp(0.0, (res_u - 1) as f32) as usize;
                    let sgz = (((sz - min_z) / size_z) * res_u as f32)
                        .floor()
                        .clamp(0.0, (res_u - 1) as f32) as usize;
                    let h_s = heights[sgz * res_u + sgx];
                    if h_s > h_c {
                        let dh = h_s - h_c;
                        let dist_falloff = (1.0 - (d / max_dist) * 0.45).clamp(0.25, 1.0);
                        let weighted_sin = (dh / d).atan().sin() * dist_falloff;
                        max_sin = max_sin.max(weighted_sin);
                    }
                }
                sin_sum += max_sin;
            }

            let horizon_occl = sin_sum / 16.0;
            let occlusion = (horizon_occl + best_wall_contact + overhead_occl).min(0.92);
            out[gz * res_u + gx] = (1.0 - occlusion * intensity_scale).clamp(0.08, 1.0);
        }
    }
    (out, heights)
}

fn world_aabb_of_entity(aabb: &Aabb, gt: &GlobalTransform) -> (Vec3, Vec3) {
    let c = Vec3::from(aabb.center);
    let h = Vec3::from(aabb.half_extents);
    let mut w_min = Vec3::splat(f32::INFINITY);
    let mut w_max = Vec3::splat(f32::NEG_INFINITY);
    for sx in [-1.0_f32, 1.0] {
        for sy in [-1.0_f32, 1.0] {
            for sz in [-1.0_f32, 1.0] {
                let p =
                    gt.transform_point(Vec3::new(c.x + sx * h.x, c.y + sy * h.y, c.z + sz * h.z));
                w_min = w_min.min(p);
                w_max = w_max.max(p);
            }
        }
    }
    (w_min, w_max)
}

type AoBakeSourceItem = (
    &'static Mesh3d,
    &'static Aabb,
    &'static GlobalTransform,
    Option<&'static RenderLayers>,
);
type AoBakeSourceFilter = (
    Without<ParticleEmitterRunner>,
    Without<AoRegionHelperMesh>,
    Without<ProceduralSkyDome>,
    Without<WeatherParticleEntity>,
    Without<BirdAgentEntity>,
    Without<TwinEditorCameraGizmo>,
    Without<TwinAvatarMesh>,
    Without<FxLightEditorGizmo>,
);

fn compute_ao_bake_signature(vol: &AoRegionVolume, occluders: &[(Vec3, Vec3)]) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    let quant = |v: f32| -> i64 {
        if v.is_finite() {
            (v * 100.0).round() as i64
        } else {
            0
        }
    };
    vol.bake_stamp
        .filter(|s| s.is_finite())
        .map(f64::to_bits)
        .hash(&mut h);
    quant(vol.center.x).hash(&mut h);
    quant(vol.center.y).hash(&mut h);
    quant(vol.center.z).hash(&mut h);
    quant(vol.half_extents.x).hash(&mut h);
    quant(vol.half_extents.y).hash(&mut h);
    quant(vol.half_extents.z).hash(&mut h);
    quant(vol.intensity).hash(&mut h);
    quant(vol.radius).hash(&mut h);
    quant(vol.precision).hash(&mut h);
    vol.max_texture_limit.hash(&mut h);
    occluders.len().hash(&mut h);
    // Order-independent XOR/wrapping sum over quantized occluder AABBs so ECS query iteration order never causes spurious re-bakes.
    let mut sum_acc: u64 = 0;
    let mut xor_acc: u64 = 0;
    for &(omin, omax) in occluders {
        let mut oh = std::collections::hash_map::DefaultHasher::new();
        quant(omin.x).hash(&mut oh);
        quant(omin.y).hash(&mut oh);
        quant(omin.z).hash(&mut oh);
        quant(omax.x).hash(&mut oh);
        quant(omax.y).hash(&mut oh);
        quant(omax.z).hash(&mut oh);
        let digest = oh.finish();
        sum_acc = sum_acc.wrapping_add(digest);
        xor_acc ^= digest;
    }
    sum_acc.hash(&mut h);
    xor_acc.hash(&mut h);
    h.finish()
}

/// Bakes `Rgba8Unorm` heightfield contact-AO textures automatically for all active `AoRegionVolume`s
/// whenever volume parameters, `bake_stamp` (`烘焙AO区域`), or enclosed scene occluders change.
pub fn bake_ao_regions(
    ao_registry: Res<AoRegionRegistry>,
    mut cache: ResMut<AoBakeCache>,
    mut images: Option<ResMut<Assets<Image>>>,
    meshes_q: Query<AoBakeSourceItem, AoBakeSourceFilter>,
) {
    let Some(images) = images.as_deref_mut() else {
        return;
    };

    let mut active_volumes: HashMap<SlotKeyRef<'_>, &AoRegionVolume> = HashMap::new();
    for (slot, vols) in ao_registry.iter_slots() {
        for vol in vols {
            active_volumes.insert(SlotKeyRef(slot, vol.id.as_str()), vol);
        }
    }
    cache
        .entries
        .retain(|(s, id), _| active_volumes.contains_key(&SlotKeyRef(*s, id.as_str())));
    cache
        .raw_grids
        .retain(|(s, id), _| active_volumes.contains_key(&SlotKeyRef(*s, id.as_str())));

    for (key_ref, vol) in active_volumes {
        let SlotKeyRef(slot, _) = key_ref;
        let stamp = vol.bake_stamp.unwrap_or(0.0);
        let slot_layer = RenderLayers::layer(slot);
        let pad = vol.radius.max(2.0);
        let region_min = vol.center - vol.half_extents - Vec3::splat(pad);
        let region_max = vol.center + vol.half_extents + Vec3::splat(pad);

        let mut occluders = Vec::new();
        for (_, aabb, gt, rl) in &meshes_q {
            if !rl.is_none_or(|layers| layers.intersects(&slot_layer)) {
                continue;
            }
            let (omin, omax) = world_aabb_of_entity(aabb, gt);
            if (omax.y - omin.y) > 800.0 {
                continue;
            }
            if omax.x >= region_min.x
                && omin.x <= region_max.x
                && omax.y >= region_min.y
                && omin.y <= region_max.y
                && omax.z >= region_min.z
                && omin.z <= region_max.z
            {
                occluders.push((omin, omax));
            }
        }

        let signature = compute_ao_bake_signature(vol, &occluders);
        if let Some(existing) = cache.entries.get(&key_ref)
            && existing.signature == signature
            && cache.raw_grids.contains_key(&key_ref)
        {
            continue;
        }

        let res = bake_resolution(vol);
        let (grid, floor_heights) = bake_heightfield_ao_with_floors(vol, &occluders, res);
        let res_u = res.clamp(2, 256);
        let base_y_ref = (vol.center.y - vol.half_extents.y).max(0.0);
        let span_y = (vol.half_extents.y.abs() * 2.0).max(0.1);
        let mut rg_grid = Vec::with_capacity((res_u * res_u) as usize);
        let mut pixels = Vec::with_capacity((res_u * res_u * 4) as usize);
        for (v_ao, h_floor) in grid.into_iter().zip(floor_heights) {
            let ao_byte = (v_ao.clamp(0.0, 1.0) * 255.0).round() as u8;
            let lift_norm = ((h_floor - base_y_ref).max(0.0) / span_y).clamp(0.0, 1.0);
            let floor_inv_byte = ((1.0 - lift_norm) * 255.0).round() as u8;
            rg_grid.push([ao_byte, floor_inv_byte]);
            pixels.extend_from_slice(&[ao_byte, floor_inv_byte, ao_byte, 255]);
        }

        let mut img = Image::new(
            Extent3d {
                width: res_u,
                height: res_u,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            pixels,
            TextureFormat::Rgba8Unorm,
            RenderAssetUsages::RENDER_WORLD,
        );
        img.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor::linear());
        let handle = images.add(img);

        let min_xz = Vec2::new(
            vol.center.x - vol.half_extents.x,
            vol.center.z - vol.half_extents.z,
        );
        let size_xz = Vec2::new(
            (vol.half_extents.x * 2.0).max(0.1),
            (vol.half_extents.z * 2.0).max(0.1),
        );
        let y_range = Vec2::new(
            vol.center.y - vol.half_extents.y,
            vol.center.y + vol.half_extents.y,
        );
        match cache.raw_grids.entry_ref(&key_ref) {
            EntryRef::Occupied(mut occ) => {
                occ.insert((res_u, rg_grid));
            }
            EntryRef::Vacant(vac) => {
                vac.insert((res_u, rg_grid));
            }
        }
        let next_entry = AoBakeEntry {
            stamp,
            signature,
            image: handle,
            res: res_u,
            min_xz,
            size_xz,
            y_range,
        };
        match cache.entries.entry_ref(&key_ref) {
            EntryRef::Occupied(mut occ) => {
                occ.insert(next_entry);
            }
            EntryRef::Vacant(vac) => {
                vac.insert(next_entry);
            }
        }
    }

    // Pack per-slot `4 × 2` (`512 × 256`) multi-volume atlas in exact `ao_registry.get_slot(slot)` order
    // so up to `MAX_AO_REGIONS = 8` simultaneous `AO区域` volumes render baked contact AO together.
    cache
        .slot_atlases
        .retain(|&slot, _| !ao_registry.get_slot(slot).is_empty());
    for (slot, vols) in ao_registry.iter_slots() {
        let count = vols.len().min(super::ao_region::MAX_AO_REGIONS);
        if count == 0 {
            continue;
        }
        let mut sh = std::collections::hash_map::DefaultHasher::new();
        count.hash(&mut sh);
        for vol in vols.iter().take(count) {
            vol.id.hash(&mut sh);
            if let Some(entry) = cache.entries.get(&SlotKeyRef(slot, &vol.id)) {
                entry.signature.hash(&mut sh);
            }
        }
        let atlas_sig = sh.finish();
        if cache
            .slot_atlases
            .get(&slot)
            .is_some_and(|existing| existing.signature == atlas_sig)
        {
            continue;
        }

        let atlas_w = AO_ATLAS_COLS * AO_ATLAS_TILE_RES;
        let atlas_h = AO_ATLAS_ROWS * AO_ATLAS_TILE_RES;
        let mut atlas_pixels = vec![255_u8; (atlas_w * atlas_h * 4) as usize];
        for (tile_idx, vol) in vols.iter().take(count).enumerate() {
            let Some((src_res, src_rg)) = cache.raw_grids.get(&SlotKeyRef(slot, &vol.id)) else {
                continue;
            };
            let src_n = (*src_res).max(2) as usize;
            if src_rg.len() < src_n * src_n {
                continue;
            }
            let tile_x0 = (tile_idx as u32 % AO_ATLAS_COLS) * AO_ATLAS_TILE_RES;
            let tile_y0 = (tile_idx as u32 / AO_ATLAS_COLS) * AO_ATLAS_TILE_RES;
            for ty in 0..AO_ATLAS_TILE_RES {
                let v = (ty as f32 + 0.5) / AO_ATLAS_TILE_RES as f32;
                let sy = (v * src_n as f32 - 0.5).clamp(0.0, (src_n - 1) as f32);
                let y0 = sy.floor() as usize;
                let y1 = (y0 + 1).min(src_n - 1);
                let fy = sy - y0 as f32;
                for tx in 0..AO_ATLAS_TILE_RES {
                    let u = (tx as f32 + 0.5) / AO_ATLAS_TILE_RES as f32;
                    let sx = (u * src_n as f32 - 0.5).clamp(0.0, (src_n - 1) as f32);
                    let x0 = sx.floor() as usize;
                    let x1 = (x0 + 1).min(src_n - 1);
                    let fx = sx - x0 as f32;
                    let bilerp_ch = |ch: usize| -> u8 {
                        let s00 = src_rg[y0 * src_n + x0][ch] as f32;
                        let s10 = src_rg[y0 * src_n + x1][ch] as f32;
                        let s01 = src_rg[y1 * src_n + x0][ch] as f32;
                        let s11 = src_rg[y1 * src_n + x1][ch] as f32;
                        let top = s00 + (s10 - s00) * fx;
                        let bot = s01 + (s11 - s01) * fx;
                        (top + (bot - top) * fy).round().clamp(0.0, 255.0) as u8
                    };
                    let ao_b = bilerp_ch(0);
                    let floor_b = bilerp_ch(1);
                    let dst_idx = (((tile_y0 + ty) * atlas_w + (tile_x0 + tx)) * 4) as usize;
                    atlas_pixels[dst_idx] = ao_b;
                    atlas_pixels[dst_idx + 1] = floor_b;
                    atlas_pixels[dst_idx + 2] = ao_b;
                    atlas_pixels[dst_idx + 3] = 255;
                }
            }
        }

        let mut atlas_img = Image::new(
            Extent3d {
                width: atlas_w,
                height: atlas_h,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            atlas_pixels,
            TextureFormat::Rgba8Unorm,
            RenderAssetUsages::RENDER_WORLD,
        );
        atlas_img.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor::linear());
        let atlas_handle = images.add(atlas_img);
        cache.slot_atlases.insert(
            slot,
            AoSlotAtlasEntry {
                signature: atlas_sig,
                volume_count: count,
                tile_res: AO_ATLAS_TILE_RES,
                image: atlas_handle,
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use digitaltwin_scene::{TwinPropValue, TwinSceneNode};

    use super::*;

    fn test_vol() -> AoRegionVolume {
        AoRegionVolume {
            id: "ao-test".into(),
            center: Vec3::new(0.0, 2.0, 0.0),
            half_extents: Vec3::new(10.0, 2.0, 10.0),
            intensity: 1.0,
            radius: 4.0,
            bake_stamp: Some(1000.0),
            max_texture_limit: 4096,
            precision: 0.1,
        }
    }

    #[test]
    fn bake_resolution_matches_shanhaibi_formula() {
        let vol = test_vol();
        assert_eq!(bake_resolution(&vol), 102);

        let mut min_vol = test_vol();
        min_vol.max_texture_limit = 2048;
        min_vol.precision = 0.01;
        assert_eq!(bake_resolution(&min_vol), 16);

        let mut max_vol = test_vol();
        max_vol.max_texture_limit = 8192;
        max_vol.precision = 1.0;
        assert_eq!(bake_resolution(&max_vol), 256);
    }

    #[test]
    fn empty_region_bakes_to_all_ones_and_tall_center_darkens_adjacent_cells() {
        let vol = test_vol();
        let res = 32_u32;
        let empty = bake_heightfield_ao(&vol, &[], res);
        assert_eq!(empty.len(), (res * res) as usize);
        assert!(empty.iter().all(|&v| (v - 1.0).abs() < 1e-6));

        // 2x10x2 tall box centered at XZ (0, 0)
        let tall_box = [(Vec3::new(-1.0, 0.0, -1.0), Vec3::new(1.0, 10.0, 1.0))];
        let baked = bake_heightfield_ao(&vol, &tall_box, res);
        // Cell just outside the box at x ≈ 1.5..2.0 (gx = 18, gz = 16) vs corner (gx = 0, gz = 0)
        let adjacent_ao = baked[16 * res as usize + 18];
        let corner_ao = baked[0];
        assert!(
            adjacent_ao < 0.85,
            "adjacent cell should receive significant occlusion, got {adjacent_ao}"
        );
        assert!(
            adjacent_ao < corner_ao,
            "adjacent cell ({adjacent_ao}) must be darker than corner ({corner_ao})"
        );
    }

    #[test]
    fn ao_volume_parses_last_baked_at_timestamp() {
        let mut node = TwinSceneNode {
            id: "ao-node".into(),
            ..TwinSceneNode::default()
        };
        node.extra_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("ao-region".into()),
        );
        node.extra_props
            .insert("lastBakedAt".into(), TwinPropValue::Int(1700000123));
        node.extra_props
            .insert("maxTextureLimit".into(), TwinPropValue::Str("2048".into()));
        node.extra_props
            .insert("precision".into(), TwinPropValue::Float(0.25));

        let vol = AoRegionVolume::from_scene_node(&node).expect("valid ao node");
        assert_eq!(vol.bake_stamp, Some(1700000123.0));
        assert_eq!(vol.max_texture_limit, 2048);
        assert!((vol.precision - 0.25).abs() < 1e-6);
        assert_eq!(bake_resolution(&vol), 128);
    }

    #[test]
    fn bake_ao_regions_ignores_ao_region_helper_meshes() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<AoRegionRegistry>();
        app.init_resource::<AoBakeCache>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<Mesh>>();
        app.add_systems(Update, bake_ao_regions);

        let mut node = TwinSceneNode {
            id: "ao-helper-ignore".into(),
            ..TwinSceneNode::default()
        };
        node.extra_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("ao-region".into()),
        );
        node.extra_props
            .insert("lastBakedAt".into(), TwinPropValue::Int(42));
        app.world_mut()
            .resource_mut::<AoRegionRegistry>()
            .sync_slot_from_scene(0, &[], &[node]);

        let helper_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::new(10.0, 4.0, 10.0));
        app.world_mut().spawn((
            Mesh3d(helper_mesh),
            Aabb::from_min_max(Vec3::new(-5.0, -2.0, -5.0), Vec3::new(5.0, 2.0, 5.0)),
            GlobalTransform::IDENTITY,
            RenderLayers::layer(0),
            AoRegionHelperMesh,
        ));

        app.update();

        let cache = app.world().resource::<AoBakeCache>();
        let entry = cache
            .get(0, "ao-helper-ignore")
            .expect("baked AO cache entry");
        let images = app.world().resource::<Assets<Image>>();
        let img = images.get(&entry.image).expect("baked AO image");
        assert_eq!(img.asset_usage, RenderAssetUsages::RENDER_WORLD);
        let bytes = img.data.as_ref().expect("AO pixel bytes");
        assert!(!bytes.is_empty());
        assert!(
            bytes.iter().all(|&b| b == 255),
            "helper mesh should be excluded from AO occluders"
        );
    }

    #[test]
    fn ao_bake_sanitizes_non_finite_direct_volume_inputs() {
        let bad_vol = AoRegionVolume {
            id: "ao-nan".into(),
            center: Vec3::new(f32::NAN, 0.0, f32::INFINITY),
            half_extents: Vec3::new(f32::NAN, f32::NEG_INFINITY, 0.0),
            intensity: f32::NAN,
            radius: f32::NAN,
            bake_stamp: Some(1.0),
            max_texture_limit: 0,
            precision: f32::NAN,
        };
        let res = bake_resolution(&bad_vol);
        assert!(
            (16..=256).contains(&res),
            "bake_resolution must clamp safely, got {res}"
        );
        let grid =
            bake_heightfield_ao(&bad_vol, &[(Vec3::splat(f32::NAN), Vec3::splat(10.0))], res);
        assert_eq!(grid.len(), (res * res) as usize);
        assert!(
            grid.iter()
                .all(|v| v.is_finite() && (0.08..=1.0).contains(v)),
            "all baked AO values must be finite in [0.08, 1.0]"
        );
    }

    #[test]
    fn auto_bakes_ao_without_manual_stamp_and_rebakes_when_occluder_moves() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<AoRegionRegistry>();
        app.init_resource::<AoBakeCache>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<Mesh>>();
        app.add_systems(Update, bake_ao_regions);

        // AO node with NO `lastBakedAt` stamp (`bake_stamp == None`)
        let mut node = TwinSceneNode {
            id: "ao-auto".into(),
            ..TwinSceneNode::default()
        };
        node.extra_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("ao-region".into()),
        );
        node.extra_props
            .insert("size".into(), TwinPropValue::Vec3([20.0, 10.0, 20.0]));
        app.world_mut()
            .resource_mut::<AoRegionRegistry>()
            .sync_slot_from_scene(0, &[], &[node]);

        let tower_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::new(2.0, 10.0, 2.0));
        // Spawn a 1500m ProceduralSkyDome alongside the building: must NOT bury building AO.
        app.world_mut().spawn((
            Mesh3d(tower_mesh.clone()),
            Aabb::from_min_max(Vec3::splat(-1500.0), Vec3::splat(1500.0)),
            GlobalTransform::IDENTITY,
            RenderLayers::layer(0),
            ProceduralSkyDome { slot: 0 },
        ));
        let tower_e = app
            .world_mut()
            .spawn((
                Mesh3d(tower_mesh),
                Aabb::from_min_max(Vec3::new(-1.0, 0.0, -1.0), Vec3::new(1.0, 10.0, 1.0)),
                GlobalTransform::IDENTITY,
                RenderLayers::layer(0),
            ))
            .id();

        app.update();

        let first_sig = {
            let cache = app.world().resource::<AoBakeCache>();
            let entry = cache
                .get(0, "ao-auto")
                .expect("AO region should auto-bake immediately without manual click");
            let images = app.world().resource::<Assets<Image>>();
            let bytes = images
                .get(&entry.image)
                .and_then(|img| img.data.as_ref())
                .expect("baked bytes");
            // Open corner remains bright (== 255) while wall-foot cells near center are occluded (< 215)
            assert_eq!(
                bytes[0], 255,
                "open far corner must not be uniformly darkened"
            );
            assert!(
                bytes.as_chunks::<4>().0.iter().any(|px| px[0] < 215),
                "cells around building footprint must receive contact AO"
            );
            entry.signature
        };

        // Move building occluder -> signature updates and texture re-bakes automatically
        app.world_mut()
            .entity_mut(tower_e)
            .insert(GlobalTransform::from_xyz(5.0, 0.0, 4.0));
        app.update();
        let second_sig = app
            .world()
            .resource::<AoBakeCache>()
            .get(0, "ao-auto")
            .expect("rebaked entry")
            .signature;
        assert_ne!(
            first_sig, second_sig,
            "moving an occluder must trigger automatic AO re-bake"
        );
    }

    #[test]
    fn multi_volume_ao_regions_pack_into_4x2_slot_atlas_with_default_100m_wall_contact() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<AoRegionRegistry>();
        app.init_resource::<AoBakeCache>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<Mesh>>();
        app.add_systems(Update, bake_ao_regions);

        let make_100m_ao = |id: &str, cx: f32| {
            let mut node = TwinSceneNode {
                id: id.to_owned(),
                position: [cx, 0.0, 0.0],
                ..TwinSceneNode::default()
            };
            node.extra_props.insert(
                "kitPieceType".into(),
                TwinPropValue::Str("ao-region".into()),
            );
            node.extra_props
                .insert("size".into(), TwinPropValue::Vec3([100.0, 100.0, 100.0]));
            node
        };

        app.world_mut()
            .resource_mut::<AoRegionRegistry>()
            .sync_slot_from_scene(
                0,
                &[],
                &[
                    make_100m_ao("ao-west", -60.0),
                    make_100m_ao("ao-east", 60.0),
                ],
            );

        let tower_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::new(8.0, 16.0, 8.0));
        for cx in [-60.0_f32, 60.0_f32] {
            app.world_mut().spawn((
                Mesh3d(tower_mesh.clone()),
                Aabb::from_min_max(Vec3::new(-4.0, 0.0, -4.0), Vec3::new(4.0, 16.0, 4.0)),
                GlobalTransform::from_xyz(cx, 0.0, 0.0),
                RenderLayers::layer(0),
            ));
        }

        app.update();

        let cache = app.world().resource::<AoBakeCache>();
        let atlas = cache.slot_atlas(0).expect("multi-volume 4x2 slot atlas");
        assert_eq!(atlas.volume_count, 2);
        assert_eq!(atlas.tile_res, 128);
        let images = app.world().resource::<Assets<Image>>();
        let img = images.get(&atlas.image).expect("atlas image");
        assert_eq!(img.texture_descriptor.size.width, 512);
        assert_eq!(img.texture_descriptor.size.height, 256);
        let bytes = img.data.as_ref().expect("atlas bytes");

        for tile_idx in 0..2_u32 {
            let x0 = tile_idx * 128;
            let corner_idx = (x0 * 4) as usize;
            assert_eq!(
                bytes[corner_idx], 255,
                "tile {tile_idx} open corner must stay un-darkened (255)"
            );
            let mut min_tile_byte = 255_u8;
            for ty in 0..128_u32 {
                for tx in 0..128_u32 {
                    let idx = ((ty * 512 + (x0 + tx)) * 4) as usize;
                    min_tile_byte = min_tile_byte.min(bytes[idx]);
                }
            }
            assert!(
                min_tile_byte < 195,
                "tile {tile_idx} must bake strong default 100m wall-foot contact AO, got min={min_tile_byte}"
            );
        }
    }

    #[test]
    fn avatar_meshes_are_ignored_and_airborne_occluders_never_stamp_hollow_square_rings() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<AoRegionRegistry>();
        app.init_resource::<AoBakeCache>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<Mesh>>();
        app.add_systems(Update, bake_ao_regions);

        let mut node = TwinSceneNode {
            id: "ao-avatar-ignore".into(),
            ..TwinSceneNode::default()
        };
        node.extra_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("ao-region".into()),
        );
        node.extra_props
            .insert("size".into(), TwinPropValue::Vec3([20.0, 12.0, 20.0]));
        app.world_mut()
            .resource_mut::<AoRegionRegistry>()
            .sync_slot_from_scene(0, &[], &[node]);

        let avatar_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::new(3.0, 4.0, 3.0));
        app.world_mut().spawn((
            Mesh3d(avatar_mesh),
            Aabb::from_min_max(Vec3::new(-1.5, 0.0, -1.5), Vec3::new(1.5, 4.0, 1.5)),
            GlobalTransform::IDENTITY,
            RenderLayers::layer(0),
            TwinAvatarMesh,
        ));
        app.update();

        let cache = app.world().resource::<AoBakeCache>();
        let entry = cache.get(0, "ao-avatar-ignore").expect("baked entry");
        let images = app.world().resource::<Assets<Image>>();
        let bytes = images
            .get(&entry.image)
            .and_then(|img| img.data.as_ref())
            .expect("AO bytes");
        assert!(
            bytes.iter().all(|&b| b == 255),
            "TwinAvatarMesh must never bake static ground stains into AoRegion"
        );

        // Static airborne canopy (`y = 2.5..5.5`) must gently shade directly underneath
        // rather than leaving a bright center cutout (1.0) framed by a dark wall ring (< 0.6).
        let vol = test_vol();
        let airborne = [(Vec3::new(-2.0, 2.5, -2.0), Vec3::new(2.0, 5.5, 2.0))];
        let grid = bake_heightfield_ao(&vol, &airborne, 32);
        let center_under = grid[16 * 32 + 16];
        let outside_ring = grid[16 * 32 + 20];
        assert!(
            center_under < 0.96,
            "ground directly beneath airborne canopy should receive gentle overhead AO, got {center_under}"
        );
        assert!(
            outside_ring > 0.96,
            "ground outside airborne canopy must not receive a dark wall-contact ring, got {outside_ring}"
        );
    }

    #[test]
    fn elevated_podium_building_encodes_podium_floor_height_and_contact_ao() {
        let vol = AoRegionVolume {
            id: "ao-podium".into(),
            center: Vec3::new(0.0, 2.0, 0.0),
            half_extents: Vec3::new(10.0, 6.0, 10.0),
            intensity: 1.0,
            radius: 3.0,
            bake_stamp: None,
            max_texture_limit: 2048,
            precision: 0.25,
        };
        let occluders = [
            // 14x3x14 podium (`y = 0..3.0`)
            (Vec3::new(-7.0, 0.0, -7.0), Vec3::new(7.0, 3.0, 7.0)),
            // 3x4x3 building resting atop podium (`y = 3.0..7.0`)
            (Vec3::new(-1.5, 3.0, -1.5), Vec3::new(1.5, 7.0, 1.5)),
        ];
        let (ao, floors) = bake_heightfield_ao_with_floors(&vol, &occluders, 64);
        let podium_adj_idx = 32 * 64 + 37;
        assert!(
            (floors[podium_adj_idx] - 3.0).abs() < 1e-3,
            "podium deck cell floor height must resolve to 3.0m, got {}",
            floors[podium_adj_idx]
        );
        assert!(
            ao[podium_adj_idx] < 0.72,
            "podium deck cell adjacent to building wall must receive contact AO, got {}",
            ao[podium_adj_idx]
        );
    }
}
