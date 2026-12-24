//! Pure-Rust geometry, instancing, and texture optimization passes for model import.

use std::io::Cursor;

use image::{
    DynamicImage, GenericImageView, ImageFormat, codecs::jpeg::JpegEncoder, imageops::FilterType,
};
use rustc_hash::{FxBuildHasher, FxHashMap, FxHashSet};

use crate::types::{
    ImportOptions, ImportStats, ManifestInstanceGroup, ManifestMaterial, ManifestNode,
    ManifestNodeKind, ModelManifest, OutputFormat, RawImage, RawMesh, RawNode, RawPrimitive,
    RawScene,
};

const VERTEX_CACHE_SIZE: usize = 32;
const DRAW_CALL_WARNING_THRESHOLD: u32 = 1_000;
const VERTEX_WARNING_THRESHOLD: u32 = 1_000_000;
const TEXTURE_WARNING_THRESHOLD: u32 = 1_024;
const ORIGIN_OFFSET_WARNING_M: f32 = 1_000.0;

/// Summary counters collected during [`optimize_scene`].
#[derive(Debug, Clone, Default)]
pub struct OptimizationMetrics {
    pub original_vertices: u32,
    pub optimized_vertices: u32,
    pub original_triangles: u32,
    pub optimized_triangles: u32,
    pub degenerate_removed: u32,
    pub original_mesh_count: u32,
    pub unique_mesh_count: u32,
    pub original_max_texture_px: u32,
    pub optimized_max_texture_px: u32,
    pub textures_optimized: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct QuantizedVertexKey {
    pos: [i32; 3],
    norm: [i16; 3],
    uv: [i32; 2],
    col: [u8; 4],
}

fn quantize_f32(v: f32, inv_eps: f32) -> i32 {
    if !v.is_finite() {
        return 0;
    }
    let scaled = (v * inv_eps).round();
    scaled.clamp(i32::MIN as f32 + 128.0, i32::MAX as f32 - 128.0) as i32
}

fn quantize_norm(v: f32) -> i16 {
    if !v.is_finite() {
        return 0;
    }
    (v.clamp(-1.0, 1.0) * 1024.0).round() as i16
}

fn quantize_u8(v: f32) -> u8 {
    if !v.is_finite() {
        return 255;
    }
    (v.clamp(0.0, 1.0) * 255.0).round() as u8
}

fn normalize3(v: [f32; 3]) -> [f32; 3] {
    let len_sq = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
    if len_sq > 1e-20 && len_sq.is_finite() {
        let inv = len_sq.sqrt().recip();
        [v[0] * inv, v[1] * inv, v[2] * inv]
    } else {
        [0.0, 1.0, 0.0]
    }
}

fn sub3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn ensure_indices(prim: &mut RawPrimitive) {
    if prim.indices.is_empty() && !prim.positions.is_empty() {
        let count = (prim.positions.len() / 3) * 3;
        prim.indices = (0..count).map(|i| i as u32).collect();
    }
}

fn remove_degenerate_triangles(prim: &mut RawPrimitive) -> u32 {
    ensure_indices(prim);
    let mut kept = Vec::with_capacity(prim.indices.len());
    let mut removed = 0_u32;
    let vlen = prim.positions.len();

    for tri in prim.indices.as_chunks::<3>().0 {
        let i0 = tri[0] as usize;
        let i1 = tri[1] as usize;
        let i2 = tri[2] as usize;
        if i0 >= vlen || i1 >= vlen || i2 >= vlen || i0 == i1 || i1 == i2 || i2 == i0 {
            removed = removed.saturating_add(1);
            continue;
        }
        let e1 = sub3(prim.positions[i1], prim.positions[i0]);
        let e2 = sub3(prim.positions[i2], prim.positions[i0]);
        let c = cross3(e1, e2);
        let area_sq = c[0] * c[0] + c[1] * c[1] + c[2] * c[2];
        if !area_sq.is_finite() || area_sq < 1e-18 {
            removed = removed.saturating_add(1);
            continue;
        }
        kept.extend_from_slice(tri);
    }

    prim.indices = kept;
    removed
}

fn weld_primitive_vertices(prim: &mut RawPrimitive, epsilon: f32) {
    ensure_indices(prim);
    if prim.positions.is_empty() || prim.indices.is_empty() {
        return;
    }

    let eps = if epsilon.is_finite() && epsilon > 0.0 {
        epsilon
    } else {
        1e-5
    };
    let inv_eps = 1.0 / eps;
    let has_normals = prim.normals.len() == prim.positions.len();
    let has_uvs = prim.uvs.len() == prim.positions.len();
    let has_colors = prim.colors.len() == prim.positions.len();

    let mut map: FxHashMap<QuantizedVertexKey, u32> =
        FxHashMap::with_capacity_and_hasher(prim.positions.len(), FxBuildHasher);
    let mut new_pos = Vec::with_capacity(prim.positions.len());
    let mut new_norm = if has_normals {
        Vec::with_capacity(prim.positions.len())
    } else {
        Vec::new()
    };
    let mut new_uv = if has_uvs {
        Vec::with_capacity(prim.positions.len())
    } else {
        Vec::new()
    };
    let mut new_col = if has_colors {
        Vec::with_capacity(prim.positions.len())
    } else {
        Vec::new()
    };
    let mut new_indices = Vec::with_capacity(prim.indices.len());

    for &old_idx in &prim.indices {
        let idx = old_idx as usize;
        if idx >= prim.positions.len() {
            continue;
        }
        let p = prim.positions[idx];
        let n = if has_normals {
            prim.normals[idx]
        } else {
            [0.0, 0.0, 0.0]
        };
        let uv = if has_uvs { prim.uvs[idx] } else { [0.0, 0.0] };
        let col = if has_colors {
            prim.colors[idx]
        } else {
            [1.0, 1.0, 1.0, 1.0]
        };

        let key = QuantizedVertexKey {
            pos: [
                quantize_f32(p[0], inv_eps),
                quantize_f32(p[1], inv_eps),
                quantize_f32(p[2], inv_eps),
            ],
            norm: [
                quantize_norm(n[0]),
                quantize_norm(n[1]),
                quantize_norm(n[2]),
            ],
            uv: [quantize_f32(uv[0], 1e4), quantize_f32(uv[1], 1e4)],
            col: [
                quantize_u8(col[0]),
                quantize_u8(col[1]),
                quantize_u8(col[2]),
                quantize_u8(col[3]),
            ],
        };

        let mapped = match map.get(&key) {
            Some(&existing) => existing,
            None => {
                let next_idx = new_pos.len() as u32;
                new_pos.push(p);
                if has_normals {
                    new_norm.push(n);
                }
                if has_uvs {
                    new_uv.push(uv);
                }
                if has_colors {
                    new_col.push(col);
                }
                map.insert(key, next_idx);
                next_idx
            }
        };
        new_indices.push(mapped);
    }

    prim.positions = new_pos;
    prim.normals = new_norm;
    prim.uvs = new_uv;
    prim.colors = new_col;
    prim.indices = new_indices;
}

fn generate_smooth_normals(prim: &mut RawPrimitive) {
    if prim.positions.is_empty() || prim.normals.len() == prim.positions.len() {
        return;
    }
    ensure_indices(prim);
    let mut accum = vec![[0.0_f32; 3]; prim.positions.len()];
    for tri in prim.indices.as_chunks::<3>().0 {
        let i0 = tri[0] as usize;
        let i1 = tri[1] as usize;
        let i2 = tri[2] as usize;
        if i0 >= accum.len() || i1 >= accum.len() || i2 >= accum.len() {
            continue;
        }
        let e1 = sub3(prim.positions[i1], prim.positions[i0]);
        let e2 = sub3(prim.positions[i2], prim.positions[i0]);
        let face_n = cross3(e1, e2);
        for idx in [i0, i1, i2] {
            accum[idx][0] += face_n[0];
            accum[idx][1] += face_n[1];
            accum[idx][2] += face_n[2];
        }
    }
    prim.normals = accum.into_iter().map(normalize3).collect();
}

/// Fast Tipsify / Forsyth-inspired post-transform vertex cache triangle reorder + vertex fetch
/// compaction so adjacent triangles stay hot in the 32-entry GPU vertex cache.
fn optimize_vertex_cache_and_fetch(prim: &mut RawPrimitive) {
    let vert_count = prim.positions.len();
    let tri_count = prim.indices.len() / 3;
    if vert_count == 0 || tri_count <= 2 {
        return;
    }

    // Build vertex -> adjacent triangles adjacency table.
    let mut valence = vec![0_u32; vert_count];
    for &idx in prim.indices.iter().take(tri_count * 3) {
        let v = idx as usize;
        if v < vert_count {
            valence[v] = valence[v].saturating_add(1);
        }
    }
    let mut offsets = vec![0_usize; vert_count + 1];
    for v in 0..vert_count {
        offsets[v + 1] = offsets[v] + valence[v] as usize;
    }
    let mut adj = vec![0_u32; offsets[vert_count]];
    let mut cursor = offsets[..vert_count].to_vec();
    for t in 0..tri_count {
        for k in 0..3 {
            let v = prim.indices[t * 3 + k] as usize;
            if v < vert_count {
                adj[cursor[v]] = t as u32;
                cursor[v] += 1;
            }
        }
    }

    let mut emitted = vec![false; tri_count];
    let mut live_valence = valence;
    let mut cache_stamp = vec![0_u32; vert_count];
    let mut dead_end_stack: Vec<u32> = Vec::with_capacity(64);
    let mut reordered_indices = Vec::with_capacity(tri_count * 3);

    let mut time_stamp = (VERTEX_CACHE_SIZE as u32) + 1;
    let mut scan_cursor = 0_usize;
    let mut current_vertex: Option<usize> = (0..vert_count).find(|&v| live_valence[v] > 0);

    while let Some(v) = current_vertex {
        let mut candidates: Vec<usize> = Vec::with_capacity(16);
        for &tri_u32 in &adj[offsets[v]..offsets[v + 1]] {
            let t = tri_u32 as usize;
            if emitted[t] {
                continue;
            }
            emitted[t] = true;
            let i0 = prim.indices[t * 3] as usize;
            let i1 = prim.indices[t * 3 + 1] as usize;
            let i2 = prim.indices[t * 3 + 2] as usize;
            reordered_indices.push(i0 as u32);
            reordered_indices.push(i1 as u32);
            reordered_indices.push(i2 as u32);

            for u in [i0, i1, i2] {
                if u >= vert_count {
                    continue;
                }
                dead_end_stack.push(u as u32);
                candidates.push(u);
                live_valence[u] = live_valence[u].saturating_sub(1);
                if time_stamp.saturating_sub(cache_stamp[u]) > VERTEX_CACHE_SIZE as u32 {
                    cache_stamp[u] = time_stamp;
                    time_stamp = time_stamp.saturating_add(1);
                }
            }
        }

        // Pick next vertex from 1-ring candidates that maximizes cache residency.
        let mut best_vertex: Option<usize> = None;
        let mut best_priority = -1_i32;
        for u in candidates {
            let rem = live_valence[u];
            if rem == 0 {
                continue;
            }
            let priority = if time_stamp
                .saturating_sub(cache_stamp[u])
                .saturating_add(2 * rem)
                <= VERTEX_CACHE_SIZE as u32
            {
                (time_stamp.saturating_sub(cache_stamp[u])) as i32
            } else {
                0
            };
            if priority > best_priority {
                best_priority = priority;
                best_vertex = Some(u);
            }
        }

        if best_vertex.is_none() {
            while let Some(popped) = dead_end_stack.pop() {
                let u = popped as usize;
                if u < vert_count && live_valence[u] > 0 {
                    best_vertex = Some(u);
                    break;
                }
            }
        }
        if best_vertex.is_none() {
            while scan_cursor < vert_count && live_valence[scan_cursor] == 0 {
                scan_cursor += 1;
            }
            if scan_cursor < vert_count {
                best_vertex = Some(scan_cursor);
            }
        }
        current_vertex = best_vertex;
    }

    if reordered_indices.len() == tri_count * 3 {
        prim.indices = reordered_indices;
    }

    // Vertex fetch optimization: reindex vertices in order of first use.
    let mut remap = vec![u32::MAX; vert_count];
    let has_normals = prim.normals.len() == vert_count;
    let has_uvs = prim.uvs.len() == vert_count;
    let has_colors = prim.colors.len() == vert_count;

    let mut new_pos = Vec::with_capacity(vert_count);
    let mut new_norm = if has_normals {
        Vec::with_capacity(vert_count)
    } else {
        Vec::new()
    };
    let mut new_uv = if has_uvs {
        Vec::with_capacity(vert_count)
    } else {
        Vec::new()
    };
    let mut new_col = if has_colors {
        Vec::with_capacity(vert_count)
    } else {
        Vec::new()
    };

    for idx in &mut prim.indices {
        let old = *idx as usize;
        if old >= vert_count {
            continue;
        }
        if remap[old] == u32::MAX {
            let next = new_pos.len() as u32;
            remap[old] = next;
            new_pos.push(prim.positions[old]);
            if has_normals {
                new_norm.push(prim.normals[old]);
            }
            if has_uvs {
                new_uv.push(prim.uvs[old]);
            }
            if has_colors {
                new_col.push(prim.colors[old]);
            }
        }
        *idx = remap[old];
    }

    prim.positions = new_pos;
    prim.normals = new_norm;
    prim.uvs = new_uv;
    prim.colors = new_col;
}

fn fnv1a_update(mut hash: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn hash_mesh_structure(mesh: &RawMesh, offset: [f32; 3], scale_inv: f32, extent_tag: i32) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325_u64;
    h = fnv1a_update(h, &extent_tag.to_le_bytes());
    h = fnv1a_update(h, &(mesh.primitives.len() as u32).to_le_bytes());
    for prim in &mesh.primitives {
        h = fnv1a_update(h, &(prim.positions.len() as u32).to_le_bytes());
        h = fnv1a_update(h, &(prim.indices.len() as u32).to_le_bytes());
        let mat_tag = prim.material_index.map_or(u32::MAX, |m| m as u32);
        h = fnv1a_update(h, &mat_tag.to_le_bytes());
        for p in &prim.positions {
            let q = [
                quantize_f32(p[0] - offset[0], scale_inv),
                quantize_f32(p[1] - offset[1], scale_inv),
                quantize_f32(p[2] - offset[2], scale_inv),
            ];
            for c in q {
                h = fnv1a_update(h, &c.to_le_bytes());
            }
        }
        for &idx in &prim.indices {
            h = fnv1a_update(h, &idx.to_le_bytes());
        }
    }
    h
}

fn translate_mesh_vertices(mesh: &mut RawMesh, delta: [f32; 3]) {
    if delta[0].abs() < 1e-6 && delta[1].abs() < 1e-6 && delta[2].abs() < 1e-6 {
        return;
    }
    for prim in &mut mesh.primitives {
        for p in &mut prim.positions {
            p[0] += delta[0];
            p[1] += delta[1];
            p[2] += delta[2];
        }
    }
}

fn deduplicate_shared_meshes(scene: &mut RawScene) {
    if scene.meshes.len() <= 1 {
        return;
    }

    // Track which nodes have children so we never alter a parent node's local translation
    // when recentering meshes for translation-invariant instance deduplication.
    let mut node_has_children = vec![false; scene.nodes.len()];
    for node in &scene.nodes {
        if let Some(parent_idx) = node.parent_index
            && parent_idx < node_has_children.len()
        {
            node_has_children[parent_idx] = true;
        }
    }

    let mut mesh_can_recenter = vec![true; scene.meshes.len()];
    for (node_idx, node) in scene.nodes.iter().enumerate() {
        if let Some(mi) = node.mesh_index
            && mi < mesh_can_recenter.len()
            && node_has_children[node_idx]
        {
            mesh_can_recenter[mi] = false;
        }
    }

    let mut mesh_centers: Vec<[f32; 3]> = Vec::with_capacity(scene.meshes.len());
    let mut mesh_extents: Vec<f32> = Vec::with_capacity(scene.meshes.len());
    for mesh in &scene.meshes {
        if let Some((bmin, bmax)) = mesh_local_bounds(mesh) {
            let center = [
                (bmin[0] + bmax[0]) * 0.5,
                (bmin[1] + bmax[1]) * 0.5,
                (bmin[2] + bmax[2]) * 0.5,
            ];
            let extent = (bmax[0] - bmin[0])
                .max(bmax[1] - bmin[1])
                .max(bmax[2] - bmin[2])
                .max(1e-3);
            mesh_centers.push(center);
            mesh_extents.push(extent);
        } else {
            mesh_centers.push([0.0, 0.0, 0.0]);
            mesh_extents.push(1.0);
        }
    }

    // Pass 1: group by centered geometry hash for recenter-safe meshes, or raw hash otherwise.
    let mut raw_hash_to_new: FxHashMap<u64, usize> =
        FxHashMap::with_capacity_and_hasher(scene.meshes.len(), FxBuildHasher);
    let mut centered_hash_to_new: FxHashMap<u64, usize> =
        FxHashMap::with_capacity_and_hasher(scene.meshes.len(), FxBuildHasher);
    let mut old_to_new: Vec<usize> = Vec::with_capacity(scene.meshes.len());
    // Per original mesh index: local translation offset to bake into referencing nodes when mapped.
    let mut old_mesh_node_shift: Vec<[f32; 3]> = vec![[0.0, 0.0, 0.0]; scene.meshes.len()];
    let mut unique_meshes: Vec<RawMesh> = Vec::with_capacity(scene.meshes.len());
    let mut unique_recentered: Vec<bool> = Vec::with_capacity(scene.meshes.len());
    let mut unique_orig_center: Vec<[f32; 3]> = Vec::with_capacity(scene.meshes.len());

    for (orig_idx, mesh) in scene.meshes.drain(..).enumerate() {
        let can_recenter = mesh_can_recenter[orig_idx];
        let center = mesh_centers[orig_idx];
        let extent = mesh_extents[orig_idx];
        let extent_tag = quantize_f32(extent, 1e3);
        let raw_h = hash_mesh_structure(&mesh, [0.0, 0.0, 0.0], 1e4, extent_tag);

        if let Some(&canonical) = raw_hash_to_new.get(&raw_h) {
            old_to_new.push(canonical);
            if unique_recentered[canonical] {
                old_mesh_node_shift[orig_idx] = center;
            }
            continue;
        }

        if can_recenter {
            let centered_scale_inv = 1000.0 / extent;
            let centered_h = hash_mesh_structure(&mesh, center, centered_scale_inv, extent_tag);
            if let Some(&canonical) = centered_hash_to_new.get(&centered_h) {
                // First time a centered duplicate hits this canonical mesh: recenter the canonical
                // mesh around local (0,0,0) so all shared instances have clean local pivots.
                if !unique_recentered[canonical] {
                    let canon_center = unique_orig_center[canonical];
                    translate_mesh_vertices(
                        &mut unique_meshes[canonical],
                        [-canon_center[0], -canon_center[1], -canon_center[2]],
                    );
                    unique_recentered[canonical] = true;
                    // Back-fill shift for every earlier original mesh mapped to `canonical`.
                    for (prev_idx, &mapped) in old_to_new.iter().enumerate() {
                        if mapped == canonical {
                            old_mesh_node_shift[prev_idx] = mesh_centers[prev_idx];
                        }
                    }
                }
                old_to_new.push(canonical);
                old_mesh_node_shift[orig_idx] = center;
                continue;
            }

            let next_idx = unique_meshes.len();
            raw_hash_to_new.insert(raw_h, next_idx);
            centered_hash_to_new.insert(centered_h, next_idx);
            old_to_new.push(next_idx);
            unique_meshes.push(mesh);
            unique_recentered.push(false);
            unique_orig_center.push(center);
        } else {
            let next_idx = unique_meshes.len();
            raw_hash_to_new.insert(raw_h, next_idx);
            old_to_new.push(next_idx);
            unique_meshes.push(mesh);
            unique_recentered.push(false);
            unique_orig_center.push(center);
        }
    }

    scene.meshes = unique_meshes;
    for node in &mut scene.nodes {
        if let Some(mi) = node.mesh_index
            && let Some(&mapped) = old_to_new.get(mi)
        {
            let shift = old_mesh_node_shift[mi];
            if shift[0].abs() > 1e-6 || shift[1].abs() > 1e-6 || shift[2].abs() > 1e-6 {
                let scaled = [
                    shift[0] * node.scale[0],
                    shift[1] * node.scale[1],
                    shift[2] * node.scale[2],
                ];
                let rotated = quat_rotate(node.rotation, scaled);
                node.translation[0] += rotated[0];
                node.translation[1] += rotated[1];
                node.translation[2] += rotated[2];
            }
            node.mesh_index = Some(mapped);
        }
    }
}

/// Symmetric 4x4 Garland-Heckbert quadric error matrix stored in 10 upper-triangular floats.
#[derive(Debug, Clone, Copy, Default)]
struct Quadric {
    a00: f64,
    a01: f64,
    a02: f64,
    a03: f64,
    a11: f64,
    a12: f64,
    a13: f64,
    a22: f64,
    a23: f64,
    a33: f64,
}

impl Quadric {
    fn add_plane(&mut self, normal: [f64; 3], d: f64, weight: f64) {
        let [a, b, c] = normal;
        self.a00 += weight * a * a;
        self.a01 += weight * a * b;
        self.a02 += weight * a * c;
        self.a03 += weight * a * d;
        self.a11 += weight * b * b;
        self.a12 += weight * b * c;
        self.a13 += weight * b * d;
        self.a22 += weight * c * c;
        self.a23 += weight * c * d;
        self.a33 += weight * d * d;
    }

    /// Solves the 3x3 normal equations `A * x = -b` via Cramer's rule when well-conditioned.
    fn solve_optimal_point(&self) -> Option<[f32; 3]> {
        let det = self.a00 * (self.a11 * self.a22 - self.a12 * self.a12)
            - self.a01 * (self.a01 * self.a22 - self.a12 * self.a02)
            + self.a02 * (self.a01 * self.a12 - self.a11 * self.a02);
        if !det.is_finite() || det.abs() < 1e-10 {
            return None;
        }
        let inv_det = 1.0 / det;
        let rx = -self.a03;
        let ry = -self.a13;
        let rz = -self.a23;

        let dx = rx * (self.a11 * self.a22 - self.a12 * self.a12)
            - self.a01 * (ry * self.a22 - self.a12 * rz)
            + self.a02 * (ry * self.a12 - self.a11 * rz);
        let dy = self.a00 * (ry * self.a22 - self.a12 * rz)
            - rx * (self.a01 * self.a22 - self.a12 * self.a02)
            + self.a02 * (self.a01 * rz - ry * self.a02);
        let dz = self.a00 * (self.a11 * rz - ry * self.a12)
            - self.a01 * (self.a01 * rz - ry * self.a02)
            + rx * (self.a01 * self.a12 - self.a11 * self.a02);

        let pt = [
            (dx * inv_det) as f32,
            (dy * inv_det) as f32,
            (dz * inv_det) as f32,
        ];
        if pt.iter().all(|v| v.is_finite()) {
            Some(pt)
        } else {
            None
        }
    }
}

struct CellCluster {
    quadric: Quadric,
    pos_sum: [f64; 3],
    norm_sum: [f64; 3],
    uv_sum: [f64; 2],
    col_sum: [f64; 4],
    count: u32,
    bmin: [f32; 3],
    bmax: [f32; 3],
}

impl CellCluster {
    fn new(p: [f32; 3]) -> Self {
        Self {
            quadric: Quadric::default(),
            pos_sum: [0.0; 3],
            norm_sum: [0.0; 3],
            uv_sum: [0.0; 2],
            col_sum: [0.0; 4],
            count: 0,
            bmin: p,
            bmax: p,
        }
    }
}

fn cluster_primitive_at_cell_size(
    prim: &RawPrimitive,
    bmin: [f32; 3],
    cell_size: f32,
) -> Option<RawPrimitive> {
    if !cell_size.is_finite() || cell_size <= 1e-8 {
        return None;
    }
    let inv_cell = 1.0 / cell_size;
    let vert_count = prim.positions.len();
    let has_normals = prim.normals.len() == vert_count;
    let has_uvs = prim.uvs.len() == vert_count;
    let has_colors = prim.colors.len() == vert_count;

    let mut cell_to_id: FxHashMap<[i32; 3], u32> =
        FxHashMap::with_capacity_and_hasher(vert_count / 2 + 8, FxBuildHasher);
    let mut clusters: Vec<CellCluster> = Vec::with_capacity(vert_count / 2 + 8);
    let mut vert_to_cluster = vec![0_u32; vert_count];

    for (v_idx, &p) in prim.positions.iter().enumerate() {
        let key = [
            ((p[0] - bmin[0]) * inv_cell).floor() as i32,
            ((p[1] - bmin[1]) * inv_cell).floor() as i32,
            ((p[2] - bmin[2]) * inv_cell).floor() as i32,
        ];
        let cid = match cell_to_id.get(&key) {
            Some(&id) => id,
            None => {
                let id = clusters.len() as u32;
                cell_to_id.insert(key, id);
                clusters.push(CellCluster::new(p));
                id
            }
        };
        vert_to_cluster[v_idx] = cid;
        let c = &mut clusters[cid as usize];
        c.pos_sum[0] += f64::from(p[0]);
        c.pos_sum[1] += f64::from(p[1]);
        c.pos_sum[2] += f64::from(p[2]);
        for axis in 0..3 {
            c.bmin[axis] = c.bmin[axis].min(p[axis]);
            c.bmax[axis] = c.bmax[axis].max(p[axis]);
        }
        if has_normals {
            let n = prim.normals[v_idx];
            c.norm_sum[0] += f64::from(n[0]);
            c.norm_sum[1] += f64::from(n[1]);
            c.norm_sum[2] += f64::from(n[2]);
        }
        if has_uvs {
            let uv = prim.uvs[v_idx];
            c.uv_sum[0] += f64::from(uv[0]);
            c.uv_sum[1] += f64::from(uv[1]);
        }
        if has_colors {
            let col = prim.colors[v_idx];
            for ch in 0..4 {
                c.col_sum[ch] += f64::from(col[ch]);
            }
        }
        c.count = c.count.saturating_add(1);
    }

    // Accumulate area-weighted face plane quadrics into each participating cell.
    let mut new_indices = Vec::with_capacity(prim.indices.len());
    for tri in prim.indices.as_chunks::<3>().0 {
        let i0 = tri[0] as usize;
        let i1 = tri[1] as usize;
        let i2 = tri[2] as usize;
        if i0 >= vert_count || i1 >= vert_count || i2 >= vert_count {
            continue;
        }
        let p0 = prim.positions[i0];
        let p1 = prim.positions[i1];
        let p2 = prim.positions[i2];
        let e1 = [
            f64::from(p1[0]) - f64::from(p0[0]),
            f64::from(p1[1]) - f64::from(p0[1]),
            f64::from(p1[2]) - f64::from(p0[2]),
        ];
        let e2 = [
            f64::from(p2[0]) - f64::from(p0[0]),
            f64::from(p2[1]) - f64::from(p0[1]),
            f64::from(p2[2]) - f64::from(p0[2]),
        ];
        let cx = e1[1] * e2[2] - e1[2] * e2[1];
        let cy = e1[2] * e2[0] - e1[0] * e2[2];
        let cz = e1[0] * e2[1] - e1[1] * e2[0];
        let len = (cx * cx + cy * cy + cz * cz).sqrt();
        if len > 1e-12 && len.is_finite() {
            let n = [cx / len, cy / len, cz / len];
            let d = -(n[0] * f64::from(p0[0]) + n[1] * f64::from(p0[1]) + n[2] * f64::from(p0[2]));
            let weight = len * 0.5;
            for v in [i0, i1, i2] {
                let cid = vert_to_cluster[v] as usize;
                clusters[cid].quadric.add_plane(n, d, weight);
            }
        }

        let c0 = vert_to_cluster[i0];
        let c1 = vert_to_cluster[i1];
        let c2 = vert_to_cluster[i2];
        if c0 != c1 && c1 != c2 && c2 != c0 {
            new_indices.push(c0);
            new_indices.push(c1);
            new_indices.push(c2);
        }
    }

    if new_indices.len() < 3 {
        return None;
    }

    let mut new_pos = Vec::with_capacity(clusters.len());
    let mut new_norm = if has_normals {
        Vec::with_capacity(clusters.len())
    } else {
        Vec::new()
    };
    let mut new_uv = if has_uvs {
        Vec::with_capacity(clusters.len())
    } else {
        Vec::new()
    };
    let mut new_col = if has_colors {
        Vec::with_capacity(clusters.len())
    } else {
        Vec::new()
    };

    for c in &clusters {
        let inv_n = 1.0 / f64::from(c.count.max(1));
        let avg = [
            (c.pos_sum[0] * inv_n) as f32,
            (c.pos_sum[1] * inv_n) as f32,
            (c.pos_sum[2] * inv_n) as f32,
        ];
        // Prefer QEM optimal point only when it lies inside the cell's padded bounds.
        let pad = cell_size * 0.25;
        let rep = c
            .quadric
            .solve_optimal_point()
            .filter(|q| {
                q[0] >= c.bmin[0] - pad
                    && q[0] <= c.bmax[0] + pad
                    && q[1] >= c.bmin[1] - pad
                    && q[1] <= c.bmax[1] + pad
                    && q[2] >= c.bmin[2] - pad
                    && q[2] <= c.bmax[2] + pad
            })
            .unwrap_or(avg);
        new_pos.push(rep);
        if has_normals {
            new_norm.push(normalize3([
                c.norm_sum[0] as f32,
                c.norm_sum[1] as f32,
                c.norm_sum[2] as f32,
            ]));
        }
        if has_uvs {
            new_uv.push([(c.uv_sum[0] * inv_n) as f32, (c.uv_sum[1] * inv_n) as f32]);
        }
        if has_colors {
            new_col.push([
                (c.col_sum[0] * inv_n) as f32,
                (c.col_sum[1] * inv_n) as f32,
                (c.col_sum[2] * inv_n) as f32,
                (c.col_sum[3] * inv_n) as f32,
            ]);
        }
    }

    let mut out = RawPrimitive {
        positions: new_pos,
        normals: new_norm,
        uvs: new_uv,
        colors: new_col,
        indices: new_indices,
        material_index: prim.material_index,
    };
    remove_degenerate_triangles(&mut out);
    if out.indices.len() < 3 {
        return None;
    }
    Some(out)
}

/// Pure-Rust adaptive QEM vertex-clustering mesh simplifier.
/// Preserves architectural corners via per-cell quadric plane fitting while keeping `O(V + T)` speed.
fn simplify_primitive(prim: &mut RawPrimitive, ratio: f32) {
    let clamped_ratio = ratio.clamp(0.1, 1.0);
    if clamped_ratio >= 0.995 {
        return;
    }
    ensure_indices(prim);
    let orig_tris = prim.indices.len() / 3;
    if orig_tris < 12 || prim.positions.len() < 8 {
        return;
    }

    let target_tris = ((orig_tris as f32) * clamped_ratio).round().max(4.0) as usize;
    let mut bmin = [f32::INFINITY; 3];
    let mut bmax = [f32::NEG_INFINITY; 3];
    for &p in &prim.positions {
        for axis in 0..3 {
            bmin[axis] = bmin[axis].min(p[axis]);
            bmax[axis] = bmax[axis].max(p[axis]);
        }
    }
    let extent = (bmax[0] - bmin[0])
        .max(bmax[1] - bmin[1])
        .max(bmax[2] - bmin[2]);
    if !extent.is_finite() || extent <= 1e-6 {
        return;
    }

    // Estimate surface area so initial grid cell spacing hits near `target_tris`.
    let mut surface_area = 0.0_f64;
    for tri in prim.indices.as_chunks::<3>().0 {
        let i0 = tri[0] as usize;
        let i1 = tri[1] as usize;
        let i2 = tri[2] as usize;
        if i0 < prim.positions.len() && i1 < prim.positions.len() && i2 < prim.positions.len() {
            let e1 = sub3(prim.positions[i1], prim.positions[i0]);
            let e2 = sub3(prim.positions[i2], prim.positions[i0]);
            let c = cross3(e1, e2);
            let a = (f64::from(c[0]) * f64::from(c[0])
                + f64::from(c[1]) * f64::from(c[1])
                + f64::from(c[2]) * f64::from(c[2]))
            .sqrt()
                * 0.5;
            if a.is_finite() {
                surface_area += a;
            }
        }
    }

    let mut cell_size = if surface_area > 1e-10 {
        ((2.0 * surface_area) / (target_tris as f64)).sqrt() as f32
    } else {
        extent / ((target_tris as f32).sqrt().max(2.0))
    };
    cell_size = cell_size.clamp(extent * 1e-4, extent * 0.5);

    let mut best: Option<RawPrimitive> = None;
    let mut best_err = usize::MAX;

    for _ in 0..4 {
        if let Some(candidate) = cluster_primitive_at_cell_size(prim, bmin, cell_size) {
            let cand_tris = candidate.indices.len() / 3;
            let err = cand_tris.abs_diff(target_tris);
            if cand_tris < orig_tris && err < best_err {
                best_err = err;
                best = Some(candidate);
            }
            if cand_tris == 0 {
                cell_size *= 0.5;
                continue;
            }
            let ratio_delta = (cand_tris as f32) / (target_tris as f32);
            if (0.85..=1.18).contains(&ratio_delta) {
                break;
            }
            cell_size = (cell_size * ratio_delta.sqrt()).clamp(extent * 1e-4, extent * 0.5);
        } else {
            cell_size *= 0.55;
        }
    }

    if let Some(simplified) = best {
        *prim = simplified;
    }
}

fn image_has_meaningful_alpha(img: &DynamicImage) -> bool {
    match img {
        DynamicImage::ImageLuma8(_)
        | DynamicImage::ImageRgb8(_)
        | DynamicImage::ImageLuma16(_)
        | DynamicImage::ImageRgb16(_)
        | DynamicImage::ImageRgb32F(_) => false,
        _ => img.to_rgba8().pixels().any(|p| p.0[3] < 250),
    }
}

/// Inspects and optionally downscales/recompresses embedded images in-place.
/// Returns `(original_max_px, optimized_max_px, optimized_count)`.
pub fn optimize_images(images: &mut [RawImage], options: &ImportOptions) -> (u32, u32, u32) {
    let max_dim = options.max_texture_dim.clamp(64, 4096);
    let quality = options.jpeg_quality.clamp(50, 95);
    let mut orig_max_px = 0_u32;
    let mut opt_max_px = 0_u32;
    let mut opt_count = 0_u32;

    for raw in images.iter_mut() {
        let Ok(decoded) = image::load_from_memory(&raw.bytes) else {
            continue;
        };
        let (w, h) = decoded.dimensions();
        let cur_max = w.max(h);
        orig_max_px = orig_max_px.max(cur_max);

        if !options.optimize_textures {
            opt_max_px = opt_max_px.max(cur_max);
            continue;
        }

        let resized = cur_max > max_dim;
        let working = if resized {
            decoded.resize(max_dim, max_dim, FilterType::Triangle)
        } else {
            decoded
        };
        let (nw, nh) = working.dimensions();
        opt_max_px = opt_max_px.max(nw.max(nh));

        let has_alpha = image_has_meaningful_alpha(&working);
        let mut encoded = Vec::new();
        let (ok, next_mime) = if has_alpha {
            let mut cursor = Cursor::new(&mut encoded);
            (
                working.write_to(&mut cursor, ImageFormat::Png).is_ok(),
                "image/png",
            )
        } else {
            let rgb = working.to_rgb8();
            let mut enc = JpegEncoder::new_with_quality(&mut encoded, quality);
            (enc.encode_image(&rgb).is_ok(), "image/jpeg")
        };

        if ok && (resized || encoded.len() < raw.bytes.len()) {
            raw.bytes = encoded;
            raw.mime_type = next_mime.to_owned();
            opt_count = opt_count.saturating_add(1);
        }
    }

    (orig_max_px, opt_max_px, opt_count)
}

/// Runs geometry, instancing, and texture optimization passes on `scene`.
#[must_use]
pub fn optimize_scene(scene: &mut RawScene, options: &ImportOptions) -> OptimizationMetrics {
    let mut metrics = OptimizationMetrics {
        original_mesh_count: scene.meshes.len() as u32,
        ..OptimizationMetrics::default()
    };

    for mesh in &scene.meshes {
        for prim in &mesh.primitives {
            metrics.original_vertices = metrics
                .original_vertices
                .saturating_add(prim.positions.len() as u32);
            let tris = if prim.indices.is_empty() {
                prim.positions.len() / 3
            } else {
                prim.indices.len() / 3
            };
            metrics.original_triangles = metrics.original_triangles.saturating_add(tris as u32);
        }
    }

    if !scene.has_skins_or_animations && !options.preserve_original_glb {
        for mesh in &mut scene.meshes {
            for prim in &mut mesh.primitives {
                if options.weld_vertices {
                    weld_primitive_vertices(prim, options.weld_epsilon);
                }
                if options.remove_degenerate {
                    let removed = remove_degenerate_triangles(prim);
                    metrics.degenerate_removed = metrics.degenerate_removed.saturating_add(removed);
                }
                if options.simplify_ratio < 0.995 {
                    simplify_primitive(prim, options.simplify_ratio);
                }
                if options.generate_normals {
                    generate_smooth_normals(prim);
                }
                if options.optimize_vertex_cache {
                    optimize_vertex_cache_and_fetch(prim);
                }
            }
            mesh.primitives
                .retain(|p| !p.positions.is_empty() && !p.indices.is_empty());
        }

        if options.detect_instances {
            deduplicate_shared_meshes(scene);
        }
    }

    let (orig_tex, opt_tex, tex_opt_count) = optimize_images(&mut scene.images, options);
    metrics.original_max_texture_px = orig_tex;
    metrics.optimized_max_texture_px = opt_tex;
    metrics.textures_optimized = tex_opt_count;

    metrics.unique_mesh_count = scene.meshes.len() as u32;
    for mesh in &scene.meshes {
        for prim in &mesh.primitives {
            metrics.optimized_vertices = metrics
                .optimized_vertices
                .saturating_add(prim.positions.len() as u32);
            let tris = if prim.indices.is_empty() {
                prim.positions.len() / 3
            } else {
                prim.indices.len() / 3
            };
            metrics.optimized_triangles = metrics.optimized_triangles.saturating_add(tris as u32);
        }
    }

    metrics
}

/// Converts unit quaternion `[x, y, z, w]` to XYZ Euler angles in degrees.
#[must_use]
pub fn quat_to_euler_deg(q: [f32; 4]) -> [f32; 3] {
    let [x, y, z, w] = q;
    let sinr_cosp = 2.0 * (w * x + y * z);
    let cosr_cosp = 1.0 - 2.0 * (x * x + y * y);
    let rx = sinr_cosp.atan2(cosr_cosp);

    let sinp = (2.0 * (w * y - z * x)).clamp(-1.0, 1.0);
    let ry = sinp.asin();

    let siny_cosp = 2.0 * (w * z + x * y);
    let cosy_cosp = 1.0 - 2.0 * (y * y + z * z);
    let rz = siny_cosp.atan2(cosy_cosp);

    [rx.to_degrees(), ry.to_degrees(), rz.to_degrees()]
}

fn color_to_hex(rgb: [f32; 3]) -> String {
    let r = (rgb[0].clamp(0.0, 1.0) * 255.0).round() as u8;
    let g = (rgb[1].clamp(0.0, 1.0) * 255.0).round() as u8;
    let b = (rgb[2].clamp(0.0, 1.0) * 255.0).round() as u8;
    format!("#{r:02x}{g:02x}{b:02x}")
}

fn mesh_local_bounds(mesh: &RawMesh) -> Option<([f32; 3], [f32; 3])> {
    let mut bmin = [f32::INFINITY; 3];
    let mut bmax = [f32::NEG_INFINITY; 3];
    let mut any = false;
    for prim in &mesh.primitives {
        for &p in &prim.positions {
            if !p[0].is_finite() || !p[1].is_finite() || !p[2].is_finite() {
                continue;
            }
            any = true;
            for axis in 0..3 {
                bmin[axis] = bmin[axis].min(p[axis]);
                bmax[axis] = bmax[axis].max(p[axis]);
            }
        }
    }
    any.then_some((bmin, bmax))
}

fn quat_rotate(q: [f32; 4], v: [f32; 3]) -> [f32; 3] {
    let [qx, qy, qz, qw] = q;
    let tx = 2.0 * (qy * v[2] - qz * v[1]);
    let ty = 2.0 * (qz * v[0] - qx * v[2]);
    let tz = 2.0 * (qx * v[1] - qy * v[0]);
    [
        v[0] + qw * tx + (qy * tz - qz * ty),
        v[1] + qw * ty + (qz * tx - qx * tz),
        v[2] + qw * tz + (qx * ty - qy * tx),
    ]
}

fn transform_point_by_chain(nodes: &[RawNode], start_idx: usize, local_pt: [f32; 3]) -> [f32; 3] {
    let mut p = local_pt;
    let mut cur = Some(start_idx);
    let mut guard = 0_usize;
    while let Some(idx) = cur {
        if guard > nodes.len() {
            break;
        }
        guard += 1;
        let Some(node) = nodes.get(idx) else {
            break;
        };
        let scaled = [
            p[0] * node.scale[0],
            p[1] * node.scale[1],
            p[2] * node.scale[2],
        ];
        let rotated = quat_rotate(node.rotation, scaled);
        p = [
            rotated[0] + node.translation[0],
            rotated[1] + node.translation[1],
            rotated[2] + node.translation[2],
        ];
        cur = node.parent_index;
    }
    p
}

/// Builds the complete 1:1 editor manifest and budget diagnostics from an optimized [`RawScene`].
#[must_use]
pub fn build_scene_manifest(
    source_format: &str,
    scene: &RawScene,
    metrics: &OptimizationMetrics,
    original_bytes: u64,
    optimized_bytes: u64,
) -> ModelManifest {
    let mut mesh_users: FxHashMap<usize, Vec<usize>> = FxHashMap::default();
    for (idx, node) in scene.nodes.iter().enumerate() {
        if let Some(mi) = node.mesh_index {
            mesh_users.entry(mi).or_default().push(idx);
        }
    }

    let instanced_mesh_set: FxHashSet<usize> = mesh_users
        .iter()
        .filter(|(_, users)| users.len() >= 2)
        .map(|(&mi, _)| mi)
        .collect();

    let mut instance_groups: Vec<ManifestInstanceGroup> = mesh_users
        .iter()
        .filter(|(_, users)| users.len() >= 2)
        .map(|(&mi, users)| {
            let mesh = scene.meshes.get(mi);
            let source_name = mesh
                .map(|m| m.name.clone())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("共享网格_{mi}"));
            let material_index = mesh.and_then(|m| m.primitives.first()?.material_index);
            ManifestInstanceGroup {
                mesh_index: mi,
                source_name,
                material_index,
                node_indices: users.clone(),
            }
        })
        .collect();
    instance_groups.sort_by_key(|g| g.mesh_index);

    let mut world_min = [f32::INFINITY; 3];
    let mut world_max = [f32::NEG_INFINITY; 3];
    let mut has_bounds = false;
    let mut draw_calls = 0_u32;
    let mut counted_instanced_meshes: FxHashSet<usize> = FxHashSet::default();

    let mut manifest_nodes = Vec::with_capacity(scene.nodes.len());
    for (idx, node) in scene.nodes.iter().enumerate() {
        let mesh = node.mesh_index.and_then(|mi| scene.meshes.get(mi));
        let kind = match node.mesh_index {
            Some(mi) if instanced_mesh_set.contains(&mi) => ManifestNodeKind::MeshInstance,
            Some(_) => ManifestNodeKind::Mesh,
            None => ManifestNodeKind::TransformGroup,
        };
        let (vertex_count, triangle_count, material_index, local_bounds) = if let Some(m) = mesh {
            let v: u32 = m.primitives.iter().map(|p| p.positions.len() as u32).sum();
            let t: u32 = m
                .primitives
                .iter()
                .map(|p| {
                    if p.indices.is_empty() {
                        (p.positions.len() / 3) as u32
                    } else {
                        (p.indices.len() / 3) as u32
                    }
                })
                .sum();
            let mat = m.primitives.first().and_then(|p| p.material_index);
            if let Some(mi) = node.mesh_index {
                let should_count = if instanced_mesh_set.contains(&mi) {
                    counted_instanced_meshes.insert(mi)
                } else {
                    true
                };
                if should_count {
                    draw_calls = draw_calls.saturating_add(m.primitives.len().max(1) as u32);
                }
            }
            (v, t, mat, mesh_local_bounds(m))
        } else {
            (0, 0, None, None)
        };

        if let Some((lmin, lmax)) = local_bounds {
            for &cx in &[lmin[0], lmax[0]] {
                for &cy in &[lmin[1], lmax[1]] {
                    for &cz in &[lmin[2], lmax[2]] {
                        let wp = transform_point_by_chain(&scene.nodes, idx, [cx, cy, cz]);
                        if wp.iter().all(|c| c.is_finite()) {
                            has_bounds = true;
                            for axis in 0..3 {
                                world_min[axis] = world_min[axis].min(wp[axis]);
                                world_max[axis] = world_max[axis].max(wp[axis]);
                            }
                        }
                    }
                }
            }
        }

        manifest_nodes.push(ManifestNode {
            index: idx,
            parent_index: node.parent_index,
            name: if node.name.trim().is_empty() {
                format!("节点_{idx}")
            } else {
                node.name.clone()
            },
            kind,
            position: node.translation,
            rotation_deg: quat_to_euler_deg(node.rotation),
            scale: node.scale,
            mesh_index: node.mesh_index,
            material_index,
            vertex_count,
            triangle_count,
            bounds_min: local_bounds.map(|b| b.0),
            bounds_max: local_bounds.map(|b| b.1),
        });
    }

    let (bounds_min, bounds_max) = if has_bounds {
        (world_min, world_max)
    } else {
        ([-0.5, 0.0, -0.5], [0.5, 1.0, 0.5])
    };

    let manifest_materials: Vec<ManifestMaterial> = scene
        .materials
        .iter()
        .enumerate()
        .map(|(index, m)| ManifestMaterial {
            index,
            name: if m.name.trim().is_empty() {
                format!("材质_{index}")
            } else {
                m.name.clone()
            },
            base_color_hex: color_to_hex([m.base_color[0], m.base_color[1], m.base_color[2]]),
            alpha: m.base_color[3].clamp(0.0, 1.0),
            metallic: m.metallic.clamp(0.0, 1.0),
            roughness: m.roughness.clamp(0.0, 1.0),
            emissive_hex: color_to_hex(m.emissive),
            double_sided: m.double_sided,
            alpha_mode: m.alpha_mode.to_ascii_lowercase(),
        })
        .collect();

    let byte_reduction_pct = if original_bytes > 0 {
        ((1.0 - (optimized_bytes as f64 / original_bytes as f64)) * 100.0) as f32
    } else {
        0.0
    };

    let stats = ImportStats {
        original_bytes,
        optimized_bytes,
        byte_reduction_pct,
        original_vertices: metrics.original_vertices,
        optimized_vertices: metrics.optimized_vertices,
        original_triangles: metrics.original_triangles,
        optimized_triangles: metrics.optimized_triangles,
        degenerate_removed: metrics.degenerate_removed,
        original_mesh_count: metrics.original_mesh_count,
        unique_mesh_count: metrics.unique_mesh_count,
        estimated_draw_calls: draw_calls,
        original_max_texture_px: metrics.original_max_texture_px,
        optimized_max_texture_px: metrics.optimized_max_texture_px,
        textures_optimized: metrics.textures_optimized,
        preserved_animations: scene.has_skins_or_animations,
        point_splat_count: 0,
    };

    let warnings = build_budget_warnings(&stats, bounds_min, bounds_max);

    ModelManifest {
        source_format: source_format.to_owned(),
        output_format: OutputFormat::Glb,
        nodes: manifest_nodes,
        materials: manifest_materials,
        instance_groups,
        animation_clips: scene.animation_clips.clone(),
        bounds_min,
        bounds_max,
        stats,
        warnings,
    }
}

/// Evaluates `U6.4` and `U8.2` performance & coordinate hygiene warnings.
#[must_use]
pub fn build_budget_warnings(
    stats: &ImportStats,
    bounds_min: [f32; 3],
    bounds_max: [f32; 3],
) -> Vec<String> {
    let mut warnings = Vec::new();
    if stats.estimated_draw_calls > DRAW_CALL_WARNING_THRESHOLD {
        warnings.push(format!(
            "预估 DrawCall ({}) 超过建议上限 {DRAW_CALL_WARNING_THRESHOLD}，建议使用网格模型实例或合并材质",
            stats.estimated_draw_calls
        ));
    }
    if stats.optimized_vertices > VERTEX_WARNING_THRESHOLD {
        warnings.push(format!(
            "模型顶点数 ({}) 超过建议上限 1,000,000，可能影响 WebGPU/WebGL2 帧率",
            stats.optimized_vertices
        ));
    }
    if stats.optimized_max_texture_px > TEXTURE_WARNING_THRESHOLD {
        warnings.push(format!(
            "贴图最大边长 ({}px) 超过建议上限 {TEXTURE_WARNING_THRESHOLD}px，建议开启贴图压缩缩放",
            stats.optimized_max_texture_px
        ));
    }
    let center = [
        (bounds_min[0] + bounds_max[0]) * 0.5,
        (bounds_min[1] + bounds_max[1]) * 0.5,
        (bounds_min[2] + bounds_max[2]) * 0.5,
    ];
    let dist_from_origin =
        (center[0] * center[0] + center[1] * center[1] + center[2] * center[2]).sqrt();
    if dist_from_origin > ORIGIN_OFFSET_WARNING_M {
        warnings.push(format!(
            "模型中心距原点偏移约 {:.0}m（超过 1000m），建议在 DCC 软件中归零或开启独立原点",
            dist_from_origin
        ));
    }
    if bounds_min[1].is_finite() && bounds_min[1].abs() > 5.0 {
        warnings.push(format!(
            "模型底部高度 Y={:.2}m 偏离地面 Y=0，导入后建议校准位置",
            bounds_min[1]
        ));
    }
    warnings
}
