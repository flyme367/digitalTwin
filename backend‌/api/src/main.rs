mod assets;
mod assets_gc;
mod auth;
mod boards;
mod data_conditions;
mod data_db;
mod data_proxy;
mod data_sources;
mod data_webhook;
mod error;
mod map2d_tiles;
mod map3d_geo;
mod object_store;
#[rustfmt::skip]
#[allow(dead_code, unused_imports, unsafe_op_in_unsafe_fn, clippy::all)]
mod project_catalog_generated;
mod project_files;
mod projects;
mod publications;
#[rustfmt::skip]
#[allow(dead_code, unused_imports, unsafe_op_in_unsafe_fn, clippy::all)]
mod published_project_generated;
mod realtime;
mod scene;
mod snapshot_audit;
mod template_smart_factory;
mod templates;
mod twin_scene_migration;

use std::{env, net::SocketAddr, path::PathBuf, sync::Arc, time::Duration};

use anyhow::Context;
use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, FromRef, State},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{delete, get, get_service, patch, post},
};
use redis::aio::{ConnectionManager, ConnectionManagerConfig};
use serde_json::json;
use sqlx::{MySqlPool, mysql::MySqlPoolOptions};
use tokio::net::TcpListener;
use tower_http::{
    compression::{
        CompressionLayer,
        predicate::{DefaultPredicate, Predicate},
    },
    cors::{AllowHeaders, AllowMethods, Any, CorsLayer},
    services::{ServeDir, ServeFile},
    trace::TraceLayer,
};
use tracing_subscriber::EnvFilter;

use crate::error::ApiError;

const MAX_PROJECT_BODY_BYTES: usize = 64 * 1024 * 1024;
const EMBEDDED_FAVICON_ICO: &[u8] = include_bytes!("../../publish/site/favicon.ico");

#[derive(Clone)]
struct FaviconDirs {
    editor_dir: PathBuf,
    publish_dir: PathBuf,
}

#[derive(Clone)]
struct AppState {
    mysql: MySqlPool,
    redis: ConnectionManager,
    storage: object_store::ObjectStore,
    multipart: project_files::MultipartUploadStore,
    auth: auth::AuthConfig,
    templates: Arc<[templates::ProjectTemplate]>,
    data_proxy: data_proxy::DataProxyConfig,
    data_db: data_db::DataDbConfig,
    publish_dir: PathBuf,
    realtime: realtime::RealtimeHub,
}

impl FromRef<AppState> for object_store::ObjectStore {
    fn from_ref(state: &AppState) -> Self {
        state.storage.clone()
    }
}

impl FromRef<AppState> for project_files::MultipartUploadStore {
    fn from_ref(state: &AppState) -> Self {
        state.multipart.clone()
    }
}

impl FromRef<AppState> for auth::AuthConfig {
    fn from_ref(state: &AppState) -> Self {
        state.auth.clone()
    }
}

pub(crate) fn project_assets_router<S>() -> Router<S>
where
    object_store::ObjectStore: FromRef<S>,
    project_files::MultipartUploadStore: FromRef<S>,
    S: Clone + Send + Sync + 'static,
{
    Router::new()
        .route(
            "/api/project-assets",
            post(project_files::upload_asset)
                .layer(DefaultBodyLimit::max(project_files::MAX_FILE_BYTES + 4096)),
        )
        .route(
            "/api/project-assets/uploads",
            post(project_files::init_multipart_upload).layer(DefaultBodyLimit::max(64 * 1024)),
        )
        .route(
            "/api/project-assets/uploads/{upload_id}",
            get(project_files::get_multipart_upload_status)
                .delete(project_files::abort_multipart_upload),
        )
        .route(
            "/api/project-assets/uploads/{upload_id}/parts/{part_number}",
            axum::routing::put(project_files::upload_multipart_part).layer(DefaultBodyLimit::max(
                project_files::MAX_MULTIPART_PART_BYTES + 4096,
            )),
        )
        .route(
            "/api/project-assets/uploads/{upload_id}/complete",
            post(project_files::complete_multipart_upload).layer(DefaultBodyLimit::max(64 * 1024)),
        )
        .route(
            "/api/project-assets/{id}/{kind}/{subtype}",
            get(project_files::read_asset),
        )
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let cli_args: Vec<String> = env::args().collect();
    if cli_args.get(1).map(String::as_str) == Some("scan-snapshots") {
        return snapshot_audit::run_cli(&cli_args[2..]).await;
    }
    if cli_args.get(1).map(String::as_str) == Some("migrate-twin-v2") {
        return twin_scene_migration::run_cli(&cli_args[2..]).await;
    }
    if cli_args.get(1).map(String::as_str) == Some("gc-assets") {
        return assets_gc::run_cli(&cli_args[2..]).await;
    }
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();
    let templates = templates::load()?;

    let database_url = setting(
        "DATABASE_URL",
        "mysql://digitaltwin:digitaltwin-local@127.0.0.1:3307/digitaltwin?ssl-mode=DISABLED",
    );
    let mysql = MySqlPoolOptions::new()
        .max_connections(12)
        .acquire_timeout(Duration::from_secs(5))
        .connect(&database_url)
        .await
        .context("connect to MySQL")?;
    sqlx::migrate!()
        .run(&mysql)
        .await
        .context("run MySQL migrations")?;

    let redis_url = setting("REDIS_URL", "redis://127.0.0.1:6380/");
    let redis = redis::Client::open(redis_url.as_str()).context("parse Redis connection URL")?;
    let redis = ConnectionManager::new_with_config(redis, redis_connection_manager_config())
        .await
        .context("connect to Redis")?;
    let wt_bound = match realtime::bind_wt_server() {
        Ok(bound) => bound,
        Err(err) => {
            tracing::warn!(error = %err, "WebTransport disabled; falling back to Binary WebSocket only");
            None
        }
    };
    let (wt_server, wt_info) = match wt_bound {
        Some((server, info)) => (Some(server), Some(info)),
        None => (None, None),
    };
    let realtime = realtime::RealtimeHub::new(Some(redis.clone()), wt_info);
    realtime::bus::spawn_redis_bridge(redis_url, Arc::clone(realtime.bus()));

    let addr = setting("HTTP_ADDR", "127.0.0.1:8080")
        .parse::<SocketAddr>()
        .context("parse HTTP_ADDR")?;
    let listener = TcpListener::bind(addr)
        .await
        .context("listen for HTTP requests")?;
    let workspace = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
    let editor =
        env::var_os("EDITOR_DIST").map_or_else(|| workspace.join("editor/dist"), PathBuf::from);
    let publish =
        env::var_os("PUBLISH_DIST").map_or_else(|| workspace.join("publish/dist"), PathBuf::from);
    let kits = env::var_os("KITS_DIR").map_or_else(|| workspace.join("kits"), PathBuf::from);
    let project_data =
        env::var_os("PROJECT_DATA_DIR").map_or_else(|| workspace.join("api/data"), PathBuf::from);
    let data_proxy_cfg = data_proxy::DataProxyConfig::from_env();
    let map2d_cfg = map2d_tiles::Map2dConfig::from_dirs_with_proxy(
        kits.clone(),
        &project_data,
        data_proxy_cfg.clone(),
    );
    let storage =
        object_store::ObjectStore::from_env(project_data).context("configure S3 object store")?;
    storage
        .ensure_bucket()
        .await
        .context("ensure S3 object store bucket")?;
    let multipart = project_files::MultipartUploadStore::new(storage.local_fallback_root());
    let auth = auth::AuthConfig::from_env(storage.local_fallback_root())
        .context("configure workspace auth")?;
    let editor_index = ServeFile::new(editor.join("index.html"));

    let app = Router::new()
        .route("/api/health", get(health))
        .route("/api/auth/session", get(auth::get_session))
        .route(
            "/api/auth/register",
            post(auth::register).layer(DefaultBodyLimit::max(32 * 1024)),
        )
        .route(
            "/api/auth/login",
            post(auth::login).layer(DefaultBodyLimit::max(32 * 1024)),
        )
        .route("/api/auth/logout", post(auth::logout))
        .route("/api/project-templates", get(templates::list))
        .merge(project_assets_router::<AppState>())
        .route(
            "/api/assets/templates",
            get(assets::list_templates)
                .post(assets::create_template)
                .layer(DefaultBodyLimit::max(project_files::MAX_FILE_BYTES)),
        )
        .route(
            "/api/assets/templates/{id}",
            patch(assets::update_template)
                .delete(assets::delete_template)
                .layer(DefaultBodyLimit::max(project_files::MAX_FILE_BYTES)),
        )
        .route(
            "/api/assets/templates/{id}/versions",
            get(assets::list_template_versions),
        )
        .route(
            "/api/assets/templates/{id}/versions/{version_id}/restore",
            post(assets::restore_template_version),
        )
        .route(
            "/api/assets/templates/{id}/references",
            get(assets::template_references),
        )
        .route(
            "/api/assets/folders",
            get(assets::list_folders).post(assets::create_folder),
        )
        .route(
            "/api/assets/folders/{id}",
            patch(assets::update_folder).delete(assets::delete_folder),
        )
        .route(
            "/api/assets/folders/{id}/references",
            get(assets::folder_references),
        )
        .route(
            "/api/assets/folders/{id}/restore",
            post(assets::restore_folder),
        )
        .route(
            "/api/assets/folders/{id}/purge",
            delete(assets::purge_folder),
        )
        .route(
            "/api/assets/templates/{id}/restore",
            post(assets::restore_template),
        )
        .route(
            "/api/assets/templates/{id}/purge",
            delete(assets::purge_template),
        )
        .route("/api/assets/trash", get(assets::list_trash))
        .route("/api/assets/trash/empty", post(assets::empty_trash))
        .route("/api/assets/gc", post(assets_gc::run_gc_http))
        .route(
            "/api/data-proxy",
            post(data_proxy::proxy).layer(DefaultBodyLimit::max(4 * 1024 * 1024)),
        )
        .route("/api/asset-proxy", get(data_proxy::asset_proxy))
        .route(
            "/api/data-parse",
            post(data_proxy::parse_data).layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/api/data-db/connect",
            post(data_db::connect).layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/api/data-db/query",
            post(data_db::query).layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/api/webhooks/{project_id}/{channel}",
            post(data_webhook::ingest).layer(DefaultBodyLimit::max(1024 * 1024)),
        )
        .route(
            "/api/webhooks/{project_id}/{channel}/dtdf",
            post(data_webhook::ingest_dtdf).layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/api/realtime/ingest/{project_id}",
            post(realtime::ingest_dtdf_handler).layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/api/webhooks/{project_id}/{channel}/data",
            get(data_webhook::read_data),
        )
        .route(
            "/api/data-webhook/poll",
            post(data_webhook::poll).layer(DefaultBodyLimit::max(256 * 1024)),
        )
        .route(
            "/api/projects",
            get(projects::list)
                .post(projects::create)
                .layer(DefaultBodyLimit::max(MAX_PROJECT_BODY_BYTES)),
        )
        .route("/api/projects/trash", get(projects::list_trash))
        .route("/api/projects/trash/empty", post(projects::empty_trash))
        .route(
            "/api/projects/import-dtpj",
            post(projects::import_dtpj).layer(DefaultBodyLimit::max(MAX_PROJECT_BODY_BYTES)),
        )
        .route(
            "/api/projects/import",
            post(projects::import_dtpj).layer(DefaultBodyLimit::max(MAX_PROJECT_BODY_BYTES)),
        )
        .route(
            "/api/projects/{id}",
            get(projects::read)
                .patch(projects::update)
                .delete(projects::delete)
                .layer(DefaultBodyLimit::max(MAX_PROJECT_BODY_BYTES)),
        )
        .route("/api/projects/{id}/restore", post(projects::restore))
        .route("/api/projects/{id}/purge", delete(projects::purge))
        .route(
            "/api/projects/{id}/export-dtpj",
            post(projects::export_dtpj).layer(DefaultBodyLimit::max(MAX_PROJECT_BODY_BYTES)),
        )
        .route("/api/projects/{id}/history", get(projects::list_history))
        .route(
            "/api/projects/{id}/history/{version_id}",
            get(projects::read_history_version),
        )
        .route(
            "/api/projects/{id}/history/{version_id}/restore",
            post(projects::restore_history_version),
        )
        .route("/api/projects/{id}/duplicate", post(projects::duplicate))
        .route(
            "/api/projects/{id}/save-as",
            post(projects::save_as).layer(DefaultBodyLimit::max(MAX_PROJECT_BODY_BYTES)),
        )
        .route(
            "/api/projects/{id}/publish",
            post(projects::publish).layer(DefaultBodyLimit::max(MAX_PROJECT_BODY_BYTES)),
        )
        .route(
            "/api/projects/{id}/deployment",
            get(publications::get_deployment)
                .post(publications::export_deployment)
                .layer(DefaultBodyLimit::max(MAX_PROJECT_BODY_BYTES)),
        )
        .route(
            "/api/projects/{id}/data-conditions",
            get(data_conditions::list_conditions)
                .put(data_conditions::replace_conditions)
                .post(data_conditions::create_condition)
                .layer(DefaultBodyLimit::max(4 * 1024 * 1024)),
        )
        .route(
            "/api/projects/{id}/data-conditions/evaluate",
            post(data_conditions::evaluate_condition).layer(DefaultBodyLimit::max(4 * 1024 * 1024)),
        )
        .route(
            "/api/projects/{id}/data-conditions/{condition_id}",
            patch(data_conditions::update_condition)
                .delete(data_conditions::delete_condition)
                .layer(DefaultBodyLimit::max(2 * 1024 * 1024)),
        )
        .route(
            "/api/projects/{id}/data-conditions/{condition_id}/duplicate",
            post(data_conditions::duplicate_condition),
        )
        .route(
            "/api/projects/{id}/data-condition-folders",
            post(data_conditions::create_folder),
        )
        .route(
            "/api/projects/{id}/data-condition-folders/{folder_name}",
            patch(data_conditions::rename_folder).delete(data_conditions::delete_folder),
        )
        .route(
            "/api/projects/{id}/states",
            get(data_conditions::get_states)
                .put(data_conditions::commit_states)
                .layer(DefaultBodyLimit::max(4 * 1024 * 1024)),
        )
        .route(
            "/api/projects/{id}/states/resolve",
            post(data_conditions::resolve_states).layer(DefaultBodyLimit::max(4 * 1024 * 1024)),
        )
        .route(
            "/api/projects/{id}/params",
            get(data_conditions::get_params)
                .put(data_conditions::replace_params)
                .layer(DefaultBodyLimit::max(2 * 1024 * 1024)),
        )
        .route(
            "/api/projects/{id}/interactions",
            get(data_conditions::get_interactions)
                .put(data_conditions::commit_interactions)
                .layer(DefaultBodyLimit::max(4 * 1024 * 1024)),
        )
        .route(
            "/api/projects/{id}/behavior-files",
            get(data_conditions::list_behavior_files)
                .post(data_conditions::create_behavior_file)
                .layer(DefaultBodyLimit::max(2 * 1024 * 1024)),
        )
        .route(
            "/api/projects/{id}/behavior-files/{*relative_path}",
            get(data_conditions::read_behavior_file)
                .put(data_conditions::upsert_behavior_file)
                .delete(data_conditions::delete_behavior_file)
                .layer(DefaultBodyLimit::max(2 * 1024 * 1024)),
        )
        .route(
            "/api/projects/{id}/data-sources",
            get(data_sources::list_data_sources)
                .put(data_sources::replace_data_sources)
                .post(data_sources::create_data_source)
                .layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/api/projects/{id}/data-sources/replace",
            post(data_sources::replace_project_data_source_bindings)
                .layer(DefaultBodyLimit::max(4 * 1024 * 1024)),
        )
        .route(
            "/api/projects/{id}/data-sources/replace-api-domain",
            post(data_sources::replace_api_domain).layer(DefaultBodyLimit::max(1024 * 1024)),
        )
        .route(
            "/api/projects/{id}/data-sources/{source_id}",
            patch(data_sources::update_data_source)
                .delete(data_sources::delete_data_source)
                .layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/api/projects/{id}/data-sources/{source_id}/tables/{table_id}/schema",
            patch(data_sources::update_table_schema).layer(DefaultBodyLimit::max(2 * 1024 * 1024)),
        )
        .route(
            "/api/projects/{id}/data-sources/{source_id}/download",
            get(data_sources::download_data_source_file),
        )
        .route("/api/public/projects/{slug}", get(publications::read))
        .route(
            "/api/public/projects/{slug}/realtime/ws",
            get(realtime::ws_handler),
        )
        .route(
            "/api/public/projects/{slug}/realtime-info",
            get(realtime::realtime_info_handler),
        )
        .route(
            "/api/public/projects/{slug}/guest-auth",
            post(publications::guest_auth).layer(DefaultBodyLimit::max(16 * 1024)),
        )
        .route(
            "/api/public/projects/{slug}/cloud-session",
            post(publications::cloud_session),
        )
        .route(
            "/api/map3d/geo/{adcode}",
            get(map3d_geo::get_map3d_geo).layer(Extension(map3d_geo::Map3dGeoConfig {
                kits_dir: kits.clone(),
                cache_dir: map2d_cfg.cache_dir.join("map3d_geo"),
                offline: map2d_cfg.offline,
            })),
        )
        .route(
            "/api/map2d/tile/{preset}/{z}/{x}/{y}",
            get(map2d_tiles::get_preset_tile).layer(Extension(map2d_cfg.clone())),
        )
        .route(
            "/api/map2d/tile-proxy",
            get(map2d_tiles::get_tile_proxy).layer(Extension(map2d_cfg.clone())),
        )
        .route(
            "/api/map2d/geo/{scope}",
            get(map2d_tiles::get_geo_scope).layer(Extension(map2d_cfg.clone())),
        )
        .route(
            "/api/map2d/geo-proxy",
            get(map2d_tiles::get_geo_proxy).layer(Extension(map2d_cfg)),
        )
        .route("/api", get(api_not_found))
        .route("/api/{*path}", get(api_not_found))
        .route("/editor", get_service(editor_index.clone()))
        .route("/editor/", get_service(editor_index.clone()))
        .route("/editor/{*path}", get_service(editor_index))
        .nest_service(
            "/publish/pkg",
            precompressed_static_dir(publish.join("pkg")),
        )
        .nest_service(
            "/publish/assets",
            immutable_static_router(publish.join("assets")),
        )
        .nest_service(
            "/publish/chart-assets",
            immutable_static_router(publish.join("chart-assets")),
        )
        .nest_service(
            "/publish/chart-thumbs",
            precompressed_static_dir(publish.join("chart-thumbs")),
        )
        .route("/publish", get(publications::redirect_publish_no_slash))
        .route("/publish/", get(publications::serve_publish_index))
        .route("/publish/{slug}", get(publications::serve_publish_slug))
        .route(
            "/publish/{slug}/",
            get(publications::redirect_publish_slug_trailing_slash),
        )
        .route("/fallback", get(publications::serve_fallback_notice))
        .route(
            "/favicon.ico",
            get(serve_favicon).layer(Extension(FaviconDirs {
                editor_dir: editor.clone(),
                publish_dir: publish.clone(),
            })),
        )
        .nest_service("/kits", precompressed_static_dir(kits.clone()))
        .nest_service("/assets", immutable_static_router(editor.join("assets")))
        .fallback_service(precompressed_static_dir(editor))
        .layer(build_compression_layer())
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
        .layer(build_cors_layer())
        .layer(TraceLayer::new_for_http());

    let app_state = AppState {
        mysql,
        redis,
        storage,
        multipart,
        auth,
        templates,
        data_proxy: data_proxy_cfg,
        data_db: data_db::DataDbConfig::from_env(),
        publish_dir: publish,
        realtime,
    };
    if let Some(server) = wt_server {
        let _wt_task = realtime::spawn_wt_accept_loop(server, app_state.clone());
    }
    let app = app.with_state(app_state);

    tracing::info!(address = %listener.local_addr()?, "workspace server listening");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown())
        .await
        .context("run workspace HTTP server")
}

fn build_cors_layer() -> CorsLayer {
    build_cors_layer_from_raw(env::var("CORS_ORIGINS").ok().as_deref())
}

fn build_cors_layer_from_raw(raw_origins: Option<&str>) -> CorsLayer {
    let exposed = [
        header::ETAG,
        header::HeaderName::from_static("x-dt-realtime-ws"),
        header::HeaderName::from_static("x-dt-realtime-wt"),
        header::HeaderName::from_static("x-dt-wt-cert-sha256"),
    ];
    let origins: Vec<HeaderValue> = raw_origins
        .unwrap_or("")
        .split(',')
        .filter_map(|s| {
            let trimmed = s.trim();
            (!trimmed.is_empty())
                .then(|| HeaderValue::from_str(trimmed).ok())
                .flatten()
        })
        .collect();
    if origins.is_empty() {
        CorsLayer::new()
            .allow_origin(Any)
            .allow_methods(Any)
            .allow_headers(Any)
            .expose_headers(exposed)
    } else {
        // Explicit origins with credentials must not combine with wildcard `*` methods/headers
        // (tower-http panics at runtime if `Any` is paired with `allow_credentials(true)`).
        CorsLayer::new()
            .allow_origin(origins)
            .allow_methods(AllowMethods::mirror_request())
            .allow_headers(AllowHeaders::mirror_request())
            .allow_credentials(true)
            .expose_headers(exposed)
    }
}

fn precompressed_static_dir(path: impl AsRef<std::path::Path>) -> ServeDir {
    ServeDir::new(path).precompressed_br().precompressed_gzip()
}

fn immutable_static_router<S>(path: impl AsRef<std::path::Path>) -> Router<S>
where
    S: Clone + Send + Sync + 'static,
{
    Router::new()
        .fallback_service(precompressed_static_dir(path))
        .layer(axum::middleware::map_response(
            |mut resp: Response| async move {
                if resp.status().is_success() || resp.status() == StatusCode::NOT_MODIFIED {
                    resp.headers_mut()
                        .entry(header::CACHE_CONTROL)
                        .or_insert_with(|| {
                            HeaderValue::from_static("public, max-age=31536000, immutable")
                        });
                }
                resp
            },
        ))
}

#[derive(Clone)]
struct SkipPrecompressedPredicate(DefaultPredicate);

impl Predicate for SkipPrecompressedPredicate {
    fn should_compress<B: axum::body::HttpBody>(&self, response: &axum::http::Response<B>) -> bool {
        if response.headers().contains_key(header::CONTENT_ENCODING) {
            return false;
        }
        if let Some(content_type) = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
        {
            let mime = content_type
                .split(';')
                .next()
                .unwrap_or(content_type)
                .trim()
                .to_ascii_lowercase();
            if mime.starts_with("image/") && mime != "image/svg+xml" {
                return false;
            }
            if mime.starts_with("video/") || mime.starts_with("audio/") {
                return false;
            }
            if matches!(
                mime.as_str(),
                "model/gltf-binary"
                    | "model/obj3"
                    | "font/woff2"
                    | "application/zip"
                    | "application/gzip"
                    | "application/x-brotli"
                    | "application/x-compressed"
                    | "application/octet-stream"
            ) {
                return false;
            }
        }
        self.0.should_compress(response)
    }
}

fn build_compression_layer() -> CompressionLayer<SkipPrecompressedPredicate> {
    CompressionLayer::new().compress_when(SkipPrecompressedPredicate(DefaultPredicate::new()))
}

fn redis_connection_manager_config() -> ConnectionManagerConfig {
    ConnectionManagerConfig::new()
        .set_connection_timeout(Duration::from_secs(2))
        .set_response_timeout(Duration::from_secs(5))
        .set_number_of_retries(2)
}

fn setting(name: &str, default: &str) -> String {
    env::var(name).unwrap_or_else(|_| default.to_owned())
}

async fn shutdown() {
    if let Err(error) = tokio::signal::ctrl_c().await {
        tracing::error!(%error, "register interrupt signal");
    }
}

async fn api_not_found() -> ApiError {
    ApiError::NotFound
}

async fn health(State(state): State<AppState>) -> (StatusCode, Json<serde_json::Value>) {
    let mut redis = state.redis;
    let storage = state.storage;
    let (mysql, redis, s3) = tokio::join!(
        sqlx::query_scalar::<_, i32>("SELECT 1").fetch_one(&state.mysql),
        async { redis::cmd("PING").query_async::<String>(&mut redis).await },
        storage.health_check(),
    );
    let (mysql, redis) = (mysql.is_ok(), redis.is_ok());
    let status = if mysql && redis && s3 {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (status, Json(json!({ "mysql": mysql, "redis": redis })))
}

async fn serve_favicon(Extension(dirs): Extension<FaviconDirs>) -> Response {
    let bytes = match tokio::fs::read(dirs.editor_dir.join("favicon.ico")).await {
        Ok(bytes) if !bytes.is_empty() => bytes,
        _ => match tokio::fs::read(dirs.publish_dir.join("favicon.ico")).await {
            Ok(bytes) if !bytes.is_empty() => bytes,
            _ => EMBEDDED_FAVICON_ICO.to_vec(),
        },
    };
    (
        StatusCode::OK,
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("image/x-icon"),
            ),
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=86400"),
            ),
        ],
        bytes,
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Body, http::Request};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[tokio::test]
    async fn favicon_route_returns_ico_with_expected_headers_and_fallback() {
        let missing = PathBuf::from("/nonexistent-digitaltwin-favicon-dir");
        let app = Router::new().route(
            "/favicon.ico",
            get(serve_favicon).layer(Extension(FaviconDirs {
                editor_dir: missing.clone(),
                publish_dir: missing,
            })),
        );

        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/favicon.ico")
                    .body(Body::empty())
                    .expect("request"),
            )
            .await
            .expect("response");

        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("image/x-icon")
        );
        let body = resp.into_body().collect().await.expect("body").to_bytes();
        assert!(body.len() >= 22, "expected non-empty ICO payload");
        assert_eq!(&body[..4], &[0x00, 0x00, 0x01, 0x00]);
    }

    #[tokio::test]
    async fn favicon_route_prefers_editor_dir_then_publish_dir() {
        let workspace = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
        let editor_public = workspace.join("editor/public");
        let publish_site = workspace.join("publish/site");
        let missing = PathBuf::from("/nonexistent-digitaltwin-favicon-dir");

        for (editor_dir, publish_dir) in [
            (editor_public, publish_site.clone()),
            (missing, publish_site),
        ] {
            let app = Router::new().route(
                "/favicon.ico",
                get(serve_favicon).layer(Extension(FaviconDirs {
                    editor_dir,
                    publish_dir,
                })),
            );
            let resp = app
                .oneshot(
                    Request::builder()
                        .uri("/favicon.ico")
                        .body(Body::empty())
                        .expect("request"),
                )
                .await
                .expect("response");
            assert_eq!(resp.status(), StatusCode::OK);
            assert_eq!(
                resp.headers()
                    .get(header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok()),
                Some("image/x-icon")
            );
            let body = resp.into_body().collect().await.expect("body").to_bytes();
            assert_eq!(&body[..6], &[0x00, 0x00, 0x01, 0x00, 0x01, 0x00]);
        }
    }

    #[test]
    fn redis_connection_manager_config_uses_expected_timeouts_and_retries() {
        let debug = format!("{:?}", redis_connection_manager_config());
        assert!(
            debug.contains("connection_timeout: Some(2s)"),
            "unexpected connection_timeout in {debug}"
        );
        assert!(
            debug.contains("response_timeout: Some(5s)"),
            "unexpected response_timeout in {debug}"
        );
        assert!(
            debug.contains("number_of_retries: 2"),
            "unexpected number_of_retries in {debug}"
        );
    }

    #[tokio::test]
    async fn precompressed_static_dir_serves_br_and_gzip_variants() {
        let temp_dir = env::temp_dir().join(format!("dt-precompress-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir_all(&temp_dir).await.expect("mkdir");
        tokio::fs::write(temp_dir.join("bundle.wasm"), b"uncompressed-wasm-payload")
            .await
            .expect("write raw");
        tokio::fs::write(temp_dir.join("bundle.wasm.br"), b"br-bytes")
            .await
            .expect("write br");
        tokio::fs::write(temp_dir.join("bundle.wasm.gz"), b"gz-bytes")
            .await
            .expect("write gz");

        let app = Router::new().nest_service("/publish/pkg", precompressed_static_dir(&temp_dir));

        for (accept, expected_encoding, expected_body) in [
            ("gzip, deflate, br", "br", &b"br-bytes"[..]),
            ("gzip", "gzip", &b"gz-bytes"[..]),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/publish/pkg/bundle.wasm")
                        .header(header::ACCEPT_ENCODING, accept)
                        .body(Body::empty())
                        .expect("request"),
                )
                .await
                .expect("response");
            assert_eq!(resp.status(), StatusCode::OK);
            assert_eq!(
                resp.headers()
                    .get(header::CONTENT_ENCODING)
                    .and_then(|v| v.to_str().ok()),
                Some(expected_encoding)
            );
            let body = resp.into_body().collect().await.expect("body").to_bytes();
            assert_eq!(&body[..], expected_body);
        }

        let _ = tokio::fs::remove_dir_all(&temp_dir).await;
    }

    #[tokio::test]
    async fn cors_layer_supports_explicit_origins_with_credentials_and_exposes_realtime_headers() {
        let app =
            Router::new()
                .route("/ping", get(|| async { "ok" }))
                .layer(build_cors_layer_from_raw(Some(
                    "https://viewer.example.com, https://screen2.example.com",
                )));
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/ping")
                    .header(header::ORIGIN, "https://viewer.example.com")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some("https://viewer.example.com")
        );
        assert_eq!(
            resp.headers()
                .get(header::ACCESS_CONTROL_ALLOW_CREDENTIALS)
                .and_then(|v| v.to_str().ok()),
            Some("true")
        );
        let exposed = resp
            .headers()
            .get(header::ACCESS_CONTROL_EXPOSE_HEADERS)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        for h in [
            "etag",
            "x-dt-realtime-ws",
            "x-dt-realtime-wt",
            "x-dt-wt-cert-sha256",
        ] {
            assert!(exposed.contains(h), "missing {h} in {exposed}");
        }
    }

    #[tokio::test]
    async fn editor_routes_serve_index_with_and_without_trailing_slash() {
        let temp_dir = env::temp_dir().join(format!("dt-editor-routes-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir_all(&temp_dir).await.expect("mkdir");
        tokio::fs::write(temp_dir.join("index.html"), b"<html>editor-ok</html>")
            .await
            .expect("write index");

        let editor_index = ServeFile::new(temp_dir.join("index.html"));
        let app = Router::new()
            .route("/editor", get_service(editor_index.clone()))
            .route("/editor/", get_service(editor_index.clone()))
            .route("/editor/{*path}", get_service(editor_index));

        for uri in ["/editor", "/editor/", "/editor/test-id"] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(uri)
                        .body(Body::empty())
                        .expect("request"),
                )
                .await
                .expect("response");
            assert_eq!(resp.status(), StatusCode::OK, "expected 200 for {uri}");
            let body = resp.into_body().collect().await.expect("body").to_bytes();
            assert_eq!(&body[..], b"<html>editor-ok</html>");
        }

        let _ = tokio::fs::remove_dir_all(&temp_dir).await;
    }

    #[test]
    fn skip_precompressed_predicate_skips_compressed_media_and_encoded_responses() {
        let pred = SkipPrecompressedPredicate(DefaultPredicate::new());
        for mime in [
            "image/webp",
            "image/png",
            "image/jpeg",
            "image/ktx2",
            "video/mp4",
            "video/webm",
            "model/gltf-binary",
            "font/woff2",
            "application/zip",
        ] {
            let resp = axum::http::Response::builder()
                .header(header::CONTENT_TYPE, mime)
                .body(Body::empty())
                .expect("resp");
            assert!(
                !pred.should_compress(&resp),
                "expected predicate to skip {mime}"
            );
        }
        let encoded = axum::http::Response::builder()
            .header(header::CONTENT_TYPE, "application/javascript")
            .header(header::CONTENT_ENCODING, "br")
            .body(Body::empty())
            .expect("resp");
        assert!(!pred.should_compress(&encoded));

        let payload = vec![b'a'; 128];
        let js = axum::http::Response::builder()
            .header(header::CONTENT_TYPE, "application/javascript")
            .body(Body::from(payload.clone()))
            .expect("resp");
        assert!(pred.should_compress(&js));

        let wasm = axum::http::Response::builder()
            .header(header::CONTENT_TYPE, "application/wasm")
            .body(Body::from(payload))
            .expect("resp");
        assert!(pred.should_compress(&wasm));
    }

    #[tokio::test]
    async fn immutable_static_dir_sets_long_lived_cache_control() {
        let temp_dir = env::temp_dir().join(format!("dt-immutable-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir_all(&temp_dir).await.expect("mkdir");
        tokio::fs::write(temp_dir.join("app-abc12345.js"), b"console.log(1)")
            .await
            .expect("write js");
        let app = Router::new().nest_service("/assets", immutable_static_router(&temp_dir));
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/assets/app-abc12345.js")
                    .body(Body::empty())
                    .expect("request"),
            )
            .await
            .expect("response");
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("public, max-age=31536000, immutable")
        );
        let _ = tokio::fs::remove_dir_all(&temp_dir).await;
    }
}
