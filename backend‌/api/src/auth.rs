//! Lightweight HMAC-signed session authentication & tenant-bound asset scope enforcement.
//!
//! When a user authenticates via `Authorization: Bearer <token>` or the `dt_session` cookie,
//! `resolve_owner_scope` binds `owner_scope` strictly to the verified account's `tenant_id`
//! and ignores any client-supplied `X-Workspace-Scope` header.

use std::{
    env,
    num::NonZeroU32,
    path::Path,
    sync::{Arc, OnceLock},
};

use anyhow::Context;
use axum::{
    body::Bytes,
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use flatbuffers::FlatBufferBuilder;
use ring::{
    hmac::{self, HMAC_SHA256},
    pbkdf2::{self, PBKDF2_HMAC_SHA256},
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, MySqlPool};
use uuid::Uuid;

use crate::{
    AppState, assets,
    error::ApiError,
    project_catalog_generated::{
        AuthSessionRespMsg, AuthSessionRespMsgArgs, CatalogMessageKind, ProjectCatalogEnvelope,
        ProjectCatalogEnvelopeArgs, finish_project_catalog_envelope_buffer,
        root_as_project_catalog_envelope_with_opts,
    },
    scene,
};

pub(crate) const SESSION_COOKIE_NAME: &str = "dt_session";
const PBKDF2_ITERATIONS: u32 = 100_000;
const SESSION_TTL_SECS: i64 = 7 * 24 * 3600;
const AUTH_BODY_MAX_BYTES: usize = 32 * 1024;
const USERNAME_MIN_LEN: usize = 3;
const USERNAME_MAX_LEN: usize = 48;
const PASSWORD_MIN_LEN: usize = 6;
const PASSWORD_MAX_LEN: usize = 128;
const DISPLAY_NAME_MAX_LEN: usize = 120;
const TENANT_ID_MAX_LEN: usize = 64;

#[derive(Clone)]
pub(crate) struct AuthConfig {
    signing_key: Arc<[u8]>,
    require_auth: bool,
}

impl AuthConfig {
    pub(crate) fn from_env(local_fallback_root: &Path) -> anyhow::Result<Self> {
        let require_auth = env::var("AUTH_REQUIRED")
            .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
            .unwrap_or(false);
        let signing_key = if let Ok(secret) = env::var("AUTH_SIGNING_SECRET") {
            let trimmed = secret.trim();
            if trimmed.len() < 16 {
                anyhow::bail!("AUTH_SIGNING_SECRET must be at least 16 characters");
            }
            trimmed.as_bytes().to_vec()
        } else {
            let secret_path = local_fallback_root.join(".auth_secret");
            if let Ok(existing) = std::fs::read_to_string(&secret_path)
                && let Ok(decoded) = hex::decode(existing.trim())
                && decoded.len() >= 32
            {
                decoded
            } else {
                let mut key = [0_u8; 32];
                SystemRandom::new()
                    .fill(&mut key)
                    .map_err(|_| anyhow::anyhow!("generate auth signing key"))?;
                if let Some(parent) = secret_path.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                std::fs::write(&secret_path, hex::encode(key))
                    .with_context(|| format!("persist auth secret to {}", secret_path.display()))?;
                key.to_vec()
            }
        };
        Ok(Self {
            signing_key: Arc::from(signing_key),
            require_auth,
        })
    }

    #[cfg(test)]
    pub(crate) fn for_test() -> Self {
        Self {
            signing_key: Arc::from(b"digitaltwin-test-signing-key-32b!".to_vec()),
            require_auth: false,
        }
    }

    #[cfg(test)]
    pub(crate) fn for_test_required() -> Self {
        Self {
            signing_key: Arc::from(b"digitaltwin-test-signing-key-32b!".to_vec()),
            require_auth: true,
        }
    }

    pub(crate) fn require_auth(&self) -> bool {
        self.require_auth
    }

    /// Issues an HMAC-SHA256-signed guest-auth token bound to `(slug, password_sha256_hex, exp)`.
    pub(crate) fn issue_guest_token(
        &self,
        slug: &str,
        password_sha256_hex: &str,
        now_secs: i64,
        ttl_secs: i64,
    ) -> (String, u64) {
        let exp = now_secs.saturating_add(ttl_secs.max(60));
        let payload = serde_json::json!({
            "sl": slug,
            "ph": password_sha256_hex,
            "exp": exp,
        });
        let payload_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload).unwrap_or_default());
        let key = hmac::Key::new(HMAC_SHA256, &self.signing_key);
        let sig = hmac::sign(&key, payload_b64.as_bytes());
        let sig_b64 = URL_SAFE_NO_PAD.encode(sig.as_ref());
        let expires_at_ms = u64::try_from(exp.saturating_mul(1000).max(0)).unwrap_or(0);
        (format!("dtgt1.{payload_b64}.{sig_b64}"), expires_at_ms)
    }

    /// Verifies a server-issued `dtgt1.*` guest-auth token against `(slug, password_sha256_hex)`.
    pub(crate) fn verify_guest_token(
        &self,
        token: &str,
        slug: &str,
        password_sha256_hex: &str,
        now_secs: i64,
    ) -> bool {
        let Some(rest) = token.strip_prefix("dtgt1.") else {
            return false;
        };
        let Some((payload_b64, sig_b64)) = rest.split_once('.') else {
            return false;
        };
        if payload_b64.is_empty() || sig_b64.is_empty() || sig_b64.contains('.') {
            return false;
        }
        let Ok(sig_bytes) = URL_SAFE_NO_PAD.decode(sig_b64) else {
            return false;
        };
        let key = hmac::Key::new(HMAC_SHA256, &self.signing_key);
        if hmac::verify(&key, payload_b64.as_bytes(), &sig_bytes).is_err() {
            return false;
        }
        let Ok(payload_bytes) = URL_SAFE_NO_PAD.decode(payload_b64) else {
            return false;
        };
        let Ok(claims) = serde_json::from_slice::<GuestTokenClaims>(&payload_bytes) else {
            return false;
        };
        claims.exp > now_secs && claims.sl == slug && claims.ph == password_sha256_hex
    }
}

#[derive(Deserialize)]
struct GuestTokenClaims {
    sl: String,
    ph: String,
    exp: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct SessionClaims {
    pub(crate) sub: String,
    pub(crate) usr: String,
    pub(crate) dsp: String,
    pub(crate) ten: String,
    pub(crate) role: String,
    pub(crate) exp: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AuthenticatedIdentity {
    pub(crate) user_id: String,
    pub(crate) username: String,
    pub(crate) display_name: String,
    pub(crate) tenant_id: String,
    pub(crate) role: String,
    pub(crate) expires_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ResolvedScope {
    pub(crate) owner_scope: String,
    pub(crate) identity: Option<AuthenticatedIdentity>,
    pub(crate) bound_by_auth: bool,
}

impl ResolvedScope {
    pub(crate) fn actor_label(&self) -> Option<&str> {
        self.identity.as_ref().map(|id| id.username.as_str())
    }
}

#[derive(FromRow)]
struct WorkspaceUserRow {
    id: String,
    username: String,
    display_name: String,
    tenant_id: String,
    role: String,
    password_salt: String,
    password_hash: String,
}

fn pbkdf2_iterations() -> NonZeroU32 {
    NonZeroU32::new(PBKDF2_ITERATIONS).unwrap_or(NonZeroU32::MIN)
}

fn pbkdf2_semaphore() -> &'static tokio::sync::Semaphore {
    static SEM: OnceLock<tokio::sync::Semaphore> = OnceLock::new();
    SEM.get_or_init(|| {
        let default_permits = std::thread::available_parallelism()
            .map(|n| n.get().saturating_mul(2))
            .unwrap_or(8)
            .clamp(4, 64);
        let permits = env::var("AUTH_PBKDF2_MAX_CONCURRENCY")
            .ok()
            .and_then(|v| v.trim().parse::<usize>().ok())
            .unwrap_or(default_permits)
            .clamp(1, 256);
        tokio::sync::Semaphore::new(permits)
    })
}

pub(crate) fn hash_password(password: &str) -> Result<(String, String), ApiError> {
    let mut salt = [0_u8; 16];
    SystemRandom::new()
        .fill(&mut salt)
        .map_err(|_| ApiError::ServiceUnavailable("无法生成安全随机盐"))?;
    let mut out = [0_u8; 32];
    pbkdf2::derive(
        PBKDF2_HMAC_SHA256,
        pbkdf2_iterations(),
        &salt,
        password.as_bytes(),
        &mut out,
    );
    Ok((hex::encode(salt), hex::encode(out)))
}

pub(crate) async fn hash_password_async(password: String) -> Result<(String, String), ApiError> {
    let _permit = pbkdf2_semaphore()
        .acquire()
        .await
        .map_err(|_| ApiError::ServiceUnavailable("密码哈希计算服务暂时不可用"))?;
    tokio::task::spawn_blocking(move || hash_password(&password))
        .await
        .map_err(|err| {
            tracing::error!(error = %err, "pbkdf2 hash_password blocking task failed");
            ApiError::ServiceUnavailable("密码哈希计算服务暂时不可用")
        })?
}

pub(crate) fn verify_password(password: &str, salt_hex: &str, hash_hex: &str) -> bool {
    let Ok(salt) = hex::decode(salt_hex) else {
        return false;
    };
    let Ok(expected_hash) = hex::decode(hash_hex) else {
        return false;
    };
    pbkdf2::verify(
        PBKDF2_HMAC_SHA256,
        pbkdf2_iterations(),
        &salt,
        password.as_bytes(),
        &expected_hash,
    )
    .is_ok()
}

pub(crate) async fn verify_password_async(
    password: String,
    salt_hex: String,
    hash_hex: String,
) -> Result<bool, ApiError> {
    if password.len() > 1024
        || salt_hex.is_empty()
        || hash_hex.is_empty()
        || !salt_hex.len().is_multiple_of(2)
        || !hash_hex.len().is_multiple_of(2)
        || !salt_hex.bytes().all(|b| b.is_ascii_hexdigit())
        || !hash_hex.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Ok(false);
    }
    let _permit = pbkdf2_semaphore()
        .acquire()
        .await
        .map_err(|_| ApiError::ServiceUnavailable("密码校验服务暂时不可用"))?;
    tokio::task::spawn_blocking(move || verify_password(&password, &salt_hex, &hash_hex))
        .await
        .map_err(|err| {
            tracing::error!(error = %err, "pbkdf2 verify_password blocking task failed");
            ApiError::ServiceUnavailable("密码校验服务暂时不可用")
        })
}

pub(crate) fn sign_token(auth: &AuthConfig, claims: &SessionClaims) -> Result<String, ApiError> {
    let payload_json = serde_json::to_vec(claims)?;
    let payload_b64 = URL_SAFE_NO_PAD.encode(payload_json);
    let key = hmac::Key::new(HMAC_SHA256, &auth.signing_key);
    let sig = hmac::sign(&key, payload_b64.as_bytes());
    let sig_b64 = URL_SAFE_NO_PAD.encode(sig.as_ref());
    Ok(format!("{payload_b64}.{sig_b64}"))
}

pub(crate) fn verify_token(
    auth: &AuthConfig,
    token: &str,
    now_secs: i64,
) -> Result<AuthenticatedIdentity, ApiError> {
    let (payload_b64, sig_b64) = token
        .trim()
        .split_once('.')
        .ok_or(ApiError::Unauthorized("登录令牌格式无效"))?;
    if payload_b64.is_empty() || sig_b64.is_empty() || sig_b64.contains('.') {
        return Err(ApiError::Unauthorized("登录令牌格式无效"));
    }
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(sig_b64)
        .map_err(|_| ApiError::Unauthorized("登录令牌签名无效"))?;
    let key = hmac::Key::new(HMAC_SHA256, &auth.signing_key);
    hmac::verify(&key, payload_b64.as_bytes(), &sig_bytes)
        .map_err(|_| ApiError::Unauthorized("登录令牌签名校验失败"))?;
    let payload_bytes = URL_SAFE_NO_PAD
        .decode(payload_b64)
        .map_err(|_| ApiError::Unauthorized("登录令牌载荷无效"))?;
    let claims: SessionClaims = serde_json::from_slice(&payload_bytes)
        .map_err(|_| ApiError::Unauthorized("登录令牌载荷损坏"))?;
    if claims.exp <= now_secs {
        return Err(ApiError::Unauthorized("登录状态已过期，请重新登录"));
    }
    if !is_valid_ascii_scope(&claims.ten) {
        return Err(ApiError::Unauthorized("登录令牌租户标识无效"));
    }
    let expires_at_ms = u64::try_from(claims.exp.saturating_mul(1000).max(0)).unwrap_or(0);
    Ok(AuthenticatedIdentity {
        user_id: claims.sub,
        username: claims.usr,
        display_name: claims.dsp,
        tenant_id: claims.ten,
        role: claims.role,
        expires_at_ms,
    })
}

fn extract_bearer_or_cookie_token(headers: &HeaderMap) -> Option<String> {
    if let Some(auth_val) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        let trimmed = auth_val.trim();
        if let Some(rest) = trimmed
            .strip_prefix("Bearer ")
            .or_else(|| trimmed.strip_prefix("bearer "))
        {
            let token = rest.trim();
            if !token.is_empty() {
                return Some(token.to_owned());
            }
        }
    }
    for cookie_hdr in headers.get_all(header::COOKIE) {
        let Ok(raw) = cookie_hdr.to_str() else {
            continue;
        };
        for pair in raw.split(';') {
            let Some((k, v)) = pair.trim().split_once('=') else {
                continue;
            };
            if k.trim() == SESSION_COOKIE_NAME {
                let token = v.trim();
                if !token.is_empty() {
                    return Some(token.to_owned());
                }
            }
        }
    }
    None
}

pub(crate) fn resolve_owner_scope(
    auth: &AuthConfig,
    headers: &HeaderMap,
) -> Result<ResolvedScope, ApiError> {
    if let Some(token) = extract_bearer_or_cookie_token(headers) {
        let identity = verify_token(auth, &token, Utc::now().timestamp())?;
        let owner_scope = identity.tenant_id.clone();
        return Ok(ResolvedScope {
            owner_scope,
            identity: Some(identity),
            bound_by_auth: true,
        });
    }
    if auth.require_auth() {
        return Err(ApiError::Unauthorized("请先登录工作台账号"));
    }
    let owner_scope = assets::extract_owner_scope(headers)?;
    Ok(ResolvedScope {
        owner_scope,
        identity: None,
        bound_by_auth: false,
    })
}

/// Returns `true` when the request carries a valid, unexpired workspace session token.
pub(crate) fn has_valid_session(auth: &AuthConfig, headers: &HeaderMap) -> bool {
    let Some(token) = extract_bearer_or_cookie_token(headers) else {
        return false;
    };
    verify_token(auth, &token, Utc::now().timestamp()).is_ok()
}

fn is_valid_username(raw: &str) -> bool {
    (USERNAME_MIN_LEN..=USERNAME_MAX_LEN).contains(&raw.len())
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_valid_ascii_scope(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= TENANT_ID_MAX_LEN
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn build_session_cookie(token: &str, max_age_secs: i64) -> HeaderValue {
    let val = format!(
        "{SESSION_COOKIE_NAME}={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={max_age_secs}"
    );
    HeaderValue::from_str(&val)
        .unwrap_or_else(|_| HeaderValue::from_static("dt_session=; Max-Age=0"))
}

fn encode_auth_session_dtpc(
    auth_required: bool,
    identity: Option<&AuthenticatedIdentity>,
    effective_owner_scope: &str,
    bound_by_auth: bool,
    access_token: Option<&str>,
) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let eff_off = fbb.create_string(effective_owner_scope);
    let user_id = identity.map(|i| fbb.create_string(&i.user_id));
    let username = identity.map(|i| fbb.create_string(&i.username));
    let display_name = identity.map(|i| fbb.create_string(&i.display_name));
    let tenant_id = identity.map(|i| fbb.create_string(&i.tenant_id));
    let role = identity.map(|i| fbb.create_string(&i.role));
    let token_off = access_token.map(|t| fbb.create_string(t));
    let resp = AuthSessionRespMsg::create(
        &mut fbb,
        &AuthSessionRespMsgArgs {
            authenticated: identity.is_some(),
            auth_required,
            user_id,
            username,
            display_name,
            tenant_id,
            role,
            effective_owner_scope: Some(eff_off),
            bound_by_auth,
            expires_at_ms: identity.map_or(0, |i| i.expires_at_ms),
            access_token: token_off,
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::AuthSessionResp,
            auth_session_resp: Some(resp),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

fn encode_ok_dtpc() -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::Ok,
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

fn issue_session_response(
    status: StatusCode,
    auth: &AuthConfig,
    identity: &AuthenticatedIdentity,
    token: &str,
) -> Response {
    let body = encode_auth_session_dtpc(
        auth.require_auth(),
        Some(identity),
        &identity.tenant_id,
        true,
        Some(token),
    );
    let mut resp = (
        status,
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static(scene::FLATBUFFERS_CONTENT_TYPE),
            ),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
        body,
    )
        .into_response();
    resp.headers_mut().insert(
        header::SET_COOKIE,
        build_session_cookie(token, SESSION_TTL_SECS),
    );
    resp
}

pub(crate) async fn get_session(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    if let Some(token) = extract_bearer_or_cookie_token(&headers)
        && let Ok(identity) = verify_token(&state.auth, &token, Utc::now().timestamp())
    {
        return Ok(scene::fb_response(encode_auth_session_dtpc(
            state.auth.require_auth(),
            Some(&identity),
            &identity.tenant_id,
            true,
            None,
        )));
    }
    let fallback_scope = assets::extract_owner_scope(&headers)
        .unwrap_or_else(|_| assets::DEFAULT_OWNER_SCOPE.to_owned());
    Ok(scene::fb_response(encode_auth_session_dtpc(
        state.auth.require_auth(),
        None,
        &fallback_scope,
        false,
        None,
    )))
}

async fn find_user_by_username(
    mysql: &MySqlPool,
    username: &str,
) -> Result<Option<WorkspaceUserRow>, ApiError> {
    let row = sqlx::query_as::<_, WorkspaceUserRow>(
        "SELECT id, username, display_name, tenant_id, role, password_salt, password_hash
         FROM workspace_users WHERE username = ? LIMIT 1",
    )
    .bind(username)
    .fetch_optional(mysql)
    .await?;
    Ok(row)
}

pub(crate) async fn register(
    State(state): State<AppState>,
    body: Bytes,
) -> Result<Response, ApiError> {
    if body.len() > AUTH_BODY_MAX_BYTES || !scene::is_dtpc_buffer(&body) {
        return Err(ApiError::Invalid("注册请求不是有效的 DTPC FlatBuffers"));
    }
    let env = root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), &body)
        .map_err(|_| ApiError::Invalid("DTPC FlatBuffers 校验失败"))?;
    if env.kind() != CatalogMessageKind::AuthRegisterReq {
        return Err(ApiError::Invalid("DTPC 消息类型不是 AuthRegisterReq"));
    }
    let req = env
        .auth_register_req()
        .ok_or(ApiError::Invalid("缺少 AuthRegisterReq 载荷"))?;
    let username = req
        .username()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| is_valid_username(s))
        .ok_or(ApiError::Invalid(
            "用户名须为 3 到 48 位字母、数字、下划线或短横线",
        ))?;
    let password = req.password().unwrap_or("");
    if password.len() < PASSWORD_MIN_LEN || password.len() > PASSWORD_MAX_LEN {
        return Err(ApiError::Invalid("密码长度须在 6 到 128 个字符之间"));
    }
    let display_name = req
        .display_name()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&username)
        .to_owned();
    if display_name.chars().count() > DISPLAY_NAME_MAX_LEN
        || display_name.chars().any(char::is_control)
    {
        return Err(ApiError::Invalid("显示名称长度须在 1 到 120 个字符以内"));
    }
    let tenant_id = match req.tenant_id().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            if !is_valid_ascii_scope(raw) {
                return Err(ApiError::Invalid(
                    "租户标识格式无效（仅支持 1-64 位字母、数字、下划线或短横线）",
                ));
            }
            raw.to_owned()
        }
        None => {
            let mut auto = format!("user-{username}");
            auto.truncate(TENANT_ID_MAX_LEN);
            auto
        }
    };

    if find_user_by_username(&state.mysql, &username)
        .await?
        .is_some()
    {
        return Err(ApiError::Conflict("该用户名已被注册"));
    }

    let (salt_hex, hash_hex) = hash_password_async(password.to_owned()).await?;
    let user_id = Uuid::new_v4().to_string();
    let role = "member";
    let now: DateTime<Utc> = Utc::now();
    let insert_res = sqlx::query(
        "INSERT INTO workspace_users
            (id, username, display_name, tenant_id, role, password_salt, password_hash, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&user_id)
    .bind(&username)
    .bind(&display_name)
    .bind(&tenant_id)
    .bind(role)
    .bind(&salt_hex)
    .bind(&hash_hex)
    .bind(now)
    .execute(&state.mysql)
    .await;

    if let Err(err) = insert_res {
        if err.as_database_error().and_then(|e| e.code()).as_deref() == Some("23000") {
            return Err(ApiError::Conflict("该用户名已被注册"));
        }
        return Err(ApiError::Database(err));
    }

    let exp = now.timestamp().saturating_add(SESSION_TTL_SECS);
    let claims = SessionClaims {
        sub: user_id.clone(),
        usr: username.clone(),
        dsp: display_name.clone(),
        ten: tenant_id.clone(),
        role: role.to_owned(),
        exp,
    };
    let token = sign_token(&state.auth, &claims)?;
    let identity = AuthenticatedIdentity {
        user_id,
        username,
        display_name,
        tenant_id,
        role: role.to_owned(),
        expires_at_ms: u64::try_from(exp.saturating_mul(1000).max(0)).unwrap_or(0),
    };
    Ok(issue_session_response(
        StatusCode::CREATED,
        &state.auth,
        &identity,
        &token,
    ))
}

pub(crate) async fn login(
    State(state): State<AppState>,
    body: Bytes,
) -> Result<Response, ApiError> {
    if body.len() > AUTH_BODY_MAX_BYTES || !scene::is_dtpc_buffer(&body) {
        return Err(ApiError::Invalid("登录请求不是有效的 DTPC FlatBuffers"));
    }
    let env = root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), &body)
        .map_err(|_| ApiError::Invalid("DTPC FlatBuffers 校验失败"))?;
    if env.kind() != CatalogMessageKind::AuthLoginReq {
        return Err(ApiError::Invalid("DTPC 消息类型不是 AuthLoginReq"));
    }
    let req = env
        .auth_login_req()
        .ok_or(ApiError::Invalid("缺少 AuthLoginReq 载荷"))?;
    let username = req
        .username()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .ok_or(ApiError::Invalid("请输入用户名"))?;
    let password = req.password().unwrap_or("");
    if password.is_empty() {
        return Err(ApiError::Invalid("请输入密码"));
    }

    let user = find_user_by_username(&state.mysql, &username)
        .await?
        .ok_or(ApiError::Unauthorized("用户名或密码错误"))?;
    if !verify_password_async(
        password.to_owned(),
        user.password_salt.clone(),
        user.password_hash.clone(),
    )
    .await?
    {
        return Err(ApiError::Unauthorized("用户名或密码错误"));
    }

    let _ = sqlx::query("UPDATE workspace_users SET last_login_at = UTC_TIMESTAMP(6) WHERE id = ?")
        .bind(&user.id)
        .execute(&state.mysql)
        .await;

    let exp = Utc::now().timestamp().saturating_add(SESSION_TTL_SECS);
    let claims = SessionClaims {
        sub: user.id.clone(),
        usr: user.username.clone(),
        dsp: user.display_name.clone(),
        ten: user.tenant_id.clone(),
        role: user.role.clone(),
        exp,
    };
    let token = sign_token(&state.auth, &claims)?;
    let identity = AuthenticatedIdentity {
        user_id: user.id,
        username: user.username,
        display_name: user.display_name,
        tenant_id: user.tenant_id,
        role: user.role,
        expires_at_ms: u64::try_from(exp.saturating_mul(1000).max(0)).unwrap_or(0),
    };
    Ok(issue_session_response(
        StatusCode::OK,
        &state.auth,
        &identity,
        &token,
    ))
}

pub(crate) async fn logout() -> Response {
    let mut resp = scene::fb_response(encode_ok_dtpc());
    resp.headers_mut()
        .insert(header::SET_COOKIE, build_session_cookie("", 0));
    resp
}

#[cfg(test)]
mod tests {
    use axum::http::{HeaderMap, HeaderValue, header};
    use chrono::Utc;

    use super::{
        AuthConfig, SessionClaims, hash_password, hash_password_async, resolve_owner_scope,
        sign_token, verify_password, verify_password_async, verify_token,
    };
    use crate::assets::WORKSPACE_SCOPE_HEADER;

    #[test]
    fn hashes_and_verifies_passwords() {
        let (salt, hash) = hash_password("Secret#2026").expect("hash");
        assert!(verify_password("Secret#2026", &salt, &hash));
        assert!(!verify_password("Wrong#2026", &salt, &hash));
        assert!(!verify_password("Secret#2026", "bad-salt", &hash));
    }

    #[tokio::test]
    async fn async_hashes_and_verifies_passwords_off_runtime_thread() {
        let (salt, hash) = hash_password_async("孪生密码#2026!".to_owned())
            .await
            .expect("async hash");
        assert!(
            verify_password_async("孪生密码#2026!".to_owned(), salt.clone(), hash.clone())
                .await
                .expect("async verify ok")
        );
        assert!(
            !verify_password_async("Wrong#2026".to_owned(), salt.clone(), hash.clone())
                .await
                .expect("async verify mismatch")
        );
        assert!(
            !verify_password_async(String::new(), salt.clone(), hash.clone())
                .await
                .expect("async verify empty")
        );
        assert!(
            !verify_password_async(
                "孪生密码#2026!".to_owned(),
                "not-hex".to_owned(),
                hash.clone()
            )
            .await
            .expect("async verify bad salt")
        );
        assert!(
            !verify_password_async("孪生密码#2026!".to_owned(), salt.clone(), "zz".to_owned())
                .await
                .expect("async verify bad hash")
        );
        assert!(
            !verify_password_async("a".repeat(2048), salt, hash)
                .await
                .expect("async verify oversized password fast-reject")
        );
    }

    #[test]
    fn signs_verifies_and_rejects_tampered_or_expired_tokens() {
        let cfg = AuthConfig::for_test();
        let now = Utc::now().timestamp();
        let claims = SessionClaims {
            sub: "u-1".to_owned(),
            usr: "alice".to_owned(),
            dsp: "Alice".to_owned(),
            ten: "tenant-alpha".to_owned(),
            role: "member".to_owned(),
            exp: now + 3600,
        };
        let token = sign_token(&cfg, &claims).expect("sign");
        let verified = verify_token(&cfg, &token, now).expect("verify");
        assert_eq!(verified.tenant_id, "tenant-alpha");
        assert_eq!(verified.username, "alice");

        let tampered = format!("{token}x");
        assert!(verify_token(&cfg, &tampered, now).is_err());

        let expired = SessionClaims {
            exp: now - 10,
            ..claims
        };
        let expired_tok = sign_token(&cfg, &expired).expect("sign expired");
        assert!(verify_token(&cfg, &expired_tok, now).is_err());
    }

    #[test]
    fn authenticated_scope_ignores_spoofed_header_and_require_auth_blocks_anonymous() {
        let cfg = AuthConfig::for_test();
        let now = Utc::now().timestamp();
        let token = sign_token(
            &cfg,
            &SessionClaims {
                sub: "u-1".to_owned(),
                usr: "alice".to_owned(),
                dsp: "Alice".to_owned(),
                ten: "tenant-alpha".to_owned(),
                role: "member".to_owned(),
                exp: now + 3600,
            },
        )
        .expect("sign");

        let mut headers = HeaderMap::new();
        headers.insert(
            header::AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {token}")).expect("auth hdr"),
        );
        headers.insert(
            WORKSPACE_SCOPE_HEADER,
            HeaderValue::from_static("tenant-beta"),
        );
        let resolved = resolve_owner_scope(&cfg, &headers).expect("resolve");
        assert!(resolved.bound_by_auth);
        assert_eq!(resolved.owner_scope, "tenant-alpha");
        assert_eq!(resolved.actor_label(), Some("alice"));

        let mut cookie_headers = HeaderMap::new();
        cookie_headers.insert(
            header::COOKIE,
            HeaderValue::from_str(&format!("foo=1; dt_session={token}; bar=2")).expect("cookie"),
        );
        let from_cookie = resolve_owner_scope(&cfg, &cookie_headers).expect("cookie resolve");
        assert!(from_cookie.bound_by_auth);
        assert_eq!(from_cookie.owner_scope, "tenant-alpha");

        let required = AuthConfig::for_test_required();
        assert!(resolve_owner_scope(&required, &HeaderMap::new()).is_err());

        let mut fallback = HeaderMap::new();
        fallback.insert(
            WORKSPACE_SCOPE_HEADER,
            HeaderValue::from_static("team-local"),
        );
        let anon = resolve_owner_scope(&cfg, &fallback).expect("anon fallback");
        assert!(!anon.bound_by_auth);
        assert_eq!(anon.owner_scope, "team-local");
    }
}
