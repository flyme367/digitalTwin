//! Pure FlatBuffers (`DTPJ`) publication and deployment export handlers (zero JSON).

use std::time::{SystemTime, UNIX_EPOCH};

use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, Uri, header},
    response::{Html, IntoResponse, Redirect, Response},
};
use digitaltwin_scene::RenderMode;
use flatbuffers::FlatBufferBuilder;
use redis::AsyncCommands;
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use url::Url;
use uuid::Uuid;

use crate::{
    AppState,
    error::ApiError,
    project_catalog_generated::{
        CatalogMessageKind, CloudSessionAction, CloudSessionRespMsg, CloudSessionRespMsgArgs,
        ProjectCatalogEnvelope, ProjectCatalogEnvelopeArgs, finish_project_catalog_envelope_buffer,
        root_as_project_catalog_envelope_with_opts,
    },
    published_project_generated::DeploymentSyncMode,
    scene,
};

pub(crate) const CONTENT_TYPE: &str = scene::FLATBUFFERS_CONTENT_TYPE;

#[derive(FromRow)]
struct PublishedRow {
    id: String,
    published_revision: Option<String>,
    published_snapshot: Option<String>,
    published_vault_snapshot: Option<String>,
}

pub(crate) struct PublishedMeta {
    pub(crate) project_id: String,
    pub(crate) revision: String,
    pub(crate) deployment: scene::DeploymentSettingsOwned,
    /// SHA-256 hex digest of the active guest password (never cached or exposed in plaintext).
    pub(crate) guest_password_sha256: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct CachedPublishedMeta {
    project_id: String,
    revision: String,
    sync_mode: u8,
    expires_at_ms: u64,
    guest_password_required: bool,
    guest_password_sha256: Option<String>,
}

pub(crate) fn sha256_hex(raw: &str) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(raw.as_bytes()))
}

pub(crate) fn ct_eq_str(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0_u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn extract_guest_password_from_dtpj(
    bytes: &[u8],
    dep: &mut scene::DeploymentSettingsOwned,
) -> Option<String> {
    if let Some(pwd) = dep.guest_password.as_deref().filter(|s| !s.is_empty()) {
        return Some(pwd.to_owned());
    }
    let Ok((_, runtimes)) = scene::extract_dtpj_runtime_json(bytes) else {
        return None;
    };
    for scene_val in runtimes {
        if let Some(visitor) = scene_val
            .as_object()
            .and_then(|o| o.get("projectSettings"))
            .and_then(serde_json::Value::as_object)
            .and_then(|ps| ps.get("visitorConfig"))
            .and_then(serde_json::Value::as_object)
        {
            if visitor
                .get("requirePassword")
                .and_then(serde_json::Value::as_bool)
                == Some(true)
            {
                dep.guest_password_required = true;
            }
            if let Some(pwd) = visitor
                .get("password")
                .and_then(serde_json::Value::as_str)
                .filter(|s| !s.is_empty())
            {
                return Some(pwd.to_owned());
            }
        }
    }
    None
}

pub(crate) async fn load_published_vault_dtpj_by_slug(
    state: &AppState,
    slug: &str,
) -> Result<Option<(String, String, Bytes)>, ApiError> {
    load_published_dtpj_bytes_by_slug(state, slug).await
}

#[derive(FromRow)]
struct DeploymentRow {
    id: String,
    name: String,
    kind: String,
    draft_revision: Option<String>,
    draft_snapshot: Option<String>,
    published_slug: Option<String>,
    published_revision: Option<String>,
    published_snapshot: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct PublishQuery {
    project: Option<String>,
}

const CLOUD_SESSION_TTL_MS: u64 = 30_000;
const CLOUD_SESSION_TTL_SEC: u32 = 30;

pub(crate) fn cache_key(snapshot_hash: &str) -> String {
    format!("public:project:dtpj:sha256:{snapshot_hash}")
}

pub(crate) fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

async fn load_published_dtpj_bytes_by_slug(
    state: &AppState,
    slug: &str,
) -> Result<Option<(String, String, Bytes)>, ApiError> {
    let trimmed = slug.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let row = sqlx::query_as::<_, PublishedRow>(
        "SELECT id, published_revision, published_snapshot, published_vault_snapshot
         FROM projects
         WHERE published_slug = ? AND deleted_at IS NULL AND kind = 'project'",
    )
    .bind(trimmed)
    .fetch_optional(&state.mysql)
    .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let Some(revision) = row.published_revision else {
        return Ok(None);
    };
    let namespace = if row.published_vault_snapshot.is_some() {
        "publications_vault"
    } else {
        "publications"
    };
    let Some(hash) = row.published_vault_snapshot.or(row.published_snapshot) else {
        return Ok(None);
    };
    let Some(bytes) = state
        .storage
        .get_immutable(namespace, "dtpj", &hash)
        .await?
    else {
        return Ok(None);
    };
    let _ = scene::validate_dtpj(&bytes)?;
    Ok(Some((row.id, revision, bytes)))
}

pub(crate) async fn load_published_meta_by_slug(
    state: &AppState,
    slug: &str,
) -> Result<Option<PublishedMeta>, ApiError> {
    let trimmed = slug.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let row = sqlx::query_as::<_, PublishedRow>(
        "SELECT id, published_revision, published_snapshot, published_vault_snapshot
         FROM projects
         WHERE published_slug = ? AND deleted_at IS NULL AND kind = 'project'",
    )
    .bind(trimmed)
    .fetch_optional(&state.mysql)
    .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let Some(revision) = row.published_revision else {
        return Ok(None);
    };
    let has_vault = row.published_vault_snapshot.is_some();
    let namespace = if has_vault {
        "publications_vault"
    } else {
        "publications"
    };
    let Some(hash) = row.published_vault_snapshot.or(row.published_snapshot) else {
        return Ok(None);
    };

    let meta_key = format!("public:project:meta:v2:{revision}:{hash}");
    let mut redis = state.redis.clone();
    if let Ok(Some(cached_json)) = redis.get::<_, Option<String>>(&meta_key).await
        && let Ok(cached) = serde_json::from_str::<CachedPublishedMeta>(&cached_json)
    {
        let deployment = scene::DeploymentSettingsOwned {
            sync_mode: cached.sync_mode,
            expires_at_ms: cached.expires_at_ms,
            guest_password_required: cached.guest_password_required,
            guest_password: None,
            ..scene::DeploymentSettingsOwned::default()
        };
        return Ok(Some(PublishedMeta {
            project_id: cached.project_id,
            revision: cached.revision,
            deployment,
            guest_password_sha256: cached.guest_password_sha256,
        }));
    }

    let Some(bytes) = state
        .storage
        .get_immutable(namespace, "dtpj", &hash)
        .await?
    else {
        return Ok(None);
    };
    let parsed = scene::validate_dtpj(&bytes)?;
    let mut deployment = parsed
        .deployment()
        .map(|dep| scene::deployment_to_owned(&dep))
        .unwrap_or_default();
    let guest_password_sha256 =
        extract_guest_password_from_dtpj(&bytes, &mut deployment).map(|p| sha256_hex(&p));
    deployment.guest_password = None;
    let cached = CachedPublishedMeta {
        project_id: row.id.clone(),
        revision: revision.clone(),
        sync_mode: deployment.sync_mode,
        expires_at_ms: deployment.expires_at_ms,
        guest_password_required: deployment.guest_password_required,
        guest_password_sha256: guest_password_sha256.clone(),
    };
    if let Ok(serialized) = serde_json::to_string(&cached) {
        let _: redis::RedisResult<()> = redis.set_ex(&meta_key, serialized, 300).await;
    }
    Ok(Some(PublishedMeta {
        project_id: row.id,
        revision,
        deployment,
        guest_password_sha256,
    }))
}

pub(crate) async fn load_published_deployment_by_slug(
    state: &AppState,
    slug: &str,
) -> Result<Option<scene::DeploymentSettingsOwned>, ApiError> {
    Ok(load_published_meta_by_slug(state, slug)
        .await?
        .map(|meta| meta.deployment))
}

fn sanitize_csp_origin(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_whitespace() || c == ';') {
        return None;
    }
    let parsed = Url::parse(trimmed).ok()?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return None;
    }
    let host = parsed.host_str()?;
    match parsed.port() {
        Some(port) => Some(format!("{scheme}://{host}:{port}")),
        None => Some(format!("{scheme}://{host}")),
    }
}

pub(crate) fn apply_access_security_headers(
    headers: &mut HeaderMap,
    dep: &scene::DeploymentSettingsOwned,
) {
    match dep.access_mode {
        1 => {
            headers.insert(
                header::HeaderName::from_static("content-security-policy"),
                HeaderValue::from_static("frame-ancestors 'none'"),
            );
            headers.insert(
                header::HeaderName::from_static("x-frame-options"),
                HeaderValue::from_static("DENY"),
            );
        }
        2 => {
            let mut origins: Vec<String> = Vec::with_capacity(dep.iframe_whitelist.len());
            for raw in &dep.iframe_whitelist {
                if let Some(origin) = sanitize_csp_origin(raw)
                    && !origins.contains(&origin)
                {
                    origins.push(origin);
                }
            }
            let csp_val = if origins.is_empty() {
                "frame-ancestors 'none'".to_owned()
            } else {
                format!("frame-ancestors 'self' {}", origins.join(" "))
            };
            if let Ok(hv) = HeaderValue::from_str(&csp_val) {
                headers.insert(
                    header::HeaderName::from_static("content-security-policy"),
                    hv,
                );
            }
        }
        _ => {}
    }
}

pub(crate) async fn read(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let trimmed_slug = slug.trim();
    let row = sqlx::query_as::<_, PublishedRow>(
        "SELECT id, published_revision, published_snapshot, published_vault_snapshot
         FROM projects
         WHERE published_slug = ? AND deleted_at IS NULL AND kind = 'project'",
    )
    .bind(trimmed_slug)
    .fetch_optional(&state.mysql)
    .await?
    .ok_or(ApiError::NotFound)?;

    row.published_revision.ok_or(ApiError::NotFound)?;
    let hash = row.published_snapshot.ok_or(ApiError::NotFound)?;
    let has_vault = row.published_vault_snapshot.is_some();
    let etag = format!("\"{hash}\"");
    if headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|candidate| candidate.trim() == etag)
    {
        return Ok((StatusCode::NOT_MODIFIED, [(header::ETAG, etag)]).into_response());
    }

    let mut redis = state.redis;
    // Always serve sanitized public DTPJ (v2 cache namespace guarantees pre-fix publications
    // cannot serve unredacted `projectSettings.dataSources` or `connectionHistory`, DEF-DATA-01).
    let _ = has_vault;
    let key = format!("public:project:dtpj:sanitized:v2:sha256:{hash}");
    if let Ok(Some(cached)) = redis.get::<_, Option<Vec<u8>>>(&key).await
        && scene::is_dtpj_buffer(&cached)
    {
        return Ok(dtpj_public_response(
            trimmed_slug,
            &state.realtime,
            &etag,
            cached,
        ));
    }

    let raw_bytes = state
        .storage
        .get_immutable("publications", "dtpj", &hash)
        .await?
        .ok_or(ApiError::NotFound)?;
    let _ = scene::validate_dtpj(&raw_bytes)?;

    let public_bytes = Bytes::from(scene::sanitize_dtpj_for_public_viewer(&raw_bytes)?);

    let _: redis::RedisResult<()> = redis.set_ex(&key, public_bytes.as_ref(), 300).await;
    Ok(dtpj_public_response(
        trimmed_slug,
        &state.realtime,
        &etag,
        public_bytes,
    ))
}

fn dtpj_public_response(
    slug: &str,
    realtime: &crate::realtime::RealtimeHub,
    etag: &str,
    bytes: impl Into<Bytes>,
) -> Response {
    let bytes = bytes.into();
    let etag_header =
        HeaderValue::from_str(etag).unwrap_or_else(|_| HeaderValue::from_static("\"0\""));
    let is_manual_sync = scene::validate_dtpj(&bytes)
        .ok()
        .and_then(|proj| proj.deployment())
        .is_some_and(|dep| dep.sync_mode() == DeploymentSyncMode::Manual);
    let cache_control = if is_manual_sync {
        HeaderValue::from_static("public, max-age=30, must-revalidate")
    } else {
        HeaderValue::from_static("no-cache, must-revalidate")
    };
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(CONTENT_TYPE));
    headers.insert(header::ETAG, etag_header);
    headers.insert(header::CACHE_CONTROL, cache_control);
    crate::realtime::apply_discovery_headers(&mut headers, slug, realtime);
    (StatusCode::OK, headers, bytes).into_response()
}

pub(crate) async fn redirect_publish_no_slash(uri: Uri) -> Redirect {
    let target = match uri.query() {
        Some(q) if !q.is_empty() => format!("/publish/?{q}"),
        _ => "/publish/".to_owned(),
    };
    Redirect::temporary(&target)
}

pub(crate) async fn redirect_publish_slug_trailing_slash(
    Path(slug): Path<String>,
    uri: Uri,
) -> Redirect {
    let trimmed = slug.trim();
    let base = if trimmed.is_empty() {
        "/publish/".to_owned()
    } else {
        format!("/publish/{}", percent_encode_utf8(trimmed))
    };
    let target = match uri.query() {
        Some(q) if !q.is_empty() => format!("{base}?{q}"),
        _ => base,
    };
    Redirect::temporary(&target)
}

pub(crate) fn resolve_effective_publish_slug<'a>(
    path_slug: &'a str,
    query_project: Option<&'a str>,
) -> &'a str {
    query_project
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(path_slug)
}

pub(crate) async fn serve_publish_index(
    State(state): State<AppState>,
    Query(query): Query<PublishQuery>,
) -> Result<Response, ApiError> {
    serve_publish_html_with_slug(&state, query.project.as_deref()).await
}

pub(crate) async fn serve_publish_slug(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    Query(query): Query<PublishQuery>,
) -> Result<Response, ApiError> {
    let trimmed = slug.trim();
    let static_content_type = match trimmed {
        "index.html" => {
            return serve_publish_html_with_slug(&state, query.project.as_deref()).await;
        }
        "main.js" | "charts.js" | "realtime.js" => Some("application/javascript; charset=utf-8"),
        "style.css" => Some("text/css; charset=utf-8"),
        "favicon.ico" => Some("image/x-icon"),
        _ => None,
    };
    if let Some(mime_str) = static_content_type {
        let file_path = state.publish_dir.join(trimmed);
        let bytes = tokio::fs::read(&file_path)
            .await
            .map_err(|_| ApiError::NotFound)?;
        let content_type = HeaderValue::from_str(mime_str)
            .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"));
        return Ok((
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, content_type),
                (
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("public, max-age=300"),
                ),
            ],
            bytes,
        )
            .into_response());
    }

    let effective_slug = resolve_effective_publish_slug(trimmed, query.project.as_deref());
    serve_publish_html_with_slug(&state, Some(effective_slug)).await
}

async fn serve_publish_html_with_slug(
    state: &AppState,
    slug: Option<&str>,
) -> Result<Response, ApiError> {
    let html = tokio::fs::read(state.publish_dir.join("index.html")).await?;
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Some(target_slug) = slug.map(str::trim).filter(|s| !s.is_empty())
        && let Ok(Some(dep)) = load_published_deployment_by_slug(state, target_slug).await
    {
        apply_access_security_headers(&mut headers, &dep);
    }
    Ok((StatusCode::OK, headers, html).into_response())
}

pub(crate) async fn serve_fallback_notice() -> Html<&'static str> {
    Html(
        "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>云渲染并发已满</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#090d14;color:#e2e8f0;font-family:system-ui,sans-serif}.card{max-width:28rem;padding:2rem;border-radius:.75rem;border:1px solid rgba(255,255,255,.14);background:rgba(20,24,32,.95);text-align:center}h1{margin:0 0 .75rem;font-size:1.125rem}p{margin:0;color:#94a3b8;font-size:.875rem;line-height:1.6}</style></head><body><main class=\"card\"><h1>当前云渲染并发人数已满</h1><p>已自动跳转至备用提示页，请稍后刷新或联系管理员扩容并发实例（建议每实例 &ge; 8 GB VRAM）。</p></main></body></html>",
    )
}

#[cfg(test)]
pub(crate) fn evaluate_cloud_session_slot(
    already_present: bool,
    current_count: u32,
    max_concurrency: u32,
) -> (bool, u32) {
    if already_present {
        (true, current_count.max(1))
    } else if current_count < max_concurrency {
        (true, current_count.saturating_add(1))
    } else {
        (false, current_count)
    }
}

const CLOUD_SESSION_RELEASE_LUA: &str = r#"
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
redis.call('ZREM', KEYS[1], ARGV[2])
return redis.call('ZCARD', KEYS[1])
"#;

const CLOUD_SESSION_ACQUIRE_LUA: &str = r#"
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
local present = redis.call('ZSCORE', KEYS[1], ARGV[2])
local count = redis.call('ZCARD', KEYS[1])
local max_conc = tonumber(ARGV[3])
if present then
    redis.call('ZADD', KEYS[1], ARGV[4], ARGV[2])
    redis.call('EXPIRE', KEYS[1], tonumber(ARGV[5]))
    if count < 1 then count = 1 end
    return {1, count}
elseif count < max_conc then
    redis.call('ZADD', KEYS[1], ARGV[4], ARGV[2])
    redis.call('EXPIRE', KEYS[1], tonumber(ARGV[5]))
    return {1, count + 1}
else
    return {0, count}
end
"#;

async fn release_cloud_session_atomic(
    redis: &mut impl redis::aio::ConnectionLike,
    redis_key: &str,
    expire_before: f64,
    session_id: &str,
) -> Result<u32, ApiError> {
    let active_count: i64 = redis::cmd("EVAL")
        .arg(CLOUD_SESSION_RELEASE_LUA)
        .arg(1_usize)
        .arg(redis_key)
        .arg(expire_before)
        .arg(session_id)
        .query_async(redis)
        .await
        .map_err(|err| {
            tracing::error!(error = %err, "cloud session redis release failed");
            ApiError::ServiceUnavailable("云渲染会话并发控制服务暂时不可用")
        })?;
    Ok(u32::try_from(active_count.max(0)).unwrap_or(u32::MAX))
}

async fn acquire_cloud_session_atomic(
    redis: &mut impl redis::aio::ConnectionLike,
    redis_key: &str,
    expire_before: f64,
    session_id: &str,
    max_conc: u32,
    expires_at: f64,
) -> Result<(bool, u32), ApiError> {
    let (allowed_flag, next_active): (i64, i64) = redis::cmd("EVAL")
        .arg(CLOUD_SESSION_ACQUIRE_LUA)
        .arg(1_usize)
        .arg(redis_key)
        .arg(expire_before)
        .arg(session_id)
        .arg(max_conc)
        .arg(expires_at)
        .arg(60_i64)
        .query_async(redis)
        .await
        .map_err(|err| {
            tracing::error!(error = %err, "cloud session redis acquire failed");
            ApiError::ServiceUnavailable("云渲染会话并发控制服务暂时不可用")
        })?;
    Ok((
        allowed_flag != 0,
        u32::try_from(next_active.max(0)).unwrap_or(u32::MAX),
    ))
}

pub(crate) struct CloudSessionResponsePayload<'a> {
    pub(crate) allowed: bool,
    pub(crate) active_count: u32,
    pub(crate) max_concurrency: u32,
    pub(crate) overflow_url: Option<&'a str>,
    pub(crate) stun_turn_urls: &'a [String],
    pub(crate) session_id: Option<&'a str>,
    pub(crate) ttl_sec: u32,
    pub(crate) cloud_render_enabled: bool,
}

pub(crate) fn encode_cloud_session_response(payload: &CloudSessionResponsePayload<'_>) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let overflow_off = payload
        .overflow_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| fbb.create_string(s));
    let session_off = payload.session_id.map(|s| fbb.create_string(s));
    let stun_off = if payload.stun_turn_urls.is_empty() {
        None
    } else {
        let items: Vec<_> = payload
            .stun_turn_urls
            .iter()
            .map(|s| fbb.create_string(s))
            .collect();
        Some(fbb.create_vector(&items))
    };
    let resp = CloudSessionRespMsg::create(
        &mut fbb,
        &CloudSessionRespMsgArgs {
            allowed: payload.allowed,
            active_count: payload.active_count,
            max_concurrency: payload.max_concurrency,
            overflow_url: overflow_off,
            stun_turn_urls: stun_off,
            session_id: session_off,
            ttl_sec: payload.ttl_sec,
            cloud_render_enabled: payload.cloud_render_enabled,
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::CloudSessionResponse,
            cloud_session_resp: Some(resp),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

#[derive(Deserialize)]
pub(crate) struct GuestAuthRequest {
    #[serde(alias = "guestPassword")]
    password: String,
}

const GUEST_TOKEN_TTL_SECS: i64 = 24 * 3600;
const GUEST_AUTH_RATE_LIMIT_PER_MIN: u32 = 20;
const GUEST_AUTH_SLUG_FAIL_LIMIT_PER_MIN: u32 = 60;

/// `POST /api/public/projects/{slug}/guest-auth`
///
/// Verifies a visitor password server-side against the unredacted `publications_vault` snapshot
/// (never leaking plaintext passwords in public `DTPJ`) and returns a short-lived HMAC token
/// accepted by `RealtimeHello.guest_password`.
pub(crate) async fn guest_auth(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    headers: HeaderMap,
    axum::Json(payload): axum::Json<GuestAuthRequest>,
) -> Result<Response, ApiError> {
    let trimmed_slug = slug.trim();
    if trimmed_slug.is_empty() {
        return Err(ApiError::NotFound);
    }
    let client_hint = headers
        .get("x-forwarded-for")
        .or_else(|| headers.get("x-real-ip"))
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("direct");
    let rate_key = format!("dt:rl:guest_ip:{trimmed_slug}:{client_hint}");
    let slug_fail_key = format!("dt:rl:auth_fail:{trimmed_slug}");
    if !state
        .realtime
        .check_rate_limit(&rate_key, GUEST_AUTH_RATE_LIMIT_PER_MIN, 60)
        .await
        || state
            .realtime
            .is_rate_limited(&slug_fail_key, GUEST_AUTH_SLUG_FAIL_LIMIT_PER_MIN, 60)
            .await
    {
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            [(header::RETRY_AFTER, HeaderValue::from_static("60"))],
            axum::Json(serde_json::json!({ "ok": false, "error": "尝试次数过多，请稍后重试" })),
        )
            .into_response());
    }

    let meta = load_published_meta_by_slug(&state, trimmed_slug)
        .await?
        .ok_or(ApiError::NotFound)?;
    let now_ms = now_millis();
    if meta.deployment.expires_at_ms > 0 && now_ms > meta.deployment.expires_at_ms {
        return Err(ApiError::Forbidden("此发布链接已过期"));
    }
    let now_secs = i64::try_from(now_ms / 1000).unwrap_or(0);
    if !meta.deployment.guest_password_required {
        let (token, expires_at_ms) =
            state
                .auth
                .issue_guest_token(trimmed_slug, "", now_secs, GUEST_TOKEN_TTL_SECS);
        return Ok((
            StatusCode::OK,
            axum::Json(serde_json::json!({
                "ok": true,
                "token": token,
                "expiresAtMs": expires_at_ms,
                "passwordRequired": false,
            })),
        )
            .into_response());
    }

    let Some(expected_hash) = meta.guest_password_sha256.as_deref() else {
        return Err(ApiError::Unauthorized("访问密码未配置"));
    };
    let provided_hash = sha256_hex(&payload.password);
    if !ct_eq_str(expected_hash, &provided_hash) {
        state
            .realtime
            .record_rate_limit_hit(&slug_fail_key, 60)
            .await;
        return Ok((
            StatusCode::UNAUTHORIZED,
            axum::Json(serde_json::json!({ "ok": false, "error": "访问密码不正确，请重试。" })),
        )
            .into_response());
    }
    let (token, expires_at_ms) =
        state
            .auth
            .issue_guest_token(trimmed_slug, expected_hash, now_secs, GUEST_TOKEN_TTL_SECS);
    Ok((
        StatusCode::OK,
        axum::Json(serde_json::json!({
            "ok": true,
            "token": token,
            "expiresAtMs": expires_at_ms,
            "passwordRequired": true,
        })),
    )
        .into_response())
}

pub(crate) async fn cloud_session(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    body: Bytes,
) -> Result<Response, ApiError> {
    if !scene::is_dtpc_buffer(&body) {
        return Err(ApiError::Invalid(
            "云渲染会话请求必须使用 DTPC FlatBuffers 格式",
        ));
    }
    let (session_id, action) = {
        let env =
            root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), &body)
                .map_err(|err| ApiError::InvalidDetail(format!("DTPC 请求格式无效: {err}")))?;
        if env.kind() != CatalogMessageKind::CloudSessionRequest {
            return Err(ApiError::Invalid("DTPC 请求类型不是 CloudSessionRequest"));
        }
        let req = env
            .cloud_session_req()
            .ok_or(ApiError::Invalid("缺少云渲染会话请求参数"))?;
        let sid = req.session_id().trim();
        if sid.is_empty() || sid.chars().count() > 128 {
            return Err(ApiError::Invalid("云渲染会话标识须为 1 到 128 个字符"));
        }
        (sid.to_owned(), req.action())
    };

    let dep = load_published_deployment_by_slug(&state, &slug)
        .await?
        .ok_or(ApiError::NotFound)?;

    if !dep.cloud_render_enabled {
        return Ok(scene::fb_response(encode_cloud_session_response(
            &CloudSessionResponsePayload {
                allowed: true,
                active_count: 0,
                max_concurrency: 0,
                overflow_url: dep.cloud_overflow_url.as_deref(),
                stun_turn_urls: &dep.stun_turn_urls,
                session_id: Some(&session_id),
                ttl_sec: CLOUD_SESSION_TTL_SEC,
                cloud_render_enabled: false,
            },
        )));
    }

    let max_conc = dep.cloud_max_concurrency.clamp(1, 64);
    let now_ms = now_millis();
    let expire_before = now_ms.saturating_sub(1) as f64;
    let expires_at = now_ms.saturating_add(CLOUD_SESSION_TTL_MS) as f64;
    let redis_key = format!("cloud:sessions:{}", slug.trim());
    let mut redis = state.redis;

    if action == CloudSessionAction::Release {
        let active_count =
            release_cloud_session_atomic(&mut redis, &redis_key, expire_before, &session_id)
                .await?;
        return Ok(scene::fb_response(encode_cloud_session_response(
            &CloudSessionResponsePayload {
                allowed: false,
                active_count,
                max_concurrency: max_conc,
                overflow_url: dep.cloud_overflow_url.as_deref(),
                stun_turn_urls: &dep.stun_turn_urls,
                session_id: Some(&session_id),
                ttl_sec: CLOUD_SESSION_TTL_SEC,
                cloud_render_enabled: true,
            },
        )));
    }

    let (allowed, next_active) = acquire_cloud_session_atomic(
        &mut redis,
        &redis_key,
        expire_before,
        &session_id,
        max_conc,
        expires_at,
    )
    .await?;

    Ok(scene::fb_response(encode_cloud_session_response(
        &CloudSessionResponsePayload {
            allowed,
            active_count: next_active,
            max_concurrency: max_conc,
            overflow_url: dep.cloud_overflow_url.as_deref(),
            stun_turn_urls: &dep.stun_turn_urls,
            session_id: Some(&session_id),
            ttl_sec: CLOUD_SESSION_TTL_SEC,
            cloud_render_enabled: true,
        },
    )))
}

pub(crate) async fn get_deployment(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    build_deployment_response(&state, &id, None).await
}

pub(crate) async fn export_deployment(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let override_bytes = if body.is_empty() { None } else { Some(body) };
    build_deployment_response(&state, &id, override_bytes).await
}

async fn build_deployment_response(
    state: &AppState,
    id: &str,
    override_bytes: Option<Bytes>,
) -> Result<Response, ApiError> {
    let id = Uuid::parse_str(id)
        .map(|value| value.to_string())
        .map_err(|_| ApiError::NotFound)?;

    let row = sqlx::query_as::<_, DeploymentRow>(
        "SELECT id, name, kind, draft_revision, draft_snapshot,
                published_slug, published_revision, published_snapshot
         FROM projects
         WHERE id = ? AND deleted_at IS NULL",
    )
    .bind(&id)
    .fetch_optional(&state.mysql)
    .await?
    .ok_or(ApiError::NotFound)?;

    if row.kind != "project" {
        return Err(ApiError::Invalid("文件夹不支持导出部署包"));
    }

    let source_dtpj: Bytes = if let Some(bytes) = override_bytes {
        bytes
    } else if let Some(ref pub_hash) = row.published_snapshot {
        state
            .storage
            .get_immutable("publications", "dtpj", pub_hash)
            .await?
            .ok_or(ApiError::NotFound)?
    } else if let Some(ref draft_hash) = row.draft_snapshot {
        state
            .storage
            .get_immutable("drafts", "dtpj", draft_hash)
            .await?
            .ok_or(ApiError::NotFound)?
    } else {
        let rev = row
            .draft_revision
            .clone()
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        Bytes::from(crate::projects::fallback_dtpj_for_seed(
            &state.templates,
            &row.id,
            &row.name,
            &rev,
        ))
    };
    let _ = scene::validate_dtpj_for_production(&source_dtpj)?;

    let exported = scene::rewrite_dtpj(
        &source_dtpj,
        Some(&row.name),
        Some(&row.id),
        row.draft_revision.as_deref(),
        row.published_slug.as_deref(),
        row.published_revision.as_deref(),
        now_millis(),
        Some(RenderMode::Published),
        false,
        None,
    )?;

    Ok(deployment_attachment_response(&row.name, exported))
}

fn deployment_attachment_response(project_name: &str, dtpj_bytes: Vec<u8>) -> Response {
    let safe_stem: String = project_name
        .chars()
        .map(|c| {
            if matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() {
                '-'
            } else {
                c
            }
        })
        .collect();
    let stem = if safe_stem.trim().is_empty() {
        "project"
    } else {
        safe_stem.trim()
    };
    let ascii_stem: String = stem
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let encoded_utf8 = percent_encode_utf8(&format!("{stem}-deploy.dtpj"));
    let disposition = format!(
        "attachment; filename=\"{ascii_stem}-deploy.dtpj\"; filename*=UTF-8''{encoded_utf8}"
    );
    let disp_header = HeaderValue::from_str(&disposition).unwrap_or_else(|_| {
        HeaderValue::from_static("attachment; filename=\"project-deploy.dtpj\"")
    });

    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, HeaderValue::from_static(CONTENT_TYPE)),
            (header::CONTENT_DISPOSITION, disp_header),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
        dtpj_bytes,
    )
        .into_response()
}

fn percent_encode_utf8(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for byte in input.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.') {
            out.push(*byte as char);
        } else {
            use std::fmt::Write;
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use axum::{
        Router,
        body::Body,
        http::{HeaderMap, Request, StatusCode, header},
        routing::get,
    };
    use digitaltwin_scene::RenderMode;
    use tower::ServiceExt;

    use super::{
        CloudSessionResponsePayload, apply_access_security_headers, cache_key,
        deployment_attachment_response, dtpj_public_response, encode_cloud_session_response,
        evaluate_cloud_session_slot, now_millis, redirect_publish_no_slash,
        redirect_publish_slug_trailing_slash, resolve_effective_publish_slug,
    };
    use crate::{
        project_catalog_generated::{
            CatalogMessageKind, project_catalog_envelope_buffer_has_identifier,
            root_as_project_catalog_envelope_with_opts,
        },
        scene,
    };

    #[test]
    fn rewrites_draft_dtpj_into_published_deployment_artifact() {
        let draft = scene::build_default_dtpj("proj-42", "园区大屏", "rev-1");
        let deployment = scene::DeploymentSettingsOwned {
            watermark_enabled: true,
            watermark_text: Some("机密展示".to_owned()),
            access_mode: 2,
            iframe_whitelist: vec!["https://portal.example.com".to_owned()],
            ..Default::default()
        };
        let pub_bytes = scene::rewrite_dtpj(
            &draft,
            None,
            None,
            None,
            Some("slug-42"),
            Some("pub-rev-1"),
            now_millis(),
            Some(RenderMode::Published),
            false,
            Some(&deployment),
        )
        .expect("valid published DTPJ");

        let parsed = scene::validate_dtpj(&pub_bytes).expect("valid DTPJ");
        assert_eq!(parsed.published_slug(), Some("slug-42"));
        assert_eq!(parsed.published_revision(), Some("pub-rev-1"));
        assert!(parsed.exported_at_ms() > 0);
        let dep = parsed.deployment().expect("deployment settings");
        assert!(dep.watermark_enabled());
        assert_eq!(dep.watermark_text(), Some("机密展示"));

        let resp = deployment_attachment_response("园区大屏", pub_bytes);
        assert_eq!(
            resp.headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok()),
            Some("application/x-flatbuffers")
        );
        let cd = resp
            .headers()
            .get("content-disposition")
            .and_then(|v| v.to_str().ok())
            .expect("content-disposition");
        assert!(cd.contains("-deploy.dtpj"));
        assert_eq!(cache_key("abc"), "public:project:dtpj:sha256:abc");
    }

    #[test]
    fn applies_access_security_csp_headers_and_sync_cache_control() {
        let mut direct_headers = HeaderMap::new();
        let direct_dep = scene::DeploymentSettingsOwned {
            access_mode: 1,
            ..Default::default()
        };
        apply_access_security_headers(&mut direct_headers, &direct_dep);
        assert_eq!(
            direct_headers
                .get("content-security-policy")
                .and_then(|v| v.to_str().ok()),
            Some("frame-ancestors 'none'")
        );
        assert_eq!(
            direct_headers
                .get("x-frame-options")
                .and_then(|v| v.to_str().ok()),
            Some("DENY")
        );

        let mut wl_headers = HeaderMap::new();
        let wl_dep = scene::DeploymentSettingsOwned {
            access_mode: 2,
            iframe_whitelist: vec![
                "https://trusted.local:8443/path".to_owned(),
                "javascript:alert(1)".to_owned(),
                "https://trusted.local:8443".to_owned(),
            ],
            ..Default::default()
        };
        apply_access_security_headers(&mut wl_headers, &wl_dep);
        assert_eq!(
            wl_headers
                .get("content-security-policy")
                .and_then(|v| v.to_str().ok()),
            Some("frame-ancestors 'self' https://trusted.local:8443")
        );

        let draft = scene::build_default_dtpj("proj-sync", "同步策略", "rev-sync");
        let manual_dep = scene::DeploymentSettingsOwned {
            sync_mode: 1,
            ..Default::default()
        };
        let manual_bytes = scene::rewrite_dtpj(
            &draft,
            None,
            None,
            None,
            Some("sync-manual"),
            Some("r1"),
            now_millis(),
            Some(RenderMode::Published),
            false,
            Some(&manual_dep),
        )
        .expect("manual DTPJ");
        let hub = crate::realtime::RealtimeHub::for_test();
        let manual_resp = dtpj_public_response("sync-manual", &hub, "\"r1\"", manual_bytes);
        assert_eq!(
            manual_resp
                .headers()
                .get("cache-control")
                .and_then(|v| v.to_str().ok()),
            Some("public, max-age=30, must-revalidate")
        );

        let realtime_resp = dtpj_public_response("sync-realtime", &hub, "\"r2\"", draft);
        assert_eq!(
            realtime_resp
                .headers()
                .get("cache-control")
                .and_then(|v| v.to_str().ok()),
            Some("no-cache, must-revalidate")
        );
    }

    #[test]
    fn cloud_session_slot_decision_and_dtpc_roundtrip() {
        assert_eq!(evaluate_cloud_session_slot(false, 0, 1), (true, 1));
        assert_eq!(evaluate_cloud_session_slot(true, 1, 1), (true, 1));
        assert_eq!(evaluate_cloud_session_slot(false, 1, 1), (false, 1));

        let stuns = vec!["stun:stun.example.org:3478".to_owned()];
        let bytes = encode_cloud_session_response(&CloudSessionResponsePayload {
            allowed: false,
            active_count: 2,
            max_concurrency: 2,
            overflow_url: Some("/fallback"),
            stun_turn_urls: &stuns,
            session_id: Some("sess-99"),
            ttl_sec: 30,
            cloud_render_enabled: true,
        });
        assert!(project_catalog_envelope_buffer_has_identifier(&bytes));
        let env =
            root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), &bytes)
                .expect("valid DTPC response");
        assert_eq!(env.kind(), CatalogMessageKind::CloudSessionResponse);
        let resp = env.cloud_session_resp().expect("cloud_session_resp");
        assert!(!resp.allowed());
        assert_eq!(resp.active_count(), 2);
        assert_eq!(resp.max_concurrency(), 2);
        assert_eq!(resp.overflow_url(), Some("/fallback"));
        assert_eq!(resp.session_id(), Some("sess-99"));
        assert_eq!(resp.ttl_sec(), 30);
        assert!(resp.cloud_render_enabled());
        assert_eq!(
            resp.stun_turn_urls().map(|v| v.get(0)),
            Some("stun:stun.example.org:3478")
        );
    }

    #[tokio::test]
    async fn redirects_bare_publish_and_trailing_slug_preserving_query() {
        let app = Router::new()
            .nest_service("/publish/pkg", get(|| async { StatusCode::OK }))
            .route("/publish", get(redirect_publish_no_slash))
            .route("/publish/", get(|| async { StatusCode::OK }))
            .route("/publish/{slug}", get(|| async { StatusCode::OK }))
            .route(
                "/publish/{slug}/",
                get(redirect_publish_slug_trailing_slash),
            );

        for (uri, expected_loc) in [
            ("/publish", "/publish/"),
            ("/publish?project=foo", "/publish/?project=foo"),
            ("/publish/my-slug/", "/publish/my-slug"),
            (
                "/publish/my-slug/?project=bar",
                "/publish/my-slug?project=bar",
            ),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(uri)
                        .body(Body::empty())
                        .expect("req"),
                )
                .await
                .expect("response");
            assert!(
                resp.status() == StatusCode::TEMPORARY_REDIRECT
                    || resp.status() == StatusCode::PERMANENT_REDIRECT,
                "expected redirect for {uri}, got {}",
                resp.status()
            );
            assert_eq!(
                resp.headers()
                    .get(header::LOCATION)
                    .and_then(|v| v.to_str().ok()),
                Some(expected_loc),
                "unexpected Location for {uri}"
            );
        }
    }

    #[test]
    fn empty_project_query_does_not_override_path_slug() {
        assert_eq!(
            resolve_effective_publish_slug("my-slug", Some("")),
            "my-slug"
        );
        assert_eq!(
            resolve_effective_publish_slug("my-slug", Some("   ")),
            "my-slug"
        );
        assert_eq!(resolve_effective_publish_slug("my-slug", None), "my-slug");
        assert_eq!(
            resolve_effective_publish_slug("my-slug", Some("override-slug")),
            "override-slug"
        );
    }

    #[test]
    fn custom_slug_rejects_reserved_routes_and_control_chars() {
        for reserved in ["pkg", "assets", "api", "PKG", "Assets", "API", "fallback"] {
            assert!(
                scene::validate_custom_slug(reserved).is_err(),
                "reserved slug '{reserved}' must be rejected"
            );
        }
        for bad in ["foo%00bar", "foo%0abar", "foo\nbar", "foo\x00bar", "a/b"] {
            assert!(
                scene::validate_custom_slug(bad).is_err(),
                "malformed slug '{bad}' must be rejected"
            );
        }
        assert_eq!(
            scene::validate_custom_slug("twin_park-01").expect("valid slug"),
            "twin_park-01"
        );
    }

    #[tokio::test]
    async fn cloud_session_redis_fails_closed_and_executes_atomic_lua_eval() {
        use std::time::Duration;

        use axum::response::IntoResponse;
        use redis::aio::{ConnectionManager, ConnectionManagerConfig};
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
        use tokio::net::TcpListener;
        use uuid::Uuid;

        use crate::error::ApiError;

        async fn read_resp_command(
            reader: &mut BufReader<tokio::net::tcp::OwnedReadHalf>,
        ) -> Option<Vec<String>> {
            let mut line = String::new();
            let n = reader.read_line(&mut line).await.ok()?;
            if n == 0 {
                return None;
            }
            let argc: usize = line.trim().strip_prefix('*')?.parse().ok()?;
            let mut args = Vec::with_capacity(argc);
            for _ in 0..argc {
                line.clear();
                if reader.read_line(&mut line).await.ok()? == 0 {
                    return None;
                }
                let len: usize = line.trim().strip_prefix('$')?.parse().ok()?;
                let mut buf = vec![0_u8; len + 2];
                reader.read_exact(&mut buf).await.ok()?;
                args.push(String::from_utf8_lossy(&buf[..len]).into_owned());
            }
            Some(args)
        }

        // 1. Failing Redis (error reply on EVAL) must fail CLOSED (503 DTPC Error), never fail open!
        let err_listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock err redis");
        let err_addr = err_listener.local_addr().expect("err addr");
        tokio::spawn(async move {
            if let Ok((stream, _)) = err_listener.accept().await {
                let (read_half, mut write_half) = stream.into_split();
                let mut reader = BufReader::new(read_half);
                while let Some(args) = read_resp_command(&mut reader).await {
                    let cmd = args
                        .first()
                        .map(|s| s.to_ascii_uppercase())
                        .unwrap_or_default();
                    if cmd == "EVAL" {
                        let _ = write_half.write_all(b"-ERR redis unavailable\r\n").await;
                        break;
                    } else if cmd == "HELLO" {
                        let _ = write_half.write_all(b"-ERR unknown command\r\n").await;
                    } else {
                        let _ = write_half.write_all(b"+OK\r\n").await;
                    }
                }
            }
        });
        let err_client = redis::Client::open(format!("redis://{err_addr}/")).expect("redis client");
        let mut err_conn = err_client
            .get_multiplexed_async_connection()
            .await
            .expect("connect mock err redis");
        let err = super::acquire_cloud_session_atomic(
            &mut err_conn,
            "cloud:sessions:test",
            100.0,
            "sess-1",
            1,
            30_100.0,
        )
        .await
        .expect_err("Redis failure must fail closed");
        assert!(matches!(err, ApiError::ServiceUnavailable(_)));
        let err_resp = err.into_response();
        assert_eq!(err_resp.status(), StatusCode::SERVICE_UNAVAILABLE);

        // 2. Real Redis atomic Lua EVAL concurrency + max_concurrency=0 clamp parity
        let redis_url =
            std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6380/".to_owned());
        let client = redis::Client::open(redis_url).expect("redis client");
        let mut redis = ConnectionManager::new_with_config(
            client,
            ConnectionManagerConfig::new()
                .set_connection_timeout(Duration::from_secs(2))
                .set_response_timeout(Duration::from_secs(2)),
        )
        .await
        .expect("connect to real Redis on 127.0.0.1:6380");

        let redis_key = format!("cloud:sessions:t5:{}", Uuid::new_v4());
        let _: () = redis::cmd("DEL")
            .arg(&redis_key)
            .query_async(&mut redis)
            .await
            .expect("cleanup before");

        let now = now_millis();
        let expire_before = now.saturating_sub(1) as f64;
        let expires_at = now.saturating_add(30_000) as f64;
        let clamped_max = 0_u32.clamp(1, 64);
        assert_eq!(clamped_max, 1);

        // Concurrent burst of 6 different sessions with max_concurrency=1 -> exactly 1 allowed!
        let mut set = tokio::task::JoinSet::new();
        for i in 0..6 {
            let mut conn = redis.clone();
            let k = redis_key.clone();
            set.spawn(async move {
                super::acquire_cloud_session_atomic(
                    &mut conn,
                    &k,
                    expire_before,
                    &format!("burst-sess-{i}"),
                    clamped_max,
                    expires_at,
                )
                .await
            });
        }
        let mut allowed_count = 0_usize;
        while let Some(res) = set.join_next().await {
            let (allowed, active) = res.expect("join").expect("lua acquire");
            assert_eq!(active, 1);
            if allowed {
                allowed_count += 1;
            }
        }
        assert_eq!(
            allowed_count, 1,
            "atomic Lua script must admit exactly 1 session under burst concurrency"
        );

        let after_release = super::release_cloud_session_atomic(
            &mut redis,
            &redis_key,
            expire_before,
            "burst-sess-0",
        )
        .await
        .expect("atomic release");
        assert!(after_release <= 1);

        let _: () = redis::cmd("DEL")
            .arg(&redis_key)
            .query_async(&mut redis)
            .await
            .expect("cleanup after");
    }

    #[tokio::test]
    async fn dtpj_public_response_accepts_bytes_and_preserves_headers_and_body() {
        use axum::body::{Bytes, to_bytes};
        use axum::http::header;

        let draft = Bytes::from(scene::build_default_dtpj("proj-bytes", "零拷贝发布", "r1"));
        let hub = crate::realtime::RealtimeHub::for_test();
        let resp = dtpj_public_response("proj-bytes", &hub, "\"abc\"", draft.clone());
        assert_eq!(resp.status(), axum::http::StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::ETAG)
                .and_then(|v| v.to_str().ok()),
            Some("\"abc\"")
        );
        assert_eq!(
            resp.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("no-cache, must-revalidate")
        );
        let body = to_bytes(resp.into_body(), draft.len() + 64)
            .await
            .expect("read body");
        assert_eq!(body, draft);
        assert_eq!(
            body.as_ptr(),
            draft.as_ptr(),
            "dtpj_public_response must pass Bytes through without copying"
        );

        let vec_draft = scene::build_default_dtpj("proj-vec", "零拷贝Vec", "r2");
        let vec_ptr = vec_draft.as_ptr();
        let vec_len = vec_draft.len();
        let vec_resp = dtpj_public_response("proj-vec", &hub, "\"def\"", vec_draft);
        let vec_body = to_bytes(vec_resp.into_body(), vec_len + 64)
            .await
            .expect("read vec body");
        assert_eq!(
            vec_body.as_ptr(),
            vec_ptr,
            "dtpj_public_response must move Vec<u8> into Bytes without copying"
        );
    }

    #[tokio::test]
    async fn serve_publish_slug_serves_realtime_js_as_javascript() {
        use axum::body::to_bytes;
        use tower::ServiceExt;

        let tmp = std::env::temp_dir().join(format!("dt-pub-static-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).expect("create temp publish dir");
        std::fs::write(tmp.join("index.html"), "<!doctype html><title>pub</title>")
            .expect("write index.html");
        std::fs::write(tmp.join("realtime.js"), "export const ok = true;\n")
            .expect("write realtime.js");

        let db_url = std::env::var("DATABASE_URL")
            .unwrap_or_else(|_| "mysql://root:root@127.0.0.1:3307/digitaltwin".to_owned());
        let mysql = sqlx::mysql::MySqlPoolOptions::new()
            .max_connections(1)
            .connect_lazy(&db_url)
            .expect("lazy mysql pool");
        let redis_url =
            std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6380/".to_owned());
        let redis_client = redis::Client::open(redis_url).expect("redis client");
        let redis = redis::aio::ConnectionManager::new(redis_client)
            .await
            .expect("redis conn");
        let storage =
            crate::object_store::ObjectStore::from_env(tmp.clone()).expect("local storage");
        let state = crate::AppState {
            mysql,
            redis,
            storage,
            multipart: crate::project_files::MultipartUploadStore::new(&tmp),
            auth: crate::auth::AuthConfig::for_test(),
            templates: std::sync::Arc::from([]),
            data_proxy: crate::data_proxy::DataProxyConfig::default(),
            data_db: crate::data_db::DataDbConfig::default(),
            publish_dir: tmp.clone(),
            realtime: crate::realtime::RealtimeHub::for_test(),
        };

        let app = Router::new()
            .route("/publish/{slug}", get(super::serve_publish_slug))
            .with_state(state);

        let js_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/publish/realtime.js")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(js_resp.status(), StatusCode::OK);
        assert_eq!(
            js_resp
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("application/javascript; charset=utf-8")
        );
        let js_body = to_bytes(js_resp.into_body(), 1024).await.expect("body");
        assert_eq!(&js_body[..], b"export const ok = true;\n");

        let html_resp = app
            .oneshot(
                Request::builder()
                    .uri("/publish/some-slug")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(html_resp.status(), StatusCode::OK);
        assert_eq!(
            html_resp
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("text/html; charset=utf-8")
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
