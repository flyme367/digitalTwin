//! Standalone frontend model-import & optimization WASM crate.
//!
//! Converts `.glb`, `.gltf` (+ sidecar `.bin`/textures), `.obj3`, `.obj` (+ `.mtl`), `.stl`, and
//! mesh `.ply` into self-contained optimized `.glb` files while extracting a 1:1 editor manifest
//! (node hierarchy, shared-mesh `ThinInstance` groups, PBR materials, animation clips, bounds,
//! and `U6.4`/`U8.2` performance warnings). Point-cloud `.ply` and `.splat` files are validated
//! and passed through compactly with full bounds/count manifests.
//!
//! Designed exclusively for the editor Web Worker and never linked into the lightweight `publish/`
//! runtime bundle.

pub mod fbx;
pub mod glb_writer;
pub mod optimize;
pub mod parsers;
pub mod types;

use rustc_hash::FxHashMap;

use crate::{
    glb_writer::{repack_animated_glb_images, write_glb},
    optimize::{build_budget_warnings, build_scene_manifest, optimize_scene},
    parsers::{ParsedModel, parse_model_input},
    types::{
        ImportError, ImportOptions, ImportOutput, ImportStats, ManifestNode, ManifestNodeKind,
        ModelManifest, OutputFormat,
    },
};

fn normalize_output_filename(filename: &str, format: OutputFormat) -> String {
    let trimmed = filename.trim();
    let stem = trimmed
        .rsplit_once('.')
        .map(|(s, _)| s)
        .filter(|s| !s.is_empty())
        .unwrap_or(if trimmed.is_empty() { "model" } else { trimmed });
    format!("{stem}.{}", format.extension())
}

/// Converts, optimizes, and analyzes an uploaded 3D model and its optional sidecars.
///
/// Consumes `bytes` by ownership so `.obj3` header normalization, animated `.glb` preservation,
/// and point-cloud `.ply`/`.splat` passthrough avoid whole-file copies.
///
/// # Errors
/// Returns [`ImportError`] if the file format is rejected or geometry decoding/encoding fails.
pub fn import_and_optimize_model(
    filename: &str,
    bytes: Vec<u8>,
    sidecars: &FxHashMap<String, Vec<u8>>,
    options: &ImportOptions,
) -> Result<ImportOutput, ImportError> {
    let original_bytes =
        (bytes.len() as u64).saturating_add(sidecars.values().map(|v| v.len() as u64).sum::<u64>());

    match parse_model_input(filename, bytes, sidecars)? {
        ParsedModel::Scene {
            source_format,
            mut scene,
            original_glb,
        } => {
            let preserve_glb = original_glb.is_some()
                && (scene.has_skins_or_animations || options.preserve_original_glb);
            let passthrough_glb = if preserve_glb { original_glb } else { None };
            let mut effective_options = options.clone();
            effective_options.preserve_original_glb = preserve_glb;
            let metrics = optimize_scene(&mut scene, &effective_options);
            let output_bytes = if let Some(src_glb) = passthrough_glb {
                if metrics.textures_optimized > 0 {
                    repack_animated_glb_images(src_glb, &scene.images)?
                } else {
                    src_glb
                }
            } else {
                write_glb(&scene)?
            };

            let manifest = build_scene_manifest(
                &source_format,
                &scene,
                &metrics,
                original_bytes,
                output_bytes.len() as u64,
            );

            Ok(ImportOutput {
                bytes: output_bytes,
                filename: normalize_output_filename(filename, OutputFormat::Glb),
                format: OutputFormat::Glb,
                manifest,
            })
        }
        ParsedModel::PointCloudPassthrough {
            source_format,
            output_format,
            bytes: out_bytes,
            bounds_min,
            bounds_max,
            point_count,
        } => {
            let stem = filename
                .rsplit_once('.')
                .map(|(s, _)| s)
                .unwrap_or(filename)
                .to_owned();
            let stats = ImportStats {
                original_bytes,
                optimized_bytes: out_bytes.len() as u64,
                byte_reduction_pct: 0.0,
                original_vertices: point_count.saturating_mul(4),
                optimized_vertices: point_count.saturating_mul(4),
                original_triangles: point_count.saturating_mul(2),
                optimized_triangles: point_count.saturating_mul(2),
                degenerate_removed: 0,
                original_mesh_count: 1,
                unique_mesh_count: 1,
                estimated_draw_calls: 1,
                original_max_texture_px: 0,
                optimized_max_texture_px: 0,
                textures_optimized: 0,
                preserved_animations: false,
                point_splat_count: point_count,
            };
            let warnings = build_budget_warnings(&stats, bounds_min, bounds_max);
            let manifest = ModelManifest {
                source_format,
                output_format,
                nodes: vec![ManifestNode {
                    index: 0,
                    parent_index: None,
                    name: stem,
                    kind: ManifestNodeKind::Mesh,
                    position: [0.0, 0.0, 0.0],
                    rotation_deg: [0.0, 0.0, 0.0],
                    scale: [1.0, 1.0, 1.0],
                    mesh_index: Some(0),
                    material_index: None,
                    vertex_count: point_count.saturating_mul(4),
                    triangle_count: point_count.saturating_mul(2),
                    bounds_min: Some(bounds_min),
                    bounds_max: Some(bounds_max),
                }],
                materials: Vec::new(),
                instance_groups: Vec::new(),
                animation_clips: Vec::new(),
                bounds_min,
                bounds_max,
                stats,
                warnings,
            };

            Ok(ImportOutput {
                bytes: out_bytes,
                filename: normalize_output_filename(filename, output_format),
                format: output_format,
                manifest,
            })
        }
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm_bindings {
    use rustc_hash::{FxBuildHasher, FxHashMap};

    use js_sys::{Array, Uint8Array};
    use wasm_bindgen::{JsCast, prelude::*};

    use crate::{import_and_optimize_model, types::ImportOptions};

    /// Owned result handle returned to the editor Web Worker (`free()` releases linear memory).
    #[wasm_bindgen]
    pub struct OptimizedModelResult {
        bytes: Vec<u8>,
        filename: String,
        mime_type: String,
        format: String,
        manifest_json: String,
    }

    #[wasm_bindgen]
    impl OptimizedModelResult {
        /// Optimized binary payload copied into a JS `Uint8Array` ready for Worker transfer.
        #[wasm_bindgen(getter, js_name = "outputBytes")]
        #[must_use]
        pub fn output_bytes(&self) -> Uint8Array {
            Uint8Array::from(self.bytes.as_slice())
        }

        /// Normalized output filename (e.g. `scene.glb`).
        #[wasm_bindgen(getter, js_name = "outputFilename")]
        #[must_use]
        pub fn output_filename(&self) -> String {
            self.filename.clone()
        }

        /// Canonical MIME type for `/api/project-assets`.
        #[wasm_bindgen(getter, js_name = "outputMime")]
        #[must_use]
        pub fn output_mime(&self) -> String {
            self.mime_type.clone()
        }

        /// Output format tag (`"glb"`, `"ply"`, `"splat"`).
        #[wasm_bindgen(getter, js_name = "outputFormat")]
        #[must_use]
        pub fn output_format(&self) -> String {
            self.format.clone()
        }

        /// Serialized `ModelManifest` consumed by the editor authoring layer.
        #[wasm_bindgen(getter, js_name = "manifestJson")]
        #[must_use]
        pub fn manifest_json(&self) -> String {
            self.manifest_json.clone()
        }
    }

    /// Parses, optimizes, and packages a 3D model inside the editor Web Worker.
    ///
    /// # Errors
    /// Returns a JS `Error` string when validation, decoding, or GLB encoding fails.
    #[wasm_bindgen(js_name = "optimizeModel")]
    pub fn optimize_model_wasm(
        filename: &str,
        bytes: Vec<u8>,
        sidecar_names_json: &str,
        sidecar_blobs: &Array,
        options_json: &str,
    ) -> Result<OptimizedModelResult, JsValue> {
        let options: ImportOptions = if options_json.trim().is_empty() {
            ImportOptions::default()
        } else {
            serde_json::from_str(options_json)
                .map_err(|e| JsValue::from_str(&format!("无效的导入优化选项: {e}")))?
        };

        let sidecar_names: Vec<String> = if sidecar_names_json.trim().is_empty() {
            Vec::new()
        } else {
            serde_json::from_str(sidecar_names_json)
                .map_err(|e| JsValue::from_str(&format!("无效的附属文件列表: {e}")))?
        };

        let mut sidecars = FxHashMap::with_capacity_and_hasher(sidecar_names.len(), FxBuildHasher);
        for (idx, name) in sidecar_names.into_iter().enumerate() {
            let blob_val = sidecar_blobs.get(idx as u32);
            if !blob_val.is_undefined() && !blob_val.is_null() {
                let arr = blob_val
                    .dyn_into::<Uint8Array>()
                    .unwrap_or_else(|v| Uint8Array::new(&v));
                let mut buf = vec![0_u8; arr.length() as usize];
                arr.copy_to(&mut buf);
                let key = name
                    .trim()
                    .replace('\\', "/")
                    .trim_start_matches("./")
                    .to_ascii_lowercase();
                sidecars.insert(key, buf);
            }
        }

        let output = import_and_optimize_model(filename, bytes, &sidecars, &options)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let manifest_json = serde_json::to_string(&output.manifest)
            .map_err(|e| JsValue::from_str(&format!("序列化模型清单失败: {e}")))?;

        Ok(OptimizedModelResult {
            bytes: output.bytes,
            filename: output.filename,
            mime_type: output.format.mime_type().to_owned(),
            format: output.format.extension().to_owned(),
            manifest_json,
        })
    }
}

#[cfg(test)]
mod tests {
    use rustc_hash::FxHashMap;

    use gltf::Gltf;

    use crate::{
        import_and_optimize_model,
        types::{ImportOptions, ManifestNodeKind, OutputFormat},
    };

    #[test]
    fn converts_and_welds_ascii_stl_into_valid_glb() {
        let stl = b"solid box\n\
            facet normal 0 0 1\n\
              outer loop\n\
                vertex 0 0 0\n\
                vertex 1 0 0\n\
                vertex 1 1 0\n\
              endloop\n\
            endfacet\n\
            facet normal 0 0 1\n\
              outer loop\n\
                vertex 0 0 0\n\
                vertex 1 1 0\n\
                vertex 0 1 0\n\
              endloop\n\
            endfacet\n\
            endsolid box\n";

        let out = import_and_optimize_model(
            "panel.stl",
            stl.to_vec(),
            &FxHashMap::default(),
            &ImportOptions::default(),
        )
        .expect("stl import should succeed");

        assert_eq!(out.format, OutputFormat::Glb);
        assert_eq!(out.filename, "panel.glb");
        assert!(out.bytes.starts_with(b"glTF\x02\x00\x00\x00"));
        assert_eq!(out.manifest.stats.original_vertices, 6);
        assert_eq!(out.manifest.stats.optimized_vertices, 4);
        assert_eq!(out.manifest.stats.optimized_triangles, 2);

        let parsed = Gltf::from_slice(&out.bytes).expect("output GLB must parse cleanly");
        assert_eq!(parsed.meshes().count(), 1);
        assert_eq!(parsed.nodes().count(), 1);
    }

    #[test]
    fn detects_duplicate_meshes_as_thin_instances_from_obj() {
        let obj = b"o LegA\n\
            v 0 0 0\n\
            v 1 0 0\n\
            v 0 1 0\n\
            f 1 2 3\n\
            o LegB\n\
            v 0 0 0\n\
            v 1 0 0\n\
            v 0 1 0\n\
            f 4 5 6\n";

        let out = import_and_optimize_model(
            "table.obj",
            obj.to_vec(),
            &FxHashMap::default(),
            &ImportOptions::default(),
        )
        .expect("obj import should succeed");

        assert_eq!(out.manifest.stats.original_mesh_count, 2);
        assert_eq!(out.manifest.stats.unique_mesh_count, 1);
        assert_eq!(out.manifest.instance_groups.len(), 1);
        assert_eq!(out.manifest.instance_groups[0].node_indices, vec![0, 1]);
        assert!(
            out.manifest
                .nodes
                .iter()
                .all(|n| n.kind == ManifestNodeKind::MeshInstance)
        );
        assert_eq!(out.manifest.stats.estimated_draw_calls, 1);
    }

    #[test]
    fn normalizes_obj3_and_preserves_hierarchy() {
        let obj = b"o Tower\nv 0 0 0\nv 2 0 0\nv 0 5 0\nf 1 2 3\n";
        let base_glb = import_and_optimize_model(
            "tower.obj",
            obj.to_vec(),
            &FxHashMap::default(),
            &ImportOptions::default(),
        )
        .expect("base glb")
        .bytes;

        let mut obj3 = base_glb;
        obj3[0..4].copy_from_slice(b"obj3");

        let out = import_and_optimize_model(
            "tower.obj3",
            obj3,
            &FxHashMap::default(),
            &ImportOptions::default(),
        )
        .expect("obj3 should normalize and optimize");

        assert_eq!(out.manifest.source_format, "obj3");
        assert_eq!(out.format, OutputFormat::Glb);
        assert!(out.bytes.starts_with(b"glTF\x02\x00\x00\x00"));
        assert_eq!(out.manifest.nodes.len(), 1);
    }

    #[test]
    fn validates_splat_and_computes_bounds() {
        let mut splat = Vec::with_capacity(64);
        for pos in [[0.0_f32, 0.0, 0.0], [10.0_f32, 5.0, -3.0]] {
            for c in pos {
                splat.extend_from_slice(&c.to_le_bytes());
            }
            for s in [0.1_f32, 0.1, 0.1] {
                splat.extend_from_slice(&s.to_le_bytes());
            }
            splat.extend_from_slice(&[255, 255, 255, 255, 128, 128, 128, 255]);
        }

        let orig_ptr = splat.as_ptr();
        let out = import_and_optimize_model(
            "scan.splat",
            splat,
            &FxHashMap::default(),
            &ImportOptions::default(),
        )
        .expect("splat should validate");
        assert_eq!(out.format, OutputFormat::Splat);
        assert_eq!(
            out.bytes.as_ptr(),
            orig_ptr,
            "splat passthrough must transfer ownership without copying"
        );
        assert_eq!(out.manifest.stats.point_splat_count, 2);
        assert_eq!(out.manifest.bounds_min, [0.0, 0.0, -3.0]);
        assert_eq!(out.manifest.bounds_max, [10.0, 5.0, 0.0]);
    }

    #[test]
    fn rejects_unsupported_fbx_with_clear_guidance() {
        let err = import_and_optimize_model(
            "building.fbx",
            b"Kaydara FBX Binary  \x00\x1a\x00".to_vec(),
            &FxHashMap::default(),
            &ImportOptions::default(),
        )
        .expect_err("fbx must be rejected");
        assert!(err.to_string().contains("Blender"));
    }

    #[test]
    fn deduplicates_baked_world_translated_obj_meshes_via_centroid_normalization() {
        // Two identical pillars baked at different X positions (-1.5 vs +1.5) plus a distinct roof.
        let obj = b"\
o Roof
v -2.0 2.0 -1.0
v 2.0 2.0 -1.0
v 2.0 2.0 1.0
v -2.0 2.0 1.0
v 0.0 3.0 0.0
f 1 2 5
f 2 3 5
f 3 4 5
f 4 1 5
o Pillar_Left
v -1.7 0.0 -0.2
v -1.3 0.0 -0.2
v -1.3 2.0 -0.2
v -1.7 2.0 -0.2
v -1.7 0.0 0.2
v -1.3 0.0 0.2
v -1.3 2.0 0.2
v -1.7 2.0 0.2
f 6 9 8 7
f 10 11 12 13
f 6 10 13 9
f 7 8 12 11
o Pillar_Right
v 1.3 0.0 -0.2
v 1.7 0.0 -0.2
v 1.7 2.0 -0.2
v 1.3 2.0 -0.2
v 1.3 0.0 0.2
v 1.7 0.0 0.2
v 1.7 2.0 0.2
v 1.3 2.0 0.2
f 14 17 16 15
f 18 19 20 21
f 14 18 21 17
f 15 16 20 19
";
        let out = import_and_optimize_model(
            "pavilion_demo.obj",
            obj.to_vec(),
            &FxHashMap::default(),
            &ImportOptions::default(),
        )
        .expect("pavilion obj should optimize");

        assert_eq!(out.manifest.instance_groups.len(), 1);
        assert_eq!(out.manifest.instance_groups[0].node_indices.len(), 2);
        assert_eq!(out.manifest.stats.unique_mesh_count, 2);
        assert_eq!(out.manifest.stats.estimated_draw_calls, 2);

        let left = out
            .manifest
            .nodes
            .iter()
            .find(|n| n.name == "Pillar_Left")
            .expect("Pillar_Left node");
        let right = out
            .manifest
            .nodes
            .iter()
            .find(|n| n.name == "Pillar_Right")
            .expect("Pillar_Right node");
        assert_eq!(left.kind, ManifestNodeKind::MeshInstance);
        assert_eq!(right.kind, ManifestNodeKind::MeshInstance);
        assert!((left.position[0] + 1.5).abs() < 1e-3);
        assert!((right.position[0] - 1.5).abs() < 1e-3);
        assert!((out.manifest.bounds_min[0] + 2.0).abs() < 1e-3);
        assert!((out.manifest.bounds_max[0] - 2.0).abs() < 1e-3);
        let parsed = Gltf::from_slice(&out.bytes).expect("valid GLB");
        assert_eq!(parsed.meshes().count(), 2);
    }

    #[test]
    fn simplifies_dense_mesh_when_simplify_ratio_below_one() {
        // Build a 16x16 subdivided terrain grid (512 triangles).
        let mut obj = String::from("o TerrainGrid\n");
        let grid = 16_usize;
        for z in 0..=grid {
            for x in 0..=grid {
                let fx = x as f32;
                let fz = z as f32;
                let fy = (fx * 0.4).sin() * 0.35 + (fz * 0.3).cos() * 0.25;
                obj.push_str(&format!("v {fx} {fy} {fz}\n"));
            }
        }
        let stride = grid + 1;
        for z in 0..grid {
            for x in 0..grid {
                let a = z * stride + x + 1;
                let b = a + 1;
                let c = (z + 1) * stride + x + 1;
                let d = c + 1;
                obj.push_str(&format!("f {a} {b} {d}\nf {a} {d} {c}\n"));
            }
        }

        let opts = ImportOptions {
            simplify_ratio: 0.35,
            ..ImportOptions::default()
        };
        let out =
            import_and_optimize_model("grid.obj", obj.into_bytes(), &FxHashMap::default(), &opts)
                .expect("grid obj should simplify");
        assert_eq!(out.manifest.stats.original_triangles, 512);
        assert!(
            out.manifest.stats.optimized_triangles < 300,
            "expected simplified triangles < 300, got {}",
            out.manifest.stats.optimized_triangles
        );
        assert!(out.manifest.stats.optimized_triangles >= 20);
        assert!(Gltf::from_slice(&out.bytes).is_ok());
    }

    #[test]
    fn rejects_encrypted_b8_glb_with_clear_guidance() {
        let mut fake_b8 = Vec::with_capacity(64);
        fake_b8.extend_from_slice(b"glTF\x02\x00\x00\x00\x40\x00\x00\x00\x2c\x00\x00\x00JSON");
        fake_b8.extend_from_slice(b"7368616e68616962692e636f6d4030304b64dc61f49e");
        let err = import_and_optimize_model(
            "protected.glb",
            fake_b8,
            &FxHashMap::default(),
            &ImportOptions::default(),
        )
        .expect_err("encrypted B8 glb must fail gracefully");
        assert!(err.to_string().contains("官方加密保护资源"));
    }

    #[test]
    fn passthrough_ply_and_animated_obj3_preserve_owned_buffer_without_copy() {
        // 1. Point-cloud PLY passes through owning the exact input allocation.
        let ply = b"ply\nformat ascii 1.0\nelement vertex 2\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n2 3 4\n".to_vec();
        let ply_ptr = ply.as_ptr();
        let ply_out = import_and_optimize_model(
            "cloud.ply",
            ply,
            &FxHashMap::default(),
            &ImportOptions::default(),
        )
        .expect("ply point cloud passthrough");
        assert_eq!(ply_out.format, OutputFormat::Ply);
        assert_eq!(ply_out.bytes.as_ptr(), ply_ptr);
        assert_eq!(ply_out.manifest.bounds_max, [2.0, 3.0, 4.0]);

        // 2. Animated `.obj3` rewrites header in-place and returns the exact buffer without cloning.
        let mut bin = Vec::new();
        for f in [0.0_f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0] {
            bin.extend_from_slice(&f.to_le_bytes());
        }
        // Keyframe times (2 floats) + translations (2 vec3)
        let time_offset = bin.len();
        for f in [0.0_f32, 1.0] {
            bin.extend_from_slice(&f.to_le_bytes());
        }
        let val_offset = bin.len();
        for f in [0.0_f32, 0.0, 0.0, 0.0, 2.0, 0.0] {
            bin.extend_from_slice(&f.to_le_bytes());
        }
        let json = serde_json::json!({
            "asset": { "version": "2.0" },
            "scene": 0,
            "scenes": [{ "nodes": [0] }],
            "nodes": [{ "name": "Mover", "mesh": 0 }],
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }],
            "animations": [{
                "name": "Lift",
                "channels": [{ "sampler": 0, "target": { "node": 0, "path": "translation" } }],
                "samplers": [{ "input": 1, "output": 2, "interpolation": "LINEAR" }]
            }],
            "accessors": [
                { "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [0, 0, 0], "max": [1, 1, 0] },
                { "bufferView": 1, "componentType": 5126, "count": 2, "type": "SCALAR", "min": [0], "max": [1] },
                { "bufferView": 2, "componentType": 5126, "count": 2, "type": "VEC3" }
            ],
            "bufferViews": [
                { "buffer": 0, "byteOffset": 0, "byteLength": 36 },
                { "buffer": 0, "byteOffset": time_offset, "byteLength": 8 },
                { "buffer": 0, "byteOffset": val_offset, "byteLength": 24 }
            ],
            "buffers": [{ "byteLength": bin.len() }]
        });
        let json_bytes = serde_json::to_vec(&json).expect("anim json");
        let mut anim_obj3 =
            crate::glb_writer::pack_glb_container(&json_bytes, &bin).expect("pack animated glb");
        anim_obj3[0..4].copy_from_slice(b"obj3");
        let anim_ptr = anim_obj3.as_ptr();

        let anim_out = import_and_optimize_model(
            "lift.obj3",
            anim_obj3,
            &FxHashMap::default(),
            &ImportOptions::default(),
        )
        .expect("animated obj3 passthrough");
        assert!(anim_out.manifest.stats.preserved_animations);
        assert_eq!(anim_out.manifest.animation_clips, vec!["Lift"]);
        assert_eq!(&anim_out.bytes[0..4], b"glTF");
        assert_eq!(
            anim_out.bytes.as_ptr(),
            anim_ptr,
            "animated obj3 must normalize magic in-place and transfer ownership without cloning"
        );
        assert!(Gltf::from_slice(&anim_out.bytes).is_ok());
    }

    #[test]
    fn pack_glb_container_aligns_all_mod4_json_and_bin_lengths_without_extra_copies() {
        for json_extra in 0..4 {
            let mut json = br#"{"asset":{"version":"2.0"}}"#.to_vec();
            json.extend(std::iter::repeat_n(b' ', json_extra));
            for bin_len in 0..=7 {
                let bin = vec![0xAB_u8; bin_len];
                let packed =
                    crate::glb_writer::pack_glb_container(&json, &bin).expect("pack glb container");
                assert_eq!(packed.len() % 4, 0);
                let glb = gltf::Glb::from_slice(&packed).expect("valid glb container");
                assert_eq!(glb.json.len() % 4, 0);
                assert!(glb.json.starts_with(&json));
                assert!(glb.json[json.len()..].iter().all(|&b| b == b' '));
                if bin_len == 0 {
                    assert!(glb.bin.is_none());
                } else {
                    let parsed_bin = glb.bin.as_deref().expect("bin chunk present");
                    assert_eq!(parsed_bin.len() % 4, 0);
                    assert_eq!(&parsed_bin[..bin_len], &bin[..]);
                    assert!(parsed_bin[bin_len..].iter().all(|&b| b == 0));
                }
            }
        }
    }

    fn build_noisy_png_bytes(width: u32, height: u32) -> Vec<u8> {
        let mut rgba = image::RgbaImage::new(width, height);
        for (x, y, px) in rgba.enumerate_pixels_mut() {
            let h = x.wrapping_mul(374_761_393) ^ y.wrapping_mul(668_265_263);
            let h2 = h.wrapping_mul(1_274_126_177);
            *px = image::Rgba([
                (h2 & 0xFF) as u8,
                ((h2 >> 8) & 0xFF) as u8,
                ((h2 >> 16) & 0xFF) as u8,
                255,
            ]);
        }
        let mut out = Vec::new();
        let dyn_img = image::DynamicImage::ImageRgba8(rgba);
        dyn_img
            .write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png)
            .expect("encode png");
        out
    }

    #[test]
    fn animated_skinned_glb_compacts_dead_image_buffer_view_and_preserves_float_alignment() {
        let large_png = build_noisy_png_bytes(128, 128);
        assert!(
            large_png.len() > 20_000,
            "noisy 128x128 PNG should be large"
        );

        let mut bin = Vec::new();
        // bv 0: large compressible image placed *before* animation/skin/geometry views
        let img_offset = 0_usize;
        bin.extend_from_slice(&large_png);
        // Intentionally pad only by 1 or to non-8-byte mod4 boundary to test alignment preservation
        while bin.len() % 4 != 0 {
            bin.push(0);
        }
        let pos_offset = bin.len();
        for f in [0.0_f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0] {
            bin.extend_from_slice(&f.to_le_bytes());
        }
        while bin.len() % 4 != 0 {
            bin.push(0);
        }
        let uv_offset = bin.len();
        for f in [0.0_f32, 0.0, 1.0, 0.0, 0.0, 1.0] {
            bin.extend_from_slice(&f.to_le_bytes());
        }
        while bin.len() % 4 != 0 {
            bin.push(0);
        }
        let anim_time_offset = bin.len();
        let anim_times = [0.0_f32, 1.5_f32];
        for f in anim_times {
            bin.extend_from_slice(&f.to_le_bytes());
        }
        let anim_val_offset = bin.len();
        let anim_vals = [0.0_f32, 0.0, 0.0, 0.0, 3.25_f32, 0.0];
        for f in anim_vals {
            bin.extend_from_slice(&f.to_le_bytes());
        }
        let ibm_offset = bin.len();
        let mut expected_ibm_bytes = Vec::with_capacity(64);
        for i in 0..16 {
            let v = if i % 5 == 0 {
                1.0_f32
            } else {
                (i as f32) * 0.25
            };
            expected_ibm_bytes.extend_from_slice(&v.to_le_bytes());
        }
        bin.extend_from_slice(&expected_ibm_bytes);

        let doc = serde_json::json!({
            "asset": { "version": "2.0" },
            "scene": 0,
            "scenes": [{ "nodes": [0, 1] }],
            "nodes": [
                { "name": "SkinnedMesh", "mesh": 0, "skin": 0 },
                { "name": "Joint0" }
            ],
            "skins": [{ "inverseBindMatrices": 4, "joints": [1] }],
            "materials": [{
                "pbrMetallicRoughness": {
                    "baseColorTexture": { "index": 0 }
                }
            }],
            "textures": [{ "source": 0 }],
            "images": [{ "bufferView": 0, "mimeType": "image/png" }],
            "meshes": [{
                "primitives": [{
                    "attributes": { "POSITION": 0, "TEXCOORD_0": 1 },
                    "material": 0
                }]
            }],
            "animations": [{
                "name": "Slide",
                "channels": [{ "sampler": 0, "target": { "node": 1, "path": "translation" } }],
                "samplers": [{ "input": 2, "output": 3, "interpolation": "LINEAR" }]
            }],
            "accessors": [
                { "bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC3", "min": [0, 0, 0], "max": [1, 1, 0] },
                { "bufferView": 2, "componentType": 5126, "count": 3, "type": "VEC2" },
                { "bufferView": 3, "componentType": 5126, "count": 2, "type": "SCALAR", "min": [0], "max": [1.5] },
                { "bufferView": 4, "componentType": 5126, "count": 2, "type": "VEC3" },
                { "bufferView": 5, "componentType": 5126, "count": 1, "type": "MAT4" }
            ],
            "bufferViews": [
                { "buffer": 0, "byteOffset": img_offset, "byteLength": large_png.len() },
                { "buffer": 0, "byteOffset": pos_offset, "byteLength": 36 },
                { "buffer": 0, "byteOffset": uv_offset, "byteLength": 24 },
                { "buffer": 0, "byteOffset": anim_time_offset, "byteLength": 8 },
                { "buffer": 0, "byteOffset": anim_val_offset, "byteLength": 24 },
                { "buffer": 0, "byteOffset": ibm_offset, "byteLength": 64 }
            ],
            "buffers": [{ "byteLength": bin.len() }]
        });
        let src_glb =
            crate::glb_writer::pack_glb_container(&serde_json::to_vec(&doc).expect("json"), &bin)
                .expect("pack glb");
        let src_len = src_glb.len();

        let out = import_and_optimize_model(
            "rig.glb",
            src_glb,
            &FxHashMap::default(),
            &ImportOptions {
                optimize_textures: true,
                max_texture_dim: 64,
                jpeg_quality: 75,
                ..ImportOptions::default()
            },
        )
        .expect("optimize animated glb");

        assert!(out.manifest.stats.preserved_animations);
        assert_eq!(out.manifest.stats.textures_optimized, 1);
        assert!(
            out.bytes.len() < src_len,
            "expected compacted GLB ({}) < input ({src_len})",
            out.bytes.len()
        );

        let parsed = Gltf::from_slice(&out.bytes).expect("repacked GLB parses cleanly");
        let repacked_bin = parsed.blob.as_deref().expect("bin present");
        for bv in parsed.views() {
            let off = bv.offset();
            let len = bv.length();
            assert!(off + len <= repacked_bin.len());
            // Kept float bufferViews (1..=5) and optimized image view (0) remain 4-byte aligned.
            assert_eq!(
                off % 4,
                0,
                "bufferView {} offset {off} not 4-byte aligned",
                bv.index()
            );
        }

        // Verify skin IBM bytes (bufferView 5) match original 64 bytes verbatim.
        let ibm_view = parsed.views().nth(5).expect("ibm bufferView");
        assert_eq!(
            &repacked_bin[ibm_view.offset()..ibm_view.offset() + ibm_view.length()],
            expected_ibm_bytes.as_slice()
        );
    }

    #[test]
    fn repack_animated_glb_preserves_aliased_shared_and_overlapping_buffer_views() {
        // Test:
        // - bv 0: protected raw blob also referenced by custom extension outside images/bufferViews
        // - bv 1: geometry view overlapping bv 2
        // - bv 2: unreferenced bytes for images[1] & images[2] sharing bv 2
        let mut bin = Vec::new();
        let protected_bytes = b"PROTECTED_DATA!!"; // 16 bytes at offset 0
        bin.extend_from_slice(protected_bytes);
        let shared_geom_and_overlap = vec![0x7E_u8; 64]; // at offset 16..80
        bin.extend_from_slice(&shared_geom_and_overlap);
        let dead_png = build_noisy_png_bytes(128, 128);
        let dead_offset = bin.len(); // 80
        bin.extend_from_slice(&dead_png);

        let doc = serde_json::json!({
            "asset": { "version": "2.0" },
            "extensions": { "VENDOR_extra": { "bufferView": 0 } },
            "images": [
                { "bufferView": 0, "mimeType": "image/png" },
                { "bufferView": 2, "mimeType": "image/png" },
                { "bufferView": 2, "mimeType": "image/png" }
            ],
            "bufferViews": [
                { "buffer": 0, "byteOffset": 0, "byteLength": 16 },
                { "buffer": 0, "byteOffset": 16, "byteLength": 64 },
                { "buffer": 0, "byteOffset": 48, "byteLength": 32 + dead_png.len() }
            ],
            "buffers": [{ "byteLength": bin.len() }]
        });
        let src_glb =
            crate::glb_writer::pack_glb_container(&serde_json::to_vec(&doc).expect("json"), &bin)
                .expect("pack src");

        let tiny = vec![1_u8, 2, 3, 4];
        let opt_imgs = vec![
            crate::types::RawImage {
                name: None,
                mime_type: "image/jpeg".to_owned(),
                bytes: tiny.clone(),
            },
            crate::types::RawImage {
                name: None,
                mime_type: "image/jpeg".to_owned(),
                bytes: vec![5_u8, 6, 7],
            },
            crate::types::RawImage {
                name: None,
                mime_type: "image/jpeg".to_owned(),
                bytes: vec![8_u8, 9, 10, 11],
            },
        ];

        let repacked =
            crate::glb_writer::repack_animated_glb_images(src_glb, &opt_imgs).expect("repack");
        let glb = gltf::Glb::from_slice(&repacked).expect("valid glb");
        let repacked_doc: serde_json::Value =
            serde_json::from_slice(glb.json.as_ref()).expect("json");
        let repacked_bin = glb.bin.as_deref().expect("bin");

        let bvs = repacked_doc["bufferViews"].as_array().expect("bvs");
        // bv 0 & bv 1 kept untouched! bv 0 still contains PROTECTED_DATA!!
        let bv0_off = bvs[0]["byteOffset"].as_u64().unwrap() as usize;
        assert_eq!(&repacked_bin[bv0_off..bv0_off + 16], protected_bytes);
        let bv1_off = bvs[1]["byteOffset"].as_u64().unwrap() as usize;
        assert_eq!(
            &repacked_bin[bv1_off..bv1_off + 64],
            shared_geom_and_overlap.as_slice()
        );

        // images[0], images[1], images[2] must each have distinct bufferViews after aliasing split
        let img0_bv = repacked_doc["images"][0]["bufferView"].as_u64().unwrap() as usize;
        let img1_bv = repacked_doc["images"][1]["bufferView"].as_u64().unwrap() as usize;
        let img2_bv = repacked_doc["images"][2]["bufferView"].as_u64().unwrap() as usize;
        assert_ne!(img0_bv, 0, "protected bv 0 must not be overwritten");
        assert_ne!(
            img1_bv, img2_bv,
            "aliased images[1] & [2] must split cleanly"
        );
        assert_eq!(
            &repacked_bin[bvs[img0_bv]["byteOffset"].as_u64().unwrap() as usize
                ..bvs[img0_bv]["byteOffset"].as_u64().unwrap() as usize + 4],
            tiny.as_slice()
        );
        assert_eq!(
            &repacked_bin[bvs[img1_bv]["byteOffset"].as_u64().unwrap() as usize
                ..bvs[img1_bv]["byteOffset"].as_u64().unwrap() as usize + 3],
            &[5_u8, 6, 7]
        );
        assert_eq!(
            &repacked_bin[bvs[img2_bv]["byteOffset"].as_u64().unwrap() as usize
                ..bvs[img2_bv]["byteOffset"].as_u64().unwrap() as usize + 4],
            &[8_u8, 9, 10, 11]
        );
        let _ = dead_offset;
    }

    #[test]
    fn static_glb_passthrough_preserves_uv1_and_khr_material_extensions() {
        let mut bin: Vec<u8> = Vec::new();
        for f in [0.0_f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0] {
            bin.extend_from_slice(&f.to_le_bytes());
        }
        let uv0_offset = bin.len();
        for f in [0.0_f32, 0.0, 2.0, 0.0, 0.0, 2.0] {
            bin.extend_from_slice(&f.to_le_bytes());
        }
        let uv1_offset = bin.len();
        for f in [0.1_f32, 0.2, 0.5, 0.2, 0.1, 0.6] {
            bin.extend_from_slice(&f.to_le_bytes());
        }
        let doc = serde_json::json!({
            "asset": { "version": "2.0" },
            "extensionsUsed": ["KHR_materials_emissive_strength"],
            "scene": 0,
            "scenes": [{ "nodes": [0] }],
            "nodes": [{ "name": "BakedBuilding", "mesh": 0 }],
            "materials": [{
                "name": "BakedMat",
                "emissiveFactor": [1.0, 0.5, 0.1],
                "extensions": {
                    "KHR_materials_emissive_strength": { "emissiveStrength": 3.5 }
                }
            }],
            "meshes": [{
                "primitives": [{
                    "attributes": { "POSITION": 0, "TEXCOORD_0": 1, "TEXCOORD_1": 2 },
                    "material": 0
                }]
            }],
            "accessors": [
                { "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [0, 0, 0], "max": [1, 1, 0] },
                { "bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC2" },
                { "bufferView": 2, "componentType": 5126, "count": 3, "type": "VEC2" }
            ],
            "bufferViews": [
                { "buffer": 0, "byteOffset": 0, "byteLength": 36 },
                { "buffer": 0, "byteOffset": uv0_offset, "byteLength": 24 },
                { "buffer": 0, "byteOffset": uv1_offset, "byteLength": 24 }
            ],
            "buffers": [{ "byteLength": bin.len() }]
        });
        let json_bytes = serde_json::to_vec(&doc).expect("serialize glb json");
        let glb = crate::glb_writer::pack_glb_container(&json_bytes, &bin).expect("pack glb");
        let opts = ImportOptions {
            optimize_textures: false,
            max_texture_dim: 4096,
            preserve_original_glb: true,
            ..ImportOptions::default()
        };
        let out = import_and_optimize_model(
            "baked_factory.glb",
            glb.clone(),
            &FxHashMap::default(),
            &opts,
        )
        .expect("passthrough import");
        assert_eq!(
            out.bytes, glb,
            "static GLB with preserve_original_glb must be byte-identical"
        );
        assert_eq!(out.manifest.nodes.len(), 1);
        assert_eq!(out.manifest.nodes[0].name, "BakedBuilding");
        assert!(!out.manifest.stats.preserved_animations);
    }

    fn fbx_bin_prop_i64(v: i64) -> Vec<u8> {
        let mut b = vec![b'L'];
        b.extend_from_slice(&v.to_le_bytes());
        b
    }

    fn fbx_bin_prop_f64(v: f64) -> Vec<u8> {
        let mut b = vec![b'D'];
        b.extend_from_slice(&v.to_le_bytes());
        b
    }

    fn fbx_bin_prop_str(s: &str) -> Vec<u8> {
        let mut b = vec![b'S'];
        b.extend_from_slice(&(s.len() as u32).to_le_bytes());
        b.extend_from_slice(s.as_bytes());
        b
    }

    fn fbx_bin_prop_f64_arr_zlib(vals: &[f64]) -> Vec<u8> {
        use std::io::Write;
        let mut raw = Vec::with_capacity(vals.len() * 8);
        for &v in vals {
            raw.extend_from_slice(&v.to_le_bytes());
        }
        let mut enc = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        enc.write_all(&raw).expect("zlib write");
        let comp = enc.finish().expect("zlib finish");
        let mut b = vec![b'd'];
        b.extend_from_slice(&(vals.len() as u32).to_le_bytes());
        b.extend_from_slice(&1_u32.to_le_bytes()); // zlib
        b.extend_from_slice(&(comp.len() as u32).to_le_bytes());
        b.extend_from_slice(&comp);
        b
    }

    fn fbx_bin_prop_i32_arr(vals: &[i32]) -> Vec<u8> {
        let mut raw = Vec::with_capacity(vals.len() * 4);
        for &v in vals {
            raw.extend_from_slice(&v.to_le_bytes());
        }
        let mut b = vec![b'i'];
        b.extend_from_slice(&(vals.len() as u32).to_le_bytes());
        b.extend_from_slice(&0_u32.to_le_bytes()); // raw
        b.extend_from_slice(&(raw.len() as u32).to_le_bytes());
        b.extend_from_slice(&raw);
        b
    }

    struct FbxBinNode {
        name: String,
        props: Vec<Vec<u8>>,
        children: Vec<FbxBinNode>,
    }

    fn encode_fbx_bin_node(node: &FbxBinNode, buf: &mut Vec<u8>) {
        let start = buf.len();
        buf.extend_from_slice(&[0_u8; 13]); // placeholder header
        buf.extend_from_slice(node.name.as_bytes());
        let prop_start = buf.len();
        for p in &node.props {
            buf.extend_from_slice(p);
        }
        let prop_len = buf.len() - prop_start;
        if !node.children.is_empty() {
            for ch in &node.children {
                encode_fbx_bin_node(ch, buf);
            }
            buf.extend_from_slice(&[0_u8; 13]); // children null sentinel
        }
        let end = buf.len();
        buf[start..start + 4].copy_from_slice(&(end as u32).to_le_bytes());
        buf[start + 4..start + 8].copy_from_slice(&(node.props.len() as u32).to_le_bytes());
        buf[start + 8..start + 12].copy_from_slice(&(prop_len as u32).to_le_bytes());
        buf[start + 12] = node.name.len() as u8;
    }

    #[test]
    fn converts_binary_fbx_7400_zlib_with_hierarchy_transforms_and_pbr_material_to_glb() {
        let geom = FbxBinNode {
            name: "Geometry".to_owned(),
            props: vec![
                fbx_bin_prop_i64(100),
                fbx_bin_prop_str("Geometry::RoofMesh\0\x01Geometry"),
                fbx_bin_prop_str("Mesh"),
            ],
            children: vec![
                FbxBinNode {
                    name: "Vertices".to_owned(),
                    props: vec![fbx_bin_prop_f64_arr_zlib(&[
                        0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 2.0, 1.0, 0.0, 0.0, 1.0, 0.0,
                    ])],
                    children: vec![],
                },
                FbxBinNode {
                    name: "PolygonVertexIndex".to_owned(),
                    props: vec![fbx_bin_prop_i32_arr(&[0, 1, 2, -4])],
                    children: vec![],
                },
                FbxBinNode {
                    name: "LayerElementUV".to_owned(),
                    props: vec![],
                    children: vec![
                        FbxBinNode {
                            name: "MappingInformationType".to_owned(),
                            props: vec![fbx_bin_prop_str("ByVertice")],
                            children: vec![],
                        },
                        FbxBinNode {
                            name: "UV".to_owned(),
                            props: vec![fbx_bin_prop_f64_arr_zlib(&[
                                0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0,
                            ])],
                            children: vec![],
                        },
                    ],
                },
            ],
        };

        let parent_model = FbxBinNode {
            name: "Model".to_owned(),
            props: vec![
                fbx_bin_prop_i64(200),
                fbx_bin_prop_str("Model::BuildingRoot\0\x01Model"),
                fbx_bin_prop_str("Null"),
            ],
            children: vec![FbxBinNode {
                name: "Properties70".to_owned(),
                props: vec![],
                children: vec![FbxBinNode {
                    name: "P".to_owned(),
                    props: vec![
                        fbx_bin_prop_str("Lcl Translation"),
                        fbx_bin_prop_str("Lcl Translation"),
                        fbx_bin_prop_str(""),
                        fbx_bin_prop_str("A"),
                        fbx_bin_prop_f64(10.0),
                        fbx_bin_prop_f64(2.0),
                        fbx_bin_prop_f64(-3.0),
                    ],
                    children: vec![],
                }],
            }],
        };

        let child_model = FbxBinNode {
            name: "Model".to_owned(),
            props: vec![
                fbx_bin_prop_i64(201),
                fbx_bin_prop_str("Model::RoofPanel\0\x01Model"),
                fbx_bin_prop_str("Mesh"),
            ],
            children: vec![FbxBinNode {
                name: "Properties70".to_owned(),
                props: vec![],
                children: vec![
                    FbxBinNode {
                        name: "P".to_owned(),
                        props: vec![
                            fbx_bin_prop_str("Lcl Translation"),
                            fbx_bin_prop_str("Lcl Translation"),
                            fbx_bin_prop_str(""),
                            fbx_bin_prop_str("A"),
                            fbx_bin_prop_f64(0.0),
                            fbx_bin_prop_f64(5.0),
                            fbx_bin_prop_f64(0.0),
                        ],
                        children: vec![],
                    },
                    FbxBinNode {
                        name: "P".to_owned(),
                        props: vec![
                            fbx_bin_prop_str("Lcl Scaling"),
                            fbx_bin_prop_str("Lcl Scaling"),
                            fbx_bin_prop_str(""),
                            fbx_bin_prop_str("A"),
                            fbx_bin_prop_f64(2.0),
                            fbx_bin_prop_f64(2.0),
                            fbx_bin_prop_f64(2.0),
                        ],
                        children: vec![],
                    },
                ],
            }],
        };

        let mat = FbxBinNode {
            name: "Material".to_owned(),
            props: vec![
                fbx_bin_prop_i64(300),
                fbx_bin_prop_str("Material::CopperRoof\0\x01Material"),
                fbx_bin_prop_str(""),
            ],
            children: vec![FbxBinNode {
                name: "Properties70".to_owned(),
                props: vec![],
                children: vec![
                    FbxBinNode {
                        name: "P".to_owned(),
                        props: vec![
                            fbx_bin_prop_str("DiffuseColor"),
                            fbx_bin_prop_str("Color"),
                            fbx_bin_prop_str(""),
                            fbx_bin_prop_str("A"),
                            fbx_bin_prop_f64(0.8),
                            fbx_bin_prop_f64(0.35),
                            fbx_bin_prop_f64(0.15),
                        ],
                        children: vec![],
                    },
                    FbxBinNode {
                        name: "P".to_owned(),
                        props: vec![
                            fbx_bin_prop_str("Opacity"),
                            fbx_bin_prop_str("Number"),
                            fbx_bin_prop_str(""),
                            fbx_bin_prop_str("A"),
                            fbx_bin_prop_f64(0.75),
                        ],
                        children: vec![],
                    },
                ],
            }],
        };

        let objects = FbxBinNode {
            name: "Objects".to_owned(),
            props: vec![],
            children: vec![geom, parent_model, child_model, mat],
        };
        let connections = FbxBinNode {
            name: "Connections".to_owned(),
            props: vec![],
            children: vec![
                FbxBinNode {
                    name: "C".to_owned(),
                    props: vec![
                        fbx_bin_prop_str("OO"),
                        fbx_bin_prop_i64(100),
                        fbx_bin_prop_i64(201),
                    ],
                    children: vec![],
                },
                FbxBinNode {
                    name: "C".to_owned(),
                    props: vec![
                        fbx_bin_prop_str("OO"),
                        fbx_bin_prop_i64(300),
                        fbx_bin_prop_i64(201),
                    ],
                    children: vec![],
                },
                FbxBinNode {
                    name: "C".to_owned(),
                    props: vec![
                        fbx_bin_prop_str("OO"),
                        fbx_bin_prop_i64(201),
                        fbx_bin_prop_i64(200),
                    ],
                    children: vec![],
                },
            ],
        };

        let mut fbx = Vec::new();
        fbx.extend_from_slice(b"Kaydara FBX Binary  \x00\x1a\x00");
        fbx.extend_from_slice(&7400_u32.to_le_bytes());
        encode_fbx_bin_node(&objects, &mut fbx);
        encode_fbx_bin_node(&connections, &mut fbx);
        fbx.extend_from_slice(&[0_u8; 13]);

        let out = import_and_optimize_model(
            "copper_hall.fbx",
            fbx,
            &FxHashMap::default(),
            &ImportOptions::default(),
        )
        .expect("binary FBX 7400 with zlib must convert to valid GLB");

        assert_eq!(out.format, OutputFormat::Glb);
        assert_eq!(out.filename, "copper_hall.glb");
        assert_eq!(out.manifest.source_format, "fbx");
        assert_eq!(out.manifest.stats.optimized_triangles, 2);
        assert_eq!(out.manifest.nodes.len(), 2);
        let root_node = out
            .manifest
            .nodes
            .iter()
            .find(|n| n.name == "BuildingRoot")
            .expect("BuildingRoot node");
        let roof_node = out
            .manifest
            .nodes
            .iter()
            .find(|n| n.name == "RoofPanel")
            .expect("RoofPanel node");
        assert_eq!(roof_node.parent_index, Some(root_node.index));
        assert!((root_node.position[0] - 10.0).abs() < 1e-3);
        assert!((roof_node.scale[0] - 2.0).abs() < 1e-3);
        assert_eq!(out.manifest.materials.len(), 1);
        assert_eq!(out.manifest.materials[0].name, "CopperRoof");
        assert!((out.manifest.materials[0].alpha - 0.75).abs() < 1e-3);

        let parsed = Gltf::from_slice(&out.bytes).expect("output GLB must parse cleanly");
        assert_eq!(parsed.meshes().count(), 1);
        assert_eq!(parsed.materials().count(), 1);
        let mat0 = parsed.materials().next().expect("material 0");
        assert_eq!(mat0.alpha_mode(), gltf::material::AlphaMode::Blend);
        let bcf = mat0.pbr_metallic_roughness().base_color_factor();
        assert!((bcf[0] - 0.8).abs() < 1e-3);
        assert!((bcf[1] - 0.35).abs() < 1e-3);
        assert!((bcf[2] - 0.15).abs() < 1e-3);
        assert!((bcf[3] - 0.75).abs() < 1e-3);
    }

    #[test]
    fn converts_ascii_fbx_with_hierarchy_and_breaks_parent_cycles_safely() {
        let ascii_fbx = b"; FBX 7.4.0 project file
Objects:  {
    Geometry: 1001, \"Geometry::Base\", \"Mesh\" {
        Vertices: *9 {
            a: 0,0,0, 1,0,0, 0,1,0
        }
        PolygonVertexIndex: *3 {
            a: 0,1,-3
        }
    }
    Model: 2001, \"Model::ParentA\", \"Mesh\" {
        Properties70:  {
            P: \"Lcl Translation\", \"Lcl Translation\", \"\", \"A\", 3.0, 4.0, 5.0
        }
    }
    Model: 2002, \"Model::ChildB\", \"Null\" {
        Properties70:  {
            P: \"Lcl Translation\", \"Lcl Translation\", \"\", \"A\", 1.0, 0.0, 0.0
        }
    }
    Material: 3001, \"Material::Steel\", \"\" {
        Properties70:  {
            P: \"DiffuseColor\", \"Color\", \"\", \"A\", 0.2, 0.4, 0.9
        }
    }
}
Connections:  {
    C: \"OO\",1001,2001
    C: \"OO\",3001,2001
    C: \"OO\",2002,2001
    C: \"OO\",2001,2002
}
";
        let out = import_and_optimize_model(
            "frame_ascii.fbx",
            ascii_fbx.to_vec(),
            &FxHashMap::default(),
            &ImportOptions::default(),
        )
        .expect("ASCII FBX with cyclic Model connections must convert without hanging");

        assert_eq!(out.format, OutputFormat::Glb);
        assert_eq!(out.manifest.source_format, "fbx");
        assert_eq!(out.manifest.stats.optimized_triangles, 1);
        assert_eq!(out.manifest.materials.len(), 1);
        assert_eq!(out.manifest.materials[0].name, "Steel");
        // Cyclic parents must be broken so no node points into a cycle.
        assert!(out.manifest.nodes.iter().all(|n| n.parent_index.is_none()));
        assert!(Gltf::from_slice(&out.bytes).is_ok());
    }

    #[test]
    fn ascii_fbx_layer_element_uv_and_index_to_direct_do_not_corrupt_uv_array() {
        let ascii_fbx = br#"; FBX 7.4.0 project file
Objects:  {
    Geometry: 1001, "Geometry::TexturedQuad", "Mesh" {
        Vertices: *12 {
            a: 0,0,0, 2,0,0, 2,2,0, 0,2,0
        }
        PolygonVertexIndex: *4 {
            a: 0,1,2,-4
        }
        LayerElementNormal: 0 {
            MappingInformationType: "ByPolygon"
            ReferenceInformationType: "Direct"
            Normals: *3 {
                a: 0,0,1
            }
        }
        LayerElementUV: 0 {
            MappingInformationType: "ByPolygonVertex"
            ReferenceInformationType: "IndexToDirect"
            UV: *8 {
                a: 0.0,0.0, 1.0,0.0, 1.0,1.0, 0.0,1.0
            }
            UVIndex: *4 {
                a: 0,1,2,3
            }
        }
    }
}
"#;
        let out = import_and_optimize_model(
            "quad_uv.fbx",
            ascii_fbx.to_vec(),
            &FxHashMap::default(),
            &ImportOptions::default(),
        )
        .expect("ASCII FBX with LayerElementUV + UVIndex must parse cleanly");
        let glb = gltf::Glb::from_slice(&out.bytes).expect("valid GLB");
        let parsed = Gltf::from_slice(&out.bytes).expect("valid glTF");
        let bin = glb.bin.as_deref().expect("GLB bin chunk");
        let prim = parsed
            .meshes()
            .next()
            .expect("mesh")
            .primitives()
            .next()
            .expect("primitive");
        let reader = prim.reader(|_| Some(bin));
        let uvs: Vec<[f32; 2]> = reader
            .read_tex_coords(0)
            .expect("TEXCOORD_0 must exist")
            .into_f32()
            .collect();
        assert_eq!(uvs.len(), 4);
        // Ensure UVs stay within [0, 1] and were NOT polluted by UVIndex integers (2.0, 3.0)
        for uv in &uvs {
            assert!(
                uv[0] >= -1e-4 && uv[0] <= 1.0 + 1e-4 && uv[1] >= -1e-4 && uv[1] <= 1.0 + 1e-4,
                "UV out of expected [0,1] range (LayerElementUV parse bug?): {uv:?}"
            );
        }
        // FBX V is flipped (1 - v), so (0,0) -> (0,1), (1,0) -> (1,1), (1,1) -> (1,0), (0,1) -> (0,0)
        assert!((uvs[0][0] - 0.0).abs() < 1e-4 && (uvs[0][1] - 1.0).abs() < 1e-4);
        assert!((uvs[2][0] - 1.0).abs() < 1e-4 && (uvs[2][1] - 0.0).abs() < 1e-4);

        let normals: Vec<[f32; 3]> = reader.read_normals().expect("NORMAL must exist").collect();
        assert_eq!(normals.len(), 4);
        for n in &normals {
            assert!(
                (n[2] - 1.0).abs() < 1e-4,
                "ByPolygon normal must be +Z, got {n:?}"
            );
        }
    }
}
