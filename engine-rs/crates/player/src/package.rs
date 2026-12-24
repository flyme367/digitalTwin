//! Project package loading for `.dtpj`, `.dtcd`, `.dtscene`, and built-in demo scenes.

use std::{
    error::Error,
    fmt, fs,
    path::{Component, Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use bevy::platform::collections::{HashMap, HashSet};
use digitaltwin_protocol::{
    DecodedCanvasDocument, PublishedAssetEntry, PublishedProjectError, PublishedProjectPackage,
    PublishedTextureEntry, decode_canvas_document, decode_published_project, decode_scene_snapshot,
    published_project_generated as pj_wire,
};
use digitaltwin_scene::{
    ActiveRole, BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, RenderMode, SceneView,
    TwinExtensionScript, TwinNodeKind, TwinSceneDocument, TwinSceneNode, ZoomMode,
};
use serde_json::Value;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::TcpStream,
};

const MAX_REMOTE_DTPJ_BYTES: usize = 128 * 1024 * 1024;
const MAX_REMOTE_JSON_BYTES: usize = 1024 * 1024;
const MAX_HTTP_HEADER_BYTES: usize = 64 * 1024;
const REMOTE_HTTP_TIMEOUT: Duration = Duration::from_secs(15);
const FLATBUFFERS_ACCEPT: &str = "application/x-digitaltwin-flatbuffers";

/// Declarative data binding extracted from a board's `DTPJ` runtime metadata so incoming
/// `ColumnarTableFrame` updates can drive 2D `Chart`, `Control`, and `KitVisual` widgets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LayerDataBinding {
    pub layer_id: String,
    pub source_id: String,
    pub table_id: Option<String>,
    pub label_column: Option<String>,
    pub value_columns: Vec<String>,
}

/// Realtime discovery headers advertised by `GET /api/public/projects/{slug}`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RemoteDiscoveryHeaders {
    pub ws_url: Option<String>,
    pub wt_url: Option<String>,
    pub wt_cert_sha256: Option<String>,
    pub etag: Option<String>,
}

/// Result of downloading a published project package from a `digitaltwin-api` server.
#[derive(Debug, Clone)]
pub struct RemotePublishedPackage {
    pub package: LoadedProjectPackage,
    pub discovery: RemoteDiscoveryHeaders,
    pub guest_token: Option<String>,
}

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
    /// Server-managed realtime data source IDs extracted from `DTPJ` `runtime.dataSources`.
    pub realtime_source_ids: Vec<String>,
    /// Per-board 2D widget data bindings aligned with `boards`.
    pub board_bindings: Vec<Vec<LayerDataBinding>>,
}

/// Failure loading a project file for `digitaltwin-player`.
#[derive(Debug)]
pub enum PackageLoadError {
    Io(std::io::Error),
    PublishedProject(PublishedProjectError),
    UnsupportedFormat(String),
    RemoteHttp(String),
}

impl fmt::Display for PackageLoadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(err) => write!(f, "failed to read project file: {err}"),
            Self::PublishedProject(err) => write!(f, "{err}"),
            Self::UnsupportedFormat(msg) => write!(f, "unsupported project package: {msg}"),
            Self::RemoteHttp(msg) => write!(f, "failed to fetch remote publication: {msg}"),
        }
    }
}

impl Error for PackageLoadError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Io(err) => Some(err),
            Self::PublishedProject(err) => Some(err),
            Self::UnsupportedFormat(_) | Self::RemoteHttp(_) => None,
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

    let (realtime_source_ids, board_bindings) = extract_dtpj_realtime_metadata(bytes, boards.len());

    Ok(LoadedProjectPackage {
        project_name: pkg.name,
        project_id: pkg.project_id,
        published_slug: pkg.published_slug,
        published_revision: pkg.published_revision,
        boards,
        initial_board_index,
        asset_base,
        assets: pkg.assets,
        realtime_source_ids,
        board_bindings,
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
            realtime_source_ids: Vec::new(),
            board_bindings: vec![Vec::new()],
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
            realtime_source_ids: Vec::new(),
            board_bindings: vec![Vec::new()],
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
        realtime_source_ids: Vec::new(),
        board_bindings: vec![Vec::new()],
    }
}

fn runtime_value_to_json(val: pj_wire::RuntimeValue<'_>, depth: usize) -> Value {
    if depth > 24 {
        return Value::Null;
    }
    match val.kind() {
        pj_wire::RuntimeKind::Boolean => Value::Bool(val.boolean()),
        pj_wire::RuntimeKind::Number => {
            let n = val.number();
            serde_json::Number::from_f64(n).map_or(Value::Null, Value::Number)
        }
        pj_wire::RuntimeKind::Text => Value::String(val.text().unwrap_or("").to_owned()),
        pj_wire::RuntimeKind::List => {
            let items = val
                .items()
                .map(|list| {
                    list.iter()
                        .take(4096)
                        .map(|item| runtime_value_to_json(item, depth + 1))
                        .collect()
                })
                .unwrap_or_default();
            Value::Array(items)
        }
        pj_wire::RuntimeKind::Fields => {
            let mut map = serde_json::Map::new();
            if let Some(fields) = val.fields() {
                for field in fields.iter().take(4096) {
                    map.insert(
                        field.name().to_owned(),
                        runtime_value_to_json(field.value(), depth + 1),
                    );
                }
            }
            Value::Object(map)
        }
        _ => Value::Null,
    }
}

fn is_local_only_connector_type(raw: &str) -> bool {
    matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "static" | "file" | "csv" | "excel" | "xlsx" | "json" | "postmessage" | "demo" | "mock"
    )
}

fn extract_layer_binding(cuboid: &Value) -> Option<LayerDataBinding> {
    let obj = cuboid.as_object()?;
    let layer_id = obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_owned();

    let binding_obj = obj
        .get("dataBinding")
        .and_then(Value::as_object)
        .or_else(|| {
            obj.get("widgetConfig")
                .and_then(Value::as_object)
                .and_then(|wc| wc.get("dataBinding"))
                .and_then(Value::as_object)
        })
        .or_else(|| {
            obj.get("chart")
                .and_then(Value::as_object)
                .and_then(|c| c.get("data"))
                .and_then(Value::as_object)
        });

    let source_id = binding_obj
        .and_then(|b| {
            b.get("sourceId")
                .or_else(|| b.get("dataSourceId"))
                .and_then(Value::as_str)
        })
        .or_else(|| {
            obj.get("widgetConfig")
                .and_then(Value::as_object)
                .and_then(|wc| wc.get("dataSourceId").or_else(|| wc.get("sourceId")))
                .and_then(Value::as_str)
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_owned();

    let table_id = binding_obj
        .and_then(|b| {
            b.get("tableId")
                .or_else(|| b.get("tableName"))
                .and_then(Value::as_str)
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    let label_column = binding_obj
        .and_then(|b| {
            b.get("labelField")
                .or_else(|| b.get("xField"))
                .or_else(|| b.get("categoryField"))
                .or_else(|| b.get("dimensionField"))
                .and_then(Value::as_str)
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    let mut value_columns = Vec::new();
    if let Some(b) = binding_obj {
        if let Some(arr) = b
            .get("valueFields")
            .or_else(|| b.get("yFields"))
            .or_else(|| b.get("metricFields"))
            .and_then(Value::as_array)
        {
            for item in arr {
                if let Some(s) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    value_columns.push(s.to_owned());
                }
            }
        }
        if value_columns.is_empty()
            && let Some(single) = b
                .get("valueField")
                .or_else(|| b.get("yField"))
                .or_else(|| b.get("field"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        {
            value_columns.push(single.to_owned());
        }
    }

    Some(LayerDataBinding {
        layer_id,
        source_id,
        table_id,
        label_column,
        value_columns,
    })
}

fn extract_dtpj_realtime_metadata(
    bytes: &[u8],
    board_count: usize,
) -> (Vec<String>, Vec<Vec<LayerDataBinding>>) {
    let mut source_ids = Vec::new();
    let mut seen_sources = HashSet::new();
    let mut board_bindings = vec![Vec::new(); board_count];

    let Ok(project) = pj_wire::root_as_published_project(bytes) else {
        return (source_ids, board_bindings);
    };
    let Some(runtimes) = project.runtime() else {
        return (source_ids, board_bindings);
    };
    for (idx, rv) in runtimes.iter().enumerate() {
        let json = runtime_value_to_json(rv, 0);
        let Some(obj) = json.as_object() else {
            continue;
        };
        if let Some(ds_list) = obj.get("dataSources").and_then(Value::as_array) {
            for ds in ds_list {
                let Some(ds_obj) = ds.as_object() else {
                    continue;
                };
                let conn_type = ds_obj
                    .get("connectorType")
                    .or_else(|| ds_obj.get("type"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if is_local_only_connector_type(conn_type) {
                    continue;
                }
                if let Some(id) = ds_obj
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    && seen_sources.insert(id.to_owned())
                {
                    source_ids.push(id.to_owned());
                }
            }
        }
        if idx < board_bindings.len()
            && let Some(cuboids) = obj.get("cuboids").and_then(Value::as_array)
        {
            for cuboid in cuboids {
                if let Some(binding) = extract_layer_binding(cuboid) {
                    board_bindings[idx].push(binding);
                }
            }
        }
    }

    (source_ids, board_bindings)
}

/// Synchronously downloads a published project (`DTPJ`) and realtime discovery headers from
/// `server_url` for `slug`, optionally exchanging `guest_password` for a `dtgt1.*` token via
/// `POST /api/public/projects/{slug}/guest-auth`.
///
/// # Errors
/// Returns [`PackageLoadError`] on network, HTTP status, authentication, or `DTPJ` decode errors.
pub fn fetch_remote_published_package(
    server_url: &str,
    slug: &str,
    board_id: Option<&str>,
    guest_password: Option<&str>,
) -> Result<RemotePublishedPackage, PackageLoadError> {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|err| PackageLoadError::RemoteHttp(format!("tokio runtime error: {err}")))?;
    rt.block_on(fetch_remote_published_package_async(
        server_url,
        slug,
        board_id,
        guest_password,
    ))
}

/// Asynchronously downloads a published project (`DTPJ`) and realtime discovery headers from
/// `server_url` for `slug`, optionally authenticating via `POST /api/public/projects/{slug}/guest-auth`.
///
/// # Errors
/// Returns [`PackageLoadError`] on network, HTTP status, authentication, or `DTPJ` decode errors.
pub async fn fetch_remote_published_package_async(
    server_url: &str,
    slug: &str,
    board_id: Option<&str>,
    guest_password: Option<&str>,
) -> Result<RemotePublishedPackage, PackageLoadError> {
    fetch_remote_published_package_with_roots_async(server_url, slug, board_id, guest_password, &[])
        .await
}

pub(crate) async fn fetch_remote_published_package_with_roots_async(
    server_url: &str,
    slug: &str,
    board_id: Option<&str>,
    guest_password: Option<&str>,
    extra_tls_roots: &[Vec<u8>],
) -> Result<RemotePublishedPackage, PackageLoadError> {
    let base = server_url.trim().trim_end_matches('/');
    let trimmed_slug = slug.trim();
    if base.is_empty() || trimmed_slug.is_empty() {
        return Err(PackageLoadError::RemoteHttp(
            "server URL and slug must be non-empty".to_owned(),
        ));
    }
    let encoded_slug: String =
        url::form_urlencoded::byte_serialize(trimmed_slug.as_bytes()).collect();
    let project_url = format!("{base}/api/public/projects/{encoded_slug}");

    let resp = http_request_bytes(
        "GET",
        &project_url,
        &[
            ("Accept", FLATBUFFERS_ACCEPT),
            ("Accept-Encoding", "identity"),
        ],
        None,
        MAX_REMOTE_DTPJ_BYTES,
        extra_tls_roots,
    )
    .await?;

    if resp.status != 200 {
        return Err(PackageLoadError::RemoteHttp(format!(
            "GET {project_url} returned HTTP {}",
            resp.status
        )));
    }

    let ws_url = resp
        .header("x-dt-realtime-ws")
        .and_then(|raw| resolve_remote_ws_url(base, raw));
    let wt_url = resp
        .header("x-dt-realtime-wt")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let wt_cert_sha256 = resp
        .header("x-dt-wt-cert-sha256")
        .map(str::trim)
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(str::to_ascii_lowercase);
    let etag = resp
        .header("etag")
        .map(|s| s.trim().trim_matches('"').to_owned())
        .filter(|s| !s.is_empty());

    let package = load_dtpj_bytes(&resp.body, board_id, Some(base.to_owned()))?;

    let guest_token = if let Some(pwd) = guest_password.map(str::trim).filter(|s| !s.is_empty()) {
        if pwd.starts_with("dtgt1.") {
            Some(pwd.to_owned())
        } else {
            let auth_url = format!("{base}/api/public/projects/{encoded_slug}/guest-auth");
            let auth_body = serde_json::json!({ "password": pwd }).to_string();
            let auth_resp = http_request_bytes(
                "POST",
                &auth_url,
                &[
                    ("Content-Type", "application/json"),
                    ("Accept", "application/json"),
                    ("Accept-Encoding", "identity"),
                ],
                Some(auth_body.as_bytes()),
                MAX_REMOTE_JSON_BYTES,
                extra_tls_roots,
            )
            .await?;
            if auth_resp.status != 200 {
                return Err(PackageLoadError::RemoteHttp(format!(
                    "guest authentication failed with HTTP {}",
                    auth_resp.status
                )));
            }
            let parsed: Value = serde_json::from_slice(&auth_resp.body).map_err(|err| {
                PackageLoadError::RemoteHttp(format!("invalid guest-auth response JSON: {err}"))
            })?;
            parsed
                .get("token")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        }
    } else {
        None
    };

    Ok(RemotePublishedPackage {
        package,
        discovery: RemoteDiscoveryHeaders {
            ws_url,
            wt_url,
            wt_cert_sha256,
            etag,
        },
        guest_token,
    })
}

fn resolve_remote_ws_url(base_http_url: &str, raw_ws: &str) -> Option<String> {
    let trimmed = raw_ws.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with("ws://") || trimmed.starts_with("wss://") {
        return Some(trimmed.to_owned());
    }
    let base = url::Url::parse(base_http_url).ok()?;
    let joined = base.join(trimmed).ok()?;
    let mut converted = joined;
    let ws_scheme = match converted.scheme() {
        "https" => "wss",
        "http" => "ws",
        "wss" => "wss",
        "ws" => "ws",
        _ => return None,
    };
    converted.set_scheme(ws_scheme).ok()?;
    Some(converted.to_string())
}

struct SimpleHttpResponse {
    status: u16,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

impl SimpleHttpResponse {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .get(&name.to_ascii_lowercase())
            .map(String::as_str)
    }
}

async fn http_request_bytes(
    method: &str,
    raw_url: &str,
    extra_headers: &[(&str, &str)],
    body: Option<&[u8]>,
    max_body_bytes: usize,
    extra_tls_roots: &[Vec<u8>],
) -> Result<SimpleHttpResponse, PackageLoadError> {
    let parsed = url::Url::parse(raw_url)
        .map_err(|err| PackageLoadError::RemoteHttp(format!("invalid URL '{raw_url}': {err}")))?;
    let scheme = parsed.scheme();
    if !matches!(scheme, "http" | "https") {
        return Err(PackageLoadError::RemoteHttp(format!(
            "unsupported scheme '{scheme}'"
        )));
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| PackageLoadError::RemoteHttp("URL missing host".to_owned()))?
        .to_owned();
    let connect_host = host.trim_matches(|c| c == '[' || c == ']').to_owned();
    let default_port = if scheme == "https" { 443 } else { 80 };
    let port = parsed.port().unwrap_or(default_port);
    let host_header = if parsed.port().is_some() {
        format!("{host}:{port}")
    } else {
        host.clone()
    };
    let path_and_query = match parsed.query() {
        Some(q) => format!("{}?{q}", parsed.path()),
        None => parsed.path().to_owned(),
    };

    let mut req_buf = Vec::with_capacity(256 + body.map_or(0, <[u8]>::len));
    req_buf.extend_from_slice(
        format!(
            "{method} {path_and_query} HTTP/1.1\r\nHost: {host_header}\r\nConnection: close\r\n"
        )
        .as_bytes(),
    );
    for (k, v) in extra_headers {
        req_buf.extend_from_slice(format!("{k}: {v}\r\n").as_bytes());
    }
    if let Some(payload) = body {
        req_buf.extend_from_slice(format!("Content-Length: {}\r\n", payload.len()).as_bytes());
    }
    req_buf.extend_from_slice(b"\r\n");
    if let Some(payload) = body {
        req_buf.extend_from_slice(payload);
    }

    let fut = async {
        let tcp = TcpStream::connect((connect_host.as_str(), port))
            .await
            .map_err(|err| {
                PackageLoadError::RemoteHttp(format!("connect {connect_host}:{port}: {err}"))
            })?;
        if scheme == "https" {
            let _ = rustls::crypto::ring::default_provider().install_default();
            let mut roots = rustls::RootCertStore::empty();
            roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            for der in extra_tls_roots {
                roots
                    .add(rustls::pki_types::CertificateDer::from(der.clone()))
                    .map_err(|err| {
                        PackageLoadError::RemoteHttp(format!("invalid extra TLS root: {err}"))
                    })?;
            }
            let tls_cfg = rustls::ClientConfig::builder()
                .with_root_certificates(roots)
                .with_no_client_auth();
            let server_name = rustls::pki_types::ServerName::try_from(connect_host.clone())
                .map_err(|err| PackageLoadError::RemoteHttp(format!("invalid TLS host: {err}")))?;
            let connector = tokio_rustls::TlsConnector::from(Arc::new(tls_cfg));
            let tls_stream = connector.connect(server_name, tcp).await.map_err(|err| {
                PackageLoadError::RemoteHttp(format!("TLS handshake failed: {err}"))
            })?;
            exchange_http1(tls_stream, &req_buf, max_body_bytes).await
        } else {
            exchange_http1(tcp, &req_buf, max_body_bytes).await
        }
    };

    tokio::time::timeout(REMOTE_HTTP_TIMEOUT, fut)
        .await
        .map_err(|_| PackageLoadError::RemoteHttp(format!("HTTP request to {raw_url} timed out")))?
}

async fn exchange_http1<S>(
    mut stream: S,
    req_bytes: &[u8],
    max_body_bytes: usize,
) -> Result<SimpleHttpResponse, PackageLoadError>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    stream
        .write_all(req_bytes)
        .await
        .map_err(|err| PackageLoadError::RemoteHttp(format!("HTTP write failed: {err}")))?;
    stream
        .flush()
        .await
        .map_err(|err| PackageLoadError::RemoteHttp(format!("HTTP flush failed: {err}")))?;

    let mut raw = Vec::with_capacity(4096);
    let mut tmp = [0u8; 8192];
    let header_end = loop {
        if let Some(pos) = find_header_end(&raw) {
            break pos;
        }
        if raw.len() >= MAX_HTTP_HEADER_BYTES {
            return Err(PackageLoadError::RemoteHttp(
                "HTTP response headers exceeded 64 KiB".to_owned(),
            ));
        }
        let n = stream
            .read(&mut tmp)
            .await
            .map_err(|err| PackageLoadError::RemoteHttp(format!("HTTP read failed: {err}")))?;
        if n == 0 {
            return Err(PackageLoadError::RemoteHttp(
                "unexpected EOF while reading HTTP headers".to_owned(),
            ));
        }
        raw.extend_from_slice(&tmp[..n]);
    };

    let mut header_slots = [httparse::EMPTY_HEADER; 64];
    let mut parsed = httparse::Response::new(&mut header_slots);
    let status = match parsed.parse(&raw[..header_end]) {
        Ok(httparse::Status::Complete(_)) => parsed.code.unwrap_or(0),
        _ => {
            return Err(PackageLoadError::RemoteHttp(
                "malformed HTTP response header".to_owned(),
            ));
        }
    };
    let mut headers = HashMap::new();
    for h in parsed.headers.iter() {
        if let Ok(v) = std::str::from_utf8(h.value) {
            headers.insert(h.name.to_ascii_lowercase(), v.trim().to_owned());
        }
    }

    let is_chunked = headers
        .get("transfer-encoding")
        .is_some_and(|v| v.to_ascii_lowercase().contains("chunked"));
    let content_length = headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok());

    let mut body_buf = raw.split_off(header_end);
    // RFC 9112 §6.3: Transfer-Encoding takes precedence over Content-Length.
    if !is_chunked && let Some(expected) = content_length {
        if expected > max_body_bytes {
            return Err(PackageLoadError::RemoteHttp(format!(
                "response body {expected} bytes exceeds limit {max_body_bytes}"
            )));
        }
        while body_buf.len() < expected {
            let n = stream.read(&mut tmp).await.map_err(|err| {
                PackageLoadError::RemoteHttp(format!("HTTP body read failed: {err}"))
            })?;
            if n == 0 {
                return Err(PackageLoadError::RemoteHttp(format!(
                    "truncated HTTP body: expected {expected} bytes, got {}",
                    body_buf.len()
                )));
            }
            body_buf.extend_from_slice(&tmp[..n]);
        }
        body_buf.truncate(expected);
        return Ok(SimpleHttpResponse {
            status,
            headers,
            body: body_buf,
        });
    }

    loop {
        if body_buf.len() > max_body_bytes.saturating_add(64 * 1024) {
            return Err(PackageLoadError::RemoteHttp(format!(
                "response body exceeded limit {max_body_bytes}"
            )));
        }
        let n = stream
            .read(&mut tmp)
            .await
            .map_err(|err| PackageLoadError::RemoteHttp(format!("HTTP body read failed: {err}")))?;
        if n == 0 {
            break;
        }
        body_buf.extend_from_slice(&tmp[..n]);
    }

    let body = if is_chunked {
        decode_http_chunked(&body_buf, max_body_bytes)?
    } else {
        if body_buf.len() > max_body_bytes {
            return Err(PackageLoadError::RemoteHttp(format!(
                "response body exceeded limit {max_body_bytes}"
            )));
        }
        body_buf
    };

    Ok(SimpleHttpResponse {
        status,
        headers,
        body,
    })
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|pos| pos + 4)
}

fn decode_http_chunked(raw: &[u8], max_bytes: usize) -> Result<Vec<u8>, PackageLoadError> {
    let mut out = Vec::new();
    let mut cursor = 0_usize;
    let mut saw_terminator = false;
    while cursor < raw.len() {
        let Some(rel_crlf) = raw[cursor..].windows(2).position(|w| w == b"\r\n") else {
            return Err(PackageLoadError::RemoteHttp(
                "truncated chunked size line".to_owned(),
            ));
        };
        let size_line = std::str::from_utf8(&raw[cursor..cursor + rel_crlf]).map_err(|_| {
            PackageLoadError::RemoteHttp("invalid UTF-8 in chunked size".to_owned())
        })?;
        let hex_size = size_line.split(';').next().unwrap_or("").trim();
        let chunk_len = usize::from_str_radix(hex_size, 16).map_err(|_| {
            PackageLoadError::RemoteHttp(format!("invalid chunk size '{hex_size}'"))
        })?;
        cursor += rel_crlf + 2;
        if chunk_len == 0 {
            saw_terminator = true;
            break;
        }
        if out.len().saturating_add(chunk_len) > max_bytes {
            return Err(PackageLoadError::RemoteHttp(
                "chunked body exceeded max byte cap".to_owned(),
            ));
        }
        if cursor.saturating_add(chunk_len) > raw.len() {
            return Err(PackageLoadError::RemoteHttp(
                "truncated chunked payload".to_owned(),
            ));
        }
        out.extend_from_slice(&raw[cursor..cursor + chunk_len]);
        cursor += chunk_len;
        if raw.get(cursor..cursor + 2) != Some(b"\r\n") {
            return Err(PackageLoadError::RemoteHttp(
                "missing CRLF after chunk payload".to_owned(),
            ));
        }
        cursor += 2;
    }
    if !saw_terminator {
        return Err(PackageLoadError::RemoteHttp(
            "unterminated chunked HTTP body".to_owned(),
        ));
    }
    Ok(out)
}
