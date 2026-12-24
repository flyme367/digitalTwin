//! All 7 `TwinPrimitiveShape` mesh generators, billboard modes, `earcutr` polygons,
//! E1 ground shadow suppression, and cutter visibility handling (`F9.2`–`F9.4`, `E1`, `E5`).

use std::{
    f32::consts::{PI, TAU},
    hash::{Hash, Hasher},
    marker::PhantomData,
};

use bevy::{
    asset::{AssetId, RenderAssetUsages, uuid::Uuid},
    camera::{
        primitives::MeshAabb,
        visibility::{NoFrustumCulling, RenderLayers},
    },
    light::{NotShadowCaster, NotShadowReceiver},
    mesh::{Indices, Meshable, PrimitiveTopology, VertexAttributeValues},
    platform::collections::{HashMap, HashSet},
    prelude::*,
};
use digitaltwin_scene::{
    TwinFaceCameraMode, TwinNodePayload, TwinPrimitiveShape, TwinPropValue, TwinSceneNode,
};

use crate::{
    asset_hub::BinaryAssetHub,
    materials::{
        AlphaIndexSortOrder, DecalProjectorVolume, MaterialResolveInput,
        build_pending_pbr_ext_upgrade, resolve_node_material,
    },
    models::clipping::{ClipLeafTarget, ClipPlaneCutter, resolve_valid_primitive_clipping_target},
    models::role::is_gltf_submesh_proxy_node,
    models::room_culling::parse_room_volume,
    plotting::attach_trigger_target_if_needed,
    postfx::parse_hex_color,
    registry::NodeWorldBounds,
    scene3d::{
        NodeSpawnContext, TwinSceneEntity, canon_f32_bits, legacy_prefab_preset,
        should_suppress_shadow_casting, spawn_legacy_prefab_details,
    },
};

/// Billboard / camera-facing mode applied per-frame in `Update` (`F9.3`, `billboard` `0`/`2`/`7`).
#[derive(Component, Debug, Clone, Copy, PartialEq, Eq)]
pub struct BillboardMode {
    /// Canvas slot index.
    pub slot: usize,
    /// Orientation constraint.
    pub mode: TwinFaceCameraMode,
}

/// Metadata preserved for downstream `PathAnimation` (`follow_path_rotation`) and surface passes.
#[derive(Component, Debug, Clone, Copy)]
pub struct PrimitiveMeta {
    pub follow_path_rotation: bool,
    pub receive_decals: bool,
    pub skip_shallow_water: bool,
    pub use_vertex_colors: bool,
    pub alpha_index: i32,
    pub reflection_thickness: f32,
    pub vr_ground: bool,
    pub heat_distortion: bool,
}

/// Deferred 16-bit DEM heightfield displacement state for a 3D map sub-mesh (`surface`, `side`, `border`).
#[derive(Component, Debug, Clone)]
pub struct PendingMap3dDemMesh {
    /// DEM heightmap texture key in [`BinaryAssetHub`] (16-bit RG-encoded RGBA PNG).
    pub dem_url: String,
    /// Map sub-mesh part (`"surface"`, `"side"`, `"border"`, `"glow"`).
    pub part: String,
    /// All polygon rings (primary + any `mapExtraPolygons` islands/exclaves) in local XZ.
    pub rings: Vec<Vec<[f32; 2]>>,
    /// Optional inner hole rings per outer ring (`holes[ring_idx]`), parsed from `mapPolygonHoles`.
    pub holes: Vec<Vec<Vec<[f32; 2]>>>,
    /// Extrusion slab thickness in local Y.
    pub height: f32,
    /// Optional downward side-skirt extension (e.g., from data-driven `dataLiftY`) so lifted
    /// choropleth regions stay grounded flush to `Y = 0`.
    pub skirt_drop: f32,
    /// Peak relief displacement amplitude in local Y.
    pub relief: f32,
    /// Province-wide planar UV calibration bounds `[x_u0, z_v0, x_u1, z_v1, u0, v0, u1, v1]`.
    pub uv_bounds: Option<[f32; 8]>,
    /// Fallback plane width.
    pub fallback_w: f32,
    /// Fallback plane depth.
    pub fallback_d: f32,
    /// Target mesh handle updated in place once `dem_url` loads.
    pub mesh_handle: Handle<Mesh>,
    /// Optional heatmap source points `[lx, lz, weight, ...]` when `part == "heatmap"`.
    pub heatmap_points: Vec<f32>,
    /// Optional Gaussian kernel radius in local XZ units when `part == "heatmap"`.
    pub heatmap_radius: f32,
    /// Optional peak opacity when `part == "heatmap"`.
    pub heatmap_opacity: f32,
    /// Optional packed batch floats when `part == "bar-batch"` or `"poi-batch"`.
    pub batch_packed: Vec<f32>,
    /// Optional province-local `[lx, lz, ...]` coordinates for exact 16-bit DEM elevation grounding.
    pub batch_local_xz: Vec<f32>,
    /// Whether DEM displacement has already been applied.
    pub applied: bool,
}

/// 60fps single-draw-call batched concentric ripple ring animation state (`mapVizPart: "ripple-batch"`).
#[derive(Component, Debug, Clone)]
pub struct Map3dRippleBatchAnim {
    pub slot: usize,
    pub packed: Vec<f32>,
    pub local_xz: Vec<f32>,
    pub region_node_ids: Vec<String>,
    pub dem_url: Option<String>,
    pub uv_bounds: Option<[f32; 8]>,
    pub relief: f32,
    pub max_scale: f32,
    pub speed: f32,
    pub base_color: Color,
}

/// Synchronizes 60fps runtime hover/selection Y-lift (`Map3dRegionAnimGroup`) onto batched
/// 3D metric bars (`bar-batch`, 103 verts/bar) and Geo POI pins (`poi-batch`, 30 verts/pin)
/// in place with zero CPU work or GPU buffer uploads when idle.
#[derive(Component, Debug, Clone)]
pub struct Map3dBatchLiftSync {
    pub slot: usize,
    pub region_node_ids: Vec<String>,
    pub verts_per_item: usize,
    pub applied_lifts: Vec<f32>,
}

/// Sanitizes `node.scale` while preserving negative signs for mirrored nodes (`[-1, 1, 1]`).
#[must_use]
pub fn sanitized_node_scale(raw: [f32; 3]) -> Vec3 {
    let fix = |v: f32| {
        if !v.is_finite() {
            1.0
        } else if v.abs() < 1e-4 {
            if v.is_sign_negative() { -1e-4 } else { 1e-4 }
        } else {
            v
        }
    };
    Vec3::new(fix(raw[0]), fix(raw[1]), fix(raw[2]))
}

pub(crate) fn extra_prop_str<'a>(node: &'a TwinSceneNode, key: &str) -> Option<&'a str> {
    node.extra_props.iter().find_map(|(k, v)| {
        if k == key {
            match v {
                TwinPropValue::Str(s) => Some(s.as_str()),
                _ => None,
            }
        } else {
            None
        }
    })
}

pub(crate) fn extra_prop_bool(node: &TwinSceneNode, key: &str) -> Option<bool> {
    node.extra_props.iter().find_map(|(k, v)| {
        if k == key {
            match v {
                TwinPropValue::Bool(b) => Some(*b),
                TwinPropValue::Str(s) => Some(s == "true" || s == "1"),
                TwinPropValue::Int(i) => Some(*i != 0),
                _ => None,
            }
        } else {
            None
        }
    })
}

pub(crate) fn inherited_prim_prop_bool_opt(
    twin_doc: &digitaltwin_scene::TwinSceneDocument,
    node: &TwinSceneNode,
    keys: &[&str],
) -> Option<bool> {
    for k in keys {
        if let Some(v) = extra_prop_bool(node, k) {
            return Some(v);
        }
    }
    let mut parent_opt = node.parent_id.as_deref();
    for _ in 0..8 {
        let Some(pid) = parent_opt else { break };
        let Some(parent) = twin_doc.nodes.iter().find(|n| n.id == pid) else {
            break;
        };
        for k in keys {
            if let Some(v) = extra_prop_bool(parent, k) {
                return Some(v);
            }
        }
        parent_opt = parent.parent_id.as_deref();
    }
    None
}

fn extra_prop_f32(node: &TwinSceneNode, key: &str) -> Option<f32> {
    node.extra_props.iter().find_map(|(k, v)| {
        if k == key {
            match v {
                TwinPropValue::Float(f) if f.is_finite() => Some(*f as f32),
                TwinPropValue::Int(i) => Some(*i as f32),
                TwinPropValue::Str(s) => s.trim().parse::<f32>().ok().filter(|n| n.is_finite()),
                _ => None,
            }
        } else {
            None
        }
    })
}

fn extra_prop_float_list(node: &TwinSceneNode, key: &str) -> Vec<f32> {
    let Some(TwinPropValue::FloatList(items)) = node.extra_props.get(key) else {
        return Vec::new();
    };
    items
        .iter()
        .filter(|v| v.is_finite())
        .map(|v| *v as f32)
        .collect()
}

fn extra_prop_str_list(node: &TwinSceneNode, key: &str) -> Vec<String> {
    let Some(TwinPropValue::StrList(items)) = node.extra_props.get(key) else {
        return Vec::new();
    };
    items.clone()
}

fn extra_prop_uv_bounds(node: &TwinSceneNode) -> Option<[f32; 8]> {
    let Some(TwinPropValue::FloatList(items)) = node.extra_props.get("mapUvBounds") else {
        return None;
    };
    if items.len() >= 8 && items[..8].iter().all(|v| v.is_finite()) {
        Some([
            items[0] as f32,
            items[1] as f32,
            items[2] as f32,
            items[3] as f32,
            items[4] as f32,
            items[5] as f32,
            items[6] as f32,
            items[7] as f32,
        ])
    } else if items.len() >= 4 && items[..4].iter().all(|v| v.is_finite()) {
        Some([
            items[0] as f32,
            items[1] as f32,
            items[2] as f32,
            items[3] as f32,
            0.0,
            0.0,
            1.0,
            1.0,
        ])
    } else {
        None
    }
}

fn extra_prop_extra_polygons(node: &TwinSceneNode) -> Vec<Vec<[f32; 2]>> {
    let Some(TwinPropValue::FloatList(items)) = node.extra_props.get("mapExtraPolygons") else {
        return Vec::new();
    };
    let mut rings = Vec::new();
    let mut idx = 0_usize;
    while idx < items.len() {
        let count_f = items[idx];
        idx += 1;
        if !count_f.is_finite() || count_f < 3.0 || count_f > 20_000.0 {
            break;
        }
        let count = count_f as usize;
        if idx + count * 2 > items.len() {
            break;
        }
        let mut ring = Vec::with_capacity(count);
        for _ in 0..count {
            let x = items[idx] as f32;
            let z = items[idx + 1] as f32;
            idx += 2;
            if x.is_finite() && z.is_finite() {
                ring.push([x, z]);
            }
        }
        if ring.len() >= 3 {
            rings.push(ring);
        }
    }
    rings
}

/// Parses `mapPolygonHoles` (`TwinPropFloatList`) encoded as repeated records:
/// `[owner_ring_idx, vertex_count, x0, z0, x1, z1, ...]` where `owner_ring_idx == 0` refers to the
/// primary `polygon_points` ring and `1..` refer to `mapExtraPolygons[owner_ring_idx - 1]`.
fn extra_prop_polygon_holes(node: &TwinSceneNode, ring_count: usize) -> Vec<Vec<Vec<[f32; 2]>>> {
    let mut holes_by_ring: Vec<Vec<Vec<[f32; 2]>>> = vec![Vec::new(); ring_count];
    if ring_count == 0 {
        return holes_by_ring;
    }
    let Some(TwinPropValue::FloatList(items)) = node.extra_props.get("mapPolygonHoles") else {
        return holes_by_ring;
    };
    let mut idx = 0_usize;
    while idx + 2 <= items.len() {
        let owner_f = items[idx];
        let count_f = items[idx + 1];
        idx += 2;
        if !owner_f.is_finite()
            || owner_f < 0.0
            || !count_f.is_finite()
            || count_f < 3.0
            || count_f > 20_000.0
        {
            break;
        }
        let owner = owner_f.round() as usize;
        let count = count_f.round() as usize;
        if idx + count * 2 > items.len() {
            break;
        }
        let mut hole = Vec::with_capacity(count);
        for _ in 0..count {
            let x = items[idx] as f32;
            let z = items[idx + 1] as f32;
            idx += 2;
            if x.is_finite() && z.is_finite() {
                hole.push([x, z]);
            }
        }
        if hole.len() >= 3 && owner < ring_count {
            holes_by_ring[owner].push(hole);
        }
    }
    holes_by_ring
}

/// Resolves billboard mode from `Primitive.face_camera`, `extra_props["face-camera-y"]`,
/// and `extra_props["billboard" | "billboard-mode" | "billboardMode"]`
/// (`"0"`/`"none"` = `None`, `"2"`/`"y"`/`"vertical"` = `VerticalOnly`, `"7"`/`"all"`/`"always"` = `Always`).
#[must_use]
pub fn resolve_billboard_mode(
    node: &TwinSceneNode,
    payload_face: TwinFaceCameraMode,
) -> TwinFaceCameraMode {
    if payload_face != TwinFaceCameraMode::None {
        return payload_face;
    }
    if extra_prop_bool(node, "face-camera-y") == Some(true) {
        return TwinFaceCameraMode::VerticalOnly;
    }
    let raw = extra_prop_str(node, "billboard")
        .or_else(|| extra_prop_str(node, "billboard-mode"))
        .or_else(|| extra_prop_str(node, "billboardMode"))
        .map(str::trim);
    match raw {
        Some("2" | "y" | "vertical" | "verticalOnly") => TwinFaceCameraMode::VerticalOnly,
        Some("7" | "all" | "always") => TwinFaceCameraMode::Always,
        _ => TwinFaceCameraMode::None,
    }
}

/// Resolves transparent sort order (`透明渲染层级`) from `payload_alpha_index` or
/// `extra_props["alpha-index" | "alphaIndex"]`, clamped to `[-10_000, 10_000]`.
#[must_use]
pub fn resolve_node_alpha_index(node: &TwinSceneNode, payload_alpha_index: i32) -> i32 {
    if payload_alpha_index != 0 {
        return payload_alpha_index.clamp(-10_000, 10_000);
    }
    for key in ["alpha-index", "alphaIndex"] {
        match node.extra_props.get(key) {
            Some(TwinPropValue::Int(v)) => {
                return (*v).clamp(-10_000, 10_000) as i32;
            }
            Some(TwinPropValue::Float(v)) if v.is_finite() => {
                return (v.round().clamp(-10_000.0, 10_000.0)) as i32;
            }
            Some(TwinPropValue::Str(s)) => {
                if let Ok(parsed) = s.trim().parse::<f64>()
                    && parsed.is_finite()
                {
                    return (parsed.round().clamp(-10_000.0, 10_000.0)) as i32;
                }
            }
            _ => {}
        }
    }
    0
}

pub(crate) fn parametric_primitive_mesh_uuid(
    shape: TwinPrimitiveShape,
    radius: f32,
    hemisphere_ratio: f32,
    width: f32,
    height: f32,
    depth: f32,
    subdivisions: u32,
) -> Uuid {
    let mut lo = std::collections::hash_map::DefaultHasher::new();
    let mut hi: u64 = 0xcbf2_9ce4_8422_2325;
    let mix_u64 = |state: &mut u64, v: u64| {
        for b in v.to_le_bytes() {
            *state ^= u64::from(b);
            *state = state.wrapping_mul(0x0100_0000_01b3);
        }
    };
    let shape_tag: u8 = match shape {
        TwinPrimitiveShape::Box => 1,
        TwinPrimitiveShape::Sphere => 2,
        TwinPrimitiveShape::Cylinder => 3,
        TwinPrimitiveShape::Cone => 4,
        TwinPrimitiveShape::CurvedPatch => 5,
        TwinPrimitiveShape::Plane => 6,
        TwinPrimitiveShape::PolygonPlane => 7,
    };
    b"dt_prim_mesh_v1".hash(&mut lo);
    shape_tag.hash(&mut lo);
    canon_f32_bits(radius).hash(&mut lo);
    canon_f32_bits(hemisphere_ratio).hash(&mut lo);
    canon_f32_bits(width).hash(&mut lo);
    canon_f32_bits(height).hash(&mut lo);
    canon_f32_bits(depth).hash(&mut lo);
    subdivisions.hash(&mut lo);

    mix_u64(&mut hi, u64::from(shape_tag));
    mix_u64(&mut hi, u64::from(canon_f32_bits(radius)));
    mix_u64(&mut hi, u64::from(canon_f32_bits(hemisphere_ratio)));
    mix_u64(&mut hi, u64::from(canon_f32_bits(width)));
    mix_u64(&mut hi, u64::from(canon_f32_bits(height)));
    mix_u64(&mut hi, u64::from(canon_f32_bits(depth)));
    mix_u64(&mut hi, u64::from(subdivisions));
    Uuid::from_u128((u128::from(hi) << 64) | u128::from(lo.finish()))
}

/// Builds a Bevy [`Mesh`] for any of the 7 [`TwinPrimitiveShape`] variants.
#[allow(clippy::too_many_arguments)]
#[must_use]
pub fn build_primitive_mesh(
    shape: TwinPrimitiveShape,
    radius: f32,
    hemisphere_ratio: f32,
    width: f32,
    height: f32,
    depth: f32,
    subdivisions: u32,
    polygon_points: &[[f32; 2]],
) -> Mesh {
    let w = if width.is_finite() {
        width.abs().max(0.01)
    } else {
        1.0
    };
    let h = if height.is_finite() {
        height.abs().max(0.01)
    } else {
        1.0
    };
    let d = if depth.is_finite() {
        depth.abs().max(0.01)
    } else {
        1.0
    };
    let r = if radius.is_finite() {
        radius.abs().max(0.01)
    } else {
        0.5
    };
    let sub = subdivisions.clamp(1, 64);

    match shape {
        TwinPrimitiveShape::Box => Mesh::from(Cuboid::new(w, h, d)),
        TwinPrimitiveShape::Sphere => build_sphere_or_hemisphere(r, hemisphere_ratio, sub),
        TwinPrimitiveShape::Plane => Plane3d::default()
            .mesh()
            .size(w, d)
            .subdivisions(sub.saturating_sub(1).min(32))
            .build(),
        TwinPrimitiveShape::Cylinder => Cylinder::new(r, h).mesh().resolution(sub.max(8)).build(),
        TwinPrimitiveShape::Cone => Cone::new(r, h).mesh().resolution(sub.max(8)).build(),
        TwinPrimitiveShape::PolygonPlane => build_polygon_plane_mesh(polygon_points, w, d),
        TwinPrimitiveShape::CurvedPatch => {
            if polygon_points.len() >= 2 {
                let pts_3d: Vec<[f32; 3]> = polygon_points
                    .iter()
                    .map(|pt| [pt[0], 0.0, pt[1]])
                    .collect();
                crate::materials::water::build_river_ribbon_mesh_with_widths(
                    &pts_3d,
                    None,
                    w.clamp(0.5, 500.0),
                    1.0,
                    0.5,
                    sub.clamp(4, 32),
                    false,
                )
            } else {
                build_curved_patch_mesh(w, h, d, sub.max(6))
            }
        }
    }
}

fn build_sphere_or_hemisphere(radius: f32, hemisphere_ratio: f32, subdivisions: u32) -> Mesh {
    let ratio = if hemisphere_ratio.is_finite() {
        hemisphere_ratio.clamp(0.05, 1.0)
    } else {
        1.0
    };
    let sectors = subdivisions.max(12).clamp(12, 64);
    let stacks = (subdivisions.max(8).clamp(8, 48) as f32 * ratio)
        .ceil()
        .max(3.0) as u32;
    if ratio >= 0.999 {
        return Sphere::new(radius).mesh().uv(sectors, stacks.max(8));
    }

    let max_phi = PI * ratio;
    let mut positions = Vec::new();
    let mut normals = Vec::new();
    let mut uvs = Vec::new();
    let mut indices = Vec::new();

    for i in 0..=stacks {
        let v_frac = i as f32 / stacks as f32;
        let phi = max_phi * v_frac;
        let sin_phi = phi.sin();
        let cos_phi = phi.cos();
        for j in 0..=sectors {
            let u_frac = j as f32 / sectors as f32;
            let theta = TAU * u_frac;
            let nx = sin_phi * theta.cos();
            let ny = cos_phi;
            let nz = sin_phi * theta.sin();
            positions.push([nx * radius, ny * radius, nz * radius]);
            normals.push([nx, ny, nz]);
            uvs.push([u_frac, v_frac]);
        }
    }

    let stride = sectors + 1;
    for i in 0..stacks {
        for j in 0..sectors {
            let a = i * stride + j;
            let b = (i + 1) * stride + j;
            let c = (i + 1) * stride + (j + 1);
            let d = i * stride + (j + 1);
            if i > 0 {
                indices.extend_from_slice(&[a, d, b]);
            }
            if i + 1 < stacks || ratio < 0.999 {
                indices.extend_from_slice(&[b, d, c]);
            }
        }
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

fn extra_prop_polygon_point_ys(node: &TwinSceneNode, expected_len: usize) -> Option<Vec<f32>> {
    if expected_len == 0 {
        return None;
    }
    if let Some(raw) = extra_prop_str(node, "polygon-points") {
        let mut ys = Vec::with_capacity(expected_len);
        let mut all_valid = true;
        for token in raw.split(';') {
            let trimmed = token.trim();
            if trimmed.is_empty() {
                continue;
            }
            let mut parts = trimmed.split(',');
            let x_ok = parts
                .next()
                .and_then(|s| s.trim().parse::<f32>().ok())
                .is_some_and(f32::is_finite);
            let y_val = parts
                .next()
                .and_then(|s| s.trim().parse::<f32>().ok())
                .filter(|v| v.is_finite());
            let z_ok = parts
                .next()
                .and_then(|s| s.trim().parse::<f32>().ok())
                .is_some_and(f32::is_finite);
            if x_ok
                && z_ok
                && let Some(y) = y_val
            {
                ys.push(y);
            } else {
                all_valid = false;
                break;
            }
        }
        if all_valid && ys.len() == expected_len && ys.iter().any(|y| y.abs() > 1e-5) {
            return Some(ys);
        }
    }
    if extra_prop_str(node, "centerMode") == Some("world")
        && let Some(TwinPropValue::Vec3(off)) = node.extra_props.get("offset")
        && off[1].is_finite()
        && off[1].abs() > 1e-5
    {
        return Some(vec![off[1]; expected_len]);
    }
    None
}

fn build_polygon_plane_mesh(points: &[[f32; 2]], fallback_w: f32, fallback_d: f32) -> Mesh {
    build_polygon_plane_mesh_with_y(points, None, fallback_w, fallback_d)
}

fn build_polygon_plane_mesh_with_y(
    points: &[[f32; 2]],
    point_ys: Option<&[f32]>,
    fallback_w: f32,
    fallback_d: f32,
) -> Mesh {
    let valid_pts: Vec<[f32; 3]> = points
        .iter()
        .enumerate()
        .filter_map(|(i, &[x, z])| {
            if !x.is_finite() || !z.is_finite() {
                return None;
            }
            let y = point_ys
                .and_then(|ys| ys.get(i).copied())
                .filter(|v| v.is_finite())
                .unwrap_or(0.0);
            Some([x, y, z])
        })
        .collect();
    if valid_pts.len() < 3 {
        return Plane3d::default()
            .mesh()
            .size(fallback_w, fallback_d)
            .build();
    }

    let mut min_x = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut min_z = f32::INFINITY;
    let mut max_z = f32::NEG_INFINITY;
    let mut flat = Vec::with_capacity(valid_pts.len() * 2);

    for &[x, _, z] in &valid_pts {
        min_x = min_x.min(x);
        max_x = max_x.max(x);
        min_z = min_z.min(z);
        max_z = max_z.max(z);
        flat.push(f64::from(x));
        flat.push(f64::from(z));
    }

    let Ok(raw_indices) = earcutr::earcut(&flat, &[], 2) else {
        return Plane3d::default()
            .mesh()
            .size(fallback_w, fallback_d)
            .build();
    };
    if raw_indices.len() < 3 {
        return Plane3d::default()
            .mesh()
            .size(fallback_w, fallback_d)
            .build();
    }

    let span_x = (max_x - min_x).max(1e-4);
    let span_z = (max_z - min_z).max(1e-4);

    let positions: Vec<[f32; 3]> = valid_pts.clone();
    let normals = vec![[0.0, 1.0, 0.0]; positions.len()];
    let uvs: Vec<[f32; 2]> = valid_pts
        .iter()
        .map(|&[x, _, z]| [(x - min_x) / span_x, (z - min_z) / span_z])
        .collect();

    let mut indices = Vec::with_capacity(raw_indices.len());
    for tri in raw_indices.as_chunks::<3>().0 {
        let (i0, i1, i2) = (tri[0], tri[1], tri[2]);
        if i0 >= positions.len() || i1 >= positions.len() || i2 >= positions.len() {
            continue;
        }
        let v0 = Vec3::from_array(positions[i0]);
        let v1 = Vec3::from_array(positions[i1]);
        let v2 = Vec3::from_array(positions[i2]);
        let cross_y = (v1 - v0).cross(v2 - v0).y;
        if cross_y >= 0.0 {
            indices.extend_from_slice(&[i0 as u32, i1 as u32, i2 as u32]);
        } else {
            indices.extend_from_slice(&[i0 as u32, i2 as u32, i1 as u32]);
        }
    }

    if indices.len() < 3 {
        return Plane3d::default()
            .mesh()
            .size(fallback_w, fallback_d)
            .build();
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

/// Builds a 3D map extruded sub-mesh (`"surface"`, `"side"`, `"border"`, or `"glow"`).
#[must_use]
pub fn build_map3d_polygon_mesh(
    part: &str,
    points: &[[f32; 2]],
    height: f32,
    relief: f32,
    fallback_w: f32,
    fallback_d: f32,
) -> Mesh {
    build_map3d_polygon_mesh_with_uv_bounds(
        part, points, height, relief, None, fallback_w, fallback_d,
    )
}

const MAP3D_PROVINCE_GRID_DIVS: f32 = 164.0;

fn map3d_uv_for_xz(
    x: f32,
    z: f32,
    uv_bounds: Option<[f32; 8]>,
    bounds_min_x: f32,
    span_x: f32,
    bounds_min_z: f32,
    span_z: f32,
) -> [f32; 2] {
    if let Some([x_u0, z_v0, x_u1, z_v1, u0, v0, u1, v1]) = uv_bounds {
        let dx = x_u1 - x_u0;
        let dz = z_v1 - z_v0;
        let tx = if dx.abs() > 1e-5 {
            (x - x_u0) / dx
        } else {
            0.5
        };
        let tz = if dz.abs() > 1e-5 {
            (z - z_v0) / dz
        } else {
            0.5
        };
        [
            (u0 + tx * (u1 - u0)).clamp(0.0, 1.0),
            (v0 + tz * (v1 - v0)).clamp(0.0, 1.0),
        ]
    } else {
        [
            ((x - bounds_min_x) / span_x).clamp(0.0, 1.0),
            ((z - bounds_min_z) / span_z).clamp(0.0, 1.0),
        ]
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Map3dDemRef<'a> {
    width: usize,
    height: usize,
    rgba: &'a [u8],
}

impl<'a> Map3dDemRef<'a> {
    fn from_image(img: &'a Image) -> Option<Self> {
        let width = img.texture_descriptor.size.width as usize;
        let height = img.texture_descriptor.size.height as usize;
        let rgba = img.data.as_deref()?;
        Self::from_raw(width as u32, height as u32, rgba)
    }

    fn from_raw(width: u32, height: u32, rgba: &'a [u8]) -> Option<Self> {
        let w = width as usize;
        let h = height as usize;
        if w == 0 || h == 0 || rgba.len() < w.saturating_mul(h).saturating_mul(4) {
            return None;
        }
        Some(Self {
            width: w,
            height: h,
            rgba,
        })
    }

    fn sample_uv(self, u: f32, v: f32) -> f32 {
        let w = self.width;
        let h = self.height;
        let px = u.clamp(0.0, 1.0) * (w.saturating_sub(1)) as f32;
        let py = v.clamp(0.0, 1.0) * (h.saturating_sub(1)) as f32;
        let x0 = (px.floor() as usize).min(w - 1);
        let y0 = (py.floor() as usize).min(h - 1);
        let x1 = (x0 + 1).min(w - 1);
        let y1 = (y0 + 1).min(h - 1);
        let fx = px - x0 as f32;
        let fy = py - y0 as f32;

        let read_norm = |cx: usize, cy: usize| -> f32 {
            let off = (cy * w + cx) * 4;
            let hi = u16::from(self.rgba[off]);
            let lo = u16::from(self.rgba[off + 1]);
            f32::from((hi << 8) | lo) / 65535.0
        };
        let h00 = read_norm(x0, y0);
        let h10 = read_norm(x1, y0);
        let h01 = read_norm(x0, y1);
        let h11 = read_norm(x1, y1);
        let top = h00 + (h10 - h00) * fx;
        let bot = h01 + (h11 - h01) * fx;
        top + (bot - top) * fy
    }
}

/// Bilinearly samples a 16-bit RG-encoded RGBA DEM image (`R = hi`, `G = lo`) in `[0.0, 1.0]`.
#[must_use]
pub fn sample_map3d_dem_uv(dem: &Image, u: f32, v: f32) -> f32 {
    Map3dDemRef::from_image(dem).map_or(0.0, |view| view.sample_uv(u, v))
}

fn sample_map3d_relief(
    x: f32,
    z: f32,
    uv_bounds: Option<[f32; 8]>,
    dem: Option<Map3dDemRef<'_>>,
    relief_amp: f32,
) -> f32 {
    if relief_amp <= 0.0 {
        return 0.0;
    }
    if let (Some(dem_view), Some(bounds)) = (dem, uv_bounds) {
        let [u, v] = map3d_uv_for_xz(x, z, Some(bounds), 0.0, 1.0, 0.0, 1.0);
        return dem_view.sample_uv(u, v) * relief_amp;
    }
    let low = (x * 0.65).sin() * (z * 0.72).cos();
    let mid = (x * 1.45 + 0.7).cos() * (z * 1.55 - 0.4).sin();
    let ridge = 1.0 - ((x * 2.3 - z * 1.9).sin()).abs();
    ((low * 0.45 + mid * 0.30 + ridge * 0.25) * 0.5 + 0.5).clamp(0.0, 1.0) * relief_amp
}

fn point_in_ring_f64(px: f64, pz: f64, ring: &[[f64; 2]]) -> bool {
    let n = ring.len();
    if n < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let [xi, zi] = ring[i];
        let [xj, zj] = ring[j];
        let crosses = (zi > pz) != (zj > pz);
        if crosses {
            let x_int = (xj - xi) * (pz - zi) / (zj - zi) + xi;
            if px < x_int {
                inside = !inside;
            }
        }
        j = i;
    }
    inside
}

fn segment_intersects_cell_f64(
    a: [f64; 2],
    b: [f64; 2],
    x0: f64,
    x1: f64,
    z0: f64,
    z1: f64,
) -> bool {
    let dx = b[0] - a[0];
    let dz = b[1] - a[1];
    let mut t0 = 0.0_f64;
    let mut t1 = 1.0_f64;
    let checks = [
        (-dx, a[0] - x0),
        (dx, x1 - a[0]),
        (-dz, a[1] - z0),
        (dz, z1 - a[1]),
    ];
    for (p, q) in checks {
        if p.abs() < 1e-12 {
            if q < -1e-9 {
                return false;
            }
        } else {
            let r = q / p;
            if p < 0.0 {
                if r > t1 {
                    return false;
                }
                if r > t0 {
                    t0 = r;
                }
            } else {
                if r < t0 {
                    return false;
                }
                if r < t1 {
                    t1 = r;
                }
            }
        }
    }
    t0 <= t1 + 1e-9
}

fn clip_ring_axis_f64(
    subject: &[[f64; 2]],
    axis: usize,
    bound: f64,
    keep_greater: bool,
) -> Vec<[f64; 2]> {
    if subject.len() < 3 {
        return Vec::new();
    }
    let eval = |p: [f64; 2]| -> f64 {
        if keep_greater {
            p[axis] - bound
        } else {
            bound - p[axis]
        }
    };
    let mut out = Vec::with_capacity(subject.len() + 4);
    let mut prev = subject[subject.len() - 1];
    let mut prev_d = eval(prev);
    for &curr in subject {
        let curr_d = eval(curr);
        let prev_in = prev_d >= -1e-9;
        let curr_in = curr_d >= -1e-9;
        if prev_in && curr_in {
            out.push(curr);
        } else if prev_in && !curr_in {
            let denom = prev_d - curr_d;
            let t = if denom.abs() > 1e-12 {
                (prev_d / denom).clamp(0.0, 1.0)
            } else {
                0.5
            };
            out.push([
                prev[0] + (curr[0] - prev[0]) * t,
                prev[1] + (curr[1] - prev[1]) * t,
            ]);
        } else if !prev_in && curr_in {
            let denom = prev_d - curr_d;
            let t = if denom.abs() > 1e-12 {
                (prev_d / denom).clamp(0.0, 1.0)
            } else {
                0.5
            };
            out.push([
                prev[0] + (curr[0] - prev[0]) * t,
                prev[1] + (curr[1] - prev[1]) * t,
            ]);
            out.push(curr);
        }
        prev = curr;
        prev_d = curr_d;
    }
    out
}

fn clip_ring_to_cell_f64(ring: &[[f64; 2]], x0: f64, x1: f64, z0: f64, z1: f64) -> Vec<[f64; 2]> {
    let c0 = clip_ring_axis_f64(ring, 0, x0, true);
    if c0.len() < 3 {
        return Vec::new();
    }
    let c1 = clip_ring_axis_f64(&c0, 0, x1, false);
    if c1.len() < 3 {
        return Vec::new();
    }
    let c2 = clip_ring_axis_f64(&c1, 1, z0, true);
    if c2.len() < 3 {
        return Vec::new();
    }
    let c3 = clip_ring_axis_f64(&c2, 1, z1, false);
    if c3.len() < 3 {
        return Vec::new();
    }
    let mut cleaned: Vec<[f64; 2]> = Vec::with_capacity(c3.len());
    for pt in c3 {
        if let Some(last) = cleaned.last()
            && (pt[0] - last[0]).hypot(pt[1] - last[1]) <= 1e-6
        {
            continue;
        }
        cleaned.push(pt);
    }
    if cleaned.len() > 2
        && let (Some(first), Some(last)) = (cleaned.first(), cleaned.last())
        && (first[0] - last[0]).hypot(first[1] - last[1]) <= 1e-6
    {
        cleaned.pop();
    }
    cleaned
}

fn subdivide_closed_ring(ring: &[[f32; 2]], max_seg_len: f32) -> Vec<[f32; 2]> {
    if ring.len() < 3 || !max_seg_len.is_finite() || max_seg_len <= 1e-4 {
        return ring.to_vec();
    }
    let n = ring.len();
    let mut out = Vec::with_capacity(n * 2);
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        let dist = (b[0] - a[0]).hypot(b[1] - a[1]);
        if dist <= 1e-5 {
            continue;
        }
        out.push(a);
        if dist > max_seg_len {
            let steps = ((dist / max_seg_len).ceil() as usize).clamp(2, 64);
            for s in 1..steps {
                let t = s as f32 / steps as f32;
                out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
            }
        }
    }
    if out.len() < 3 {
        return ring.to_vec();
    }
    out
}

fn compute_map3d_tangent(normal: Vec3, uv_bounds: Option<[f32; 8]>) -> [f32; 4] {
    let (du_sign, dv_sign) = if let Some([x_u0, z_v0, x_u1, z_v1, u0, v0, u1, v1]) = uv_bounds {
        let su = if (x_u1 - x_u0) * (u1 - u0) >= 0.0 {
            1.0_f32
        } else {
            -1.0_f32
        };
        let sv = if (z_v1 - z_v0) * (v1 - v0) >= 0.0 {
            1.0_f32
        } else {
            -1.0_f32
        };
        (su, sv)
    } else {
        (1.0_f32, 1.0_f32)
    };
    let dir_u = Vec3::new(du_sign, 0.0, 0.0);
    let dir_v = Vec3::new(0.0, 0.0, dv_sign);
    let t = (dir_u - normal * normal.dot(dir_u)).normalize_or(dir_u);
    let w = if normal.cross(t).dot(dir_v) >= 0.0 {
        1.0_f32
    } else {
        -1.0_f32
    };
    [t.x, t.y, t.z, w]
}

/// Builds a 3D map extruded sub-mesh with optional province-wide planar UV calibration
/// (`[x_u0, z_v0, x_u1, z_v1, u0, v0, u1, v1]`) so all administrative sub-polygons share
/// one continuous satellite or relief texture map across the entire province.
#[must_use]
pub fn build_map3d_polygon_mesh_with_uv_bounds(
    part: &str,
    points: &[[f32; 2]],
    height: f32,
    relief: f32,
    uv_bounds: Option<[f32; 8]>,
    fallback_w: f32,
    fallback_d: f32,
) -> Mesh {
    let ring: Vec<[f32; 2]> = points
        .iter()
        .copied()
        .filter(|[x, z]| x.is_finite() && z.is_finite())
        .collect();
    if ring.len() < 3 {
        return Plane3d::default()
            .mesh()
            .size(fallback_w, fallback_d)
            .build();
    }
    build_map3d_polygon_mesh_with_dem(
        part,
        &[ring],
        height,
        relief,
        uv_bounds,
        None,
        fallback_w,
        fallback_d,
    )
}

/// Builds a 3D map sub-mesh across one or more polygon rings (`rings`) with optional 16-bit
/// DEM heightfield displacement (`dem`), province-aligned interior terrain grid, analytical
/// smooth normals & tangents, DEM-conforming side skirts, and terrain-hugging glowing borders.
#[allow(clippy::too_many_arguments)]
#[must_use]
pub fn build_map3d_polygon_mesh_with_dem(
    part: &str,
    rings: &[Vec<[f32; 2]>],
    height: f32,
    relief: f32,
    uv_bounds: Option<[f32; 8]>,
    dem: Option<&Image>,
    fallback_w: f32,
    fallback_d: f32,
) -> Mesh {
    build_map3d_polygon_mesh_with_dem_ref(
        part,
        rings,
        height,
        0.0,
        relief,
        uv_bounds,
        dem.and_then(Map3dDemRef::from_image),
        fallback_w,
        fallback_d,
    )
}

#[allow(clippy::too_many_arguments)]
fn build_map3d_polygon_mesh_with_dem_ref(
    part: &str,
    rings: &[Vec<[f32; 2]>],
    height: f32,
    skirt_drop: f32,
    relief: f32,
    uv_bounds: Option<[f32; 8]>,
    dem: Option<Map3dDemRef<'_>>,
    fallback_w: f32,
    fallback_d: f32,
) -> Mesh {
    build_map3d_polygon_mesh_with_holes_and_dem_ref(
        part,
        rings,
        &[],
        height,
        skirt_drop,
        relief,
        uv_bounds,
        dem,
        fallback_w,
        fallback_d,
    )
}

fn sanitize_hole_ring(raw: &[[f32; 2]]) -> Vec<[f32; 2]> {
    let mut cleaned: Vec<[f32; 2]> = Vec::with_capacity(raw.len());
    for &[x, z] in raw {
        if !x.is_finite() || !z.is_finite() {
            continue;
        }
        if cleaned
            .last()
            .is_none_or(|&[px, pz]| (x - px).hypot(z - pz) > 1e-6)
        {
            cleaned.push([x, z]);
        }
    }
    if cleaned.len() >= 2
        && let (Some(&first), Some(&last)) = (cleaned.first(), cleaned.last())
        && (first[0] - last[0]).hypot(first[1] - last[1]) <= 1e-6
    {
        cleaned.pop();
    }
    cleaned
}

fn triangulate_ring_with_holes_f64(
    outer: &[[f64; 2]],
    holes: &[Vec<[f64; 2]>],
) -> (Vec<[f64; 2]>, Vec<usize>) {
    let total_pts = outer.len() + holes.iter().map(Vec::len).sum::<usize>();
    let mut all_pts: Vec<[f64; 2]> = Vec::with_capacity(total_pts);
    let mut flat: Vec<f64> = Vec::with_capacity(total_pts * 2);
    for &[x, z] in outer {
        all_pts.push([x, z]);
        flat.push(x);
        flat.push(z);
    }
    let mut hole_indices: Vec<usize> = Vec::with_capacity(holes.len());
    for hole in holes {
        if hole.len() < 3 {
            continue;
        }
        hole_indices.push(all_pts.len());
        for &[x, z] in hole {
            all_pts.push([x, z]);
            flat.push(x);
            flat.push(z);
        }
    }
    let tris = earcutr::earcut(&flat, &hole_indices, 2).unwrap_or_default();
    (all_pts, tris)
}

#[allow(clippy::too_many_arguments)]
fn build_map3d_polygon_mesh_with_holes_and_dem_ref(
    part: &str,
    rings: &[Vec<[f32; 2]>],
    holes_by_ring: &[Vec<Vec<[f32; 2]>>],
    height: f32,
    skirt_drop: f32,
    relief: f32,
    uv_bounds: Option<[f32; 8]>,
    dem: Option<Map3dDemRef<'_>>,
    fallback_w: f32,
    fallback_d: f32,
) -> Mesh {
    type ValidPolyF32 = (Vec<[f32; 2]>, Vec<Vec<[f32; 2]>>);
    let valid_polys: Vec<ValidPolyF32> = rings
        .iter()
        .enumerate()
        .filter_map(|(ring_idx, r)| {
            let outer: Vec<[f32; 2]> = r
                .iter()
                .copied()
                .filter(|[x, z]| x.is_finite() && z.is_finite())
                .collect();
            if outer.len() < 3 {
                return None;
            }
            let holes: Vec<Vec<[f32; 2]>> = holes_by_ring
                .get(ring_idx)
                .map(|hs| {
                    hs.iter()
                        .map(|h| sanitize_hole_ring(h))
                        .filter(|h| h.len() >= 3)
                        .collect()
                })
                .unwrap_or_default();
            Some((outer, holes))
        })
        .collect();
    if valid_polys.is_empty() {
        return Plane3d::default()
            .mesh()
            .size(fallback_w, fallback_d)
            .build();
    }

    let h = if height.is_finite() {
        height.abs().max(0.005)
    } else {
        0.18
    };
    let relief_amp = if relief.is_finite() && relief > 0.0 {
        relief
    } else {
        0.0
    };
    let base_y = if relief_amp > 0.0 {
        0.004_f32
    } else {
        0.025_f32
    };

    let mut bounds_min_x = f32::INFINITY;
    let mut bounds_max_x = f32::NEG_INFINITY;
    let mut bounds_min_z = f32::INFINITY;
    let mut bounds_max_z = f32::NEG_INFINITY;
    for (ring, holes) in &valid_polys {
        for &[x, z] in ring {
            bounds_min_x = bounds_min_x.min(x);
            bounds_max_x = bounds_max_x.max(x);
            bounds_min_z = bounds_min_z.min(z);
            bounds_max_z = bounds_max_z.max(z);
        }
        for hole in holes {
            for &[x, z] in hole {
                bounds_min_x = bounds_min_x.min(x);
                bounds_max_x = bounds_max_x.max(x);
                bounds_min_z = bounds_min_z.min(z);
                bounds_max_z = bounds_max_z.max(z);
            }
        }
    }
    let poly_span = (bounds_max_x - bounds_min_x)
        .max(bounds_max_z - bounds_min_z)
        .max(1.0);
    let prov_span = uv_bounds
        .map(|[x_u0, z_v0, x_u1, z_v1, ..]| (x_u1 - x_u0).abs().max((z_v1 - z_v0).abs()).max(1.0))
        .unwrap_or(poly_span);
    let grid_step = (prov_span / MAP3D_PROVINCE_GRID_DIVS).max(0.035);

    match part {
        "surface" => {
            let span_x = (bounds_max_x - bounds_min_x).max(1e-4);
            let span_z = (bounds_max_z - bounds_min_z).max(1e-4);
            let use_province_grid = relief_amp > 0.0 && uv_bounds.is_some();

            let mut positions: Vec<[f32; 3]> = Vec::new();
            let mut normals: Vec<[f32; 3]> = Vec::new();
            let mut tangents: Vec<[f32; 4]> = Vec::new();
            let mut uvs: Vec<[f32; 2]> = Vec::new();
            let mut indices: Vec<u32> = Vec::new();
            let normal_eps = (grid_step * 0.45).clamp(0.012, 0.08);

            let add_surface_vert = |x: f32,
                                    z: f32,
                                    positions: &mut Vec<[f32; 3]>,
                                    normals: &mut Vec<[f32; 3]>,
                                    tangents: &mut Vec<[f32; 4]>,
                                    uvs: &mut Vec<[f32; 2]>|
             -> u32 {
                let y = base_y + h + sample_map3d_relief(x, z, uv_bounds, dem, relief_amp);
                let normal = if relief_amp > 0.0 {
                    let dh_dx =
                        (sample_map3d_relief(x + normal_eps, z, uv_bounds, dem, relief_amp)
                            - sample_map3d_relief(x - normal_eps, z, uv_bounds, dem, relief_amp))
                            / (2.0 * normal_eps);
                    let dh_dz =
                        (sample_map3d_relief(x, z + normal_eps, uv_bounds, dem, relief_amp)
                            - sample_map3d_relief(x, z - normal_eps, uv_bounds, dem, relief_amp))
                            / (2.0 * normal_eps);
                    Vec3::new(-dh_dx, 1.0, -dh_dz).normalize_or(Vec3::Y)
                } else {
                    Vec3::Y
                };
                let idx = positions.len() as u32;
                positions.push([x, y, z]);
                normals.push(normal.into());
                tangents.push(compute_map3d_tangent(normal, uv_bounds));
                uvs.push(map3d_uv_for_xz(
                    x,
                    z,
                    uv_bounds,
                    bounds_min_x,
                    span_x,
                    bounds_min_z,
                    span_z,
                ));
                idx
            };

            if use_province_grid && let Some([x_u0, z_v0, x_u1, z_v1, ..]) = uv_bounds {
                let gx0 = f64::from(x_u0.min(x_u1));
                let gz0 = f64::from(z_v0.min(z_v1));
                let step_d = f64::from(grid_step);
                let mut vert_cache: HashMap<(i32, i32), u32> = HashMap::new();

                let mut get_or_add = |x: f32,
                                      z: f32,
                                      positions: &mut Vec<[f32; 3]>,
                                      normals: &mut Vec<[f32; 3]>,
                                      tangents: &mut Vec<[f32; 4]>,
                                      uvs: &mut Vec<[f32; 2]>|
                 -> u32 {
                    let key = ((x * 10_000.0).round() as i32, (z * 10_000.0).round() as i32);
                    if let Some(&existing) = vert_cache.get(&key) {
                        return existing;
                    }
                    let id = add_surface_vert(x, z, positions, normals, tangents, uvs);
                    vert_cache.insert(key, id);
                    id
                };

                let emit_tri =
                    |i0: u32, i1: u32, i2: u32, positions: &[[f32; 3]], indices: &mut Vec<u32>| {
                        if i0 == i1 || i1 == i2 || i2 == i0 {
                            return;
                        }
                        let v0 = Vec3::from_array(positions[i0 as usize]);
                        let v1 = Vec3::from_array(positions[i1 as usize]);
                        let v2 = Vec3::from_array(positions[i2 as usize]);
                        if (v1 - v0).cross(v2 - v0).y >= 0.0 {
                            indices.extend_from_slice(&[i0, i1, i2]);
                        } else {
                            indices.extend_from_slice(&[i0, i2, i1]);
                        }
                    };

                for (ring, holes) in &valid_polys {
                    let ring_f64: Vec<[f64; 2]> = ring
                        .iter()
                        .map(|&[x, z]| [f64::from(x), f64::from(z)])
                        .collect();
                    let holes_f64: Vec<Vec<[f64; 2]>> = holes
                        .iter()
                        .map(|h| {
                            h.iter()
                                .map(|&[x, z]| [f64::from(x), f64::from(z)])
                                .collect()
                        })
                        .collect();
                    let mut rmin_x = f64::INFINITY;
                    let mut rmax_x = f64::NEG_INFINITY;
                    let mut rmin_z = f64::INFINITY;
                    let mut rmax_z = f64::NEG_INFINITY;
                    for &[x, z] in &ring_f64 {
                        rmin_x = rmin_x.min(x);
                        rmax_x = rmax_x.max(x);
                        rmin_z = rmin_z.min(z);
                        rmax_z = rmax_z.max(z);
                    }
                    let mut boundary_edges: Vec<([f64; 2], [f64; 2], [f64; 4])> = Vec::new();
                    let push_ring_edges =
                        |src: &[[f64; 2]], dst: &mut Vec<([f64; 2], [f64; 2], [f64; 4])>| {
                            let rn = src.len();
                            for i in 0..rn {
                                let a = src[i];
                                let b = src[(i + 1) % rn];
                                dst.push((
                                    a,
                                    b,
                                    [
                                        a[0].min(b[0]),
                                        a[0].max(b[0]),
                                        a[1].min(b[1]),
                                        a[1].max(b[1]),
                                    ],
                                ));
                            }
                        };
                    push_ring_edges(&ring_f64, &mut boundary_edges);
                    for h_ring in &holes_f64 {
                        push_ring_edges(h_ring, &mut boundary_edges);
                    }

                    // For polygons with inner holes, pre-triangulate `(outer, holes)` once with
                    // `earcutr` so any boundary-crossing grid cell can Sutherland-Hodgman clip each
                    // convex triangle cleanly against `[cx0..cx1, cz0..cz1]` with zero cracks.
                    type TriWithAabb = ([f64; 2], [f64; 2], [f64; 2], [f64; 4]);
                    let base_tris_with_aabb: Vec<TriWithAabb> =
                        if holes_f64.is_empty() {
                            Vec::new()
                        } else {
                            let (all_pts, raw_tris) =
                                triangulate_ring_with_holes_f64(&ring_f64, &holes_f64);
                            let mut out = Vec::with_capacity(raw_tris.len() / 3);
                            for tri in raw_tris.as_chunks::<3>().0 {
                                let (Some(&p0), Some(&p1), Some(&p2)) = (
                                    all_pts.get(tri[0]),
                                    all_pts.get(tri[1]),
                                    all_pts.get(tri[2]),
                                ) else {
                                    continue;
                                };
                                let area2 = ((p1[0] - p0[0]) * (p2[1] - p0[1])
                                    - (p2[0] - p0[0]) * (p1[1] - p0[1]))
                                    .abs();
                                if area2 < 1e-10 {
                                    continue;
                                }
                                let tbb = [
                                    p0[0].min(p1[0]).min(p2[0]),
                                    p0[0].max(p1[0]).max(p2[0]),
                                    p0[1].min(p1[1]).min(p2[1]),
                                    p0[1].max(p1[1]).max(p2[1]),
                                ];
                                out.push((p0, p1, p2, tbb));
                            }
                            out
                        };

                    let ix0 = ((rmin_x - gx0) / step_d).floor() as i32;
                    let ix1 = ((rmax_x - gx0) / step_d).floor() as i32;
                    let iz0 = ((rmin_z - gz0) / step_d).floor() as i32;
                    let iz1 = ((rmax_z - gz0) / step_d).floor() as i32;
                    let start_idx_count = indices.len();

                    for iz in iz0..=iz1 {
                        let cz0 = gz0 + f64::from(iz) * step_d;
                        let cz1 = cz0 + step_d;
                        let row_edges: Vec<usize> = boundary_edges
                            .iter()
                            .enumerate()
                            .filter_map(|(ei, (_, _, bb))| {
                                if bb[3] >= cz0 - 1e-9 && bb[2] <= cz1 + 1e-9 {
                                    Some(ei)
                                } else {
                                    None
                                }
                            })
                            .collect();

                        for ix in ix0..=ix1 {
                            let cx0 = gx0 + f64::from(ix) * step_d;
                            let cx1 = cx0 + step_d;
                            let mut crosses = false;
                            for &ei in &row_edges {
                                let (a, b, bb) = boundary_edges[ei];
                                if bb[1] < cx0 - 1e-9 || bb[0] > cx1 + 1e-9 {
                                    continue;
                                }
                                if segment_intersects_cell_f64(a, b, cx0, cx1, cz0, cz1) {
                                    crosses = true;
                                    break;
                                }
                            }

                            if !crosses {
                                let mid_x = (cx0 + cx1) * 0.5;
                                let mid_z = (cz0 + cz1) * 0.5;
                                if point_in_ring_f64(mid_x, mid_z, &ring_f64)
                                    && !holes_f64
                                        .iter()
                                        .any(|hr| point_in_ring_f64(mid_x, mid_z, hr))
                                {
                                    let i00 = get_or_add(
                                        cx0 as f32,
                                        cz0 as f32,
                                        &mut positions,
                                        &mut normals,
                                        &mut tangents,
                                        &mut uvs,
                                    );
                                    let i10 = get_or_add(
                                        cx1 as f32,
                                        cz0 as f32,
                                        &mut positions,
                                        &mut normals,
                                        &mut tangents,
                                        &mut uvs,
                                    );
                                    let i11 = get_or_add(
                                        cx1 as f32,
                                        cz1 as f32,
                                        &mut positions,
                                        &mut normals,
                                        &mut tangents,
                                        &mut uvs,
                                    );
                                    let i01 = get_or_add(
                                        cx0 as f32,
                                        cz1 as f32,
                                        &mut positions,
                                        &mut normals,
                                        &mut tangents,
                                        &mut uvs,
                                    );
                                    emit_tri(i00, i10, i11, &positions, &mut indices);
                                    emit_tri(i00, i11, i01, &positions, &mut indices);
                                }
                            } else if !holes_f64.is_empty() {
                                for &(ta, tb, tc, tbb) in &base_tris_with_aabb {
                                    if tbb[1] < cx0 - 1e-9
                                        || tbb[0] > cx1 + 1e-9
                                        || tbb[3] < cz0 - 1e-9
                                        || tbb[2] > cz1 + 1e-9
                                    {
                                        continue;
                                    }
                                    let clipped =
                                        clip_ring_to_cell_f64(&[ta, tb, tc], cx0, cx1, cz0, cz1);
                                    if clipped.len() < 3 {
                                        continue;
                                    }
                                    let p0 = clipped[0];
                                    let i0 = get_or_add(
                                        p0[0] as f32,
                                        p0[1] as f32,
                                        &mut positions,
                                        &mut normals,
                                        &mut tangents,
                                        &mut uvs,
                                    );
                                    for k in 1..(clipped.len() - 1) {
                                        let p1 = clipped[k];
                                        let p2 = clipped[k + 1];
                                        let area2 = ((p1[0] - p0[0]) * (p2[1] - p0[1])
                                            - (p2[0] - p0[0]) * (p1[1] - p0[1]))
                                            .abs();
                                        if area2 < 1e-10 {
                                            continue;
                                        }
                                        let i1 = get_or_add(
                                            p1[0] as f32,
                                            p1[1] as f32,
                                            &mut positions,
                                            &mut normals,
                                            &mut tangents,
                                            &mut uvs,
                                        );
                                        let i2 = get_or_add(
                                            p2[0] as f32,
                                            p2[1] as f32,
                                            &mut positions,
                                            &mut normals,
                                            &mut tangents,
                                            &mut uvs,
                                        );
                                        emit_tri(i0, i1, i2, &positions, &mut indices);
                                    }
                                }
                            } else {
                                let clipped = clip_ring_to_cell_f64(&ring_f64, cx0, cx1, cz0, cz1);
                                if clipped.len() < 3 {
                                    continue;
                                }
                                let mut flat = Vec::with_capacity(clipped.len() * 2);
                                for &[px, pz] in &clipped {
                                    flat.push(px);
                                    flat.push(pz);
                                }
                                let Ok(raw_tris) = earcutr::earcut(&flat, &[], 2) else {
                                    continue;
                                };
                                for tri in raw_tris.as_chunks::<3>().0 {
                                    let p0 = clipped[tri[0]];
                                    let p1 = clipped[tri[1]];
                                    let p2 = clipped[tri[2]];
                                    let area2 = ((p1[0] - p0[0]) * (p2[1] - p0[1])
                                        - (p2[0] - p0[0]) * (p1[1] - p0[1]))
                                        .abs();
                                    if area2 < 1e-10 {
                                        continue;
                                    }
                                    let mx = (p0[0] + p1[0] + p2[0]) / 3.0;
                                    let mz = (p0[1] + p1[1] + p2[1]) / 3.0;
                                    if !point_in_ring_f64(mx, mz, &ring_f64) {
                                        continue;
                                    }
                                    let i0 = get_or_add(
                                        p0[0] as f32,
                                        p0[1] as f32,
                                        &mut positions,
                                        &mut normals,
                                        &mut tangents,
                                        &mut uvs,
                                    );
                                    let i1 = get_or_add(
                                        p1[0] as f32,
                                        p1[1] as f32,
                                        &mut positions,
                                        &mut normals,
                                        &mut tangents,
                                        &mut uvs,
                                    );
                                    let i2 = get_or_add(
                                        p2[0] as f32,
                                        p2[1] as f32,
                                        &mut positions,
                                        &mut normals,
                                        &mut tangents,
                                        &mut uvs,
                                    );
                                    emit_tri(i0, i1, i2, &positions, &mut indices);
                                }
                            }
                        }
                    }

                    // Safety fallback for ultra-narrow sliver islands smaller than 1 grid cell.
                    if indices.len() == start_idx_count {
                        let (all_pts, raw_tris) =
                            triangulate_ring_with_holes_f64(&ring_f64, &holes_f64);
                        let base_ids: Vec<u32> = all_pts
                            .iter()
                            .map(|&[x, z]| {
                                get_or_add(
                                    x as f32,
                                    z as f32,
                                    &mut positions,
                                    &mut normals,
                                    &mut tangents,
                                    &mut uvs,
                                )
                            })
                            .collect();
                        for tri in raw_tris.as_chunks::<3>().0 {
                            if let (Some(&i0), Some(&i1), Some(&i2)) = (
                                base_ids.get(tri[0]),
                                base_ids.get(tri[1]),
                                base_ids.get(tri[2]),
                            ) {
                                emit_tri(i0, i1, i2, &positions, &mut indices);
                            }
                        }
                    }
                }
            } else {
                for (ring, holes) in &valid_polys {
                    let outer_f64: Vec<[f64; 2]> = ring
                        .iter()
                        .map(|&[x, z]| [f64::from(x), f64::from(z)])
                        .collect();
                    let holes_f64: Vec<Vec<[f64; 2]>> = holes
                        .iter()
                        .map(|h| {
                            h.iter()
                                .map(|&[x, z]| [f64::from(x), f64::from(z)])
                                .collect()
                        })
                        .collect();
                    let (all_pts, raw_indices) =
                        triangulate_ring_with_holes_f64(&outer_f64, &holes_f64);
                    if raw_indices.len() < 3 {
                        continue;
                    }
                    let base_offset = positions.len();
                    for &[x, z] in &all_pts {
                        add_surface_vert(
                            x as f32,
                            z as f32,
                            &mut positions,
                            &mut normals,
                            &mut tangents,
                            &mut uvs,
                        );
                    }
                    for tri in raw_indices.as_chunks::<3>().0 {
                        let (i0, i1, i2) = (
                            base_offset + tri[0],
                            base_offset + tri[1],
                            base_offset + tri[2],
                        );
                        if i0 >= positions.len() || i1 >= positions.len() || i2 >= positions.len() {
                            continue;
                        }
                        let v0 = Vec3::from_array(positions[i0]);
                        let v1 = Vec3::from_array(positions[i1]);
                        let v2 = Vec3::from_array(positions[i2]);
                        if (v1 - v0).cross(v2 - v0).y >= 0.0 {
                            indices.extend_from_slice(&[i0 as u32, i1 as u32, i2 as u32]);
                        } else {
                            indices.extend_from_slice(&[i0 as u32, i2 as u32, i1 as u32]);
                        }
                    }
                }
            }

            if indices.len() < 3 {
                return Plane3d::default()
                    .mesh()
                    .size(fallback_w, fallback_d)
                    .build();
            }

            let mut mesh = Mesh::new(
                PrimitiveTopology::TriangleList,
                RenderAssetUsages::default(),
            );
            mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
            mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
            mesh.insert_attribute(Mesh::ATTRIBUTE_TANGENT, tangents);
            mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
            mesh.insert_indices(Indices::U32(indices));
            mesh
        }
        "side" => {
            let mut positions: Vec<[f32; 3]> = Vec::new();
            let mut normals: Vec<[f32; 3]> = Vec::new();
            let mut uvs: Vec<[f32; 2]> = Vec::new();
            let mut colors: Vec<[f32; 4]> = Vec::new();
            let mut indices: Vec<u32> = Vec::new();
            let conform_dem = relief_amp > 0.0 && uv_bounds.is_some();
            // Vertical geological/crystal rim-to-shadow gradient so back-lit 3D map cliffs retain
            // crisp stratified thickness without collapsing into pure black.
            let (col_bot, col_top) = if conform_dem {
                ([0.42_f32, 0.37, 0.32, 1.0], [1.12_f32, 1.04, 0.94, 1.0])
            } else {
                ([0.82_f32, 0.86, 0.92, 1.0], [1.04_f32, 1.07, 1.12, 1.0])
            };

            // Extrude outer perimeter walls outward and inner hole walls inward (facing the hollow cavity).
            let side_rings: Vec<(&[[f32; 2]], bool)> = valid_polys
                .iter()
                .flat_map(|(outer, holes)| {
                    std::iter::once((outer.as_slice(), false))
                        .chain(holes.iter().map(|h| (h.as_slice(), true)))
                })
                .collect();

            for (ring, is_hole) in side_rings {
                let pts = if conform_dem {
                    subdivide_closed_ring(ring, grid_step)
                } else {
                    ring.to_vec()
                };
                let n = pts.len();
                let mut signed_area2 = 0.0_f32;
                for i in 0..n {
                    let [x0, z0] = pts[i];
                    let [x1, z1] = pts[(i + 1) % n];
                    signed_area2 += x0 * z1 - x1 * z0;
                }
                let area_sign = if signed_area2 >= 0.0 {
                    1.0_f32
                } else {
                    -1.0_f32
                };
                let wall_sign = if is_hole { -area_sign } else { area_sign };
                let mut accum_u = 0.0_f32;

                for i in 0..n {
                    let [x0, z0] = pts[i];
                    let [x1, z1] = pts[(i + 1) % n];
                    let dx = x1 - x0;
                    let dz = z1 - z0;
                    let seg_len = dx.hypot(dz);
                    if seg_len <= 1e-5 {
                        continue;
                    }
                    let outward =
                        Vec3::new((dz / seg_len) * wall_sign, 0.0, (-dx / seg_len) * wall_sign);
                    let top0_raw = base_y
                        + h
                        + if conform_dem {
                            sample_map3d_relief(x0, z0, uv_bounds, dem, relief_amp)
                        } else {
                            0.0
                        };
                    let top1_raw = base_y
                        + h
                        + if conform_dem {
                            sample_map3d_relief(x1, z1, uv_bounds, dem, relief_amp)
                        } else {
                            0.0
                        };
                    // Tuck DEM-conforming skirt top microscopically under the terrain surface so internal
                    // sub-region skirts never poke dark slivers through curved mountain ridges or borders.
                    let skirt_tuck = if conform_dem { 0.002_f32 } else { 0.0_f32 };
                    let top0 = (top0_raw - skirt_tuck).max(base_y + 0.001);
                    let top1 = (top1_raw - skirt_tuck).max(base_y + 0.001);
                    let bottom_y = base_y - skirt_drop.clamp(0.0, 2.0);
                    let base = positions.len() as u32;
                    let v0 = Vec3::new(x0, bottom_y, z0);
                    let v1 = Vec3::new(x1, bottom_y, z1);
                    let v2 = Vec3::new(x1, top1, z1);
                    let v3 = Vec3::new(x0, top0, z0);
                    positions.extend_from_slice(&[v0.into(), v1.into(), v2.into(), v3.into()]);
                    let norm_bot: [f32; 3] = outward.into();
                    let norm_top: [f32; 3] =
                        (outward * 0.72 + Vec3::Y * 0.69).normalize_or_zero().into();
                    normals.extend_from_slice(&[norm_bot, norm_bot, norm_top, norm_top]);
                    colors.extend_from_slice(&[col_bot, col_bot, col_top, col_top]);
                    let next_u = accum_u + seg_len;
                    uvs.extend_from_slice(&[
                        [accum_u, 1.0],
                        [next_u, 1.0],
                        [next_u, 0.0],
                        [accum_u, 0.0],
                    ]);
                    accum_u = next_u;

                    let tri_normal = (v1 - v0).cross(v2 - v0);
                    if tri_normal.dot(outward) >= 0.0 {
                        indices.extend_from_slice(&[
                            base,
                            base + 1,
                            base + 2,
                            base,
                            base + 2,
                            base + 3,
                        ]);
                    } else {
                        indices.extend_from_slice(&[
                            base,
                            base + 2,
                            base + 1,
                            base,
                            base + 3,
                            base + 2,
                        ]);
                    }
                }
            }

            if indices.is_empty() {
                return Plane3d::default()
                    .mesh()
                    .size(fallback_w, fallback_d)
                    .build();
            }

            let mut mesh = Mesh::new(
                PrimitiveTopology::TriangleList,
                RenderAssetUsages::default(),
            );
            mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
            mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
            mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
            mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, colors);
            mesh.insert_indices(Indices::U32(indices));
            mesh
        }
        "border" => {
            let all_border_rings: Vec<&[[f32; 2]]> = valid_polys
                .iter()
                .flat_map(|(outer, holes)| {
                    std::iter::once(outer.as_slice()).chain(holes.iter().map(Vec::as_slice))
                })
                .collect();
            let use_glow_ribbon = relief_amp > 0.0 || uv_bounds.is_some();
            if !use_glow_ribbon {
                // Legacy flat quad-per-edge ribbon when no province UV bounds / DEM relief are configured.
                let mut positions: Vec<[f32; 3]> = Vec::new();
                let mut normals: Vec<[f32; 3]> = Vec::new();
                let mut uvs: Vec<[f32; 2]> = Vec::new();
                let mut indices: Vec<u32> = Vec::new();
                let hw = (poly_span * 0.0045).clamp(0.015_f32, 0.055_f32);
                let y = base_y + h + 0.005;

                for ring in &all_border_rings {
                    let n = ring.len();
                    for i in 0..n {
                        let [x0, z0] = ring[i];
                        let [x1, z1] = ring[(i + 1) % n];
                        let dx = x1 - x0;
                        let dz = z1 - z0;
                        let seg_len = dx.hypot(dz);
                        if seg_len <= 1e-5 {
                            continue;
                        }
                        let px = (-dz / seg_len) * hw;
                        let pz = (dx / seg_len) * hw;
                        let base = positions.len() as u32;
                        let v0 = Vec3::new(x0 - px, y, z0 - pz);
                        let v1 = Vec3::new(x0 + px, y, z0 + pz);
                        let v2 = Vec3::new(x1 + px, y, z1 + pz);
                        let v3 = Vec3::new(x1 - px, y, z1 - pz);
                        positions.extend_from_slice(&[v0.into(), v1.into(), v2.into(), v3.into()]);
                        normals.extend_from_slice(&[[0.0, 1.0, 0.0]; 4]);
                        uvs.extend_from_slice(&[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]);
                        if (v1 - v0).cross(v2 - v0).y >= 0.0 {
                            indices.extend_from_slice(&[
                                base,
                                base + 1,
                                base + 2,
                                base,
                                base + 2,
                                base + 3,
                            ]);
                        } else {
                            indices.extend_from_slice(&[
                                base,
                                base + 2,
                                base + 1,
                                base,
                                base + 3,
                                base + 2,
                            ]);
                        }
                    }
                }
                if indices.is_empty() {
                    return Plane3d::default()
                        .mesh()
                        .size(fallback_w, fallback_d)
                        .build();
                }
                let mut mesh = Mesh::new(
                    PrimitiveTopology::TriangleList,
                    RenderAssetUsages::default(),
                );
                mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
                mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
                mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
                mesh.insert_indices(Indices::U32(indices));
                return mesh;
            }

            // Shanhaibi 1:1 terrain-hugging border filament:
            // smooth Gaussian anti-aliased hairline on realistic DEM maps (`relief_amp > 0.0`) and
            // luminous cyan halo filament on tech maps (`relief_amp == 0.0`),
            // with clamped bisector miters so corners never form overlapping bowtie speckles or jaggies.
            const STRIPS: usize = 7;
            let core_w = if relief_amp > 0.0 {
                (prov_span * 0.00034).clamp(0.0022_f32, 0.0046_f32)
            } else {
                (prov_span * 0.00048).clamp(0.0032_f32, 0.0066_f32)
            };
            let mid_w = core_w * if relief_amp > 0.0 { 1.95 } else { 2.75 };
            let halo_w = core_w * if relief_amp > 0.0 { 3.25 } else { 6.60 };
            let offsets = [-halo_w, -mid_w, -core_w, 0.0, core_w, mid_w, halo_w];
            let profile_u = [0.0_f32, 0.24, 0.42, 0.5, 0.58, 0.76, 1.0];
            let profile_colors: [[f32; 4]; STRIPS] = if relief_amp > 0.0 {
                [
                    [0.90, 0.87, 0.74, 0.0],
                    [0.92, 0.89, 0.76, 0.14],
                    [0.95, 0.92, 0.80, 0.56],
                    [0.97, 0.95, 0.84, 1.0],
                    [0.95, 0.92, 0.80, 0.56],
                    [0.92, 0.89, 0.76, 0.14],
                    [0.90, 0.87, 0.74, 0.0],
                ]
            } else {
                [
                    [0.02, 0.28, 1.0, 0.0],
                    [0.06, 0.40, 1.0, 0.36],
                    [0.44, 0.76, 1.0, 0.72],
                    [1.26, 1.38, 1.50, 1.0],
                    [0.44, 0.76, 1.0, 0.72],
                    [0.06, 0.40, 1.0, 0.36],
                    [0.02, 0.28, 1.0, 0.0],
                ]
            };
            let y_bias = if relief_amp > 0.0 {
                (relief_amp * 0.15).clamp(0.009_f32, 0.018_f32)
            } else {
                0.005_f32
            };
            let seg_limit = (grid_step * 0.45).max(0.020);

            let mut positions: Vec<[f32; 3]> = Vec::new();
            let mut normals: Vec<[f32; 3]> = Vec::new();
            let mut uvs: Vec<[f32; 2]> = Vec::new();
            let mut colors: Vec<[f32; 4]> = Vec::new();
            let mut indices: Vec<u32> = Vec::new();

            for ring in &all_border_rings {
                let pts = if relief_amp > 0.0 {
                    subdivide_closed_ring(ring, seg_limit)
                } else {
                    ring.to_vec()
                };
                let n = pts.len();
                if n < 3 {
                    continue;
                }

                // Collect spike-free cross-sections: gentle bends use a strictly clamped miter (<= 1.22),
                // sharp turns (> ~70 deg) emit a clean 2-step unit-normal bevel around the corner vertex.
                let mut sections: Vec<([f32; 2], Vec2, f32)> = Vec::with_capacity(n + n / 4);
                let mut accum_v = 0.0_f32;
                for i in 0..n {
                    let prev = pts[(i + n - 1) % n];
                    let curr = pts[i];
                    let next = pts[(i + 1) % n];
                    if i > 0 {
                        accum_v += (curr[0] - prev[0]).hypot(curr[1] - prev[1]);
                    }
                    let d0 = Vec2::new(curr[0] - prev[0], curr[1] - prev[1]).normalize_or_zero();
                    let d1 = Vec2::new(next[0] - curr[0], next[1] - curr[1]).normalize_or_zero();
                    let n0 = Vec2::new(-d0.y, d0.x);
                    let n1 = Vec2::new(-d1.y, d1.x);
                    let has_n0 = n0.length_squared() > 1e-6;
                    let has_n1 = n1.length_squared() > 1e-6;
                    if has_n0 && has_n1 {
                        let cos_turn = d0.dot(d1);
                        let avg = n0 + n1;
                        let miter_cos_floor = -0.75;
                        if cos_turn >= miter_cos_floor && avg.length_squared() > 1e-6 {
                            let m_dir = avg.normalize();
                            let denom = m_dir.dot(n1).abs().max(0.74);
                            sections.push((curr, m_dir * (1.0 / denom).min(1.35), accum_v));
                        } else {
                            sections.push((curr, n0, accum_v));
                            sections.push((curr, n1, accum_v));
                        }
                    } else if has_n1 {
                        sections.push((curr, n1, accum_v));
                    } else if has_n0 {
                        sections.push((curr, n0, accum_v));
                    }
                }
                let sec_count = sections.len();
                if sec_count < 3 {
                    continue;
                }
                let ring_base = positions.len() as u32;

                for &(curr, miter, v_coord) in &sections {
                    let center_h = base_y
                        + h
                        + sample_map3d_relief(curr[0], curr[1], uv_bounds, dem, relief_amp);
                    for s in 0..STRIPS {
                        let off = offsets[s];
                        let vx = curr[0] + miter.x * off;
                        let vz = curr[1] + miter.y * off;
                        let local_h = if relief_amp > 0.0 {
                            (base_y + h + sample_map3d_relief(vx, vz, uv_bounds, dem, relief_amp))
                                .max(center_h)
                        } else {
                            center_h
                        };
                        let lift = if s == 3 { y_bias * 1.15 } else { y_bias };
                        positions.push([vx, local_h + lift, vz]);
                        normals.push([0.0, 1.0, 0.0]);
                        uvs.push([profile_u[s], v_coord]);
                        colors.push(profile_colors[s]);
                    }
                }

                for i in 0..sec_count {
                    let next_i = (i + 1) % sec_count;
                    let row0 = ring_base + (i * STRIPS) as u32;
                    let row1 = ring_base + (next_i * STRIPS) as u32;
                    for s in 0..(STRIPS as u32 - 1) {
                        let a = row0 + s;
                        let b = row0 + s + 1;
                        let c = row1 + s + 1;
                        let d = row1 + s;
                        let v0 = Vec3::from_array(positions[a as usize]);
                        let v1 = Vec3::from_array(positions[b as usize]);
                        let v2 = Vec3::from_array(positions[c as usize]);
                        if (v1 - v0).cross(v2 - v0).y >= 0.0 {
                            indices.extend_from_slice(&[a, b, c, a, c, d]);
                        } else {
                            indices.extend_from_slice(&[a, c, b, a, d, c]);
                        }
                    }
                }
            }

            if indices.is_empty() {
                return Plane3d::default()
                    .mesh()
                    .size(fallback_w, fallback_d)
                    .build();
            }

            let mut mesh = Mesh::new(
                PrimitiveTopology::TriangleList,
                RenderAssetUsages::default(),
            );
            mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
            mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
            mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
            mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, colors);
            mesh.insert_indices(Indices::U32(indices));
            mesh
        }
        "glow" => {
            // ShanHaiBi 1:1 `科技风` `发光` bottom ice-cyan pedestal wafer + tight bevel-mitered
            // ground halo (`Y ∈ [0.003 .. base_y]`), offset along true outward edge normals so
            // concave bays/peninsulas (Shandong, Zhejiang, China) never fold over.
            let pedestal_w = (poly_span * 0.0046).clamp(0.014_f32, 0.030_f32);
            let halo_w = (poly_span * 0.024).clamp(0.050_f32, 0.240_f32);
            let y_top = base_y;
            let y_bot = 0.003_f32;
            let mut positions = Vec::new();
            let mut normals = Vec::new();
            let mut uvs = Vec::new();
            let mut colors = Vec::new();
            let mut indices = Vec::new();

            for (ring, _) in &valid_polys {
                let mut pts: Vec<[f32; 2]> = Vec::with_capacity(ring.len());
                for &p in ring {
                    if pts
                        .last()
                        .is_none_or(|&q| (p[0] - q[0]).hypot(p[1] - q[1]) > 1e-4)
                    {
                        pts.push(p);
                    }
                }
                if pts.len() >= 2
                    && let (Some(&first), Some(&last)) = (pts.first(), pts.last())
                    && (first[0] - last[0]).hypot(first[1] - last[1]) <= 1e-4
                {
                    pts.pop();
                }
                let n = pts.len();
                if n < 3 {
                    continue;
                }
                let mut signed_area2 = 0.0_f32;
                for i in 0..n {
                    let [x0, z0] = pts[i];
                    let [x1, z1] = pts[(i + 1) % n];
                    signed_area2 += x0 * z1 - x1 * z0;
                }
                let area_sign = if signed_area2 >= 0.0 {
                    1.0_f32
                } else {
                    -1.0_f32
                };

                let mut out_dirs: Vec<[f32; 2]> = Vec::with_capacity(n);
                for i in 0..n {
                    let prev = pts[(i + n - 1) % n];
                    let curr = pts[i];
                    let next = pts[(i + 1) % n];
                    let d0x = curr[0] - prev[0];
                    let d0z = curr[1] - prev[1];
                    let l0 = d0x.hypot(d0z).max(1e-5);
                    let d1x = next[0] - curr[0];
                    let d1z = next[1] - curr[1];
                    let l1 = d1x.hypot(d1z).max(1e-5);
                    let n0 = [(d0z / l0) * area_sign, (-d0x / l0) * area_sign];
                    let n1 = [(d1z / l1) * area_sign, (-d1x / l1) * area_sign];
                    let mx = n0[0] + n1[0];
                    let mz = n0[1] + n1[1];
                    let mlen = mx.hypot(mz);
                    if mlen > 0.25 {
                        let ux = mx / mlen;
                        let uz = mz / mlen;
                        let dot = (ux * n1[0] + uz * n1[1]).clamp(0.55, 1.0);
                        let miter_scale = (1.0 / dot).min(1.55);
                        out_dirs.push([ux * miter_scale, uz * miter_scale]);
                    } else {
                        out_dirs.push(n1);
                    }
                }

                // 4 vertex rings per polygon point:
                // 0: inner top (offset 0, y_top, alpha 0.96)
                // 1: lip top   (offset pedestal_w, y_top, alpha 0.98)
                // 2: lip bot   (offset pedestal_w, y_bot, alpha 0.84)
                // 3: halo out  (offset pedestal_w + halo_w, y_bot, alpha 0.0)
                let ring_base = positions.len() as u32;
                for (i, &[x, z]) in pts.iter().enumerate() {
                    let [ox, oz] = out_dirs[i];
                    let u = i as f32 / n as f32;
                    let lx = x + ox * pedestal_w;
                    let lz = z + oz * pedestal_w;
                    let hx = x + ox * (pedestal_w + halo_w);
                    let hz = z + oz * (pedestal_w + halo_w);
                    let n_out = Vec3::new(ox, 0.35, oz).normalize_or(Vec3::Y);

                    positions.push([x, y_top, z]);
                    normals.push([0.0, 1.0, 0.0]);
                    uvs.push([u, 0.0]);
                    colors.push([1.0_f32, 1.0, 1.0, 0.95]);

                    positions.push([lx, y_top, lz]);
                    normals.push(n_out.into());
                    uvs.push([u, 0.25]);
                    colors.push([1.08_f32, 1.12, 1.16, 1.0]);

                    positions.push([lx, y_bot, lz]);
                    normals.push(n_out.into());
                    uvs.push([u, 0.55]);
                    colors.push([0.78_f32, 0.94, 1.0, 0.82]);

                    positions.push([hx, y_bot, hz]);
                    normals.push([0.0, 1.0, 0.0]);
                    uvs.push([u, 1.0]);
                    colors.push([0.42_f32, 0.78, 1.0, 0.0]);
                }

                let emit_quad = |a: u32,
                                 b: u32,
                                 c: u32,
                                 d: u32,
                                 positions: &[[f32; 3]],
                                 outward_hint: Vec3,
                                 indices: &mut Vec<u32>| {
                    let va = Vec3::from_array(positions[a as usize]);
                    let vb = Vec3::from_array(positions[b as usize]);
                    let vc = Vec3::from_array(positions[c as usize]);
                    if (vb - va).cross(vc - va).dot(outward_hint) >= 0.0 {
                        indices.extend_from_slice(&[a, b, c, a, c, d]);
                    } else {
                        indices.extend_from_slice(&[a, c, b, a, d, c]);
                    }
                };

                for (i, &[ox, oz]) in out_dirs.iter().enumerate() {
                    let next = (i + 1) % n;
                    let b0 = ring_base + (i * 4) as u32;
                    let b1 = ring_base + (next * 4) as u32;
                    let out_hint = Vec3::new(ox, 0.5, oz);
                    // Top pedestal shelf (0 -> 1)
                    emit_quad(b0, b0 + 1, b1 + 1, b1, &positions, Vec3::Y, &mut indices);
                    // Vertical pedestal bevel wall (1 -> 2)
                    emit_quad(
                        b0 + 1,
                        b0 + 2,
                        b1 + 2,
                        b1 + 1,
                        &positions,
                        out_hint,
                        &mut indices,
                    );
                    // Soft ground halo skirt (2 -> 3)
                    emit_quad(
                        b0 + 2,
                        b0 + 3,
                        b1 + 3,
                        b1 + 2,
                        &positions,
                        Vec3::Y,
                        &mut indices,
                    );
                }
            }

            if indices.is_empty() {
                return Plane3d::default()
                    .mesh()
                    .size(fallback_w, fallback_d)
                    .build();
            }

            let mut mesh = Mesh::new(
                PrimitiveTopology::TriangleList,
                RenderAssetUsages::default(),
            );
            mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
            mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
            mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
            mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, colors);
            mesh.insert_indices(Indices::U32(indices));
            mesh
        }
        _ => build_polygon_plane_mesh(&valid_polys[0].0, fallback_w, fallback_d),
    }
}

/// Rebuilds pending 3D map sub-meshes in place once their 16-bit DEM heightmap arrives in [`BinaryAssetHub`].
pub fn resolve_pending_map3d_dem_meshes(
    binary_hub: Option<Res<BinaryAssetHub>>,
    images: Option<Res<Assets<Image>>>,
    mut meshes: Option<ResMut<Assets<Mesh>>>,
    mut query: Query<(&mut PendingMap3dDemMesh, Option<&mut Map3dBatchLiftSync>)>,
) {
    let (Some(hub), Some(image_assets), Some(mesh_assets)) = (
        binary_hub.as_deref(),
        images.as_deref(),
        meshes.as_deref_mut(),
    ) else {
        return;
    };

    for (mut pending, lift_sync) in &mut query {
        if pending.applied {
            continue;
        }
        let hub_dem = hub.resolve_map3d_dem(&pending.dem_url);
        let fallback_img = if hub_dem.is_none() {
            hub.resolve_image(&pending.dem_url, true)
                .and_then(|h| image_assets.get(&h))
        } else {
            None
        };
        let Some(dem_ref) = hub_dem
            .and_then(|(w, h, rgba)| Map3dDemRef::from_raw(w, h, rgba))
            .or_else(|| fallback_img.and_then(Map3dDemRef::from_image))
        else {
            continue;
        };
        let Some(mut mesh_slot) = mesh_assets.get_mut(&pending.mesh_handle) else {
            pending.applied = true;
            continue;
        };
        *mesh_slot = if pending.part == "heatmap" {
            build_map3d_heatmap_mesh_with_lifts_and_dem_ref(
                &pending.rings,
                &pending.holes,
                &pending.batch_packed,
                &pending.heatmap_points,
                pending.heatmap_radius,
                pending.heatmap_opacity,
                pending.height,
                pending.relief,
                pending.uv_bounds,
                Some(dem_ref),
            )
        } else if pending.part == "bar-batch" {
            build_map3d_bar_batch_mesh_with_dem_ref(
                &pending.batch_packed,
                &pending.batch_local_xz,
                pending.relief,
                pending.uv_bounds,
                Some(dem_ref),
            )
        } else if pending.part == "poi-batch" {
            build_map3d_poi_batch_mesh_with_dem_ref(
                &pending.batch_packed,
                &pending.batch_local_xz,
                pending.relief,
                pending.uv_bounds,
                Some(dem_ref),
            )
        } else {
            build_map3d_polygon_mesh_with_holes_and_dem_ref(
                &pending.part,
                &pending.rings,
                &pending.holes,
                pending.height,
                pending.skirt_drop,
                pending.relief,
                pending.uv_bounds,
                Some(dem_ref),
                pending.fallback_w,
                pending.fallback_d,
            )
        };
        if let Some(mut sync) = lift_sync {
            sync.applied_lifts.fill(0.0);
        }
        pending.applied = true;
    }
}

/// Animates all concentric 3D map ripple rings in a single GPU draw call (`mapVizPart: "ripple-batch"`),
/// sampling 16-bit DEM elevation and runtime region hover/select lift so every ring hugs the terrain.
pub fn update_map3d_ripple_batches(
    time: Res<Time>,
    binary_hub: Option<Res<BinaryAssetHub>>,
    images: Option<Res<Assets<Image>>>,
    mut meshes: Option<ResMut<Assets<Mesh>>>,
    anim_groups: Query<&super::Map3dRegionAnimGroup>,
    query: Query<(&Mesh3d, &Map3dRippleBatchAnim)>,
) {
    let Some(mesh_assets) = meshes.as_deref_mut() else {
        return;
    };
    let elapsed = time.elapsed_secs();
    for (mesh_3d, anim) in &query {
        let Some(mut mesh_slot) = mesh_assets.get_mut(&mesh_3d.0) else {
            continue;
        };
        let hub_dem = anim.dem_url.as_deref().and_then(|url| {
            binary_hub
                .as_deref()
                .and_then(|hub| hub.resolve_map3d_dem(url))
        });
        let fallback_img = if hub_dem.is_none() {
            anim.dem_url
                .as_deref()
                .and_then(|url| {
                    binary_hub
                        .as_deref()
                        .and_then(|hub| hub.resolve_image(url, true))
                })
                .and_then(|h| images.as_deref().and_then(|imgs| imgs.get(&h)))
        } else {
            None
        };
        let dem_ref = hub_dem
            .and_then(|(w, h, rgba)| Map3dDemRef::from_raw(w, h, rgba))
            .or_else(|| fallback_img.and_then(Map3dDemRef::from_image));
        let dynamic_lifts: Vec<f32> = anim
            .region_node_ids
            .iter()
            .map(|rid| {
                if rid.is_empty() {
                    return 0.0;
                }
                anim_groups
                    .iter()
                    .find(|g| g.slot == anim.slot && g.node_id == *rid)
                    .map_or(0.0, |g| g.current_lift)
            })
            .collect();
        *mesh_slot = build_map3d_ripple_batch_mesh_with_dem_ref(
            &anim.packed,
            &anim.local_xz,
            &dynamic_lifts,
            elapsed,
            anim.max_scale,
            anim.speed,
            anim.base_color,
            anim.relief,
            anim.uv_bounds,
            dem_ref,
        );
    }
}

/// Synchronizes 60fps hover/selection Y-lift (`Map3dRegionAnimGroup`) onto batched `bar-batch`
/// and `poi-batch` vertex slices in place, doing zero work when all region lifts are stationary.
pub fn update_map3d_batch_lift_sync(
    mut meshes: Option<ResMut<Assets<Mesh>>>,
    anim_groups: Query<&super::Map3dRegionAnimGroup>,
    mut batches: Query<(&Mesh3d, &mut Map3dBatchLiftSync)>,
) {
    let Some(mesh_assets) = meshes.as_deref_mut() else {
        return;
    };
    for (mesh_3d, mut sync) in &mut batches {
        if sync.region_node_ids.is_empty() || sync.verts_per_item == 0 {
            continue;
        }
        let region_count = sync.region_node_ids.len();
        if sync.applied_lifts.len() != region_count {
            sync.applied_lifts.resize(region_count, 0.0);
        }
        let mut any_changed = false;
        let mut targets = Vec::new();
        for (idx, rid) in sync.region_node_ids.iter().enumerate() {
            let target = if rid.is_empty() {
                0.0
            } else {
                anim_groups
                    .iter()
                    .find(|g| g.slot == sync.slot && g.node_id == *rid)
                    .map_or(0.0, |g| g.current_lift)
            };
            if (target - sync.applied_lifts[idx]).abs() > 1e-4 {
                any_changed = true;
            }
            targets.push(target);
        }
        if !any_changed {
            continue;
        }
        let Some(mut mesh_slot) = mesh_assets.get_mut(&mesh_3d.0) else {
            continue;
        };
        let Some(VertexAttributeValues::Float32x3(positions)) =
            mesh_slot.attribute_mut(Mesh::ATTRIBUTE_POSITION)
        else {
            continue;
        };
        let stride = sync.verts_per_item;
        for (idx, &target) in targets.iter().enumerate() {
            let delta = target - sync.applied_lifts[idx];
            if delta.abs() <= 1e-4 {
                continue;
            }
            let start = idx.saturating_mul(stride);
            let end = (start + stride).min(positions.len());
            if start < end {
                for pos in &mut positions[start..end] {
                    pos[1] += delta;
                }
            }
            sync.applied_lifts[idx] = target;
        }
    }
}

/// Builds a vertical HDR translucent-to-luminous gradient cylinder mesh for 3D map metric bars.
/// Uses per-vertex `ATTRIBUTE_COLOR` (0 extra draw calls, 0 custom shaders).
#[must_use]
pub fn build_map3d_gradient_bar_mesh(
    radius: f32,
    height: f32,
    segments: u32,
    base_color: Color,
) -> Mesh {
    let segs = segments.clamp(8, 32);
    let r = radius.max(0.02);
    let half_h = (height.max(0.05)) * 0.5;
    let lin = base_color.to_linear();
    let bot_col = [lin.red * 0.28, lin.green * 0.28, lin.blue * 0.28, 0.72];
    let mid_col = [lin.red * 0.95, lin.green * 0.95, lin.blue * 0.95, 0.94];
    let top_col = [
        (lin.red * 1.25 + 0.32).min(1.8),
        (lin.green * 1.25 + 0.35).min(1.8),
        (lin.blue * 1.25 + 0.38).min(1.8),
        1.0,
    ];

    let ring_levels = [(-half_h, bot_col), (0.0, mid_col), (half_h, top_col)];
    let mut positions: Vec<[f32; 3]> = Vec::with_capacity((segs as usize + 1) * 4 + 2);
    let mut normals: Vec<[f32; 3]> = Vec::with_capacity((segs as usize + 1) * 4 + 2);
    let mut uvs: Vec<[f32; 2]> = Vec::with_capacity((segs as usize + 1) * 4 + 2);
    let mut colors: Vec<[f32; 4]> = Vec::with_capacity((segs as usize + 1) * 4 + 2);
    let mut indices: Vec<u32> = Vec::with_capacity(segs as usize * 15);

    let cols = segs + 1;
    for (lvl_idx, &(y, col)) in ring_levels.iter().enumerate() {
        let v = lvl_idx as f32 / (ring_levels.len() - 1) as f32;
        for i in 0..=segs {
            let u = i as f32 / segs as f32;
            let theta = u * TAU;
            let (sin_t, cos_t) = theta.sin_cos();
            positions.push([cos_t * r, y, sin_t * r]);
            normals.push([cos_t, 0.0, sin_t]);
            uvs.push([u, v]);
            colors.push(col);
        }
    }
    for lvl in 0..2_u32 {
        let row0 = lvl * cols;
        let row1 = (lvl + 1) * cols;
        for i in 0..segs {
            let a = row0 + i;
            let b = row0 + i + 1;
            let c = row1 + i;
            let d = row1 + i + 1;
            indices.extend_from_slice(&[a, c, b, b, c, d]);
        }
    }

    // Glowing top disk cap baked into the exact same mesh.
    let cap_center = positions.len() as u32;
    let cap_col = [
        (lin.red * 1.1 + 0.55).min(2.0),
        (lin.green * 1.1 + 0.58).min(2.0),
        (lin.blue * 1.1 + 0.62).min(2.0),
        1.0,
    ];
    positions.push([0.0, half_h, 0.0]);
    normals.push([0.0, 1.0, 0.0]);
    uvs.push([0.5, 0.5]);
    colors.push(cap_col);
    let cap_ring_base = positions.len() as u32;
    for i in 0..=segs {
        let u = i as f32 / segs as f32;
        let theta = u * TAU;
        let (sin_t, cos_t) = theta.sin_cos();
        positions.push([cos_t * r, half_h, sin_t * r]);
        normals.push([0.0, 1.0, 0.0]);
        uvs.push([0.5 + cos_t * 0.5, 0.5 + sin_t * 0.5]);
        colors.push(top_col);
    }
    for i in 0..segs {
        indices.extend_from_slice(&[cap_center, cap_ring_base + i + 1, cap_ring_base + i]);
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, colors);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

/// Builds ONE single merged mesh for up to 128 vertical HDR gradient 3D metric bars + glowing caps
/// (`[wx, base_y, wz, radius, height, r_srgb, g_srgb, b_srgb, ...]`, 8 floats per bar).
/// Renders every region bar on the map in a single GPU draw call with zero custom shaders.
#[must_use]
pub fn build_map3d_bar_batch_mesh(packed: &[f32]) -> Mesh {
    build_map3d_bar_batch_mesh_with_dem_ref(packed, &[], 0.0, None, None)
}

pub(crate) fn build_map3d_bar_batch_mesh_with_dem_ref(
    packed: &[f32],
    local_xz: &[f32],
    relief: f32,
    uv_bounds: Option<[f32; 8]>,
    dem: Option<Map3dDemRef<'_>>,
) -> Mesh {
    const SEGS: u32 = 16;
    const COLS: u32 = SEGS + 1;
    let count = (packed.len() / 8).min(128);
    let mut positions: Vec<[f32; 3]> = Vec::with_capacity(count * (COLS as usize * 6 + 1));
    let mut normals: Vec<[f32; 3]> = Vec::with_capacity(count * (COLS as usize * 6 + 1));
    let mut uvs: Vec<[f32; 2]> = Vec::with_capacity(count * (COLS as usize * 6 + 1));
    let mut colors: Vec<[f32; 4]> = Vec::with_capacity(count * (COLS as usize * 6 + 1));
    let mut indices: Vec<u32> = Vec::with_capacity(count * (SEGS as usize * 21));

    for idx in 0..count {
        let off = idx * 8;
        let wx = packed[off];
        let dem_lift = if relief > 0.0 {
            if dem.is_some() && uv_bounds.is_some() && idx * 2 + 1 < local_xz.len() {
                sample_map3d_relief(
                    local_xz[idx * 2],
                    local_xz[idx * 2 + 1],
                    uv_bounds,
                    dem,
                    relief,
                )
            } else {
                relief * 0.25
            }
        } else {
            0.0
        };
        let base_y = packed[off + 1] + dem_lift - 0.012;
        let wz = packed[off + 2];
        let r = packed[off + 3].clamp(0.03, 2.0);
        let h = packed[off + 4].clamp(0.05, 16.0);
        let sr = packed[off + 5].clamp(0.0, 1.0);
        let sg = packed[off + 6].clamp(0.0, 1.0);
        let sb = packed[off + 7].clamp(0.0, 1.0);
        if !wx.is_finite() || !base_y.is_finite() || !wz.is_finite() {
            continue;
        }

        let lin = Color::srgb(sr, sg, sb).to_linear();
        let bot_col = [lin.red * 0.28, lin.green * 0.28, lin.blue * 0.28, 0.72];
        let mid_col = [lin.red * 0.95, lin.green * 0.95, lin.blue * 0.95, 0.94];
        let top_col = [
            (lin.red * 1.25 + 0.32).min(1.8),
            (lin.green * 1.25 + 0.35).min(1.8),
            (lin.blue * 1.25 + 0.38).min(1.8),
            1.0,
        ];
        let top_y = base_y + h;

        // 1. 16-sided vertical HDR translucent-to-luminous gradient cylinder shaft.
        let shaft_base = positions.len() as u32;
        let ring_levels = [
            (base_y, bot_col),
            (base_y + h * 0.5, mid_col),
            (top_y, top_col),
        ];
        for (lvl_idx, &(y, col)) in ring_levels.iter().enumerate() {
            let v = lvl_idx as f32 / (ring_levels.len() - 1) as f32;
            for i in 0..=SEGS {
                let u = i as f32 / SEGS as f32;
                let theta = u * TAU;
                let (sin_t, cos_t) = theta.sin_cos();
                positions.push([wx + cos_t * r, y, wz + sin_t * r]);
                normals.push([cos_t, 0.0, sin_t]);
                uvs.push([u, v]);
                colors.push(col);
            }
        }
        for lvl in 0..2_u32 {
            let row0 = shaft_base + lvl * COLS;
            let row1 = shaft_base + (lvl + 1) * COLS;
            for i in 0..SEGS {
                let a = row0 + i;
                let b = row0 + i + 1;
                let c = row1 + i;
                let d = row1 + i + 1;
                indices.extend_from_slice(&[a, c, b, b, c, d]);
            }
        }

        // 2. Crisp luminous white cap collar + glowing top disk baked into the exact same mesh.
        let cap_r = r * 1.15;
        let cap_h = 0.045_f32;
        let cap_top_y = top_y + cap_h;
        let cap_edge_col = [
            (lin.red * 0.45 + 0.95).min(1.85),
            (lin.green * 0.45 + 1.00).min(1.85),
            (lin.blue * 0.45 + 1.08).min(1.90),
            1.0,
        ];
        let cap_center_col = [1.35, 1.42, 1.50, 1.0];

        let collar_base = positions.len() as u32;
        for (lvl_idx, &y) in [top_y, cap_top_y].iter().enumerate() {
            let v = lvl_idx as f32;
            for i in 0..=SEGS {
                let u = i as f32 / SEGS as f32;
                let theta = u * TAU;
                let (sin_t, cos_t) = theta.sin_cos();
                positions.push([wx + cos_t * cap_r, y, wz + sin_t * cap_r]);
                normals.push([cos_t, 0.0, sin_t]);
                uvs.push([u, v]);
                colors.push(cap_edge_col);
            }
        }
        for i in 0..SEGS {
            let a = collar_base + i;
            let b = collar_base + i + 1;
            let c = collar_base + COLS + i;
            let d = collar_base + COLS + i + 1;
            indices.extend_from_slice(&[a, c, b, b, c, d]);
        }

        let cap_center = positions.len() as u32;
        positions.push([wx, cap_top_y, wz]);
        normals.push([0.0, 1.0, 0.0]);
        uvs.push([0.5, 0.5]);
        colors.push(cap_center_col);
        let cap_ring_base = positions.len() as u32;
        for i in 0..=SEGS {
            let u = i as f32 / SEGS as f32;
            let theta = u * TAU;
            let (sin_t, cos_t) = theta.sin_cos();
            positions.push([wx + cos_t * cap_r, cap_top_y, wz + sin_t * cap_r]);
            normals.push([0.0, 1.0, 0.0]);
            uvs.push([0.5 + cos_t * 0.5, 0.5 + sin_t * 0.5]);
            colors.push(cap_edge_col);
        }
        for i in 0..SEGS {
            indices.extend_from_slice(&[cap_center, cap_ring_base + i + 1, cap_ring_base + i]);
        }
    }

    if positions.is_empty() {
        return build_ripple_ring_mesh(0.8, 0.05, 12);
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, colors);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

/// Builds ONE single merged mesh for up to 512 WGS84 Geo POIs (`[wx, wy, wz, r, g, b, height, ...]`).
/// Renders all glowing light pins + diamond beacon tops + contact rings in a single GPU draw call.
#[must_use]
pub fn build_map3d_poi_batch_mesh(packed: &[f32]) -> Mesh {
    build_map3d_poi_batch_mesh_with_dem_ref(packed, &[], 0.0, None, None)
}

pub(crate) fn build_map3d_poi_batch_mesh_with_dem_ref(
    packed: &[f32],
    local_xz: &[f32],
    relief: f32,
    uv_bounds: Option<[f32; 8]>,
    dem: Option<Map3dDemRef<'_>>,
) -> Mesh {
    let count = (packed.len() / 7).min(512);
    let mut positions: Vec<[f32; 3]> = Vec::with_capacity(count * 32);
    let mut normals: Vec<[f32; 3]> = Vec::with_capacity(count * 32);
    let mut uvs: Vec<[f32; 2]> = Vec::with_capacity(count * 32);
    let mut colors: Vec<[f32; 4]> = Vec::with_capacity(count * 32);
    let mut indices: Vec<u32> = Vec::with_capacity(count * 72);

    const SIDES: usize = 6;
    for idx in 0..count {
        let off = idx * 7;
        let wx = packed[off];
        let dem_lift = if relief > 0.0 {
            if dem.is_some() && uv_bounds.is_some() && idx * 2 + 1 < local_xz.len() {
                sample_map3d_relief(
                    local_xz[idx * 2],
                    local_xz[idx * 2 + 1],
                    uv_bounds,
                    dem,
                    relief,
                )
            } else {
                relief * 0.28
            }
        } else {
            0.0
        };
        let wy = packed[off + 1] + dem_lift;
        let wz = packed[off + 2];
        let r = packed[off + 3].clamp(0.0, 1.0);
        let g = packed[off + 4].clamp(0.0, 1.0);
        let b = packed[off + 5].clamp(0.0, 1.0);
        let h = packed[off + 6].clamp(0.15, 4.0);
        if !wx.is_finite() || !wy.is_finite() || !wz.is_finite() {
            continue;
        }
        let col_bot = [r * 0.45, g * 0.45, b * 0.45, 0.45];
        let col_top = [
            (r * 1.4).min(2.0),
            (g * 1.4).min(2.0),
            (b * 1.4).min(2.0),
            1.0,
        ];
        let col_gem = [
            (r * 1.2 + 0.55).min(2.2),
            (g * 1.2 + 0.55).min(2.2),
            (b * 1.2 + 0.55).min(2.2),
            1.0,
        ];

        // 1. Tapered 6-sided glowing light needle
        let r_bot = 0.022_f32;
        let r_top = 0.055_f32;
        let base_v = positions.len() as u32;
        for s in 0..SIDES {
            let theta = (s as f32 / SIDES as f32) * TAU;
            let (st, ct) = theta.sin_cos();
            positions.push([wx + ct * r_bot, wy, wz + st * r_bot]);
            normals.push([ct, 0.0, st]);
            uvs.push([s as f32 / SIDES as f32, 0.0]);
            colors.push(col_bot);
            positions.push([wx + ct * r_top, wy + h, wz + st * r_top]);
            normals.push([ct, 0.0, st]);
            uvs.push([s as f32 / SIDES as f32, 1.0]);
            colors.push(col_top);
        }
        for s in 0..SIDES as u32 {
            let ns = (s + 1) % SIDES as u32;
            let a = base_v + s * 2;
            let b_i = base_v + s * 2 + 1;
            let c = base_v + ns * 2;
            let d = base_v + ns * 2 + 1;
            indices.extend_from_slice(&[a, b_i, c, c, b_i, d]);
        }

        // 2. Diamond beacon crystal hovering at top of pin
        let gem_y = wy + h + 0.07;
        let gem_r = 0.095_f32;
        let gem_h = 0.11_f32;
        let top_tip = positions.len() as u32;
        positions.push([wx, gem_y + gem_h, wz]);
        normals.push([0.0, 1.0, 0.0]);
        uvs.push([0.5, 1.0]);
        colors.push(col_gem);
        let bot_tip = positions.len() as u32;
        positions.push([wx, gem_y - gem_h * 0.75, wz]);
        normals.push([0.0, -1.0, 0.0]);
        uvs.push([0.5, 0.0]);
        colors.push(col_top);
        let eq_base = positions.len() as u32;
        for s in 0..4_u32 {
            let theta = (s as f32 / 4.0) * TAU;
            let (st, ct) = theta.sin_cos();
            positions.push([wx + ct * gem_r, gem_y, wz + st * gem_r]);
            normals.push([ct, 0.2, st]);
            uvs.push([0.5, 0.5]);
            colors.push(col_gem);
        }
        for s in 0..4_u32 {
            let ns = (s + 1) % 4;
            indices.extend_from_slice(&[
                top_tip,
                eq_base + ns,
                eq_base + s,
                bot_tip,
                eq_base + s,
                eq_base + ns,
            ]);
        }

        // 3. Base contact ring disc on surface
        let ring_base = positions.len() as u32;
        let r_in = 0.075_f32;
        let r_out = 0.135_f32;
        let ring_col_in = [r * 1.1, g * 1.1, b * 1.1, 0.85];
        let ring_col_out = [r * 0.6, g * 0.6, b * 0.6, 0.0];
        for s in 0..SIDES {
            let theta = (s as f32 / SIDES as f32) * TAU;
            let (st, ct) = theta.sin_cos();
            positions.push([wx + ct * r_in, wy + 0.025, wz + st * r_in]);
            normals.push([0.0, 1.0, 0.0]);
            uvs.push([0.0, 0.0]);
            colors.push(ring_col_in);
            positions.push([wx + ct * r_out, wy + 0.025, wz + st * r_out]);
            normals.push([0.0, 1.0, 0.0]);
            uvs.push([1.0, 0.0]);
            colors.push(ring_col_out);
        }
        for s in 0..SIDES as u32 {
            let ns = (s + 1) % SIDES as u32;
            let a = ring_base + s * 2;
            let b_i = ring_base + s * 2 + 1;
            let c = ring_base + ns * 2;
            let d = ring_base + ns * 2 + 1;
            indices.extend_from_slice(&[a, b_i, c, c, b_i, d]);
        }
    }

    if positions.is_empty() {
        return build_ripple_ring_mesh(0.8, 0.05, 12);
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, colors);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

/// Builds ONE single merged mesh for up to 32 phase-staggered concentric ripple rings
/// (`[wx, wy, wz, base_radius, phase, ...]`, 5 floats per ring).
#[must_use]
pub fn build_map3d_ripple_batch_mesh(
    packed: &[f32],
    elapsed: f32,
    max_scale: f32,
    speed: f32,
    base_color: Color,
) -> Mesh {
    build_map3d_ripple_batch_mesh_with_dem_ref(
        packed,
        &[],
        &[],
        elapsed,
        max_scale,
        speed,
        base_color,
        0.0,
        None,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_map3d_ripple_batch_mesh_with_dem_ref(
    packed: &[f32],
    local_xz: &[f32],
    dynamic_lifts: &[f32],
    elapsed: f32,
    max_scale: f32,
    speed: f32,
    base_color: Color,
    relief: f32,
    uv_bounds: Option<[f32; 8]>,
    dem: Option<Map3dDemRef<'_>>,
) -> Mesh {
    const SEGS: u32 = 32;
    let count = (packed.len() / 5).min(32);
    let verts_per_ring = (SEGS as usize + 1) * 2;
    let mut positions: Vec<[f32; 3]> = Vec::with_capacity(count * verts_per_ring);
    let mut normals: Vec<[f32; 3]> = Vec::with_capacity(count * verts_per_ring);
    let mut uvs: Vec<[f32; 2]> = Vec::with_capacity(count * verts_per_ring);
    let mut colors: Vec<[f32; 4]> = Vec::with_capacity(count * verts_per_ring);
    let mut indices: Vec<u32> = Vec::with_capacity(count * SEGS as usize * 6);

    let lin = base_color.to_linear();
    let eff_max = max_scale.clamp(1.1, 8.0);
    let eff_speed = speed.clamp(0.1, 3.0);

    for idx in 0..count {
        let off = idx * 5;
        let wx = packed[off];
        let flat_wy = packed[off + 1];
        let wz = packed[off + 2];
        let base_r = packed[off + 3].clamp(0.06, 4.0);
        let phase = packed[off + 4];
        if !wx.is_finite() || !flat_wy.is_finite() || !wz.is_finite() {
            continue;
        }
        let dem_lift = if relief > 0.0 {
            if dem.is_some() && uv_bounds.is_some() && idx * 2 + 1 < local_xz.len() {
                sample_map3d_relief(
                    local_xz[idx * 2],
                    local_xz[idx * 2 + 1],
                    uv_bounds,
                    dem,
                    relief,
                )
            } else {
                relief * 0.25
            }
        } else {
            0.0
        };
        let dyn_lift = dynamic_lifts
            .get(idx)
            .copied()
            .filter(|v| v.is_finite())
            .unwrap_or(0.0);
        let wy = flat_wy + dem_lift + dyn_lift;
        let p = (elapsed * eff_speed + phase).rem_euclid(1.0);
        let eased = 1.0 - (1.0 - p) * (1.0 - p);
        let scale = 0.35 + (eff_max - 0.35) * eased;
        let r_out = base_r * scale;
        let r_in = r_out * 0.72;
        let alpha = (1.0 - p).clamp(0.0, 1.0).powf(1.45) * 0.90;
        let col_in = [lin.red * 1.4, lin.green * 1.4, lin.blue * 1.4, alpha * 0.25];
        let col_out = [
            (lin.red * 2.35).min(2.6),
            (lin.green * 2.35).min(2.6),
            (lin.blue * 2.35).min(2.6),
            alpha,
        ];

        let ring_base = positions.len() as u32;
        for i in 0..=SEGS {
            let u = i as f32 / SEGS as f32;
            let theta = u * TAU;
            let (sin_t, cos_t) = theta.sin_cos();
            positions.push([wx + cos_t * r_in, wy, wz + sin_t * r_in]);
            normals.push([0.0, 1.0, 0.0]);
            uvs.push([u, 0.0]);
            colors.push(col_in);
            positions.push([wx + cos_t * r_out, wy, wz + sin_t * r_out]);
            normals.push([0.0, 1.0, 0.0]);
            uvs.push([u, 1.0]);
            colors.push(col_out);
        }
        for i in 0..SEGS {
            let base = ring_base + i * 2;
            indices.extend_from_slice(&[base, base + 2, base + 1, base + 1, base + 2, base + 3]);
        }
    }

    if positions.is_empty() {
        return build_ripple_ring_mesh(0.8, 0.05, 12);
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, colors);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

fn heatmap_color_ramp(t: f32) -> [f32; 3] {
    let stops: [[f32; 3]; 5] = [
        [0.08, 0.28, 0.92], // deep blue
        [0.06, 0.78, 0.88], // cyan
        [0.16, 0.88, 0.42], // emerald
        [0.98, 0.78, 0.12], // amber
        [0.98, 0.20, 0.16], // crimson
    ];
    let scaled = t.clamp(0.0, 1.0) * (stops.len() - 1) as f32;
    let i0 = (scaled.floor() as usize).min(stops.len() - 1);
    let i1 = (i0 + 1).min(stops.len() - 1);
    let f = scaled - i0 as f32;
    [
        stops[i0][0] + (stops[i1][0] - stops[i0][0]) * f,
        stops[i0][1] + (stops[i1][1] - stops[i0][1]) * f,
        stops[i0][2] + (stops[i1][2] - stops[i0][2]) * f,
    ]
}

/// Builds a single-draw-call, polygon-clipped, 16-bit DEM-conformed 3D surface heatmap mesh
/// with smooth Gaussian kernel density baked directly into vertex colors (0 extra textures).
#[cfg(test)]
#[must_use]
#[allow(clippy::too_many_arguments)]
pub(crate) fn build_map3d_heatmap_mesh_with_dem_ref(
    rings: &[Vec<[f32; 2]>],
    heat_points: &[f32],
    heat_radius: f32,
    max_opacity: f32,
    height: f32,
    relief: f32,
    uv_bounds: Option<[f32; 8]>,
    dem: Option<Map3dDemRef<'_>>,
) -> Mesh {
    build_map3d_heatmap_mesh_with_lifts_and_dem_ref(
        rings,
        &[],
        &[],
        heat_points,
        heat_radius,
        max_opacity,
        height,
        relief,
        uv_bounds,
        dem,
    )
}

#[must_use]
#[allow(clippy::too_many_arguments)]
pub(crate) fn build_map3d_heatmap_mesh_with_lifts_and_dem_ref(
    rings: &[Vec<[f32; 2]>],
    holes_by_ring: &[Vec<Vec<[f32; 2]>>],
    ring_lifts: &[f32],
    heat_points: &[f32],
    heat_radius: f32,
    max_opacity: f32,
    height: f32,
    relief: f32,
    uv_bounds: Option<[f32; 8]>,
    dem: Option<Map3dDemRef<'_>>,
) -> Mesh {
    type ValidRingF64 = (Vec<[f64; 2]>, Vec<Vec<[f64; 2]>>, f32);
    let mut valid_rings: Vec<ValidRingF64> =
        Vec::with_capacity(rings.len());
    for (idx, r) in rings.iter().enumerate() {
        if r.len() < 3 {
            continue;
        }
        let lift = ring_lifts
            .get(idx)
            .copied()
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or(0.0);
        let holes_f64: Vec<Vec<[f64; 2]>> = holes_by_ring
            .get(idx)
            .map(|hs| {
                hs.iter()
                    .filter(|h| h.len() >= 3)
                    .map(|h| {
                        h.iter()
                            .map(|&[x, z]| [f64::from(x), f64::from(z)])
                            .collect()
                    })
                    .collect()
            })
            .unwrap_or_default();
        valid_rings.push((
            r.iter()
                .map(|&[x, z]| [f64::from(x), f64::from(z)])
                .collect(),
            holes_f64,
            lift,
        ));
    }
    if valid_rings.is_empty() || heat_points.len() < 3 {
        return build_ripple_ring_mesh(0.8, 0.05, 12);
    }

    let mut min_x = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut min_z = f32::INFINITY;
    let mut max_z = f32::NEG_INFINITY;
    for (ring, _, _) in &valid_rings {
        for &[x, z] in ring {
            let xf = x as f32;
            let zf = z as f32;
            if xf < min_x {
                min_x = xf;
            }
            if xf > max_x {
                max_x = xf;
            }
            if zf < min_z {
                min_z = zf;
            }
            if zf > max_z {
                max_z = zf;
            }
        }
    }
    let span_x = (max_x - min_x).max(0.2);
    let span_z = (max_z - min_z).max(0.2);

    const GRID: usize = 72;
    let cols = GRID + 1;
    let half_step_x = (span_x / GRID as f32) * 0.45;
    let half_step_z = (span_z / GRID as f32) * 0.45;
    let sigma = (heat_radius.clamp(0.4, 6.0) * 0.48).max(0.18);
    let inv_two_sig2 = 0.5 / (sigma * sigma);
    let relief_amp = if relief.is_finite() && relief > 0.0 {
        relief
    } else {
        0.0
    };
    let y_bias = height.max(0.02)
        + if relief_amp > 0.0 {
            (relief_amp * 0.22).clamp(0.016, 0.032)
        } else {
            0.010
        };
    let max_op = max_opacity.clamp(0.1, 1.0);

    let pt_count = (heat_points.len() / 3).min(64);
    let mut positions: Vec<[f32; 3]> = Vec::with_capacity(cols * cols);
    let mut normals: Vec<[f32; 3]> = Vec::with_capacity(cols * cols);
    let mut uvs: Vec<[f32; 2]> = Vec::with_capacity(cols * cols);
    let mut colors: Vec<[f32; 4]> = Vec::with_capacity(cols * cols);
    let mut inside_mask: Vec<bool> = Vec::with_capacity(cols * cols);

    for rz in 0..=GRID {
        let vz = rz as f32 / GRID as f32;
        let z = min_z + span_z * vz;
        for cx in 0..=GRID {
            let ux = cx as f32 / GRID as f32;
            let x = min_x + span_x * ux;
            let mut inside = false;
            let mut region_lift = 0.0_f32;
            for (ring, holes, lift) in &valid_rings {
                if point_in_ring_f64(f64::from(x), f64::from(z), ring)
                    && !holes
                        .iter()
                        .any(|hr| point_in_ring_f64(f64::from(x), f64::from(z), hr))
                {
                    inside = true;
                    region_lift = region_lift.max(*lift);
                }
            }
            inside_mask.push(inside);
            // 5-tap envelope sample so sharp DEM mountain peaks between grid vertices never poke through.
            let h_c = sample_map3d_relief(x, z, uv_bounds, dem, relief_amp);
            let dem_h = if relief_amp > 0.0 {
                let h_px = sample_map3d_relief(x + half_step_x, z, uv_bounds, dem, relief_amp);
                let h_nx = sample_map3d_relief(x - half_step_x, z, uv_bounds, dem, relief_amp);
                let h_pz = sample_map3d_relief(x, z + half_step_z, uv_bounds, dem, relief_amp);
                let h_nz = sample_map3d_relief(x, z - half_step_z, uv_bounds, dem, relief_amp);
                h_c.max((h_px.max(h_nx).max(h_pz).max(h_nz)) * 0.96)
            } else {
                0.0
            };
            let y = y_bias + region_lift + dem_h;
            positions.push([x, y, z]);
            normals.push([0.0, 1.0, 0.0]);
            uvs.push([ux, vz]);

            if !inside {
                colors.push([0.0, 0.0, 0.0, 0.0]);
                continue;
            }
            let mut density = 0.0_f32;
            for i in 0..pt_count {
                let px = heat_points[i * 3];
                let pz = heat_points[i * 3 + 1];
                let w = heat_points[i * 3 + 2].clamp(0.0, 2.0);
                let dx = x - px;
                let dz = z - pz;
                let d2 = dx * dx + dz * dz;
                density += w * (-d2 * inv_two_sig2).exp();
            }
            let norm = (1.0 - (-density * 1.45).exp()).clamp(0.0, 1.0);
            let rgb = heatmap_color_ramp(norm);
            let alpha_ramp = ((norm - 0.05) / 0.32).clamp(0.0, 1.0);
            let alpha = alpha_ramp * alpha_ramp * (3.0 - 2.0 * alpha_ramp) * max_op;
            colors.push([rgb[0], rgb[1], rgb[2], alpha]);
        }
    }

    let mut indices: Vec<u32> = Vec::with_capacity(GRID * GRID * 6);
    for rz in 0..GRID {
        for cx in 0..GRID {
            let a = rz * cols + cx;
            let b = a + 1;
            let c = (rz + 1) * cols + cx;
            let d = c + 1;
            if inside_mask[a] || inside_mask[b] || inside_mask[c] || inside_mask[d] {
                indices.extend_from_slice(&[
                    a as u32, c as u32, b as u32, b as u32, c as u32, d as u32,
                ]);
            }
        }
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, colors);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

/// Builds a single-draw-call holographic compass / coordinate radar base mesh in the XZ plane.
#[must_use]
pub fn build_map3d_holo_base_mesh(outer_radius: f32, base_color: Color) -> Mesh {
    let r = outer_radius.max(1.0);
    let lin = base_color.to_linear();
    let bright = [
        (lin.red * 1.4 + 0.15).min(2.0),
        (lin.green * 1.4 + 0.18).min(2.0),
        (lin.blue * 1.4 + 0.22).min(2.0),
        0.92,
    ];
    let mid = [lin.red * 1.1, lin.green * 1.1, lin.blue * 1.1, 0.55];
    let soft = [lin.red * 0.75, lin.green * 0.75, lin.blue * 0.75, 0.16];
    let zero = [lin.red * 0.5, lin.green * 0.5, lin.blue * 0.5, 0.0];

    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut normals: Vec<[f32; 3]> = Vec::new();
    let mut uvs: Vec<[f32; 2]> = Vec::new();
    let mut colors: Vec<[f32; 4]> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();

    let mut add_ring_arc =
        |r_in: f32, r_out: f32, a0: f32, a1: f32, segs: usize, c_in: [f32; 4], c_out: [f32; 4]| {
            let base = positions.len() as u32;
            for i in 0..=segs {
                let u = i as f32 / segs as f32;
                let theta = a0 + (a1 - a0) * u;
                let (st, ct) = theta.sin_cos();
                positions.push([ct * r_in, 0.0, st * r_in]);
                normals.push([0.0, 1.0, 0.0]);
                uvs.push([u, 0.0]);
                colors.push(c_in);
                positions.push([ct * r_out, 0.0, st * r_out]);
                normals.push([0.0, 1.0, 0.0]);
                uvs.push([u, 1.0]);
                colors.push(c_out);
            }
            for i in 0..segs as u32 {
                let b = base + i * 2;
                indices.extend_from_slice(&[b, b + 1, b + 3, b, b + 3, b + 2]);
            }
        };

    // 1. Soft radial glow skirt
    add_ring_arc(r * 0.62, r * 0.98, 0.0, TAU, 64, zero, soft);
    add_ring_arc(r * 0.98, r * 1.06, 0.0, TAU, 64, soft, zero);
    // 2. Crisp outer coordinate ring
    add_ring_arc(r * 0.985, r * 1.0, 0.0, TAU, 72, bright, bright);
    // 3. Delicate inner radar ring
    add_ring_arc(r * 0.72, r * 0.732, 0.0, TAU, 64, mid, mid);
    // 4. Four glowing segmented scanner arcs
    for q in 0..4 {
        let start = (q as f32) * (TAU / 4.0) + 0.12;
        let end = start + (TAU / 4.0) * 0.58;
        add_ring_arc(r * 0.885, r * 0.915, start, end, 18, mid, bright);
    }
    // 5. 36 compass degree tick marks (cardinal every 3rd tick longer & brighter)
    for t_idx in 0..36 {
        let theta = (t_idx as f32 / 36.0) * TAU;
        let is_major = t_idx % 3 == 0;
        let r_start = if is_major { r * 0.92 } else { r * 0.945 };
        let r_end = r * 0.982;
        let hw = if is_major { r * 0.008 } else { r * 0.004 };
        let (st, ct) = theta.sin_cos();
        let px = -st * hw;
        let pz = ct * hw;
        let col = if is_major { bright } else { mid };
        let b = positions.len() as u32;
        positions.push([ct * r_start - px, 0.002, st * r_start - pz]);
        positions.push([ct * r_start + px, 0.002, st * r_start + pz]);
        positions.push([ct * r_end + px, 0.002, st * r_end + pz]);
        positions.push([ct * r_end - px, 0.002, st * r_end - pz]);
        normals.extend_from_slice(&[[0.0, 1.0, 0.0]; 4]);
        uvs.extend_from_slice(&[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]);
        colors.extend_from_slice(&[col; 4]);
        indices.extend_from_slice(&[b, b + 1, b + 2, b, b + 2, b + 3]);
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, colors);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

/// Builds a flat horizontal hollow annulus mesh in the XZ plane for animated 3D map region ripples.
#[must_use]
pub fn build_ripple_ring_mesh(inner_ratio: f32, outer_radius: f32, segments: u32) -> Mesh {
    let segs = segments.clamp(12, 96);
    let r_out = outer_radius.max(0.05);
    let r_in = r_out * inner_ratio.clamp(0.15, 0.96);
    let vert_count = ((segs + 1) * 2) as usize;
    let mut positions = Vec::with_capacity(vert_count);
    let mut normals = Vec::with_capacity(vert_count);
    let mut uvs = Vec::with_capacity(vert_count);
    let mut indices = Vec::with_capacity((segs * 6) as usize);

    for i in 0..=segs {
        let u = i as f32 / segs as f32;
        let theta = u * PI * 2.0;
        let (sin_t, cos_t) = theta.sin_cos();
        positions.push([cos_t * r_in, 0.0, sin_t * r_in]);
        normals.push([0.0, 1.0, 0.0]);
        uvs.push([u, 0.0]);
        positions.push([cos_t * r_out, 0.0, sin_t * r_out]);
        normals.push([0.0, 1.0, 0.0]);
        uvs.push([u, 1.0]);
    }

    for i in 0..segs {
        let base = i * 2;
        indices.extend_from_slice(&[base, base + 1, base + 3, base, base + 3, base + 2]);
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

fn build_curved_patch_mesh(width: f32, height: f32, depth: f32, subdivisions: u32) -> Mesh {
    let segs = subdivisions.clamp(4, 48);
    let cols = segs + 1;
    let rows = segs + 1;
    let mut positions = Vec::with_capacity((cols * rows) as usize);
    let mut uvs = Vec::with_capacity((cols * rows) as usize);
    let mut indices = Vec::with_capacity((segs * segs * 6) as usize);

    for r in 0..rows {
        let v = r as f32 / segs as f32;
        let y = (v - 0.5) * height;
        for c in 0..cols {
            let u = c as f32 / segs as f32;
            let angle = (u - 0.5) * PI * 0.65;
            let x = (u - 0.5) * width;
            let z = angle.cos() * (depth * 0.5) - depth * 0.25;
            positions.push([x, y, z]);
            uvs.push([u, v]);
        }
    }

    for r in 0..segs {
        for c in 0..segs {
            let a = r * cols + c;
            let b = (r + 1) * cols + c;
            let d_idx = (r + 1) * cols + (c + 1);
            let e_idx = r * cols + (c + 1);
            indices.extend_from_slice(&[a, b, e_idx, b, d_idx, e_idx]);
        }
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_indices(Indices::U32(indices));
    let _ = mesh.try_compute_normals();
    mesh
}

pub(crate) fn apply_vertex_colors(mesh: &mut Mesh, tint: Option<Color>) {
    let rgba = tint.map_or([1.0_f32, 1.0, 1.0, 1.0], |c| c.to_linear().to_f32_array());
    let count = mesh.count_vertices();
    if let Some(bevy::mesh::VertexAttributeValues::Float32x4(existing)) =
        mesh.attribute_mut(Mesh::ATTRIBUTE_COLOR)
    {
        for col in existing.iter_mut() {
            col[0] *= rgba[0];
            col[1] *= rgba[1];
            col[2] *= rgba[2];
            col[3] *= rgba[3];
        }
    } else {
        mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, vec![rgba; count]);
    }
}

/// Spawns a `TwinNodeKind::Primitive` node with full shape geometry, `ctx.node.scale`,
/// billboard/room/cutter components, and E5 leaf-mesh clipping support.
pub fn spawn_primitive_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) {
    // Sub-mesh metadata nodes expanded from an imported `.glb` (`gltfSubMesh == true`) drive
    // per-mesh overrides in `gltf_loader` and must NOT spawn a duplicate fallback primitive box.
    if is_gltf_submesh_proxy_node(ctx.node) {
        let local_scale = sanitized_node_scale(ctx.node.scale);
        let mut local_transform = ctx.local_transform;
        local_transform.scale = local_scale;
        let mut world_transform = ctx.world_transform;
        world_transform.scale *= local_scale;

        let mut ecmd = ctx.commands.spawn((
            local_transform,
            if ctx.node.visible {
                Visibility::Inherited
            } else {
                Visibility::Hidden
            },
            ctx.render_layer.clone(),
            TwinSceneEntity {
                slot: ctx.slot,
                layer_id: ctx.node.id.clone(),
                is_root: true,
            },
        ));
        if let Some(parent) = ctx.parent_entity {
            ecmd.insert(ChildOf(parent));
        }
        if let Some(mut room) = parse_room_volume(ctx.node, local_scale) {
            room.slot = ctx.slot;
            ecmd.insert(room);
        }
        attach_trigger_target_if_needed(&mut ecmd, ctx.slot, "", ctx.node);
        let entity = ecmd.id();
        ctx.visual_registry
            .register_root(ctx.slot, &ctx.node.id, entity);
        let half = match ctx.node.extra_props.get("boundsHalfExtents") {
            Some(TwinPropValue::Vec3(v)) => Vec3::new(v[0].abs(), v[1].abs(), v[2].abs()),
            Some(TwinPropValue::FloatList(v)) if v.len() >= 3 => {
                Vec3::new(v[0].abs() as f32, v[1].abs() as f32, v[2].abs() as f32)
            }
            _ => Vec3::splat(0.5),
        };
        let sz = (half * 2.0 * world_transform.scale.abs()).max(Vec3::splat(0.2));
        ctx.visual_registry.set_world_bounds(
            ctx.slot,
            &ctx.node.id,
            NodeWorldBounds {
                center: world_transform.translation.into(),
                size: sz.into(),
            },
        );
        return;
    }

    let (
        shape,
        radius,
        hemisphere_ratio,
        width,
        height,
        depth,
        subdivisions,
        polygon_points,
        follow_path_rotation,
        receive_decals,
        face_camera,
        skip_shallow_water,
        use_vertex_colors,
        alpha_index,
        reflection_thickness,
        vr_ground,
        heat_distortion,
    ) = match &ctx.node.payload {
        Some(TwinNodePayload::Primitive {
            shape,
            radius,
            hemisphere_ratio,
            width,
            height,
            depth,
            subdivisions,
            polygon_points,
            follow_path_rotation,
            receive_decals,
            face_camera,
            skip_shallow_water,
            use_vertex_colors,
            alpha_index,
            reflection_thickness,
            vr_ground,
            heat_distortion,
            ..
        }) => (
            *shape,
            *radius,
            *hemisphere_ratio,
            *width,
            *height,
            *depth,
            *subdivisions,
            polygon_points.as_slice(),
            *follow_path_rotation,
            *receive_decals,
            *face_camera,
            *skip_shallow_water,
            *use_vertex_colors,
            *alpha_index,
            *reflection_thickness,
            *vr_ground,
            *heat_distortion,
        ),
        _ => (
            TwinPrimitiveShape::Box,
            0.5,
            1.0,
            1.0,
            1.0,
            1.0,
            12,
            &[][..],
            false,
            false,
            TwinFaceCameraMode::None,
            false,
            false,
            0,
            10.0,
            false,
            false,
        ),
    };

    struct PendingMap3dDemInit {
        dem_url: String,
        part: String,
        rings: Vec<Vec<[f32; 2]>>,
        holes: Vec<Vec<Vec<[f32; 2]>>>,
        relief: f32,
        uv_bounds: Option<[f32; 8]>,
        heatmap_points: Vec<f32>,
        heatmap_radius: f32,
        heatmap_opacity: f32,
        batch_packed: Vec<f32>,
        batch_local_xz: Vec<f32>,
    }
    let map_mesh_part = extra_prop_str(ctx.node, "mapMeshPart");
    let map_viz_part = extra_prop_str(ctx.node, "mapVizPart");
    let map3d_skirt_drop = if map_mesh_part == Some("side") {
        let own_lift = extra_prop_f32(ctx.node, "dataLiftY").unwrap_or(0.0);
        let parent_lift = ctx
            .node
            .parent_id
            .as_deref()
            .and_then(|pid| ctx.twin_doc.nodes.iter().find(|n| n.id == pid))
            .and_then(|p| extra_prop_f32(p, "dataLiftY"))
            .unwrap_or(0.0);
        own_lift.max(parent_lift).clamp(0.0, 2.0)
    } else {
        0.0
    };
    let effective_use_vertex_colors =
        use_vertex_colors || extra_prop_bool(ctx.node, "use-vertex-color") == Some(true);
    let is_decal_node = extra_prop_str(ctx.node, "kitPieceType") == Some("decal");
    let requests_mat_wireframe = ctx
        .node
        .material_id
        .as_deref()
        .and_then(|id| ctx.material_map.get(id).copied())
        .is_some_and(crate::materials::pbr_ext::material_requests_wireframe);
    let parametric_cache_uuid = (!matches!(
        map_viz_part,
        Some(
            "ripple" | "ripple-batch" | "bar" | "bar-batch" | "poi-batch" | "holo-base" | "heatmap"
        )
    ) && !(shape == TwinPrimitiveShape::PolygonPlane
        && map_mesh_part.is_some())
        && shape != TwinPrimitiveShape::PolygonPlane
        && polygon_points.is_empty()
        && !effective_use_vertex_colors
        && !requests_mat_wireframe)
        .then(|| {
            parametric_primitive_mesh_uuid(
                shape,
                radius,
                hemisphere_ratio,
                width,
                height,
                depth,
                subdivisions,
            )
        });
    #[allow(clippy::large_enum_variant)]
    enum PrimitiveMeshOrCache {
        CacheUuid(Uuid),
        Built(Mesh),
    }
    let mut pending_map3d_dem: Option<PendingMap3dDemInit> = None;
    let mut pending_ripple_batch: Option<Map3dRippleBatchAnim> = None;
    let mut pending_lift_sync: Option<Map3dBatchLiftSync> = None;
    let mesh_or_cache = if let Some(cache_uuid) = parametric_cache_uuid {
        PrimitiveMeshOrCache::CacheUuid(cache_uuid)
    } else {
        let mut mesh = if map_viz_part == Some("ripple") {
            build_ripple_ring_mesh(0.74, radius.max(0.1), 40)
        } else if map_viz_part == Some("ripple-batch") {
            let packed = extra_prop_float_list(ctx.node, "mapRipplePacked");
            let local_xz = extra_prop_float_list(ctx.node, "mapRippleLocalXZ");
            let region_node_ids = extra_prop_str_list(ctx.node, "mapRippleRegionNodeIds");
            let relief = extra_prop_f32(ctx.node, "mapRelief").unwrap_or(0.0);
            let uv_bounds = extra_prop_uv_bounds(ctx.node);
            let dem_url = extra_prop_str(ctx.node, "mapDemUrl")
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            let max_scale = extra_prop_f32(ctx.node, "mapRippleMaxScale")
                .unwrap_or(3.4)
                .clamp(1.1, 8.0);
            let speed = extra_prop_f32(ctx.node, "mapRippleSpeed")
                .unwrap_or(0.65)
                .clamp(0.1, 3.0);
            let col = extra_prop_str(ctx.node, "mapRippleColor")
                .or_else(|| extra_prop_str(ctx.node, "color"))
                .and_then(parse_hex_color)
                .unwrap_or_else(|| Color::srgb(0.98, 0.75, 0.14));
            let sync_dem_ref = dem_url
                .as_deref()
                .filter(|_| relief > 0.0 && uv_bounds.is_some())
                .and_then(|u| ctx.binary_hub.and_then(|hub| hub.resolve_map3d_dem(u)))
                .and_then(|(w, h_px, rgba)| Map3dDemRef::from_raw(w, h_px, rgba));
            let initial_mesh = build_map3d_ripple_batch_mesh_with_dem_ref(
                &packed,
                &local_xz,
                &[],
                0.0,
                max_scale,
                speed,
                col,
                relief,
                uv_bounds,
                sync_dem_ref,
            );
            pending_ripple_batch = Some(Map3dRippleBatchAnim {
                slot: ctx.slot,
                packed,
                local_xz,
                region_node_ids,
                dem_url,
                uv_bounds,
                relief,
                max_scale,
                speed,
                base_color: col,
            });
            initial_mesh
        } else if map_viz_part == Some("bar") {
            let bar_col = extra_prop_str(ctx.node, "color")
                .and_then(parse_hex_color)
                .unwrap_or_else(|| Color::srgb(0.22, 0.74, 0.97));
            build_map3d_gradient_bar_mesh(
                radius.max(0.04),
                height.max(0.05),
                subdivisions.max(16),
                bar_col,
            )
        } else if map_viz_part == Some("bar-batch") {
            let packed = extra_prop_float_list(ctx.node, "mapBarPacked");
            let local_xz = extra_prop_float_list(ctx.node, "mapBarLocalXZ");
            let region_node_ids = extra_prop_str_list(ctx.node, "mapBarRegionNodeIds");
            if !region_node_ids.is_empty() {
                pending_lift_sync = Some(Map3dBatchLiftSync {
                    slot: ctx.slot,
                    applied_lifts: vec![0.0; region_node_ids.len()],
                    region_node_ids,
                    verts_per_item: 103,
                });
            }
            let relief = extra_prop_f32(ctx.node, "mapRelief").unwrap_or(0.0);
            let uv_bounds = extra_prop_uv_bounds(ctx.node);
            let mut sync_dem_ref: Option<Map3dDemRef<'_>> = None;
            if relief > 0.0
                && uv_bounds.is_some()
                && !local_xz.is_empty()
                && let Some(dem_url) = extra_prop_str(ctx.node, "mapDemUrl")
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            {
                if let Some((w, h_px, rgba)) = ctx
                    .binary_hub
                    .and_then(|hub| hub.resolve_map3d_dem(dem_url))
                    && let Some(view) = Map3dDemRef::from_raw(w, h_px, rgba)
                {
                    sync_dem_ref = Some(view);
                } else {
                    pending_map3d_dem = Some(PendingMap3dDemInit {
                        dem_url: dem_url.to_owned(),
                        part: "bar-batch".to_owned(),
                        rings: Vec::new(),
                        holes: Vec::new(),
                        relief,
                        uv_bounds,
                        heatmap_points: Vec::new(),
                        heatmap_radius: 1.8,
                        heatmap_opacity: 0.82,
                        batch_packed: packed.clone(),
                        batch_local_xz: local_xz.clone(),
                    });
                }
            }
            build_map3d_bar_batch_mesh_with_dem_ref(
                &packed,
                &local_xz,
                relief,
                uv_bounds,
                sync_dem_ref,
            )
        } else if map_viz_part == Some("poi-batch") {
            let packed = extra_prop_float_list(ctx.node, "mapPoiPacked");
            let local_xz = extra_prop_float_list(ctx.node, "mapPoiLocalXZ");
            let region_node_ids = extra_prop_str_list(ctx.node, "mapPoiRegionNodeIds");
            if !region_node_ids.is_empty() {
                pending_lift_sync = Some(Map3dBatchLiftSync {
                    slot: ctx.slot,
                    applied_lifts: vec![0.0; region_node_ids.len()],
                    region_node_ids,
                    verts_per_item: 30,
                });
            }
            let relief = extra_prop_f32(ctx.node, "mapRelief").unwrap_or(0.0);
            let uv_bounds = extra_prop_uv_bounds(ctx.node);
            let mut sync_dem_ref: Option<Map3dDemRef<'_>> = None;
            if relief > 0.0
                && uv_bounds.is_some()
                && !local_xz.is_empty()
                && let Some(dem_url) = extra_prop_str(ctx.node, "mapDemUrl")
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            {
                if let Some((w, h_px, rgba)) = ctx
                    .binary_hub
                    .and_then(|hub| hub.resolve_map3d_dem(dem_url))
                    && let Some(view) = Map3dDemRef::from_raw(w, h_px, rgba)
                {
                    sync_dem_ref = Some(view);
                } else {
                    pending_map3d_dem = Some(PendingMap3dDemInit {
                        dem_url: dem_url.to_owned(),
                        part: "poi-batch".to_owned(),
                        rings: Vec::new(),
                        holes: Vec::new(),
                        relief,
                        uv_bounds,
                        heatmap_points: Vec::new(),
                        heatmap_radius: 1.8,
                        heatmap_opacity: 0.82,
                        batch_packed: packed.clone(),
                        batch_local_xz: local_xz.clone(),
                    });
                }
            }
            build_map3d_poi_batch_mesh_with_dem_ref(
                &packed,
                &local_xz,
                relief,
                uv_bounds,
                sync_dem_ref,
            )
        } else if map_viz_part == Some("holo-base") {
            let holo_col = extra_prop_str(ctx.node, "mapHoloColor")
                .or_else(|| extra_prop_str(ctx.node, "color"))
                .and_then(parse_hex_color)
                .unwrap_or_else(|| Color::srgb(0.22, 0.74, 0.97));
            build_map3d_holo_base_mesh(radius.max(1.5), holo_col)
        } else if map_viz_part == Some("heatmap") {
            let relief = extra_prop_f32(ctx.node, "mapRelief").unwrap_or(0.0);
            let uv_bounds = extra_prop_uv_bounds(ctx.node);
            let heat_pts = extra_prop_float_list(ctx.node, "mapHeatmapPoints");
            let ring_lifts = extra_prop_float_list(ctx.node, "mapHeatmapRingLifts");
            let heat_rad = extra_prop_f32(ctx.node, "mapHeatmapRadius").unwrap_or(1.8);
            let heat_op = extra_prop_f32(ctx.node, "mapHeatmapOpacity").unwrap_or(0.82);
            let mut rings = Vec::new();
            if polygon_points.len() >= 3 {
                rings.push(polygon_points.to_vec());
            }
            rings.extend(extra_prop_extra_polygons(ctx.node));
            let holes = extra_prop_polygon_holes(ctx.node, rings.len());
            let mut sync_dem_ref: Option<Map3dDemRef<'_>> = None;
            if relief > 0.0
                && uv_bounds.is_some()
                && let Some(dem_url) = extra_prop_str(ctx.node, "mapDemUrl")
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            {
                if let Some((w, h_px, rgba)) = ctx
                    .binary_hub
                    .and_then(|hub| hub.resolve_map3d_dem(dem_url))
                    && let Some(view) = Map3dDemRef::from_raw(w, h_px, rgba)
                {
                    sync_dem_ref = Some(view);
                } else {
                    pending_map3d_dem = Some(PendingMap3dDemInit {
                        dem_url: dem_url.to_owned(),
                        part: "heatmap".to_owned(),
                        rings: rings.clone(),
                        holes: holes.clone(),
                        relief,
                        uv_bounds,
                        heatmap_points: heat_pts.clone(),
                        heatmap_radius: heat_rad,
                        heatmap_opacity: heat_op,
                        batch_packed: ring_lifts.clone(),
                        batch_local_xz: Vec::new(),
                    });
                }
            }
            build_map3d_heatmap_mesh_with_lifts_and_dem_ref(
                &rings,
                &holes,
                &ring_lifts,
                &heat_pts,
                heat_rad,
                heat_op,
                height,
                relief,
                uv_bounds,
                sync_dem_ref,
            )
        } else if shape == TwinPrimitiveShape::PolygonPlane
            && let Some(part) = map_mesh_part
        {
            let relief = extra_prop_f32(ctx.node, "mapRelief").unwrap_or(0.0);
            let uv_bounds = extra_prop_uv_bounds(ctx.node);
            let mut rings = Vec::new();
            if polygon_points.len() >= 3 {
                rings.push(polygon_points.to_vec());
            }
            rings.extend(extra_prop_extra_polygons(ctx.node));
            let holes = extra_prop_polygon_holes(ctx.node, rings.len());
            let mut sync_dem_ref: Option<Map3dDemRef<'_>> = None;
            if relief > 0.0
                && uv_bounds.is_some()
                && matches!(part, "surface" | "side" | "border")
                && let Some(dem_url) = extra_prop_str(ctx.node, "mapDemUrl")
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            {
                if let Some((w, h, rgba)) = ctx
                    .binary_hub
                    .and_then(|hub| hub.resolve_map3d_dem(dem_url))
                    && let Some(view) = Map3dDemRef::from_raw(w, h, rgba)
                {
                    sync_dem_ref = Some(view);
                } else {
                    pending_map3d_dem = Some(PendingMap3dDemInit {
                        dem_url: dem_url.to_owned(),
                        part: part.to_owned(),
                        rings: rings.clone(),
                        holes: holes.clone(),
                        relief,
                        uv_bounds,
                        heatmap_points: Vec::new(),
                        heatmap_radius: 1.8,
                        heatmap_opacity: 0.82,
                        batch_packed: Vec::new(),
                        batch_local_xz: Vec::new(),
                    });
                }
            }
            build_map3d_polygon_mesh_with_holes_and_dem_ref(
                part,
                &rings,
                &holes,
                height,
                map3d_skirt_drop,
                relief,
                uv_bounds,
                sync_dem_ref,
                width,
                depth,
            )
        } else if shape == TwinPrimitiveShape::CurvedPatch && polygon_points.len() >= 2 {
            let point_ys = extra_prop_polygon_point_ys(ctx.node, polygon_points.len());
            let pts_3d: Vec<[f32; 3]> = polygon_points
                .iter()
                .enumerate()
                .map(|(i, pt)| {
                    let y = point_ys
                        .as_deref()
                        .and_then(|ys| ys.get(i).copied())
                        .unwrap_or(0.0);
                    [pt[0], y, pt[1]]
                })
                .collect();
            let raw_widths = extra_prop_float_list(ctx.node, "widths");
            let widths_opt = (!raw_widths.is_empty()).then_some(raw_widths.as_slice());
            let default_w = if width.is_finite() && width > 0.25 {
                width.abs().clamp(0.5, 500.0)
            } else {
                3.0
            };
            let ratio = extra_prop_f32(ctx.node, "widthRatio")
                .or_else(|| extra_prop_f32(ctx.node, "width-scale"))
                .filter(|v| v.is_finite() && *v > 0.01)
                .unwrap_or(1.0);
            let width_scale = widths_opt
                .map(|ws| {
                    let mean = (ws.iter().copied().sum::<f32>() / ws.len() as f32).max(0.5);
                    ((ratio * 3.0) / mean).clamp(0.05, 20.0)
                })
                .unwrap_or(1.0);
            let patch_w = if widths_opt.is_some() {
                3.0
            } else {
                (default_w * ratio).clamp(0.5, 500.0)
            };
            let smoothness = extra_prop_f32(ctx.node, "smoothness")
                .or_else(|| extra_prop_f32(ctx.node, "smooth"))
                .unwrap_or(0.5);
            let closed = extra_prop_bool(ctx.node, "closed")
                .or_else(|| extra_prop_bool(ctx.node, "close"))
                .unwrap_or(false);
            crate::materials::water::build_river_ribbon_mesh_with_widths(
                &pts_3d,
                widths_opt,
                patch_w,
                width_scale,
                smoothness,
                subdivisions.clamp(4, 32),
                closed,
            )
        } else if shape == TwinPrimitiveShape::PolygonPlane && polygon_points.len() >= 3 {
            let point_ys = extra_prop_polygon_point_ys(ctx.node, polygon_points.len());
            build_polygon_plane_mesh_with_y(polygon_points, point_ys.as_deref(), width, depth)
        } else {
            build_primitive_mesh(
                shape,
                radius,
                hemisphere_ratio,
                width,
                height,
                depth,
                subdivisions,
                polygon_points,
            )
        };
        if effective_use_vertex_colors {
            let vertex_tint = extra_prop_str(ctx.node, "vertex-color")
                .or_else(|| extra_prop_str(ctx.node, "vertexColor"))
                .and_then(parse_hex_color);
            apply_vertex_colors(&mut mesh, vertex_tint);
        }

        if requests_mat_wireframe
            && let Some(wire_mesh) = crate::shading::build_wireframe_edges_mesh(&mesh)
        {
            mesh = wire_mesh;
        }
        PrimitiveMeshOrCache::Built(mesh)
    };

    let local_scale = sanitized_node_scale(ctx.node.scale);
    let mut local_transform = ctx.local_transform;
    local_transform.scale = local_scale;
    let mut world_transform = ctx.world_transform;
    world_transform.scale *= local_scale;

    let mut suppress_target_decal = false;
    let decal_target_id = is_decal_node
        .then(|| extra_prop_str(ctx.node, "targetMeshId"))
        .flatten()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    if let Some(target_id) = decal_target_id.as_deref()
        && let Some(target_node) = ctx.twin_doc.nodes.iter().find(|n| n.id == target_id)
    {
        let target_payload_receive = match &target_node.payload {
            Some(TwinNodePayload::Primitive { receive_decals, .. }) => *receive_decals,
            _ => true,
        };
        let target_accepts_decals = inherited_prim_prop_bool_opt(
            ctx.twin_doc,
            target_node,
            &[
                "receive-decal",
                "receiveDecal",
                "receiveDecals",
                "receive_decals",
            ],
        )
        .unwrap_or(target_payload_receive);
        if !target_accepts_decals {
            suppress_target_decal = true;
        }
        let target_pos = Vec3::from_array(target_node.position);
        let target_rot = Quat::from_euler(
            EulerRot::YXZ,
            target_node.rotation_deg[1].to_radians(),
            target_node.rotation_deg[0].to_radians(),
            target_node.rotation_deg[2].to_radians(),
        );
        let target_scale = sanitized_node_scale(target_node.scale);
        let target_tf = Transform {
            translation: if target_pos.is_finite() {
                target_pos
            } else {
                Vec3::ZERO
            },
            rotation: if target_rot.is_finite() {
                target_rot
            } else {
                Quat::IDENTITY
            },
            scale: target_scale,
        };
        let composed = target_tf * local_transform;
        local_transform = composed;
        world_transform = composed;
    }

    let (aabb, mesh_handle) = match mesh_or_cache {
        PrimitiveMeshOrCache::CacheUuid(cache_uuid) => {
            let cache_id = AssetId::Uuid { uuid: cache_uuid };
            let aabb = if let Some(existing) = ctx.meshes.get(cache_id) {
                existing.get_aabb()
            } else {
                let built = build_primitive_mesh(
                    shape,
                    radius,
                    hemisphere_ratio,
                    width,
                    height,
                    depth,
                    subdivisions,
                    polygon_points,
                );
                let aabb = built.get_aabb();
                let _ = ctx.meshes.insert(cache_id, built);
                aabb
            };
            (aabb, Handle::Uuid(cache_uuid, PhantomData))
        }
        PrimitiveMeshOrCache::Built(mesh) => (mesh.get_aabb(), ctx.meshes.add(mesh)),
    };
    let mesh_handle_for_dem = mesh_handle.clone();

    let mat_input = MaterialResolveInput {
        node: ctx.node,
        material_map: ctx.material_map,
        is_night: ctx.is_night,
        weather_mods: ctx.weather_mods,
        selected: ctx.selected,
        hovered: ctx.hovered,
        binary_hub: ctx.binary_hub,
    };
    let mat = resolve_node_material(&mat_input, ctx.materials);
    if is_decal_node && let Some(mut m) = ctx.materials.get_mut(&mat) {
        m.depth_bias = m.depth_bias.max(2.0);
    }
    if (map_mesh_part.is_some()
        || (shape == TwinPrimitiveShape::CurvedPatch && polygon_points.len() >= 2))
        && let Some(mut m) = ctx.materials.get_mut(&mat)
    {
        m.cull_mode = None;
        m.double_sided = true;
    }
    let ripple_base_color = if map_viz_part == Some("ripple") {
        let col = extra_prop_str(ctx.node, "mapRippleColor")
            .or_else(|| extra_prop_str(ctx.node, "color"))
            .and_then(parse_hex_color)
            .unwrap_or_else(|| Color::srgb(0.98, 0.75, 0.14));
        if let Some(mut m) = ctx.materials.get_mut(&mat) {
            let lin = col.to_linear();
            m.base_color = col.with_alpha(0.85);
            m.emissive = LinearRgba::new(lin.red * 2.2, lin.green * 2.2, lin.blue * 2.2, 1.0);
            m.unlit = true;
            m.alpha_mode = AlphaMode::Blend;
            m.double_sided = true;
            m.cull_mode = None;
        }
        Some(col)
    } else {
        if matches!(
            map_viz_part,
            Some("bar" | "bar-batch" | "poi-batch" | "ripple-batch" | "heatmap" | "holo-base")
        ) && let Some(mut m) = ctx.materials.get_mut(&mat)
        {
            m.base_color = Color::WHITE;
            m.emissive = LinearRgba::BLACK;
            m.unlit = true;
            m.alpha_mode = AlphaMode::Blend;
            m.double_sided = true;
            m.cull_mode = None;
        } else if map_viz_part == Some("bar-cap")
            && let Some(mut m) = ctx.materials.get_mut(&mat)
        {
            let lin = m.base_color.to_linear();
            m.emissive = LinearRgba::new(lin.red * 1.6, lin.green * 1.6, lin.blue * 1.6, 1.0);
            m.perceptual_roughness = 0.25;
            m.metallic = 0.2;
        }
        None
    };
    let eff_receive_ao_area = inherited_prim_prop_bool_opt(
        ctx.twin_doc,
        ctx.node,
        &[
            "receive-ao-area",
            "receiveAoArea",
            "receive-ao-region",
            "receiveAoRegion",
        ],
    )
    .unwrap_or(true);
    let eff_receive_decals = !is_decal_node
        && inherited_prim_prop_bool_opt(
            ctx.twin_doc,
            ctx.node,
            &[
                "receive-decal",
                "receiveDecal",
                "receiveDecals",
                "receive_decals",
            ],
        )
        .unwrap_or(receive_decals);
    let mut pbr_ext_upgrade = if map_viz_part.is_some() {
        None
    } else {
        build_pending_pbr_ext_upgrade(ctx.slot, &mat_input, &[])
    };
    if let Some(up) = pbr_ext_upgrade.as_mut() {
        if !eff_receive_ao_area {
            up.extension.uniforms.params1.z = 0.0;
        }
        up.extension.uniforms.decal_meta.x = if eff_receive_decals { 1.0 } else { 0.0 };
    }

    // Flip cull_mode if outer scale determinant is negative (single/triple negative axis mirror).
    if world_transform.scale.x * world_transform.scale.y * world_transform.scale.z < 0.0
        && let Some(mut m) = ctx.materials.get_mut(&mat)
    {
        m.cull_mode = match m.cull_mode {
            Some(bevy::render::render_resource::Face::Back) => {
                Some(bevy::render::render_resource::Face::Front)
            }
            Some(bevy::render::render_resource::Face::Front) => {
                Some(bevy::render::render_resource::Face::Back)
            }
            None => None,
        };
    }

    let clip_target = resolve_valid_primitive_clipping_target(ctx.node, &ctx.twin_doc.nodes);
    let is_invisible_cutter = clip_target.is_some() && ctx.node.opacity <= 0.001;
    let is_authoring_hidden = extra_prop_bool(ctx.node, "surfaceAuthoringHidden") == Some(true);
    let visibility =
        if is_invisible_cutter || suppress_target_decal || is_authoring_hidden || !ctx.node.visible
        {
            Visibility::Hidden
        } else {
            Visibility::Inherited
        };

    let mut ecmd = ctx.commands.spawn((
        Mesh3d(mesh_handle),
        MeshMaterial3d(mat.clone()),
        local_transform,
        visibility,
        ctx.render_layer.clone(),
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: true,
        },
        ClipLeafTarget {
            slot: ctx.slot,
            node_id: ctx.node.id.clone(),
        },
        PrimitiveMeta {
            follow_path_rotation,
            receive_decals: eff_receive_decals,
            skip_shallow_water,
            use_vertex_colors,
            alpha_index,
            reflection_thickness,
            vr_ground,
            heat_distortion,
        },
    ));
    if is_decal_node && !suppress_target_decal {
        let texture_url = extra_prop_str(ctx.node, "decalTextureUrl")
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or_else(|| {
                ctx.node
                    .material_id
                    .as_deref()
                    .and_then(|id| ctx.material_map.get(id))
                    .and_then(|m| m.pbr.as_ref())
                    .and_then(|p| p.albedo_texture_url.clone())
            })
            .unwrap_or_default();
        if !texture_url.is_empty() {
            let decal_opacity = extra_prop_f32(ctx.node, "decalOpacity")
                .map_or(ctx.node.opacity, |pct| pct / 100.0)
                .clamp(0.0, 1.0);
            let box_size = Vec3::new(width.max(0.1), height.max(1.6), depth.max(0.1));
            let world_box_size = (box_size * world_transform.scale.abs()).max(Vec3::splat(0.05));
            let world_from_box = Mat4::from_scale_rotation_translation(
                world_box_size,
                world_transform.rotation,
                world_transform.translation,
            );
            ecmd.insert(DecalProjectorVolume {
                slot: ctx.slot,
                node_id: ctx.node.id.clone(),
                target_mesh_id: decal_target_id,
                texture_url,
                opacity: decal_opacity,
                box_size,
                fallback_box_from_world: world_from_box.inverse(),
                fallback_center: world_transform.translation,
                bounding_radius: (world_box_size * 0.5).length(),
            });
        }
    }

    if let Some(parent) = ctx.parent_entity {
        ecmd.insert(ChildOf(parent));
    }
    if extra_prop_bool(ctx.node, "always-render") == Some(true)
        || extra_prop_bool(ctx.node, "alwaysRender") == Some(true)
    {
        ecmd.insert(NoFrustumCulling);
    }

    // E1: ground/Plane at Y <= 0.5, glowing map borders/halos, or !cast_shadows must not cast shadow moire.
    let is_ground_plane = shape == TwinPrimitiveShape::Plane
        && (extra_prop_str(ctx.node, "kitPieceType") == Some("ground")
            || ctx.node.position[1] <= 0.5);
    let is_map3d_luminous_overlay =
        matches!(map_mesh_part, Some("border" | "glow")) || map_viz_part.is_some();
    if is_ground_plane || is_map3d_luminous_overlay || should_suppress_shadow_casting(ctx.node) {
        ecmd.insert(NotShadowCaster);
    }
    if !ctx.node.receive_shadows
        || matches!(map_mesh_part, Some("border" | "glow"))
        || map_viz_part.is_some()
    {
        ecmd.insert(NotShadowReceiver);
    }
    if map_viz_part == Some("holo-base") {
        let spin_speed = extra_prop_f32(ctx.node, "mapHoloSpinSpeed")
            .unwrap_or(0.22)
            .clamp(0.0, 3.0);
        ecmd.insert(super::Map3dHoloBaseSpin {
            speed_rad: spin_speed,
        });
    }
    if let Some(ripple_col) = ripple_base_color {
        ecmd.insert(super::Map3dRegionRippleAnim {
            base_scale: local_scale.x.max(0.1),
            max_scale: extra_prop_f32(ctx.node, "mapRippleMaxScale")
                .unwrap_or(3.2)
                .clamp(1.1, 8.0),
            phase: extra_prop_f32(ctx.node, "mapRipplePhase")
                .unwrap_or(0.0)
                .rem_euclid(1.0),
            speed: extra_prop_f32(ctx.node, "mapRippleSpeed")
                .unwrap_or(0.65)
                .clamp(0.1, 3.0),
            base_color: ripple_col,
        });
    }
    if let Some(ripple_batch) = pending_ripple_batch {
        ecmd.insert(ripple_batch);
    }
    if let Some(lift_sync) = pending_lift_sync {
        ecmd.insert(lift_sync);
    }
    if let Some(init) = pending_map3d_dem {
        ecmd.insert(PendingMap3dDemMesh {
            dem_url: init.dem_url,
            part: init.part,
            rings: init.rings,
            holes: init.holes,
            height,
            skirt_drop: map3d_skirt_drop,
            relief: init.relief,
            uv_bounds: init.uv_bounds,
            fallback_w: width,
            fallback_d: depth,
            mesh_handle: mesh_handle_for_dem,
            heatmap_points: init.heatmap_points,
            heatmap_radius: init.heatmap_radius,
            heatmap_opacity: init.heatmap_opacity,
            batch_packed: init.batch_packed,
            batch_local_xz: init.batch_local_xz,
            applied: false,
        });
    }
    if let Some(part) = map_mesh_part
        && matches!(part, "surface" | "side" | "border")
    {
        let parent_group = ctx
            .node
            .parent_id
            .as_deref()
            .and_then(|pid| ctx.twin_doc.nodes.iter().find(|n| n.id == pid))
            .filter(|p| {
                p.kind == digitaltwin_scene::TwinNodeKind::TransformGroup
                    && p.extra_props.contains_key("mapSubRegionName")
            });
        let region_group_id = parent_group
            .map(|p| p.id.clone())
            .unwrap_or_else(|| ctx.node.id.clone());
        let mut hl_on = ctx.node.highlight_on_pick
            || extra_prop_bool(ctx.node, "highlight-on-pick") == Some(true);
        let mut hl_color = ctx
            .node
            .highlight_color
            .as_deref()
            .or_else(|| extra_prop_str(ctx.node, "highlight-color"))
            .and_then(parse_hex_color);
        let mut border_flow_speed = 0.0_f32;
        let mut cur_anc = ctx
            .node
            .parent_id
            .as_deref()
            .and_then(|pid| ctx.twin_doc.nodes.iter().find(|n| n.id == pid));
        for _ in 0..8 {
            let Some(anc) = cur_anc else {
                break;
            };
            if !hl_on
                && (anc.highlight_on_pick
                    || extra_prop_bool(anc, "highlight-on-pick") == Some(true))
            {
                hl_on = true;
            }
            if hl_color.is_none() {
                hl_color = anc
                    .highlight_color
                    .as_deref()
                    .or_else(|| extra_prop_str(anc, "highlight-color"))
                    .and_then(parse_hex_color);
            }
            if matches!(
                anc.extra_props.get("isMap3d"),
                Some(TwinPropValue::Bool(true))
            ) {
                if part == "border"
                    && extra_prop_bool(anc, "regionVizBorderFlowEnabled") == Some(true)
                {
                    border_flow_speed = extra_prop_f32(anc, "regionVizBorderFlowSpeed")
                        .unwrap_or(1.1)
                        .clamp(0.1, 5.0);
                }
                break;
            }
            cur_anc = anc
                .parent_id
                .as_deref()
                .filter(|p| *p != anc.id)
                .and_then(|pid| ctx.twin_doc.nodes.iter().find(|n| n.id == pid));
        }
        let (base_color, base_emissive) = ctx
            .materials
            .get(&mat)
            .map_or((Color::WHITE, LinearRgba::BLACK), |m| {
                (m.base_color, m.emissive)
            });
        ecmd.insert(super::Map3dRegionVisualPart {
            slot: ctx.slot,
            node_id: ctx.node.id.clone(),
            region_group_id,
            part: part.to_owned(),
            base_color,
            base_emissive,
            highlight_on_pick: hl_on,
            highlight_color: hl_color,
            border_flow_speed,
            border_flow_bound: false,
            applied_state: u8::MAX,
            applied_mat_kind: 0,
        });
    }

    let billboard = resolve_billboard_mode(ctx.node, face_camera);
    if billboard != TwinFaceCameraMode::None {
        ecmd.insert(BillboardMode {
            slot: ctx.slot,
            mode: billboard,
        });
    }

    if let Some(target_id) = clip_target {
        ecmd.insert(ClipPlaneCutter {
            slot: ctx.slot,
            target_node_id: target_id,
            local_normal: Vec3::Y,
            local_offset: 0.0,
        });
    }

    if let Some(mut room) = parse_room_volume(ctx.node, local_scale) {
        room.slot = ctx.slot;
        ecmd.insert(room);
    }
    if let Some(phys) = crate::models::physics::parse_model_physics_body(
        ctx.slot,
        ctx.node,
        local_transform.translation,
        local_scale,
        ctx.selected
            || ctx
                .visual_registry
                .is_selected_in_editor(ctx.slot, &ctx.node.id),
    ) {
        ecmd.insert(phys);
    }
    if let Some(pbr_up) = pbr_ext_upgrade {
        ecmd.insert(pbr_up);
    }
    let resolved_alpha_index = resolve_node_alpha_index(ctx.node, alpha_index);
    if resolved_alpha_index != 0 {
        ecmd.insert(AlphaIndexSortOrder(resolved_alpha_index));
    }
    attach_trigger_target_if_needed(&mut ecmd, ctx.slot, "", ctx.node);

    let entity = ecmd.id();
    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, entity);
    ctx.visual_registry
        .register_material(ctx.slot, &ctx.node.id, mat);
    if shape == TwinPrimitiveShape::Box
        && let Some(preset) = legacy_prefab_preset(ctx.node)
    {
        spawn_legacy_prefab_details(
            ctx.slot,
            ctx.render_layer.clone(),
            &ctx.node.id,
            preset,
            Vec3::new(width, height, depth),
            entity,
            ctx.commands,
            ctx.meshes,
            ctx.materials,
            ctx.visual_registry,
        );
    }

    let bounds = compute_primitive_world_bounds(aabb, width, height, depth, world_transform);
    ctx.visual_registry
        .set_world_bounds(ctx.slot, &ctx.node.id, bounds);
}

#[must_use]
pub(crate) fn compute_primitive_world_bounds(
    aabb: Option<bevy::camera::primitives::Aabb>,
    width: f32,
    height: f32,
    depth: f32,
    world_transform: Transform,
) -> NodeWorldBounds {
    let (center, size) = if let Some(b) = aabb {
        let local_c = Vec3::from(b.center);
        let world_c = world_transform.transform_point(local_c);
        let rot_mat = Mat3::from_quat(world_transform.rotation).abs();
        let half = rot_mat * (Vec3::from(b.half_extents) * world_transform.scale.abs());
        (
            world_c.into(),
            [
                (half.x * 2.0).max(0.05),
                (half.y * 2.0).max(0.05),
                (half.z * 2.0).max(0.05),
            ],
        )
    } else {
        let rot_mat = Mat3::from_quat(world_transform.rotation).abs();
        let half = rot_mat
            * Vec3::new(
                width * world_transform.scale.x.abs() * 0.5,
                height * world_transform.scale.y.abs() * 0.5,
                depth * world_transform.scale.z.abs() * 0.5,
            );
        (
            world_transform.translation.into(),
            [
                (half.x * 2.0).max(0.05),
                (half.y * 2.0).max(0.05),
                (half.z * 2.0).max(0.05),
            ],
        )
    };
    NodeWorldBounds { center, size }
}

/// Updates [`BillboardMode`] entities to face the active slot `Camera3d` (`Always` or `VerticalOnly`).
#[allow(clippy::type_complexity)]
pub fn update_billboards(
    cameras: Query<(&Camera, &GlobalTransform, Option<&RenderLayers>), With<Camera3d>>,
    mut billboards: Query<
        (
            &BillboardMode,
            &GlobalTransform,
            &mut Transform,
            Option<&ChildOf>,
        ),
        Without<Camera3d>,
    >,
    parent_gt_q: Query<&GlobalTransform, Without<Camera3d>>,
) {
    if billboards.is_empty() {
        return;
    }
    let mut active_slots = HashSet::new();
    for (bb, _, _, _) in &billboards {
        active_slots.insert(bb.slot);
    }
    let mut cam_pos_by_slot: HashMap<usize, Vec3> = HashMap::new();
    for (cam, gt, layers) in &cameras {
        if !cam.is_active {
            continue;
        }
        if let Some(rl) = layers {
            for &slot in &active_slots {
                if rl.intersects(&RenderLayers::layer(slot)) {
                    cam_pos_by_slot.insert(slot, gt.translation());
                }
            }
        } else if active_slots.len() == 1
            && let Some(&slot) = active_slots.iter().next()
        {
            cam_pos_by_slot.insert(slot, gt.translation());
        }
    }

    for (bb, gt, mut tf, child_of) in &mut billboards {
        let Some(&cam_pos) = cam_pos_by_slot.get(&bb.slot) else {
            continue;
        };
        let pos = gt.translation();
        let target = match bb.mode {
            TwinFaceCameraMode::None => continue,
            TwinFaceCameraMode::VerticalOnly => Vec3::new(cam_pos.x, pos.y, cam_pos.z),
            TwinFaceCameraMode::Always => cam_pos,
        };
        let dir = target - pos;
        let dir_norm = dir.normalize_or_zero();
        if dir_norm.length_squared() < 1e-6 {
            continue;
        }
        let up = if dir_norm.dot(Vec3::Y).abs() > 0.999 {
            Vec3::Z
        } else {
            Vec3::Y
        };
        let world_look = Transform::from_translation(pos).looking_at(target, up);
        let local_rot = if let Some(parent_link) = child_of
            && let Ok(parent_gt) = parent_gt_q.get(parent_link.parent())
        {
            let parent_rot = parent_gt.to_scale_rotation_translation().1;
            if parent_rot.is_finite() {
                parent_rot.inverse() * world_look.rotation
            } else {
                world_look.rotation
            }
        } else {
            world_look.rotation
        };
        if local_rot.is_finite() && tf.rotation.angle_between(local_rot) > 1e-5 {
            tf.rotation = local_rot;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        BillboardMode, build_primitive_mesh, resolve_billboard_mode, sanitized_node_scale,
        update_billboards,
    };
    use bevy::{
        camera::{primitives::MeshAabb, visibility::RenderLayers},
        prelude::*,
    };
    use digitaltwin_scene::{
        TwinFaceCameraMode, TwinNodeKind, TwinPrimitiveShape, TwinPropValue, TwinSceneNode,
    };

    #[test]
    fn builds_all_seven_primitive_shapes_with_valid_aabbs() {
        let shapes = [
            TwinPrimitiveShape::Box,
            TwinPrimitiveShape::Sphere,
            TwinPrimitiveShape::Plane,
            TwinPrimitiveShape::Cylinder,
            TwinPrimitiveShape::Cone,
            TwinPrimitiveShape::PolygonPlane,
            TwinPrimitiveShape::CurvedPatch,
        ];
        let poly = [[0.0, 0.0], [4.0, 0.0], [4.0, 3.0], [0.0, 3.0]];
        for shape in shapes {
            let mesh = build_primitive_mesh(shape, 1.5, 1.0, 4.0, 2.0, 3.0, 12, &poly);
            assert!(mesh.count_vertices() >= 3, "{shape:?} missing vertices");
            assert!(mesh.get_aabb().is_some(), "{shape:?} missing AABB");
        }
    }

    #[test]
    fn hemisphere_ratio_truncates_sphere_and_polygon_uses_earcutr() {
        let hemi =
            build_primitive_mesh(TwinPrimitiveShape::Sphere, 2.0, 0.5, 1.0, 1.0, 1.0, 12, &[]);
        let aabb = hemi.get_aabb().expect("hemisphere AABB");
        // Upper hemisphere sits in Y in [0, 2] -> center.y ~ 1.0, half_extents.y ~ 1.0.
        assert!(aabb.center.y > 0.7 && aabb.center.y < 1.3);
        assert!(aabb.half_extents.y <= 1.05);

        let concave = [[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [2.0, 1.5], [0.0, 4.0]];
        let poly_mesh = build_primitive_mesh(
            TwinPrimitiveShape::PolygonPlane,
            1.0,
            1.0,
            1.0,
            1.0,
            1.0,
            1,
            &concave,
        );
        assert_eq!(poly_mesh.count_vertices(), 5);
        assert_eq!(
            poly_mesh.indices().expect("earcut indices").len(),
            9,
            "5-gon earcut produces 3 triangles = 9 indices"
        );
    }

    #[test]
    fn billboard_modes_and_negative_scale_sanitization() {
        let mut node = TwinSceneNode {
            kind: TwinNodeKind::Primitive,
            ..TwinSceneNode::default()
        };
        node.extra_props
            .insert("billboard".to_owned(), TwinPropValue::Str("2".to_owned()));
        assert_eq!(
            resolve_billboard_mode(&node, TwinFaceCameraMode::None),
            TwinFaceCameraMode::VerticalOnly
        );

        let neg = sanitized_node_scale([-1.0, 3.2, -1.0]);
        assert_eq!(neg, Vec3::new(-1.0, 3.2, -1.0));

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.add_systems(Update, update_billboards);
        app.world_mut().spawn((
            Camera3d::default(),
            Camera::default(),
            GlobalTransform::from_translation(Vec3::new(10.0, 5.0, 0.0)),
            RenderLayers::layer(0),
        ));
        let bb_e = app
            .world_mut()
            .spawn((
                BillboardMode {
                    slot: 0,
                    mode: TwinFaceCameraMode::VerticalOnly,
                },
                Transform::default(),
                GlobalTransform::default(),
            ))
            .id();
        app.update();
        let rot = app
            .world()
            .entity(bb_e)
            .get::<Transform>()
            .expect("tf")
            .rotation;
        let forward = rot * Vec3::NEG_Z;
        assert!(forward.x > 0.9 && forward.y.abs() < 1e-4);

        // Overhead collinear +Y camera and rotated parent TransformGroup
        let mut app2 = App::new();
        app2.add_plugins((MinimalPlugins, TransformPlugin));
        app2.add_systems(Update, update_billboards);
        app2.world_mut().spawn((
            Camera3d::default(),
            Camera::default(),
            Transform::from_translation(Vec3::new(0.0, 10.0, 0.0)),
            GlobalTransform::from_translation(Vec3::new(0.0, 10.0, 0.0)),
            RenderLayers::layer(0),
        ));
        let overhead_bb = app2
            .world_mut()
            .spawn((
                BillboardMode {
                    slot: 0,
                    mode: TwinFaceCameraMode::Always,
                },
                Transform::default(),
                GlobalTransform::default(),
            ))
            .id();
        app2.update();
        let overhead_rot = app2
            .world()
            .entity(overhead_bb)
            .get::<Transform>()
            .expect("tf")
            .rotation;
        assert!(overhead_rot.is_finite());

        // Nested under a 90-degree Y-rotated parent facing camera at (0, 0, 10)
        app2.world_mut().spawn((
            Camera3d::default(),
            Camera::default(),
            Transform::from_translation(Vec3::new(0.0, 0.0, 10.0)),
            GlobalTransform::from_translation(Vec3::new(0.0, 0.0, 10.0)),
            RenderLayers::layer(1),
        ));
        let parent_rot = Quat::from_rotation_y(std::f32::consts::FRAC_PI_2);
        let parent_e = app2
            .world_mut()
            .spawn((
                Transform::from_rotation(parent_rot),
                GlobalTransform::from(Transform::from_rotation(parent_rot)),
            ))
            .id();
        let child_bb = app2
            .world_mut()
            .spawn((
                BillboardMode {
                    slot: 1,
                    mode: TwinFaceCameraMode::Always,
                },
                Transform::default(),
                GlobalTransform::default(),
                ChildOf(parent_e),
            ))
            .id();
        app2.update();
        app2.update();
        let world_forward = app2
            .world()
            .entity(child_bb)
            .get::<GlobalTransform>()
            .expect("gt")
            .forward();
        assert!(
            world_forward.z > 0.9,
            "expected world forward toward +Z camera, got {world_forward:?}"
        );
    }

    #[test]
    fn primitive_alpha_index_attaches_sort_order_without_mutating_material_depth_bias() {
        use bevy::platform::collections::HashMap;

        use crate::{
            env::SlotSurfaceModifiers, materials::AlphaIndexSortOrder,
            registry::NodeVisualRegistry, scene3d::NodeSpawnContext,
        };
        use digitaltwin_scene::{
            TwinMaterialDef, TwinMaterialKind, TwinNodePayload, TwinPbrMaterialConfig,
            TwinSceneDocument, TwinTransparencyMode,
        };

        let mut world = World::new();
        let mut meshes = Assets::<Mesh>::default();
        let mut materials = Assets::<StandardMaterial>::default();
        let mut reg = NodeVisualRegistry::default();

        let mat_blend = TwinMaterialDef {
            id: "mat-blend".to_owned(),
            name: "Blend".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                transparency_mode: TwinTransparencyMode::AlphaBlend,
                alpha: 0.6,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };
        let mat_offset = TwinMaterialDef {
            id: "mat-offset".to_owned(),
            name: "Offset".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                transparency_mode: TwinTransparencyMode::AlphaBlend,
                alpha: 0.6,
                depth_offset: 2.5,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };
        let mut mat_map = HashMap::new();
        mat_map.insert(mat_blend.id.as_str(), &mat_blend);
        mat_map.insert(mat_offset.id.as_str(), &mat_offset);
        let doc = TwinSceneDocument::default();

        let mk_plane = |id: &str, pos: [f32; 3], mat_id: &str, alpha_index: i32| TwinSceneNode {
            id: id.to_owned(),
            kind: TwinNodeKind::Primitive,
            position: pos,
            material_id: Some(mat_id.to_owned()),
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Plane,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: 6.0,
                height: 0.1,
                depth: 6.0,
                subdivisions: 1,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index,
                reflection_thickness: 10.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: None,
            }),
            ..TwinSceneNode::default()
        };

        let n0 = mk_plane("p0", [0.0, 0.05, 0.0], "mat-blend", 1);
        let n1 = mk_plane("p1", [2.0, 0.05, 0.05], "mat-blend", 10);
        let n2 = mk_plane("p2", [2.0, 0.05, 0.05], "mat-blend", 0);
        let n3 = mk_plane("p3", [0.0, 0.05, 0.0], "mat-offset", 5);

        let mut queue = bevy::ecs::world::CommandQueue::default();
        {
            let mut commands = Commands::new(&mut queue, &world);
            for node in [&n0, &n1, &n2, &n3] {
                let mut ctx = NodeSpawnContext {
                    slot: 0,
                    render_layer: RenderLayers::layer(0),
                    node,
                    twin_doc: &doc,
                    material_map: &mat_map,
                    parent_entity: None,
                    local_transform: Transform::from_translation(Vec3::from_array(node.position)),
                    world_transform: Transform::from_translation(Vec3::from_array(node.position)),
                    is_night: false,
                    plot_scale: 1.0,
                    weather_mods: SlotSurfaceModifiers::default(),
                    selected: false,
                    hovered: false,
                    commands: &mut commands,
                    meshes: &mut meshes,
                    materials: &mut materials,
                    binary_hub: None,
                    visual_registry: &mut reg,
                    fx_diagnostics: None,
                };
                super::spawn_primitive_node(&mut ctx);
            }
        }
        queue.apply(&mut world);

        let e0 = reg.get(0, "p0").and_then(|r| r.root_entity).expect("e0");
        let e1 = reg.get(0, "p1").and_then(|r| r.root_entity).expect("e1");
        let e2 = reg.get(0, "p2").and_then(|r| r.root_entity).expect("e2");
        let e3 = reg.get(0, "p3").and_then(|r| r.root_entity).expect("e3");

        assert_eq!(
            world.entity(e0).get::<AlphaIndexSortOrder>(),
            Some(&AlphaIndexSortOrder(1))
        );
        assert_eq!(
            world.entity(e1).get::<AlphaIndexSortOrder>(),
            Some(&AlphaIndexSortOrder(10))
        );
        assert!(world.entity(e2).get::<AlphaIndexSortOrder>().is_none());
        assert_eq!(
            world.entity(e3).get::<AlphaIndexSortOrder>(),
            Some(&AlphaIndexSortOrder(5))
        );

        // StandardMaterial::depth_bias (wgpu::DepthBiasState::constant) stays strictly for pbr.depth_offset.
        for (id, expected_bias) in [("p0", 0.0), ("p1", 0.0), ("p2", 0.0), ("p3", 2.5)] {
            let bias = materials
                .get(
                    reg.get(0, id)
                        .and_then(|r| r.material_handles.first())
                        .expect("mat"),
                )
                .expect("std")
                .depth_bias;
            assert!(
                (bias - expected_bias).abs() < 1e-5,
                "{id}: expected StandardMaterial::depth_bias == {expected_bias}, got {bias}"
            );
        }
    }

    #[test]
    fn map3d_extruded_polygon_meshes_generate_surface_side_border_and_glow() {
        let ring = [
            [-1.5, -1.0],
            [1.5, -1.0],
            [1.8, 0.6],
            [0.0, 1.4],
            [-1.5, 0.8],
        ];

        let surface = super::build_map3d_polygon_mesh("surface", &ring, 0.22, 0.025, 1.0, 1.0);
        assert_eq!(surface.count_vertices(), 5);
        let surface_aabb = surface.get_aabb().expect("surface aabb");
        assert!(surface_aabb.min().y >= 0.219);

        let side = super::build_map3d_polygon_mesh("side", &ring, 0.22, 0.0, 1.0, 1.0);
        assert_eq!(side.count_vertices(), 20);
        let side_aabb = side.get_aabb().expect("side aabb");
        assert!((side_aabb.min().y - 0.025).abs() < 1e-4);
        assert!((side_aabb.max().y - 0.245).abs() < 1e-4);

        let border = super::build_map3d_polygon_mesh("border", &ring, 0.22, 0.0, 1.0, 1.0);
        assert_eq!(border.count_vertices(), 20);
        let border_aabb = border.get_aabb().expect("border aabb");
        assert!(border_aabb.min().y > 0.245);

        let glow = super::build_map3d_polygon_mesh("glow", &ring, 0.22, 0.0, 1.0, 1.0);
        assert_eq!(glow.count_vertices(), 20);
        assert!(glow.attribute(Mesh::ATTRIBUTE_COLOR).is_some());
        let glow_aabb = glow.get_aabb().expect("glow aabb");
        assert!((glow_aabb.min().y - 0.003).abs() < 1e-4);
        assert!((glow_aabb.max().y - 0.025).abs() < 1e-4);
    }

    #[test]
    fn map3d_spawned_meshes_are_double_sided_under_mirrored_parent_scale() {
        use super::{HashMap, NodeSpawnContext, TwinNodePayload};
        use bevy::ecs::world::CommandQueue;

        let mut world = World::new();
        let mut meshes = Assets::<Mesh>::default();
        let mut materials = Assets::<StandardMaterial>::default();
        let mut reg = crate::registry::NodeVisualRegistry::default();
        let doc = digitaltwin_scene::TwinSceneDocument::default();
        let mat_map = HashMap::new();

        let mut extra_props = std::collections::BTreeMap::new();
        extra_props.insert("mapMeshPart".into(), TwinPropValue::Str("surface".into()));
        let node = TwinSceneNode {
            id: "map3d-surf".into(),
            kind: digitaltwin_scene::TwinNodeKind::Primitive,
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::PolygonPlane,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: 4.0,
                height: 0.52,
                depth: 4.0,
                subdivisions: 4,
                polygon_points: vec![[-2.0, -2.0], [2.0, -2.0], [2.0, 2.0], [-2.0, 2.0]],
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: true,
                face_camera: TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 10.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: None,
            }),
            extra_props,
            ..Default::default()
        };

        let mut queue = CommandQueue::default();
        {
            let mut commands = Commands::new(&mut queue, &world);
            let mut ctx = NodeSpawnContext {
                slot: 0,
                render_layer: RenderLayers::layer(0),
                node: &node,
                twin_doc: &doc,
                material_map: &mat_map,
                parent_entity: None,
                local_transform: Transform::IDENTITY,
                world_transform: Transform::from_scale(Vec3::new(1.0, 1.0, -1.0)),
                is_night: false,
                plot_scale: 1.0,
                weather_mods: crate::env::SlotSurfaceModifiers::default(),
                selected: false,
                hovered: false,
                commands: &mut commands,
                meshes: &mut meshes,
                materials: &mut materials,
                binary_hub: None,
                visual_registry: &mut reg,
                fx_diagnostics: None,
            };
            super::spawn_primitive_node(&mut ctx);
        }
        queue.apply(&mut world);

        let mat_handle = reg
            .get(0, "map3d-surf")
            .and_then(|r| r.material_handles.first())
            .expect("registered map3d material");
        let std_mat = materials.get(mat_handle).expect("StandardMaterial");
        assert!(std_mat.cull_mode.is_none());
        assert!(std_mat.double_sided);
    }

    #[test]
    fn map3d_uv_bounds_vertex_color_and_always_render_no_frustum_culling() {
        use super::{HashMap, NodeSpawnContext, TwinNodePayload};
        use bevy::{
            camera::visibility::NoFrustumCulling, ecs::world::CommandQueue,
            mesh::VertexAttributeValues,
        };

        let mut world = World::new();
        let mut meshes = Assets::<Mesh>::default();
        let mut materials = Assets::<StandardMaterial>::default();
        let mut reg = crate::registry::NodeVisualRegistry::default();
        let doc = digitaltwin_scene::TwinSceneDocument::default();
        let mat_map = HashMap::new();

        // Sub-polygon covering only the eastern half `[0..4]` of a province `[8..-8]` (mirrored local X).
        let mut extra_props = std::collections::BTreeMap::new();
        extra_props.insert("mapMeshPart".into(), TwinPropValue::Str("surface".into()));
        extra_props.insert(
            "mapUvBounds".into(),
            TwinPropValue::FloatList(vec![8.0, -6.0, -8.0, 6.0, 0.1, 0.2, 0.9, 0.8]),
        );
        extra_props.insert("use-vertex-color".into(), TwinPropValue::Bool(true));
        extra_props.insert("vertex-color".into(), TwinPropValue::Str("#ff0000".into()));
        extra_props.insert("always-render".into(), TwinPropValue::Bool(true));

        let node = TwinSceneNode {
            id: "map3d-east".into(),
            kind: digitaltwin_scene::TwinNodeKind::Primitive,
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::PolygonPlane,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: 4.0,
                height: 0.3,
                depth: 4.0,
                subdivisions: 4,
                polygon_points: vec![[0.0, 0.0], [-8.0, 0.0], [-8.0, 6.0], [0.0, 6.0]],
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: true,
                face_camera: TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 10.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: None,
            }),
            extra_props,
            ..Default::default()
        };

        let mut queue = CommandQueue::default();
        {
            let mut commands = Commands::new(&mut queue, &world);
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
                weather_mods: crate::env::SlotSurfaceModifiers::default(),
                selected: false,
                hovered: false,
                commands: &mut commands,
                meshes: &mut meshes,
                materials: &mut materials,
                binary_hub: None,
                visual_registry: &mut reg,
                fx_diagnostics: None,
            };
            super::spawn_primitive_node(&mut ctx);
        }
        queue.apply(&mut world);

        let entity = reg
            .get(0, "map3d-east")
            .and_then(|r| r.root_entity)
            .expect("spawned map3d-east");
        assert!(
            world.entity(entity).contains::<NoFrustumCulling>(),
            "always-render must attach NoFrustumCulling"
        );
        let mesh_h = &world.entity(entity).get::<Mesh3d>().expect("Mesh3d").0;
        let mesh = meshes.get(mesh_h).expect("Mesh asset");
        let Some(VertexAttributeValues::Float32x2(uvs)) = mesh.attribute(Mesh::ATTRIBUTE_UV_0)
        else {
            panic!("expected Float32x2 UV_0");
        };
        // Vertex [0.0, 0.0] is the province center -> u = 0.5, v = 0.5; [-8.0, 6.0] -> u = 0.9, v = 0.8.
        assert!((uvs[0][0] - 0.5).abs() < 1e-4 && (uvs[0][1] - 0.5).abs() < 1e-4);
        assert!((uvs[2][0] - 0.9).abs() < 1e-4 && (uvs[2][1] - 0.8).abs() < 1e-4);

        let Some(VertexAttributeValues::Float32x4(cols)) = mesh.attribute(Mesh::ATTRIBUTE_COLOR)
        else {
            panic!("expected Float32x4 COLOR");
        };
        assert!(cols[0][0] > 0.95 && cols[0][1] < 0.01 && cols[0][2] < 0.01);
    }

    #[test]
    fn map3d_dem_subdivides_surface_conforms_side_and_builds_glowing_border() {
        use bevy::{
            asset::RenderAssetUsages,
            mesh::VertexAttributeValues,
            render::render_resource::{Extent3d, TextureDimension, TextureFormat},
        };

        // Synthetic 32x32 16-bit RG DEM with a tall central peak (u=0.5, v=0.5 -> h=1.0).
        let w = 32_usize;
        let h = 32_usize;
        let mut rgba = Vec::with_capacity(w * h * 4);
        for y in 0..h {
            for x in 0..w {
                let du = (x as f32 / (w - 1) as f32) - 0.5;
                let dv = (y as f32 / (h - 1) as f32) - 0.5;
                let dist = (du * du + dv * dv).sqrt();
                let elev = (1.0 - dist * 2.0).clamp(0.0, 1.0);
                let h16 = (elev * 65535.0).round() as u16;
                rgba.extend_from_slice(&[(h16 >> 8) as u8, (h16 & 0xFF) as u8, 128, 255]);
            }
        }
        let dem = Image::new(
            Extent3d {
                width: w as u32,
                height: h as u32,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            rgba,
            TextureFormat::Rgba8Unorm,
            RenderAssetUsages::MAIN_WORLD,
        );

        let uv_bounds = Some([5.0, -5.0, -5.0, 5.0, 0.0, 0.0, 1.0, 1.0]);
        let ring = vec![[-3.0, -3.0], [3.0, -3.0], [3.0, 3.0], [-3.0, 3.0]];

        let surface = super::build_map3d_polygon_mesh_with_dem(
            "surface",
            std::slice::from_ref(&ring),
            0.068,
            0.10,
            uv_bounds,
            Some(&dem),
            1.0,
            1.0,
        );
        assert!(
            surface.count_vertices() > 500,
            "DEM surface should generate dense interior terrain vertices, got {}",
            surface.count_vertices()
        );
        assert!(
            surface.attribute(Mesh::ATTRIBUTE_TANGENT).is_some(),
            "DEM surface must include tangents for tangent-space normal maps"
        );
        let surf_aabb = surface.get_aabb().expect("surface aabb");
        assert!(
            surf_aabb.max().y > 0.16,
            "central DEM peak should displace surface near base_y + h + relief (0.172), got {}",
            surf_aabb.max().y
        );

        let side = super::build_map3d_polygon_mesh_with_dem(
            "side",
            std::slice::from_ref(&ring),
            0.068,
            0.10,
            uv_bounds,
            Some(&dem),
            1.0,
            1.0,
        );
        assert!(
            side.count_vertices() > 40,
            "DEM side skirt should subdivide edges"
        );

        let border = super::build_map3d_polygon_mesh_with_dem(
            "border",
            &[ring],
            0.068,
            0.10,
            uv_bounds,
            Some(&dem),
            1.0,
            1.0,
        );
        let Some(VertexAttributeValues::Float32x4(bcols)) = border.attribute(Mesh::ATTRIBUTE_COLOR)
        else {
            panic!("glowing DEM border must carry vertex color alpha profile");
        };
        assert!(
            bcols.iter().any(|c| c[3] <= 0.01),
            "halo outer edge must fade to alpha=0"
        );
        assert!(
            bcols.iter().any(|c| c[3] >= 0.99),
            "core spine must have alpha=1"
        );
    }

    #[test]
    fn map3d_side_skirt_extends_downward_by_data_lift_y_to_stay_grounded() {
        let ring = vec![[-1.0_f32, -1.0], [1.0, -1.0], [1.0, 1.0], [-1.0, 1.0]];
        let side = super::build_map3d_polygon_mesh_with_dem_ref(
            "side",
            &[ring],
            0.068,
            0.14,
            0.0,
            None,
            None,
            1.0,
            1.0,
        );
        let aabb = side.get_aabb().expect("side skirt aabb");
        assert!(
            (aabb.min().y - (0.025 - 0.14)).abs() < 1e-3,
            "expected skirt bottom at base_y(0.025) - 0.14 = -0.115, got {}",
            aabb.min().y
        );
        assert!(
            aabb.max().y >= 0.067,
            "expected skirt top at 0.068, got {}",
            aabb.max().y
        );
    }

    #[test]
    fn curved_patch_with_polygon_points_builds_smooth_ribbon_mesh() {
        let drawn = [[0.0_f32, 0.0], [10.0, 0.0], [20.0, 12.0]];
        let mesh = super::build_primitive_mesh(
            TwinPrimitiveShape::CurvedPatch,
            0.5,
            1.0,
            4.0,
            1.0,
            4.0,
            16,
            &drawn,
        );
        assert!(
            mesh.count_vertices() >= 40,
            "drawn CurvedPatch ribbon should subdivide along Catmull-Rom path, got {} verts",
            mesh.count_vertices()
        );
        let aabb = mesh.get_aabb().expect("curved patch ribbon aabb");
        assert!(
            aabb.max().x >= 19.0 && aabb.max().z >= 11.0,
            "ribbon AABB should span drawn control points, got min={:?} max={:?}",
            aabb.min(),
            aabb.max()
        );
    }

    #[test]
    fn polygon_plane_and_curved_patch_preserve_world_center_y_offset() {
        let mut node = TwinSceneNode::default();
        node.extra_props.insert(
            "polygon-points".to_owned(),
            TwinPropValue::Str("0,3.5,0;10,3.5,0;10,3.5,8".to_owned()),
        );
        let ys = super::extra_prop_polygon_point_ys(&node, 3).expect("parsed 3D Y values");
        assert_eq!(ys, vec![3.5, 3.5, 3.5]);

        let mesh = super::build_polygon_plane_mesh_with_y(
            &[[0.0, 0.0], [10.0, 0.0], [10.0, 8.0]],
            Some(&ys),
            1.0,
            1.0,
        );
        let aabb = mesh.get_aabb().expect("elevated polygon plane aabb");
        assert!(
            (aabb.min().y - 3.5).abs() < 1e-3 && (aabb.max().y - 3.5).abs() < 1e-3,
            "expected polygon plane elevated at Y=3.5, got min={:?} max={:?}",
            aabb.min(),
            aabb.max()
        );

        // Fallback to offset.y when centerMode == "world" and polygon-points string is absent
        let mut fallback_node = TwinSceneNode::default();
        fallback_node.extra_props.insert(
            "centerMode".to_owned(),
            TwinPropValue::Str("world".to_owned()),
        );
        fallback_node
            .extra_props
            .insert("offset".to_owned(), TwinPropValue::Vec3([0.0, 4.25, 0.0]));
        assert_eq!(
            super::extra_prop_polygon_point_ys(&fallback_node, 2),
            Some(vec![4.25, 4.25])
        );
    }

    #[test]
    fn map3d_geojson_holes_earcut_surface_dem_side_border_and_heatmap() {
        use bevy::mesh::{Indices, VertexAttributeValues};

        fn point_in_tri_xz(px: f32, pz: f32, a: [f32; 3], b: [f32; 3], c: [f32; 3]) -> bool {
            let sign = |p1: [f32; 2], p2: [f32; 2], p3: [f32; 2]| {
                (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1])
            };
            let pt = [px, pz];
            let d1 = sign(pt, [a[0], a[2]], [b[0], b[2]]);
            let d2 = sign(pt, [b[0], b[2]], [c[0], c[2]]);
            let d3 = sign(pt, [c[0], c[2]], [a[0], a[2]]);
            let has_neg = d1 < -1e-5 || d2 < -1e-5 || d3 < -1e-5;
            let has_pos = d1 > 1e-5 || d2 > 1e-5 || d3 > 1e-5;
            !(has_neg && has_pos)
        }

        fn mesh_xz_area_and_covers(mesh: &Mesh, probe: [f32; 2]) -> (f32, bool) {
            let Some(VertexAttributeValues::Float32x3(pos)) =
                mesh.attribute(Mesh::ATTRIBUTE_POSITION)
            else {
                panic!("missing positions");
            };
            let Some(Indices::U32(idx)) = mesh.indices() else {
                panic!("missing u32 indices");
            };
            let mut area = 0.0_f32;
            let mut covers = false;
            for tri in idx.as_chunks::<3>().0 {
                let a = pos[tri[0] as usize];
                let b = pos[tri[1] as usize];
                let c = pos[tri[2] as usize];
                let cross_y = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
                assert!(
                    cross_y >= -1e-4,
                    "surface triangle must face +Y, got cross_y={cross_y}"
                );
                area += cross_y.abs() * 0.5;
                if point_in_tri_xz(probe[0], probe[1], a, b, c) {
                    covers = true;
                }
            }
            (area, covers)
        }

        // 1. Flat earcut surface: 8x8 outer (area 64) minus 3x3 center lake hole (area 9) = 55.
        let outer = vec![[-4.0_f32, -4.0], [4.0, -4.0], [4.0, 4.0], [-4.0, 4.0]];
        let hole = vec![[-1.5_f32, -1.5], [1.5, -1.5], [1.5, 1.5], [-1.5, 1.5]];
        let holes_by_ring = vec![vec![hole.clone()]];

        let flat_surface = super::build_map3d_polygon_mesh_with_holes_and_dem_ref(
            "surface",
            std::slice::from_ref(&outer),
            &holes_by_ring,
            0.12,
            0.0,
            0.0,
            None,
            None,
            1.0,
            1.0,
        );
        let (flat_area, covers_lake_flat) = mesh_xz_area_and_covers(&flat_surface, [0.0, 0.0]);
        assert!(
            (flat_area - 55.0).abs() < 1e-2,
            "expected flat hollow surface area ~55.0, got {flat_area}"
        );
        assert!(
            !covers_lake_flat,
            "flat hollow surface must not cover inner lake center (0, 0)"
        );
        let (_, covers_land_flat) = mesh_xz_area_and_covers(&flat_surface, [2.75, 0.0]);
        assert!(
            covers_land_flat,
            "flat hollow surface must cover solid land ring at (2.75, 0)"
        );

        // 2. DEM province-grid surface with inner hole: exact area 55.0 and empty lake interior.
        let uv_bounds = Some([5.0, -5.0, -5.0, 5.0, 0.0, 0.0, 1.0, 1.0]);
        let dem_surface = super::build_map3d_polygon_mesh_with_holes_and_dem_ref(
            "surface",
            std::slice::from_ref(&outer),
            &holes_by_ring,
            0.08,
            0.0,
            0.10,
            uv_bounds,
            None,
            1.0,
            1.0,
        );
        let (dem_area, covers_lake_dem) = mesh_xz_area_and_covers(&dem_surface, [0.0, 0.0]);
        assert!(
            (dem_area - 55.0).abs() < 0.05,
            "expected DEM hollow surface area ~55.0, got {dem_area}"
        );
        assert!(
            !covers_lake_dem,
            "DEM hollow surface must not cover inner lake center (0, 0)"
        );
        assert!(
            dem_surface.count_vertices() > 200,
            "DEM hollow surface should keep dense terrain grid outside hole"
        );

        // 3. Extruded side walls: outer faces outward, hole faces inward toward (0, 0).
        let side = super::build_map3d_polygon_mesh_with_holes_and_dem_ref(
            "side",
            std::slice::from_ref(&outer),
            &holes_by_ring,
            0.20,
            0.0,
            0.0,
            None,
            None,
            1.0,
            1.0,
        );
        let Some(VertexAttributeValues::Float32x3(s_pos)) =
            side.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing side positions");
        };
        let Some(VertexAttributeValues::Float32x3(s_norm)) = side.attribute(Mesh::ATTRIBUTE_NORMAL)
        else {
            panic!("missing side normals");
        };
        let mut checked_outer = 0_usize;
        let mut checked_hole = 0_usize;
        for (p, n) in s_pos.iter().zip(s_norm.iter()) {
            let max_coord = p[0].abs().max(p[2].abs());
            let radial_dot = p[0] * n[0] + p[2] * n[2];
            if (max_coord - 4.0).abs() < 1e-3 {
                assert!(
                    radial_dot > 0.0,
                    "outer wall normal must point outward at {p:?}, normal={n:?}"
                );
                checked_outer += 1;
            } else if (max_coord - 1.5).abs() < 1e-3 {
                assert!(
                    radial_dot < 0.0,
                    "inner hole wall normal must point inward into the lake at {p:?}, normal={n:?}"
                );
                checked_hole += 1;
            }
        }
        assert!(checked_outer >= 16 && checked_hole >= 16);

        // 4. Border ribbons cover both outer perimeter and inner lake shoreline.
        let border = super::build_map3d_polygon_mesh_with_holes_and_dem_ref(
            "border",
            std::slice::from_ref(&outer),
            &holes_by_ring,
            0.20,
            0.0,
            0.0,
            uv_bounds,
            None,
            1.0,
            1.0,
        );
        let Some(VertexAttributeValues::Float32x3(b_pos)) =
            border.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing border positions");
        };
        assert!(
            b_pos
                .iter()
                .any(|p| (p[0].abs().max(p[2].abs()) - 4.0).abs() < 0.05),
            "border must trace outer shoreline"
        );
        assert!(
            b_pos
                .iter()
                .any(|p| (p[0].abs().max(p[2].abs()) - 1.5).abs() < 0.05),
            "border must trace inner hole shoreline"
        );

        // 5. Heatmap masks out hole interior vertices (alpha == 0 inside hole).
        let heatmap = super::build_map3d_heatmap_mesh_with_lifts_and_dem_ref(
            std::slice::from_ref(&outer),
            &holes_by_ring,
            &[],
            &[0.0, 0.0, 1.0, 2.8, 0.0, 1.0],
            2.5,
            0.85,
            0.12,
            0.0,
            None,
            None,
        );
        let Some(VertexAttributeValues::Float32x3(h_pos)) =
            heatmap.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing heatmap positions");
        };
        let Some(VertexAttributeValues::Float32x4(h_col)) =
            heatmap.attribute(Mesh::ATTRIBUTE_COLOR)
        else {
            panic!("missing heatmap colors");
        };
        let hole_center_alpha = h_pos
            .iter()
            .zip(h_col.iter())
            .filter(|(p, _)| p[0].abs() < 0.5 && p[2].abs() < 0.5)
            .map(|(_, c)| c[3])
            .fold(0.0_f32, f32::max);
        assert!(
            hole_center_alpha <= 1e-5,
            "heatmap vertices inside lake hole must be transparent, got alpha={hole_center_alpha}"
        );

        // 6. MultiPolygon + multiple holes encoded via `mapPolygonHoles` extra_prop.
        let mut node = TwinSceneNode::default();
        // Ring 0 has 2 holes (2x2 each = area 4 each), Ring 1 has 1 hole (1x1 = area 1).
        node.extra_props.insert(
            "mapPolygonHoles".to_owned(),
            TwinPropValue::FloatList(vec![
                0.0, 4.0, -3.0, -1.0, -1.0, -1.0, -1.0, 1.0, -3.0, 1.0, // ring 0 hole A
                0.0, 4.0, 1.0, -1.0, 3.0, -1.0, 3.0, 1.0, 1.0, 1.0, // ring 0 hole B
                1.0, 4.0, 7.5, -0.5, 8.5, -0.5, 8.5, 0.5, 7.5, 0.5, // ring 1 hole C
            ]),
        );
        let parsed_holes = super::extra_prop_polygon_holes(&node, 2);
        assert_eq!(parsed_holes.len(), 2);
        assert_eq!(parsed_holes[0].len(), 2);
        assert_eq!(parsed_holes[1].len(), 1);

        let multi_rings = vec![
            outer,                                                        // 8x8 = 64
            vec![[6.0_f32, -2.0], [10.0, -2.0], [10.0, 2.0], [6.0, 2.0]], // 4x4 = 16
        ];
        let multi_surface = super::build_map3d_polygon_mesh_with_holes_and_dem_ref(
            "surface",
            &multi_rings,
            &parsed_holes,
            0.12,
            0.0,
            0.0,
            None,
            None,
            1.0,
            1.0,
        );
        let (multi_area, covers_a) = mesh_xz_area_and_covers(&multi_surface, [-2.0, 0.0]);
        let (_, covers_b) = mesh_xz_area_and_covers(&multi_surface, [2.0, 0.0]);
        let (_, covers_c) = mesh_xz_area_and_covers(&multi_surface, [8.0, 0.0]);
        assert!(
            (multi_area - (64.0 - 8.0 + 16.0 - 1.0)).abs() < 1e-2,
            "expected multi-polygon hollow area 71.0, got {multi_area}"
        );
        assert!(!covers_a && !covers_b && !covers_c);
    }
}
