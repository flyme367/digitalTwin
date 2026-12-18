//! Project package loading for `.dtpj`, `.dtcd`, `.dtscene`, and built-in demo scenes.

use std::{
    collections::HashMap,
    error::Error,
    fmt, fs,
    path::{Component, Path, PathBuf},
};

use digitaltwin_protocol::{
    DecodedCanvasDocument, PublishedAssetEntry, PublishedProjectError, PublishedProjectPackage,
    PublishedTextureEntry, decode_canvas_document, decode_published_project, decode_scene_snapshot,
};
use digitaltwin_scene::{
    ActiveRole, BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, RenderMode, SceneView,
    TwinExtensionScript, TwinNodeKind, TwinSceneDocument, TwinSceneNode, ZoomMode,
};

/// Decoded board ready for presentation inside [`crate::PlayerSessionState`].
#[derive(Debug, Clone)]
pub struct LoadedBoard {
    pub id: String,
    pub name: String,
    pub decoded: DecodedCanvasDocument,
    pub textures: Vec<PublishedTextureEntry>,
}

/// Complete project loaded into the native desktop player.
#[derive(Debug, Clone)]
pub struct LoadedProjectPackage {
    pub project_name: String,
    pub project_id: Option<String>,
    pub published_slug: Option<String>,
    pub published_revision: Option<String>,
    pub boards: Vec<LoadedBoard>,
    pub initial_board_index: usize,
    pub asset_base: Option<String>,
    pub assets: Vec<PublishedAssetEntry>,
}

/// Failure loading a project file for `digitaltwin-player`.
#[derive(Debug)]
pub enum PackageLoadError {
    Io(std::io::Error),
    PublishedProject(PublishedProjectError),
    UnsupportedFormat(String),
}

impl fmt::Display for PackageLoadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(err) => write!(f, "failed to read project file: {err}"),
            Self::PublishedProject(err) => write!(f, "{err}"),
            Self::UnsupportedFormat(msg) => write!(f, "unsupported project package: {msg}"),
        }
    }
}

impl Error for PackageLoadError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Io(err) => Some(err),
            Self::PublishedProject(err) => Some(err),
            Self::UnsupportedFormat(_) => None,
        }
    }
}

impl From<std::io::Error> for PackageLoadError {
    fn from(value: std::io::Error) -> Self {
        Self::Io(value)
    }
}

impl From<PublishedProjectError> for PackageLoadError {
    fn from(value: PublishedProjectError) -> Self {
        Self::PublishedProject(value)
    }
}

fn ensure_preview_mode(mut decoded: DecodedCanvasDocument) -> DecodedCanvasDocument {
    decoded.document.mode = RenderMode::Preview;
    decoded
}

/// Loads a [`LoadedProjectPackage`] from raw `DTPJ` FlatBuffers bytes.
///
/// # Errors
/// Returns [`PackageLoadError`] if `bytes` is not a valid `DTPJ` package, `board_id` does not
/// match any board, or any board's `DTCD` canvas snapshot fails to decode.
pub fn load_dtpj_bytes(
    bytes: &[u8],
    board_id: Option<&str>,
    asset_base: Option<String>,
) -> Result<LoadedProjectPackage, PackageLoadError> {
    let pkg: PublishedProjectPackage = decode_published_project(bytes)?;
    let initial_board_index = pkg.resolve_board_index(board_id)?;

    let mut boards = Vec::with_capacity(pkg.boards.len());
    for (idx, entry) in pkg.boards.iter().enumerate() {
        let decoded = ensure_preview_mode(pkg.decode_board_at(idx)?);
        boards.push(LoadedBoard {
            id: entry.id.clone(),
            name: entry.name.clone(),
            decoded,
            textures: entry.textures.clone(),
        });
    }

    Ok(LoadedProjectPackage {
        project_name: pkg.name,
        project_id: pkg.project_id,
        published_slug: pkg.published_slug,
        published_revision: pkg.published_revision,
        boards,
        initial_board_index,
        asset_base,
        assets: pkg.assets,
    })
}

/// Loads a project package from disk (`.dtpj`, `.dtcd`, or `.dtscene`).
///
/// Resolves relative assets against `asset_base_override` or the package's parent directory.
///
/// # Errors
/// Returns [`PackageLoadError`] on I/O, format verification, or missing `--board` errors.
pub fn load_project_from_path(
    path: &Path,
    board_id: Option<&str>,
    asset_base_override: Option<String>,
) -> Result<LoadedProjectPackage, PackageLoadError> {
    let bytes = fs::read(path)?;
    let default_asset_base = asset_base_override.or_else(|| {
        path.parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(|p| p.to_string_lossy().into_owned())
    });

    if bytes.len() >= 8 && &bytes[4..8] == b"DTPJ" {
        return load_dtpj_bytes(&bytes, board_id, default_asset_base);
    }

    if bytes.len() >= 8 && &bytes[4..8] == b"DTCD" {
        let decoded = ensure_preview_mode(
            decode_canvas_document(&bytes).map_err(PublishedProjectError::CanvasDecode)?,
        );
        let bid = decoded.document.active_board.id.clone();
        let bname = decoded.document.active_board.name.clone();
        if let Some(target) = board_id.map(str::trim).filter(|s| !s.is_empty())
            && target != bid
            && target != bname
        {
            return Err(PackageLoadError::PublishedProject(
                PublishedProjectError::BoardNotFound(target.to_owned()),
            ));
        }
        return Ok(LoadedProjectPackage {
            project_name: if bname.is_empty() {
                path.file_stem().map_or_else(
                    || "DigitalTwin".to_owned(),
                    |s| s.to_string_lossy().into_owned(),
                )
            } else {
                bname.clone()
            },
            project_id: None,
            published_slug: None,
            published_revision: None,
            boards: vec![LoadedBoard {
                id: bid,
                name: bname,
                decoded,
                textures: Vec::new(),
            }],
            initial_board_index: 0,
            asset_base: default_asset_base,
            assets: Vec::new(),
        });
    }

    if bytes.len() >= 8 && &bytes[4..8] == b"DTSC" {
        let scene = decode_scene_snapshot(&bytes)
            .map_err(|err| PackageLoadError::UnsupportedFormat(err.to_string()))?;
        let mut nodes = Vec::with_capacity(scene.cuboids.len());
        for (idx, cuboid) in scene.cuboids.iter().enumerate() {
            nodes.push(TwinSceneNode {
                id: format!("cuboid_{idx}"),
                name: format!("Cuboid {idx}"),
                kind: TwinNodeKind::Primitive,
                position: cuboid.center,
                scale: cuboid.size,
                ..TwinSceneNode::default()
            });
        }
        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "dtsc-home".to_owned(),
                name: "DTSC Scene".to_owned(),
                view: SceneView::Scene,
                camera: scene.camera,
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    nodes,
                    ..TwinSceneDocument::default()
                }),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };
        return Ok(LoadedProjectPackage {
            project_name: path.file_stem().map_or_else(
                || "DTSC Scene".to_owned(),
                |s| s.to_string_lossy().into_owned(),
            ),
            project_id: None,
            published_slug: None,
            published_revision: None,
            boards: vec![LoadedBoard {
                id: "dtsc-home".to_owned(),
                name: "DTSC Scene".to_owned(),
                decoded: DecodedCanvasDocument {
                    document: doc,
                    migrated_twin_scene: false,
                    chart_blobs: Vec::new(),
                    control_blobs: Vec::new(),
                    media_blobs: Vec::new(),
                    kit_blobs: Vec::new(),
                },
                textures: Vec::new(),
            }],
            initial_board_index: 0,
            asset_base: default_asset_base,
            assets: Vec::new(),
        });
    }

    Err(PackageLoadError::UnsupportedFormat(format!(
        "unrecognized FlatBuffers file identifier in '{}'",
        path.display()
    )))
}

fn safe_relative_local_asset_path(canonical_base: &Path, raw_url: &str) -> Option<PathBuf> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if trimmed.starts_with("//")
        || lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("data:")
        || lower.starts_with("blob:")
        || lower.starts_with("file:")
    {
        return None;
    }
    let without_query = trimmed.split(['?', '#']).next().unwrap_or(trimmed);
    if without_query.contains('\\') || without_query.contains('\0') {
        return None;
    }
    let stripped = without_query
        .trim_start_matches("./")
        .trim_start_matches('/');
    if stripped.is_empty() {
        return None;
    }
    let rel = Path::new(stripped);
    let mut safe_rel = PathBuf::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(part) => safe_rel.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if safe_rel.as_os_str().is_empty() {
        return None;
    }
    let candidate = canonical_base.join(safe_rel);
    let canonical_file = fs::canonicalize(&candidate).ok()?;
    if !canonical_file.starts_with(canonical_base) || !canonical_file.is_file() {
        return None;
    }
    Some(canonical_file)
}

fn infer_asset_mime(path: &Path, explicit_mime: Option<&str>) -> String {
    if let Some(m) = explicit_mime.map(str::trim).filter(|s| !s.is_empty()) {
        return m.to_owned();
    }
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("glb") => "model/gltf-binary".to_owned(),
        Some("gltf") => "model/gltf+json".to_owned(),
        Some("png") => "image/png".to_owned(),
        Some("jpg" | "jpeg") => "image/jpeg".to_owned(),
        Some("webp") => "image/webp".to_owned(),
        Some("ktx2") => "image/ktx2".to_owned(),
        Some("hdr") => "image/vnd.radiance".to_owned(),
        Some("json" | "geojson") => "application/json".to_owned(),
        _ => "application/octet-stream".to_owned(),
    }
}

/// Reads local offline delivery assets declared in `package.assets` and the active board's
/// `textures` from `package.asset_base` into `(mime, bytes)` entries keyed by asset key & URL.
#[must_use]
pub fn load_local_package_assets(
    package: &LoadedProjectPackage,
    board_index: usize,
) -> HashMap<String, (String, Vec<u8>)> {
    let mut out = HashMap::new();
    let Some(base) = package.asset_base.as_deref().map(str::trim) else {
        return out;
    };
    let lower_base = base.to_ascii_lowercase();
    if base.is_empty() || lower_base.starts_with("http://") || lower_base.starts_with("https://") {
        return out;
    }
    let base_dir = Path::new(base);
    let Ok(canonical_base) = fs::canonicalize(base_dir) else {
        return out;
    };
    if !canonical_base.is_dir() {
        return out;
    }

    let mut register = |key: &str, url: &str, mime: Option<&str>| {
        let Some(file_path) = safe_relative_local_asset_path(&canonical_base, url) else {
            return;
        };
        if let Ok(bytes) = fs::read(&file_path)
            && !bytes.is_empty()
        {
            let mime_str = infer_asset_mime(&file_path, mime);
            if !url.is_empty() && !out.contains_key(url) {
                out.insert(url.to_owned(), (mime_str.clone(), bytes.clone()));
            }
            if !key.is_empty() && key != url && !out.contains_key(key) {
                out.insert(key.to_owned(), (mime_str, bytes));
            }
        }
    };

    for asset in &package.assets {
        register(&asset.key, &asset.url, asset.mime_type.as_deref());
    }
    if let Some(board) = package.boards.get(board_index) {
        for tex in &board.textures {
            register(&tex.key, &tex.url, None);
        }
    }
    out
}

/// Builds a built-in interactive 3D digital-twin demo package with an embedded Lua 5.4 script
/// when `digitaltwin-player` is launched without `--project`.
#[must_use]
pub fn builtin_demo_package() -> LoadedProjectPackage {
    let doc = CanvasDocument {
        mode: RenderMode::Preview,
        active_role: ActiveRole::Board,
        active_board: BoardLayerStack {
            id: "demo-home".to_owned(),
            name: "Native Player Demo".to_owned(),
            view: SceneView::Scene,
            camera: CameraPose {
                position: [8.0, 6.0, 10.0],
                target: [0.0, 1.0, 0.0],
            },
            settings: BoardSettings::default(),
            layers: Vec::new(),
            twin_scene_doc: Some(TwinSceneDocument {
                nodes: vec![TwinSceneNode {
                    id: "demo_pump".to_owned(),
                    name: "主循环泵".to_owned(),
                    kind: TwinNodeKind::Primitive,
                    position: [0.0, 1.0, 0.0],
                    scale: [2.0, 2.0, 2.0],
                    ..TwinSceneNode::default()
                }],
                extensions: vec![TwinExtensionScript {
                    id: "demo_lua".to_owned(),
                    target_node_id: Some("demo_pump".to_owned()),
                    name: "原生沙箱演示脚本".to_owned(),
                    enabled: true,
                    code: r##"-- @lang: lua54
function on_init(ctx)
  twin.set_badge_text("demo_pump", "主循环泵 · 原生 Lua 5.4 运行中", { color = "#38bdf8", font_size = 15 })
end

function on_tick(snapshot)
  local angle = (snapshot.elapsed * 30.0) % 360.0
  twin.set_rotation("demo_pump", 0.0, angle, 0.0)
end
"##
                    .to_owned(),
                }],
                ..TwinSceneDocument::default()
            }),
        },
        foreboard: None,
        backboard: None,
        transition: None,
        selected_ids: Vec::new(),
        show_grid: false,
        show_rulers: false,
        zoom: ZoomMode::Fit,
        pan_offset: [0.0, 0.0],
    };

    LoadedProjectPackage {
        project_name: "DigitalTwin Native Player Demo".to_owned(),
        project_id: None,
        published_slug: None,
        published_revision: None,
        boards: vec![LoadedBoard {
            id: "demo-home".to_owned(),
            name: "Native Player Demo".to_owned(),
            decoded: DecodedCanvasDocument {
                document: doc,
                migrated_twin_scene: false,
                chart_blobs: Vec::new(),
                control_blobs: Vec::new(),
                media_blobs: Vec::new(),
                kit_blobs: Vec::new(),
            },
            textures: Vec::new(),
        }],
        initial_board_index: 0,
        asset_base: None,
        assets: Vec::new(),
    }
}
