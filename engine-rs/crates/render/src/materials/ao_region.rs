//! Per-fragment and CPU-fallback Ambient Occlusion (`AoRegion`) bounding volumes (`F13.3`).

use bevy::{
    platform::collections::{HashMap, HashSet},
    prelude::*,
};
use digitaltwin_scene::{TwinMaterialDef, TwinMaterialKind, TwinPropValue, TwinSceneNode};

/// Maximum number of `AoRegion` bounding volumes packed into a single GPU uniform array.
///
/// Kept at 8 so `PbrExtUniform` remains compact and well within WebGL2 uniform buffer limits.
pub const MAX_AO_REGIONS: usize = 8;

/// Sanitized axis-aligned Ambient Occlusion volume evaluated in world space.
#[derive(Debug, Clone, PartialEq)]
pub struct AoRegionVolume {
    /// Source material definition ID.
    pub id: String,
    /// World-space AABB center.
    pub center: Vec3,
    /// World-space half extents `(sx/2, sy/2, sz/2)` clamped `>= 0.05`.
    pub half_extents: Vec3,
    /// Occlusion strength (`0.0..=4.0`).
    pub intensity: f32,
    /// Smooth falloff distance outside the box (`>= 0.05`).
    pub radius: f32,
    /// Timestamp stamp written by editor when `烘焙AO区域` is clicked (`lastBakedAt`).
    pub bake_stamp: Option<f64>,
    /// Maximum texture budget (`2048`, `4096`, `8192`).
    pub max_texture_limit: u32,
    /// Bake grid precision factor (`0.01..=1.0`).
    pub precision: f32,
}

fn parse_ao_bake_meta(node: &TwinSceneNode) -> (Option<f64>, u32, f32) {
    let bake_stamp = match node.extra_props.get("lastBakedAt") {
        Some(TwinPropValue::Float(v)) if v.is_finite() => Some(*v),
        Some(TwinPropValue::Int(v)) => Some(*v as f64),
        Some(TwinPropValue::Str(s)) => s.trim().parse::<f64>().ok().filter(|v| v.is_finite()),
        _ => None,
    };
    let raw_limit = match node.extra_props.get("maxTextureLimit") {
        Some(TwinPropValue::Int(v)) => *v as u32,
        Some(TwinPropValue::Float(v)) if v.is_finite() => v.round() as u32,
        Some(TwinPropValue::Str(s)) => s.trim().parse::<u32>().unwrap_or(4096),
        _ => 4096,
    };
    let max_texture_limit = if matches!(raw_limit, 2048 | 4096 | 8192) {
        raw_limit
    } else {
        4096
    };
    let precision = match node.extra_props.get("precision") {
        Some(TwinPropValue::Float(v)) if v.is_finite() => (*v as f32).clamp(0.01, 1.0),
        Some(TwinPropValue::Int(v)) => (*v as f32).clamp(0.01, 1.0),
        Some(TwinPropValue::Str(s)) => s
            .trim()
            .parse::<f32>()
            .ok()
            .filter(|v| v.is_finite())
            .map_or(0.1, |v| v.clamp(0.01, 1.0)),
        _ => 0.1,
    };
    (bake_stamp, max_texture_limit, precision)
}

impl AoRegionVolume {
    /// Constructs an [`AoRegionVolume`] from a [`TwinMaterialDef`] when `kind == AoRegion`.
    #[must_use]
    pub fn from_def(def: &TwinMaterialDef) -> Option<Self> {
        if def.kind != TwinMaterialKind::AoRegion {
            return None;
        }
        let cfg = def.ao_region.as_ref()?;
        let cx = if cfg.center[0].is_finite() {
            cfg.center[0]
        } else {
            0.0
        };
        let cy = if cfg.center[1].is_finite() {
            cfg.center[1]
        } else {
            0.0
        };
        let cz = if cfg.center[2].is_finite() {
            cfg.center[2]
        } else {
            0.0
        };
        let hx = if cfg.size[0].is_finite() {
            (cfg.size[0].abs() * 0.5).max(0.05)
        } else {
            50.0
        };
        let hy = if cfg.size[1].is_finite() {
            (cfg.size[1].abs() * 0.5).max(0.05)
        } else {
            50.0
        };
        let hz = if cfg.size[2].is_finite() {
            (cfg.size[2].abs() * 0.5).max(0.05)
        } else {
            50.0
        };
        let intensity = if cfg.intensity.is_finite() {
            cfg.intensity.clamp(0.0, 4.0)
        } else {
            1.0
        };
        let radius = if cfg.radius.is_finite() {
            cfg.radius.clamp(0.05, 500.0)
        } else {
            1.5
        };
        Some(Self {
            id: def.id.clone(),
            center: Vec3::new(cx, cy, cz),
            half_extents: Vec3::new(hx, hy, hz),
            intensity,
            radius,
            bake_stamp: None,
            max_texture_limit: 4096,
            precision: 0.1,
        })
    }

    /// Constructs an [`AoRegionVolume`] directly from a scene `ao-region` [`TwinSceneNode`].
    #[must_use]
    pub fn from_scene_node(node: &TwinSceneNode) -> Option<Self> {
        let is_ao_piece = matches!(
            node.extra_props.get("kitPieceType"),
            Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("ao-region")
        );
        if !is_ao_piece || !node.visible {
            return None;
        }
        let enabled = match node
            .extra_props
            .get("enabled")
            .or_else(|| node.extra_props.get("enable"))
        {
            Some(TwinPropValue::Bool(b)) => *b,
            _ => true,
        };
        if !enabled {
            return None;
        }

        let prop_vec = |key: &str| -> Option<[f32; 3]> {
            match node.extra_props.get(key) {
                Some(TwinPropValue::Vec3(v)) => Some(*v),
                Some(TwinPropValue::FloatList(v)) if v.len() >= 3 => {
                    Some([v[0] as f32, v[1] as f32, v[2] as f32])
                }
                _ => None,
            }
        };
        let prop_num = |key: &str, fallback: f32| -> f32 {
            match node.extra_props.get(key) {
                Some(TwinPropValue::Float(v)) if v.is_finite() => *v as f32,
                Some(TwinPropValue::Int(v)) => *v as f32,
                _ => fallback,
            }
        };

        let raw_center = prop_vec("center").unwrap_or(node.position);
        let raw_size = prop_vec("size").unwrap_or([100.0, 100.0, 100.0]);
        let cx = if raw_center[0].is_finite() {
            raw_center[0]
        } else {
            0.0
        };
        let cy = if raw_center[1].is_finite() {
            raw_center[1]
        } else {
            0.0
        };
        let cz = if raw_center[2].is_finite() {
            raw_center[2]
        } else {
            0.0
        };
        let sx = raw_size[0] * node.scale[0].abs().max(0.01);
        let sy = raw_size[1] * node.scale[1].abs().max(0.01);
        let sz = raw_size[2] * node.scale[2].abs().max(0.01);
        let hx = if sx.is_finite() {
            (sx.abs() * 0.5).max(0.05)
        } else {
            50.0
        };
        let hy = if sy.is_finite() {
            (sy.abs() * 0.5).max(0.05)
        } else {
            50.0
        };
        let hz = if sz.is_finite() {
            (sz.abs() * 0.5).max(0.05)
        } else {
            50.0
        };
        let intensity = prop_num("intensity", 1.0).clamp(0.0, 4.0);
        let radius = prop_num("radius", 2.0).clamp(0.05, 500.0);
        let (bake_stamp, max_texture_limit, precision) = parse_ao_bake_meta(node);

        Some(Self {
            id: node.id.clone(),
            center: Vec3::new(cx, cy, cz),
            half_extents: Vec3::new(hx, hy, hz),
            intensity,
            radius,
            bake_stamp,
            max_texture_limit,
            precision,
        })
    }

    /// Evaluates smooth AO attenuation multiplier in `[0.08, 1.0]` at `world_pos`.
    ///
    /// Returns `1.0` outside `half_extents + radius` and smoothly attenuates inside the box.
    #[must_use]
    pub fn evaluate_point(&self, world_pos: Vec3) -> f32 {
        if !world_pos.is_finite() || self.intensity <= 0.0001 {
            return 1.0;
        }
        let q = (world_pos - self.center).abs() - self.half_extents;
        let outside_dist = q.max(Vec3::ZERO).length();
        if outside_dist >= self.radius {
            return 1.0;
        }
        let t = (outside_dist / self.radius.max(0.05)).clamp(0.0, 1.0);
        let smooth = 1.0 - (t * t * (3.0 - 2.0 * t));
        let max_darken = (self.intensity * 0.45).clamp(0.0, 0.92);
        (1.0 - smooth * max_darken).clamp(0.08, 1.0)
    }
}

#[inline]
fn linked_ao_material_id(node: &TwinSceneNode) -> Option<&str> {
    match node.extra_props.get("aoMaterialId") {
        Some(TwinPropValue::Str(s)) if !s.trim().is_empty() => Some(s.trim()),
        _ => node
            .material_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
    }
}

/// Per-slot registry of active [`AoRegionVolume`] bounds for CPU fallback & GPU uniform packing.
#[derive(Resource, Default, Debug, Clone)]
pub struct AoRegionRegistry {
    slots: HashMap<usize, Vec<AoRegionVolume>>,
}

impl AoRegionRegistry {
    /// Replaces the tracked `AoRegionVolume` list for `slot` from `materials`.
    pub fn sync_slot_from_materials(&mut self, slot: usize, materials: &[TwinMaterialDef]) {
        let volumes: Vec<AoRegionVolume> = materials
            .iter()
            .filter_map(AoRegionVolume::from_def)
            .take(MAX_AO_REGIONS)
            .collect();
        self.slots.insert(slot, volumes);
    }

    /// Collects up to [`MAX_AO_REGIONS`] active volumes from `materials` and `nodes` in a single node scan.
    #[must_use]
    pub fn collect_from_scene(
        materials: &[TwinMaterialDef],
        nodes: &[TwinSceneNode],
    ) -> Vec<AoRegionVolume> {
        let mut ao_nodes: Vec<&TwinSceneNode> = Vec::new();
        let mut node_by_mat: HashMap<&str, &TwinSceneNode> = HashMap::new();
        for node in nodes {
            if node.extra_props.is_empty() {
                continue;
            }
            let is_ao_piece = matches!(
                node.extra_props.get("kitPieceType"),
                Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("ao-region")
            );
            if !is_ao_piece {
                continue;
            }
            ao_nodes.push(node);
            if let Some(mat_id) = linked_ao_material_id(node) {
                node_by_mat.insert(mat_id, node);
            }
        }

        let mut seen_mat_ids = HashSet::new();
        let mut volumes = Vec::new();
        for mat in materials {
            if let Some(mut vol) = AoRegionVolume::from_def(mat) {
                if !ao_nodes.is_empty() {
                    seen_mat_ids.insert(mat.id.as_str());
                }
                if let Some(linked_node) = node_by_mat.get(mat.id.as_str()) {
                    let enabled = match linked_node
                        .extra_props
                        .get("enabled")
                        .or_else(|| linked_node.extra_props.get("enable"))
                    {
                        Some(TwinPropValue::Bool(b)) => *b,
                        _ => true,
                    };
                    if !linked_node.visible || !enabled {
                        continue;
                    }
                    let (bake_stamp, max_texture_limit, precision) =
                        parse_ao_bake_meta(linked_node);
                    vol.bake_stamp = bake_stamp;
                    vol.max_texture_limit = max_texture_limit;
                    vol.precision = precision;
                }
                volumes.push(vol);
                if volumes.len() >= MAX_AO_REGIONS {
                    break;
                }
            }
        }
        if volumes.len() < MAX_AO_REGIONS && !ao_nodes.is_empty() {
            for node in ao_nodes {
                if linked_ao_material_id(node).is_some_and(|id| seen_mat_ids.contains(id)) {
                    continue;
                }
                if let Some(vol) = AoRegionVolume::from_scene_node(node) {
                    volumes.push(vol);
                    if volumes.len() >= MAX_AO_REGIONS {
                        break;
                    }
                }
            }
        }
        volumes
    }

    /// Replaces the tracked `AoRegionVolume` list for `slot` with `volumes`.
    pub fn set_slot_volumes(&mut self, slot: usize, volumes: Vec<AoRegionVolume>) {
        if volumes.is_empty() {
            self.slots.remove(&slot);
        } else {
            self.slots.insert(slot, volumes);
        }
    }

    /// Replaces the tracked `AoRegionVolume` list for `slot` from `materials` and `nodes`.
    pub fn sync_slot_from_scene(
        &mut self,
        slot: usize,
        materials: &[TwinMaterialDef],
        nodes: &[TwinSceneNode],
    ) {
        let volumes = Self::collect_from_scene(materials, nodes);
        self.set_slot_volumes(slot, volumes);
    }

    /// Iterates over all `(slot, volumes)` currently tracked.
    pub fn iter_slots(&self) -> impl Iterator<Item = (usize, &[AoRegionVolume])> {
        self.slots
            .iter()
            .map(|(slot, vols)| (*slot, vols.as_slice()))
    }

    /// Clears all `AoRegion` volumes belonging to `slot`.
    pub fn clear_slot(&mut self, slot: usize) {
        self.slots.remove(&slot);
    }

    /// Returns the active volumes registered for `slot`.
    #[must_use]
    pub fn get_slot(&self, slot: usize) -> &[AoRegionVolume] {
        self.slots.get(&slot).map_or(&[], Vec::as_slice)
    }

    /// Collects up to [`MAX_AO_REGIONS`] volumes directly from a material lookup map.
    #[must_use]
    pub fn collect_from_material_map(
        material_map: &HashMap<&str, &TwinMaterialDef>,
    ) -> Vec<AoRegionVolume> {
        let mut keys: Vec<&str> = material_map.keys().copied().collect();
        keys.sort_unstable();
        keys.into_iter()
            .filter_map(|k| {
                material_map
                    .get(k)
                    .and_then(|def| AoRegionVolume::from_def(def))
            })
            .take(MAX_AO_REGIONS)
            .collect()
    }

    /// Evaluates combined AO attenuation across `volumes` at `world_pos`.
    ///
    /// Returns `1.0` immediately when `receive_ao_region` is `false`.
    #[must_use]
    pub fn evaluate_volumes(
        volumes: &[AoRegionVolume],
        world_pos: Vec3,
        receive_ao_region: bool,
    ) -> f32 {
        if !receive_ao_region || volumes.is_empty() {
            return 1.0;
        }
        let mut factor = 1.0_f32;
        for vol in volumes {
            factor *= vol.evaluate_point(world_pos);
        }
        factor.clamp(0.08, 1.0)
    }

    /// Packs up to [`MAX_AO_REGIONS`] volumes into 16-byte `Vec4`-aligned GPU arrays.
    ///
    /// Returns `(centers_and_radius, half_extents_and_intensity, active_count)`.
    #[must_use]
    pub fn pack_gpu_arrays(
        volumes: &[AoRegionVolume],
    ) -> ([Vec4; MAX_AO_REGIONS], [Vec4; MAX_AO_REGIONS], u32) {
        let mut centers = [Vec4::ZERO; MAX_AO_REGIONS];
        let mut extents = [Vec4::ZERO; MAX_AO_REGIONS];
        let count = volumes.len().min(MAX_AO_REGIONS);
        for (i, vol) in volumes.iter().take(count).enumerate() {
            centers[i] = Vec4::new(vol.center.x, vol.center.y, vol.center.z, vol.radius);
            extents[i] = Vec4::new(
                vol.half_extents.x,
                vol.half_extents.y,
                vol.half_extents.z,
                vol.intensity,
            );
        }
        (centers, extents, count as u32)
    }
}

#[cfg(test)]
mod tests {
    use digitaltwin_scene::TwinAoRegionConfig;

    use super::*;

    fn sample_ao_def(
        id: &str,
        center: [f32; 3],
        size: [f32; 3],
        intensity: f32,
        radius: f32,
    ) -> TwinMaterialDef {
        TwinMaterialDef {
            id: id.to_owned(),
            name: id.to_owned(),
            kind: TwinMaterialKind::AoRegion,
            ao_region: Some(TwinAoRegionConfig {
                center,
                size,
                intensity,
                radius,
            }),
            ..TwinMaterialDef::default()
        }
    }

    #[test]
    fn ao_region_smooth_falloff_inside_boundary_and_outside() {
        let def = sample_ao_def("ao1", [0.0, 2.0, 0.0], [10.0, 4.0, 10.0], 1.0, 2.0);
        let vol = AoRegionVolume::from_def(&def).expect("valid ao region");

        let inside = vol.evaluate_point(Vec3::new(0.0, 2.0, 0.0));
        let boundary = vol.evaluate_point(Vec3::new(5.0, 2.0, 0.0));
        let mid_falloff = vol.evaluate_point(Vec3::new(6.0, 2.0, 0.0));
        let outside = vol.evaluate_point(Vec3::new(7.5, 2.0, 0.0));

        assert!((inside - 0.55).abs() < 1e-4);
        assert!((boundary - 0.55).abs() < 1e-4);
        assert!(mid_falloff > inside && mid_falloff < 1.0);
        assert!((outside - 1.0).abs() < 1e-6);
    }

    #[test]
    fn ao_region_respects_receive_flag_and_packs_gpu_arrays() {
        let defs = vec![
            sample_ao_def("ao-a", [0.0, 0.0, 0.0], [4.0, 4.0, 4.0], 1.2, 1.5),
            TwinMaterialDef {
                id: "pbr".to_owned(),
                kind: TwinMaterialKind::Pbr,
                ..TwinMaterialDef::default()
            },
        ];
        let mut reg = AoRegionRegistry::default();
        reg.sync_slot_from_materials(0, &defs);
        assert_eq!(reg.get_slot(0).len(), 1);

        let bypassed = AoRegionRegistry::evaluate_volumes(reg.get_slot(0), Vec3::ZERO, false);
        assert!((bypassed - 1.0).abs() < 1e-6);

        let active = AoRegionRegistry::evaluate_volumes(reg.get_slot(0), Vec3::ZERO, true);
        assert!(active < 0.6);

        let (centers, extents, count) = AoRegionRegistry::pack_gpu_arrays(reg.get_slot(0));
        assert_eq!(count, 1);
        assert!((centers[0].w - 1.5).abs() < 1e-6);
        assert!((extents[0].x - 2.0).abs() < 1e-6);
        assert!((extents[0].w - 1.2).abs() < 1e-6);
    }

    #[test]
    fn ao_region_sync_slot_from_scene_handles_nodes_and_deduplicates_linked_material() {
        let mat_def = sample_ao_def("mat-ao-1", [0.0, 0.0, 0.0], [10.0, 4.0, 10.0], 1.0, 2.0);
        let mut linked_node = TwinSceneNode {
            id: "node-ao-linked".to_owned(),
            material_id: Some("mat-ao-1".to_owned()),
            position: [0.0, 0.0, 0.0],
            ..TwinSceneNode::default()
        };
        linked_node.extra_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("ao-region".into()),
        );
        linked_node
            .extra_props
            .insert("aoMaterialId".into(), TwinPropValue::Str("mat-ao-1".into()));
        linked_node
            .extra_props
            .insert("lastBakedAt".into(), TwinPropValue::Float(12345.0));

        let mut standalone_node = TwinSceneNode {
            id: "node-ao-2".to_owned(),
            position: [12.0, 2.0, 0.0],
            ..TwinSceneNode::default()
        };
        standalone_node.extra_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("ao-region".into()),
        );
        standalone_node
            .extra_props
            .insert("size".into(), TwinPropValue::FloatList(vec![6.0, 4.0, 6.0]));

        let mut reg = AoRegionRegistry::default();
        reg.sync_slot_from_scene(0, &[mat_def], &[linked_node, standalone_node]);
        let vols = reg.get_slot(0);
        assert_eq!(vols.len(), 2);
        assert_eq!(vols[0].id, "mat-ao-1");
        assert_eq!(vols[0].bake_stamp, Some(12345.0));
        assert_eq!(vols[1].id, "node-ao-2");

        // Clearing back to empty removes the slot cleanly.
        reg.sync_slot_from_scene(0, &[], &[]);
        assert!(reg.get_slot(0).is_empty());
        assert_eq!(reg.iter_slots().count(), 0);

        // Blank/whitespace `aoMaterialId` must fall back to `node.material_id` in BOTH passes
        // so the linked AO material is never duplicated as a second standalone volume.
        let mat_blank = sample_ao_def("mat-ao-blank", [0.0, 0.0, 0.0], [8.0, 4.0, 8.0], 1.0, 2.0);
        let mut node_blank_prop = TwinSceneNode {
            id: "node-ao-blank".to_owned(),
            material_id: Some("mat-ao-blank".to_owned()),
            ..TwinSceneNode::default()
        };
        node_blank_prop.extra_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("ao-region".into()),
        );
        node_blank_prop
            .extra_props
            .insert("aoMaterialId".into(), TwinPropValue::Str("   ".into()));
        node_blank_prop
            .extra_props
            .insert("lastBakedAt".into(), TwinPropValue::Float(9999.0));
        let deduped = AoRegionRegistry::collect_from_scene(&[mat_blank], &[node_blank_prop]);
        assert_eq!(
            deduped.len(),
            1,
            "blank aoMaterialId with matching material_id must not duplicate AO volume"
        );
        assert_eq!(deduped[0].id, "mat-ao-blank");
        assert_eq!(deduped[0].bake_stamp, Some(9999.0));
    }

    #[test]
    fn ao_region_collect_from_scene_avoids_mutating_res_when_unchanged() {
        let mut app = App::new();
        app.init_resource::<AoRegionRegistry>();
        app.update();

        let mat_def = sample_ao_def("mat-ao-1", [0.0, 0.0, 0.0], [10.0, 4.0, 10.0], 1.0, 2.0);
        let plain_box = TwinSceneNode {
            id: "box-1".to_owned(),
            ..TwinSceneNode::default()
        };

        // Comparing via immutable Deref when scene has no AO regions must not mark ResMut changed.
        let sync_empty =
            app.world_mut()
                .register_system(move |mut ao: ResMut<AoRegionRegistry>| {
                    let next =
                        AoRegionRegistry::collect_from_scene(&[], std::slice::from_ref(&plain_box));
                    if ao.get_slot(0) != next.as_slice() {
                        ao.set_slot_volumes(0, next);
                    }
                });
        app.world_mut().run_system(sync_empty).expect("sync_empty");
        assert!(
            !app.world().is_resource_changed::<AoRegionRegistry>(),
            "unchanged empty AO sync must not mark ResMut<AoRegionRegistry> changed"
        );

        // Adding a real AO volume marks ResMut changed once, then stays clean on subsequent identical syncs.
        let mat_for_add = mat_def.clone();
        let sync_with_ao =
            app.world_mut()
                .register_system(move |mut ao: ResMut<AoRegionRegistry>| {
                    let next = AoRegionRegistry::collect_from_scene(
                        std::slice::from_ref(&mat_for_add),
                        &[],
                    );
                    if ao.get_slot(0) != next.as_slice() {
                        ao.set_slot_volumes(0, next);
                    }
                });
        app.world_mut().run_system(sync_with_ao).expect("sync_add");
        assert!(app.world().is_resource_changed::<AoRegionRegistry>());
        assert_eq!(
            app.world().resource::<AoRegionRegistry>().get_slot(0).len(),
            1
        );

        app.update();
        app.world_mut()
            .run_system(sync_with_ao)
            .expect("sync_identical");
        assert!(
            !app.world().is_resource_changed::<AoRegionRegistry>(),
            "identical AO volume sync must not mark ResMut<AoRegionRegistry> changed"
        );
    }
}
