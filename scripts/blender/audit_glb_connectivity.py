#!/usr/bin/env python3
"""
Systematic 3D Disconnected-Component / Floating-Part Audit across ALL 881 ModelLib GLBs.

Parses every glTF 2.0 binary directly using numpy + Blender's mathutils.bvhtree.BVHTree,
applies full node hierarchy transforms, extracts spatially welded triangle shells (catching
both inter-node AND intra-node severed/floating parts), and computes exact surface-to-surface
Minimum Spanning Tree (MST) gaps in world meters.

Usage:
  /Applications/Blender.app/Contents/MacOS/Blender --background --python scripts/blender/audit_glb_connectivity.py
"""
from __future__ import annotations

import json
import math
import struct
import time
from collections import defaultdict
from pathlib import Path
from typing import Any

import numpy as np
from mathutils import Matrix, Quaternion, Vector
from mathutils.bvhtree import BVHTree

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
MODELLIB_DIR = REPO_ROOT / "backend\u200c" / "kits" / "modellib"

COMP_DTYPE = {
    5120: np.int8,
    5121: np.uint8,
    5122: np.int16,
    5123: np.uint16,
    5125: np.uint32,
    5126: np.float32,
}
TYPE_COUNTS = {
    "SCALAR": 1,
    "VEC2": 2,
    "VEC3": 3,
    "VEC4": 4,
    "MAT4": 16,
}


def read_accessor(gltf: dict[str, Any], bin_data: bytes, acc_idx: int) -> np.ndarray:
    acc = gltf["accessors"][acc_idx]
    bv = gltf["bufferViews"][acc["bufferView"]]
    comp_dt = np.dtype(COMP_DTYPE[acc["componentType"]])
    n_comp = TYPE_COUNTS[acc["type"]]
    count = int(acc["count"])
    offset = int(bv.get("byteOffset", 0)) + int(acc.get("byteOffset", 0))
    stride = bv.get("byteStride")
    elem_bytes = comp_dt.itemsize * n_comp

    if stride is None or stride == elem_bytes:
        arr = np.frombuffer(bin_data, dtype=comp_dt, count=count * n_comp, offset=offset)
        return arr.reshape((count, n_comp)) if n_comp > 1 else arr
    # Strided view
    raw = np.frombuffer(bin_data, dtype=np.uint8, count=stride * (count - 1) + elem_bytes, offset=offset)
    rows = np.lib.stride_tricks.as_strided(raw, shape=(count, elem_bytes), strides=(stride, 1))
    arr = np.ascontiguousarray(rows).view(comp_dt)
    return arr.reshape((count, n_comp)) if n_comp > 1 else arr


def node_local_matrix(node: dict[str, Any]) -> Matrix:
    if "matrix" in node:
        m = node["matrix"]
        # glTF matrices are column-major
        return Matrix((
            (m[0], m[4], m[8], m[12]),
            (m[1], m[5], m[9], m[13]),
            (m[2], m[6], m[10], m[14]),
            (m[3], m[7], m[11], m[15]),
        ))
    t = node.get("translation", [0.0, 0.0, 0.0])
    r = node.get("rotation", [0.0, 0.0, 0.0, 1.0])  # [x, y, z, w]
    s = node.get("scale", [1.0, 1.0, 1.0])
    mat_t = Matrix.Translation(Vector((t[0], t[1], t[2])))
    mat_r = Quaternion((r[3], r[0], r[1], r[2])).to_matrix().to_4x4()
    mat_s = Matrix.Diagonal((s[0], s[1], s[2], 1.0))
    return mat_t @ mat_r @ mat_s


def split_welded_shells(verts: np.ndarray, tris: np.ndarray) -> list[tuple[np.ndarray, np.ndarray]]:
    """Split a triangle mesh into spatially welded (1mm tolerance) connected shells."""
    if len(tris) == 0:
        return []
    # Quantize vertices to 0.5mm grid so split sharp edges re-weld cleanly
    q = np.round(verts * 2000.0).astype(np.int64)
    # Fast unique vertex mapping using structured view
    q_contig = np.ascontiguousarray(q)
    q_view = q_contig.view([("x", np.int64), ("y", np.int64), ("z", np.int64)]).ravel()
    _, inv = np.unique(q_view, return_inverse=True)
    n_uniq = int(inv.max()) + 1

    # Union-Find over welded vertex ids connected by triangle edges
    parent = list(range(n_uniq))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    w_tris = inv[tris]
    for a, b, c in w_tris.tolist():
        ra, rb, rc = find(a), find(b), find(c)
        if ra != rb:
            parent[rb] = ra
        if ra != rc:
            parent[rc] = ra

    # Group triangles by root
    groups: dict[int, list[int]] = defaultdict(list)
    for ti, a in enumerate(w_tris[:, 0].tolist()):
        groups[find(a)].append(ti)

    if len(groups) == 1:
        return [(verts, tris)]

    shells: list[tuple[np.ndarray, np.ndarray]] = []
    for tri_indices in groups.values():
        sub_tris = tris[tri_indices]
        used_v, new_inv = np.unique(sub_tris, return_inverse=True)
        shells.append((verts[used_v], new_inv.reshape((-1, 3))))
    return shells


def aabb_distance(a_min: np.ndarray, a_max: np.ndarray, b_min: np.ndarray, b_max: np.ndarray) -> float:
    d = np.maximum(0.0, np.maximum(a_min - b_max, b_min - a_max))
    return float(np.linalg.norm(d))


def point_inside_bvh(bvh: BVHTree, pt: Vector) -> bool:
    # Parity raycast in +X and +Y directions (majority vote for robustness)
    inside_votes = 0
    for d in (Vector((1.0, 0.137, 0.071)).normalized(), Vector((0.091, 1.0, 0.153)).normalized(), Vector((0.113, 0.067, 1.0)).normalized()):
        hits = 0
        orig = pt.copy()
        for _ in range(32):
            loc, _n, _idx, _dist = bvh.ray_cast(orig, d)
            if loc is None:
                break
            hits += 1
            orig = loc + d * 1e-4
        if hits % 2 == 1:
            inside_votes += 1
    return inside_votes >= 2


def component_surface_distance(c1: dict[str, Any], c2: dict[str, Any]) -> float:
    bvh1: BVHTree = c1["bvh"]
    bvh2: BVHTree = c2["bvh"]
    if bvh1.overlap(bvh2):
        return 0.0

    # Check if one component is completely enclosed inside an OPAQUE other component
    # (never allow transparent BLEND glazing to mask floating seats/interiors inside cabs!)
    if not c2.get("is_blend", False) and np.all(c1["min"] >= c2["min"] - 1e-4) and np.all(c1["max"] <= c2["max"] + 1e-4):
        if point_inside_bvh(bvh2, Vector(c1["sample_verts"][0])):
            return 0.0
    if not c1.get("is_blend", False) and np.all(c2["min"] >= c1["min"] - 1e-4) and np.all(c2["max"] <= c1["max"] + 1e-4):
        if point_inside_bvh(bvh1, Vector(c2["sample_verts"][0])):
            return 0.0

    best = 1e9
    for v in c1["sample_verts"]:
        res = bvh2.find_nearest(Vector(v))
        if res[3] is not None and res[3] < best:
            best = res[3]
            if best < 1e-4:
                return 0.0
    for v in c2["sample_verts"]:
        res = bvh1.find_nearest(Vector(v))
        if res[3] is not None and res[3] < best:
            best = res[3]
            if best < 1e-4:
                return 0.0
    return float(best)


def audit_glb(glb_path: Path, slug: str, item_id: str) -> dict[str, Any]:
    data = glb_path.read_bytes()
    json_len = struct.unpack("<I", data[12:16])[0]
    gltf = json.loads(data[20 : 20 + json_len].decode("utf-8"))
    bin_off = 20 + json_len
    bin_data = b""
    if bin_off + 8 <= len(data):
        bin_len = struct.unpack("<I", data[bin_off : bin_off + 4])[0]
        bin_data = data[bin_off + 8 : bin_off + 8 + bin_len]

    nodes = gltf.get("nodes", [])
    meshes = gltf.get("meshes", [])
    materials = gltf.get("materials", [])
    scenes = gltf.get("scenes", [])
    scene_idx = gltf.get("scene", 0)
    root_nodes = scenes[scene_idx].get("nodes", []) if scenes else list(range(len(nodes)))

    components: list[dict[str, Any]] = []
    skipped_mask_nodes = 0

    def visit(ni: int, parent_m: Matrix) -> None:
        nonlocal skipped_mask_nodes
        node = nodes[ni]
        world_m = parent_m @ node_local_matrix(node)
        if "mesh" in node:
            m_idx = node["mesh"]
            mesh = meshes[m_idx]
            node_name = node.get("name") or mesh.get("name") or f"node_{ni}"
            mat_np = np.array(world_m, dtype=np.float64)
            rot_s = mat_np[:3, :3].T
            trans = mat_np[:3, 3]

            for pi, prim in enumerate(mesh.get("primitives", [])):
                mat_i = prim.get("material")
                is_mask = False
                is_blend = False
                if isinstance(mat_i, int) and mat_i < len(materials):
                    mat_obj = materials[mat_i]
                    am = mat_obj.get("alphaMode", "OPAQUE")
                    is_mask = am == "MASK"
                    base = mat_obj.get("pbrMetallicRoughness", {}).get("baseColorFactor", [1.0, 1.0, 1.0, 1.0])
                    is_blend = (am == "BLEND") or (len(base) >= 4 and float(base[3]) < 0.99)
                if is_mask:
                    skipped_mask_nodes += 1
                    continue

                attrs = prim.get("attributes", {})
                if "POSITION" not in attrs:
                    continue
                pos = read_accessor(gltf, bin_data, attrs["POSITION"]).astype(np.float64)
                world_pos = pos @ rot_s + trans

                if "indices" in prim:
                    idx = read_accessor(gltf, bin_data, prim["indices"]).astype(np.int32)
                    tris = idx.reshape((-1, 3))
                else:
                    n_t = len(world_pos) // 3
                    tris = np.arange(n_t * 3, dtype=np.int32).reshape((-1, 3))
                if len(tris) == 0:
                    continue

                # Split into welded shells (caps massive organic/rock meshes only if > 60k tris)
                if len(tris) <= 60000:
                    shells = split_welded_shells(world_pos, tris)
                else:
                    shells = [(world_pos, tris)]

                for si, (sv, st) in enumerate(shells):
                    if len(st) == 0:
                        continue
                    v_min = sv.min(axis=0)
                    v_max = sv.max(axis=0)
                    # Skip microscopic degenerate specks (< 0.5mm)
                    if float(np.linalg.norm(v_max - v_min)) < 1e-4:
                        continue
                    # Build BVHTree
                    bvh = BVHTree.FromPolygons(sv.tolist(), st.tolist(), all_triangles=True)
                    # Subsample vertices for distance checks if huge
                    if len(sv) > 256:
                        step = max(1, len(sv) // 256)
                        sample_v = sv[::step]
                    else:
                        sample_v = sv
                    comp_name = node_name if len(shells) == 1 else f"{node_name}#shell{si}"
                    if len(mesh.get("primitives", [])) > 1:
                        comp_name = f"{comp_name}_p{pi}"
                    components.append({
                        "name": comp_name,
                        "min": v_min,
                        "max": v_max,
                        "center": (v_min + v_max) * 0.5,
                        "size": v_max - v_min,
                        "verts_count": int(len(sv)),
                        "tris_count": int(len(st)),
                        "sample_verts": sample_v,
                        "bvh": bvh,
                        "is_blend": is_blend,
                    })

        for ci in node.get("children", []):
            visit(ci, world_m)

    for rn in root_nodes:
        visit(rn, Matrix.Identity(4))

    if len(components) <= 1:
        return {
            "slug": slug,
            "id": item_id,
            "num_components": len(components),
            "skipped_mask": skipped_mask_nodes,
            "max_mst_gap": 0.0,
            "floating_gaps": [],
            "grounded_gaps": [],
        }

    all_min = np.min([c["min"] for c in components], axis=0)
    all_max = np.max([c["max"] for c in components], axis=0)
    extent = all_max - all_min
    max_dim = float(max(extent[0], extent[1], extent[2], 1e-4))
    ground_y = float(all_min[1])  # Y-up in glTF!

    # Prim's MST with lazy exact distance evaluation (lower-bounded by AABB distance)
    n = len(components)
    in_tree = [False] * n
    # Start from the largest/lowest grounded component
    root_idx = max(
        range(n),
        key=lambda i: (components[i]["min"][1] <= ground_y + 0.08, float(np.prod(np.maximum(components[i]["size"], 0.01)))),
    )
    in_tree[root_idx] = True
    # Track best known exact distance from tree to each outside node
    best_dist = [1e9] * n
    best_from = [-1] * n

    def update_from(u: int) -> None:
        cu = components[u]
        for v in range(n):
            if in_tree[v]:
                continue
            cv = components[v]
            lb = aabb_distance(cu["min"], cu["max"], cv["min"], cv["max"])
            if lb >= best_dist[v]:
                continue
            d = component_surface_distance(cu, cv)
            if d < best_dist[v]:
                best_dist[v] = d
                best_from[v] = u

    update_from(root_idx)
    mst_edges: list[tuple[int, int, float]] = []
    for _ in range(n - 1):
        # Pick closest non-tree node
        v_next = -1
        d_next = 1e9
        for v in range(n):
            if not in_tree[v] and best_dist[v] < d_next:
                d_next = best_dist[v]
                v_next = v
        if v_next < 0:
            break
        in_tree[v_next] = True
        mst_edges.append((best_from[v_next], v_next, d_next))
        update_from(v_next)

    # Identify connected clusters at strict fixed 1.2cm tolerance (never hide 2-3cm gaps on large ships/buildings!)
    touch_eps = 0.012
    # Build adjacency of MST edges <= touch_eps to find island min_y and island membership
    adj: dict[int, list[int]] = defaultdict(list)
    for u, v, d in mst_edges:
        if d <= touch_eps:
            adj[u].append(v)
            adj[v].append(u)

    visited = [False] * n
    comp_island = [-1] * n
    islands: list[list[int]] = []
    for i in range(n):
        if visited[i]:
            continue
        isl: list[int] = []
        stack = [i]
        visited[i] = True
        while stack:
            cur = stack.pop()
            comp_island[cur] = len(islands)
            isl.append(cur)
            for nb in adj[cur]:
                if not visited[nb]:
                    visited[nb] = True
                    stack.append(nb)
        islands.append(isl)

    island_info: list[dict[str, Any]] = []
    for isl in islands:
        imin = np.min([components[i]["min"] for i in isl], axis=0)
        imax = np.max([components[i]["max"] for i in isl], axis=0)
        island_info.append({
            "count": len(isl),
            "min": imin,
            "max": imax,
            "min_y_rel": float(imin[1] - ground_y),
            "tris": sum(components[i]["tris_count"] for i in isl),
            "sample_names": [components[i]["name"] for i in isl[:5]],
        })

    # Find main island (largest by bounding volume * grounded preference)
    main_isl = max(
        range(len(islands)),
        key=lambda idx: (island_info[idx]["min_y_rel"] <= 0.08, float(np.prod(np.maximum(island_info[idx]["max"] - island_info[idx]["min"], 0.02)))),
    )

    floating_gaps: list[dict[str, Any]] = []
    grounded_gaps: list[dict[str, Any]] = []
    for u, v, d in sorted(mst_edges, key=lambda e: -e[2]):
        if d <= touch_eps:
            continue
        iu, iv = comp_island[u], comp_island[v]
        # Determine which side is the detached/smaller island
        det_isl = iv if iu == main_isl or island_info[iv]["count"] <= island_info[iu]["count"] else iu
        info = island_info[det_isl]
        entry = {
            "gap_m": round(float(d), 4),
            "gap_ratio": round(float(d / max_dim), 4),
            "from_part": components[u]["name"],
            "to_part": components[v]["name"],
            "detached_parts": info["sample_names"],
            "detached_count": info["count"],
            "detached_min_y": round(info["min_y_rel"], 4),
            "detached_bbox_size": [round(float(x), 3) for x in (info["max"] - info["min"])],
        }
        if info["min_y_rel"] > 0.035:
            floating_gaps.append(entry)
        else:
            grounded_gaps.append(entry)

    max_mst_gap = max((e[2] for e in mst_edges), default=0.0)
    return {
        "slug": slug,
        "id": item_id,
        "num_components": n,
        "num_islands": len(islands),
        "skipped_mask": skipped_mask_nodes,
        "extent_xyz": [round(float(x), 3) for x in extent],
        "max_mst_gap": round(float(max_mst_gap), 4),
        "max_mst_ratio": round(float(max_mst_gap / max_dim), 4),
        "floating_gaps": floating_gaps,
        "grounded_gaps": grounded_gaps,
    }


def main() -> None:
    import sys
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    slug_filter = set()
    if "--slugs" in argv:
        slug_filter = {s for s in argv[argv.index("--slugs") + 1].split(",") if s}

    t0 = time.time()
    manifest = json.loads((MODELLIB_DIR / "manifest.json").read_text(encoding="utf-8"))
    items = [it for it in manifest["items"] if not slug_filter or it["slug"] in slug_filter]
    results: list[dict[str, Any]] = []

    for idx, it in enumerate(items, start=1):
        slug = it["slug"]
        item_id = it["id"]
        glb_path = MODELLIB_DIR / it["glbUrl"].replace("/kits/modellib/", "")
        res = audit_glb(glb_path, slug, item_id)
        res["name"] = it.get("name", "")
        results.append(res)
        if idx % 100 == 0 or idx == len(items):
            print(f"[audit] {idx}/{len(items)} elapsed={time.time() - t0:.1f}s", flush=True)

    out_path = Path("/tmp/glb_connectivity_audit.json")
    out_path.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")

    floating = [r for r in results if r["floating_gaps"]]
    grounded = [r for r in results if not r["floating_gaps"] and r["grounded_gaps"]]
    floating.sort(key=lambda r: -r["floating_gaps"][0]["gap_m"])
    grounded.sort(key=lambda r: -r["grounded_gaps"][0]["gap_m"])

    print(f"\n=== AUDIT COMPLETE ({len(results)} GLBs in {time.time() - t0:.1f}s) ===")
    print(f"GLBs with FLOATING/AIRBORNE disconnected parts: {len(floating)}")
    print(f"GLBs with GROUNDED-ONLY multi-island separation: {len(grounded)}")

    print("\n--- ALL FLOATING/AIRBORNE DISCONNECTED PARTS (sorted by gap_m) ---")
    for r in floating:
        g0 = r["floating_gaps"][0]
        print(
            f"  {r['slug']}/{r['id']} ({r['name']}): {len(r['floating_gaps'])} floating gap(s), "
            f"max_gap={g0['gap_m']}m ({g0['gap_ratio']*100:.1f}%), min_y={g0['detached_min_y']}m, "
            f"edge={g0['from_part']} <-> {g0['to_part']} parts={g0['detached_parts'][:3]}"
        )

    print("\n--- TOP 40 GROUNDED-ONLY SEPARATED ISLANDS (check vehicles/machinery!) ---")
    priority_slugs = {"vehicles", "outdoor", "agri-kit", "military-kit", "medical-kit", "industrial-kit", "equipment", "people-animals", "ai-samples"}
    for r in grounded:
        if r["slug"] in priority_slugs:
            g0 = r["grounded_gaps"][0]
            print(
                f"  [PRIORITY] {r['slug']}/{r['id']} ({r['name']}): {len(r['grounded_gaps'])} grounded gap(s), "
                f"max_gap={g0['gap_m']}m ({g0['gap_ratio']*100:.1f}%), edge={g0['from_part']} <-> {g0['to_part']} parts={g0['detached_parts'][:3]}"
            )


if __name__ == "__main__":
    main()
