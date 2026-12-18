//! Data structures and options for the standalone model-import WASM optimizer.

use std::fmt;

use serde::{Deserialize, Serialize};

/// Errors produced while parsing, validating, optimizing, or packaging an imported 3D model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ImportError {
    /// Uploaded file is empty or truncated.
    EmptyInput,
    /// File format is rejected (e.g. closed proprietary `.fbx`/`.rvt`/`.osgb`/`.glbx`).
    UnsupportedFormat(String),
    /// Binary or text geometry payload is malformed.
    ParseFailed(String),
    /// Output GLB encoding failed.
    EncodeFailed(String),
}

impl fmt::Display for ImportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyInput => f.write_str("模型文件为空"),
            Self::UnsupportedFormat(msg) | Self::ParseFailed(msg) | Self::EncodeFailed(msg) => {
                f.write_str(msg)
            }
        }
    }
}

impl std::error::Error for ImportError {}

/// Configurable import-time optimization options passed from the editor dialog.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ImportOptions {
    /// Weld duplicate vertices within spatial tolerance.
    pub weld_vertices: bool,
    /// Remove zero-area and duplicate-index triangles.
    pub remove_degenerate: bool,
    /// Generate smooth vertex normals when missing.
    pub generate_normals: bool,
    /// Reorder triangles and vertices for GPU vertex cache locality.
    pub optimize_vertex_cache: bool,
    /// Detect structurally identical meshes and share geometry as `ThinInstance` groups.
    pub detect_instances: bool,
    /// Downscale embedded textures exceeding `max_texture_dim` and recompress.
    pub optimize_textures: bool,
    /// Maximum texture width/height in pixels (default 1024 per `U8.2`).
    pub max_texture_dim: u32,
    /// JPEG quality (`50..=95`) used for opaque embedded textures.
    pub jpeg_quality: u8,
    /// Vertex weld quantization grid size in model units.
    pub weld_epsilon: f32,
    /// Optional mesh simplification ratio (`0.1..=1.0`; `1.0` keeps 100% of triangles).
    pub simplify_ratio: f32,
    /// Pass through unencrypted binary `.glb` containers verbatim (repacking only embedded
    /// images when `optimize_textures` is also enabled), preserving `TEXCOORD_1`, `texCoord`,
    /// baked lightmap UVs, and `KHR_materials_*` extensions on static models.
    pub preserve_original_glb: bool,
}

impl Default for ImportOptions {
    fn default() -> Self {
        Self {
            weld_vertices: true,
            remove_degenerate: true,
            generate_normals: true,
            optimize_vertex_cache: true,
            detect_instances: true,
            optimize_textures: true,
            max_texture_dim: 1024,
            jpeg_quality: 82,
            weld_epsilon: 1e-5,
            simplify_ratio: 1.0,
            preserve_original_glb: false,
        }
    }
}

/// Output wire format emitted by the standalone optimizer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OutputFormat {
    /// Standard self-contained binary glTF 2.0 (`.glb`).
    Glb,
    /// Point-cloud / Gaussian splat PLY passthrough.
    Ply,
    /// 3D Gaussian Splatting `.splat` passthrough.
    Splat,
}

impl OutputFormat {
    /// Canonical MIME type for `/api/project-assets` upload.
    #[must_use]
    pub const fn mime_type(self) -> &'static str {
        match self {
            Self::Glb => "model/gltf-binary",
            Self::Ply | Self::Splat => "application/octet-stream",
        }
    }

    /// Lowercase extension without leading dot.
    #[must_use]
    pub const fn extension(self) -> &'static str {
        match self {
            Self::Glb => "glb",
            Self::Ply => "ply",
            Self::Splat => "splat",
        }
    }
}

/// Role of a parsed node in the imported model's 1:1 scene hierarchy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ManifestNodeKind {
    /// `模型组` (`transform-node`).
    TransformGroup,
    /// `网格模型` (`mesh`).
    Mesh,
    /// `网格模型实例` (`thin-instance`) referencing a shared source mesh.
    MeshInstance,
}

/// Single node in the imported model hierarchy manifest.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestNode {
    /// Stable zero-based node index inside this model.
    pub index: usize,
    /// Optional parent node index (`None` for scene roots).
    pub parent_index: Option<usize>,
    /// Display name (preserved from DCC / glTF / OBJ group).
    pub name: String,
    /// Mapped Shanhaibi node role.
    pub kind: ManifestNodeKind,
    /// Local translation `[x, y, z]`.
    pub position: [f32; 3],
    /// Local Euler XYZ rotation in degrees.
    pub rotation_deg: [f32; 3],
    /// Local scale `[sx, sy, sz]`.
    pub scale: [f32; 3],
    /// Referenced shared mesh index, if this node carries geometry.
    pub mesh_index: Option<usize>,
    /// Primary material index on this mesh, if any.
    pub material_index: Option<usize>,
    /// Vertex count of the referenced mesh.
    pub vertex_count: u32,
    /// Triangle count of the referenced mesh.
    pub triangle_count: u32,
    /// Local AABB minimum `[x, y, z]`, when geometry is present.
    pub bounds_min: Option<[f32; 3]>,
    /// Local AABB maximum `[x, y, z]`, when geometry is present.
    pub bounds_max: Option<[f32; 3]>,
}

/// Extracted PBR material summary for editor material tree sync.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestMaterial {
    /// Material index inside the model.
    pub index: usize,
    /// Material name.
    pub name: String,
    /// Base color hex `#RRGGBB`.
    pub base_color_hex: String,
    /// Opacity (`0.0..=1.0`).
    pub alpha: f32,
    /// Metallic factor (`0.0..=1.0`).
    pub metallic: f32,
    /// Roughness factor (`0.0..=1.0`).
    pub roughness: f32,
    /// Emissive color hex `#RRGGBB`.
    pub emissive_hex: String,
    /// Whether the material disables backface culling (`doubleSided`).
    pub double_sided: bool,
    /// Alpha blend mode (`"opaque"` | `"mask"` | `"blend"`).
    pub alpha_mode: String,
}

/// Shared-mesh group representing GPU instancing (`source-mesh-group` + `thin-instance`s).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestInstanceGroup {
    /// Shared mesh index.
    pub mesh_index: usize,
    /// Human-readable source mesh name.
    pub source_name: String,
    /// Primary material index.
    pub material_index: Option<usize>,
    /// Node indices referencing this shared mesh (length `>= 2`).
    pub node_indices: Vec<usize>,
}

/// Quantitative before/after optimization metrics & `U8.2` budget telemetry.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportStats {
    /// Original input byte length (primary file + sidecars).
    pub original_bytes: u64,
    /// Final output byte length.
    pub optimized_bytes: u64,
    /// Byte reduction percentage (`-inf..=100.0`).
    pub byte_reduction_pct: f32,
    /// Total vertices before optimization.
    pub original_vertices: u32,
    /// Total vertices after welding/deduplication.
    pub optimized_vertices: u32,
    /// Total triangles before degenerate cleanup.
    pub original_triangles: u32,
    /// Total triangles after cleanup.
    pub optimized_triangles: u32,
    /// Degenerate triangles removed.
    pub degenerate_removed: u32,
    /// Unique meshes before instance deduplication.
    pub original_mesh_count: u32,
    /// Unique meshes after instance deduplication.
    pub unique_mesh_count: u32,
    /// Estimated draw calls (primitives across visible nodes; instanced groups count once).
    pub estimated_draw_calls: u32,
    /// Maximum embedded texture dimension observed before optimization.
    pub original_max_texture_px: u32,
    /// Maximum embedded texture dimension after optimization.
    pub optimized_max_texture_px: u32,
    /// Number of textures resized or recompressed.
    pub textures_optimized: u32,
    /// Whether the source contained skinning or glTF animation tracks.
    pub preserved_animations: bool,
    /// Point/Gaussian splat count (for `.splat` / point-cloud `.ply`).
    pub point_splat_count: u32,
}

/// Complete manifest returned alongside the optimized model bytes.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelManifest {
    /// Detected source format (`"glb"`, `"gltf"`, `"obj3"`, `"obj"`, `"stl"`, `"ply"`, `"splat"`).
    pub source_format: String,
    /// Final output format.
    pub output_format: OutputFormat,
    /// Extracted node hierarchy.
    pub nodes: Vec<ManifestNode>,
    /// Extracted PBR materials.
    pub materials: Vec<ManifestMaterial>,
    /// Shared-mesh instancing groups (`>= 2` users of same mesh).
    pub instance_groups: Vec<ManifestInstanceGroup>,
    /// Animation clip names present in the model.
    pub animation_clips: Vec<String>,
    /// Combined world-space AABB minimum `[x, y, z]`.
    pub bounds_min: [f32; 3],
    /// Combined world-space AABB maximum `[x, y, z]`.
    pub bounds_max: [f32; 3],
    /// Optimization & budget statistics.
    pub stats: ImportStats,
    /// Actionable `U6.4` / `U8.2` warnings (draw calls, vertices, textures, ground Y, origin offset).
    pub warnings: Vec<String>,
}

/// Complete result of optimizing and analyzing a model import.
#[derive(Debug, Clone)]
pub struct ImportOutput {
    /// Optimized binary bytes (`.glb` or passthrough `.ply`/`.splat`).
    pub bytes: Vec<u8>,
    /// Normalized output filename (e.g. `factory.glb`).
    pub filename: String,
    /// Output format enum.
    pub format: OutputFormat,
    /// Extracted manifest for immediate editor scene-tree construction.
    pub manifest: ModelManifest,
}

/// Intermediate vertex-buffer primitive used during conversion and optimization.
#[derive(Debug, Clone)]
pub struct RawPrimitive {
    /// Vertex positions (`[x, y, z]`).
    pub positions: Vec<[f32; 3]>,
    /// Optional vertex normals (`[nx, ny, nz]`).
    pub normals: Vec<[f32; 3]>,
    /// Optional primary UVs (`[u, v]`).
    pub uvs: Vec<[f32; 2]>,
    /// Optional vertex RGBA colors (`[r, g, b, a]`).
    pub colors: Vec<[f32; 4]>,
    /// Triangle index list (length divisible by 3).
    pub indices: Vec<u32>,
    /// Optional material index.
    pub material_index: Option<usize>,
}

/// Intermediate mesh composed of one or more primitives.
#[derive(Debug, Clone)]
pub struct RawMesh {
    /// Mesh name.
    pub name: String,
    /// Primitives belonging to this mesh.
    pub primitives: Vec<RawPrimitive>,
}

/// Intermediate texture image blob.
#[derive(Debug, Clone)]
pub struct RawImage {
    /// Optional name.
    pub name: Option<String>,
    /// MIME type (`"image/png"`, `"image/jpeg"`, `"image/webp"`).
    pub mime_type: String,
    /// Encoded image bytes.
    pub bytes: Vec<u8>,
}

/// Intermediate PBR material.
#[derive(Debug, Clone)]
pub struct RawMaterial {
    /// Material name.
    pub name: String,
    /// Linear base color factor `[r, g, b, a]`.
    pub base_color: [f32; 4],
    /// Metallic factor.
    pub metallic: f32,
    /// Roughness factor.
    pub roughness: f32,
    /// Emissive factor `[r, g, b]`.
    pub emissive: [f32; 3],
    /// Alpha mode (`"OPAQUE"`, `"MASK"`, `"BLEND"`).
    pub alpha_mode: String,
    /// Alpha cutoff when `alpha_mode == "MASK"`.
    pub alpha_cutoff: Option<f32>,
    /// Double-sided flag.
    pub double_sided: bool,
    /// Image index for baseColorTexture.
    pub base_color_image: Option<usize>,
    /// Image index for metallicRoughnessTexture.
    pub metallic_roughness_image: Option<usize>,
    /// Image index for normalTexture.
    pub normal_image: Option<usize>,
    /// Image index for occlusionTexture.
    pub occlusion_image: Option<usize>,
    /// Image index for emissiveTexture.
    pub emissive_image: Option<usize>,
}

impl Default for RawMaterial {
    fn default() -> Self {
        Self {
            name: "默认材质".to_owned(),
            base_color: [0.85, 0.85, 0.85, 1.0],
            metallic: 0.0,
            roughness: 0.7,
            emissive: [0.0, 0.0, 0.0],
            alpha_mode: "OPAQUE".to_owned(),
            alpha_cutoff: None,
            double_sided: false,
            base_color_image: None,
            metallic_roughness_image: None,
            normal_image: None,
            occlusion_image: None,
            emissive_image: None,
        }
    }
}

/// Intermediate scene node prior to GLB packaging.
#[derive(Debug, Clone)]
pub struct RawNode {
    /// Display name.
    pub name: String,
    /// Parent node index, if not a root.
    pub parent_index: Option<usize>,
    /// Translation `[x, y, z]`.
    pub translation: [f32; 3],
    /// Unit quaternion `[x, y, z, w]`.
    pub rotation: [f32; 4],
    /// Scale `[x, y, z]`.
    pub scale: [f32; 3],
    /// Optional mesh index.
    pub mesh_index: Option<usize>,
}

/// Unified intermediate scene representation produced by all mesh parsers.
#[derive(Debug, Clone, Default)]
pub struct RawScene {
    /// Scene nodes.
    pub nodes: Vec<RawNode>,
    /// Shared mesh definitions.
    pub meshes: Vec<RawMesh>,
    /// PBR materials.
    pub materials: Vec<RawMaterial>,
    /// Embedded texture images.
    pub images: Vec<RawImage>,
    /// Animation clip names.
    pub animation_clips: Vec<String>,
    /// True when the source glTF/GLB contains skinning or animation tracks.
    pub has_skins_or_animations: bool,
}
