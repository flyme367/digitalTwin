//! Allowlisted, SSRF-checked reverse-control writeback executor for `ControlActionRequest`
//! (`action == "writeback"`).
//!
//! Security model:
//! - Clients NEVER supply destination URLs, HTTP methods, headers, or upstream credentials.
//! - Writeback targets MUST be pre-declared in the project's private `publications_vault`
//!   (`writebackEndpoints`, `interactions` with `action: "writeback"`, or `dataSources[*].writeback`).
//! - Downstream calls execute through [`crate::data_proxy::execute_proxy`], inheriting full SSRF
//!   DNS/IP/CIDR validation, TLS verification, redirect blocking, and timeouts.
//! - Every attempt is rate-limited via `dt:rl:writeback:{slug}` (10s sliding window) and logged
//!   with structured `tracing` audit fields (with all credentials redacted).

use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};

use parking_lot::RwLock;
use serde_json::{Value, json};

use crate::{
    AppState,
    data_proxy::{DataProxyRequest, ProxyAuth, execute_proxy_with_redirects},
    error::ApiError,
    publications,
    realtime::collector_sources::{extract_string_map, parse_auth, str_field},
    scene,
};

const MAX_VAULT_WRITEBACK_CACHE: usize = 32;
const VAULT_WRITEBACK_CACHE_TTL: Duration = Duration::from_secs(10);
const MAX_CLIENT_PAYLOAD_BYTES: usize = 64 * 1024;
const MAX_ACK_SUMMARY_BYTES: usize = 4096;
const DEFAULT_WRITEBACK_TIMEOUT_MS: u64 = 8_000;
const MIN_WRITEBACK_TIMEOUT_MS: u64 = 500;
const MAX_WRITEBACK_TIMEOUT_MS: u64 = 15_000;
pub(crate) const DEFAULT_WRITEBACK_RATE_PER_10S: u32 = 20;

/// Server-side allowlisted writeback endpoint decoded from `publications_vault`.
#[derive(Clone, Debug)]
pub(crate) struct WritebackEndpoint {
    pub(crate) id: String,
    pub(crate) target_id: Option<String>,
    pub(crate) source_id: Option<String>,
    pub(crate) url: String,
    pub(crate) method: String,
    pub(crate) headers: HashMap<String, String>,
    pub(crate) auth: Option<ProxyAuth>,
    pub(crate) timeout_ms: u64,
    pub(crate) allowed_keys: Vec<String>,
}

/// Outcome returned to `session.rs` to build a `ControlActionAck` frame.
#[derive(Debug, Clone)]
pub(crate) struct WritebackOutcome {
    pub(crate) ok: bool,
    pub(crate) message: String,
    pub(crate) payload_json: Option<String>,
}

struct CachedWritebackEntry {
    revision: String,
    resolved_from_revision: Option<String>,
    fetched_at: Instant,
    endpoints: Arc<Vec<WritebackEndpoint>>,
}

type WritebackCacheMap = HashMap<String, CachedWritebackEntry>;

/// Bounded, TTL-governed per-`slug` cache of allowlisted writeback endpoints from
/// `publications_vault`.
///
/// Keying by `slug` with a short TTL and explicit invalidation on publish guarantees:
/// 1. Revoked endpoints stop working immediately on re-publish (and within TTL across replicas).
/// 2. Long-lived sessions whose initial revision lags the latest DB revision avoid repeated
///    DB/S3 cache misses while still using the newest vault allowlist.
#[derive(Default)]
pub(crate) struct VaultWritebackCache {
    entries: RwLock<WritebackCacheMap>,
}

impl VaultWritebackCache {
    pub(crate) fn get(
        &self,
        slug: &str,
        session_revision: &str,
    ) -> Option<Arc<Vec<WritebackEndpoint>>> {
        let now = Instant::now();
        let guard = self.entries.read();
        let entry = guard.get(slug)?;
        if now.saturating_duration_since(entry.fetched_at) >= VAULT_WRITEBACK_CACHE_TTL {
            return None;
        }
        if entry.revision == session_revision
            || entry.resolved_from_revision.as_deref() == Some(session_revision)
        {
            return Some(Arc::clone(&entry.endpoints));
        }
        None
    }

    pub(crate) fn insert(
        &self,
        slug: &str,
        loaded_revision: &str,
        session_revision: &str,
        endpoints: Arc<Vec<WritebackEndpoint>>,
    ) {
        let now = Instant::now();
        let mut guard = self.entries.write();
        if guard.len() >= MAX_VAULT_WRITEBACK_CACHE && !guard.contains_key(slug) {
            guard.retain(|_, v| {
                now.saturating_duration_since(v.fetched_at) < VAULT_WRITEBACK_CACHE_TTL
            });
            if guard.len() >= MAX_VAULT_WRITEBACK_CACHE
                && let Some(evict) = guard
                    .iter()
                    .min_by_key(|(_, v)| v.fetched_at)
                    .map(|(k, _)| k.clone())
            {
                guard.remove(&evict);
            }
        }
        guard.insert(
            slug.to_owned(),
            CachedWritebackEntry {
                revision: loaded_revision.to_owned(),
                resolved_from_revision: (loaded_revision != session_revision)
                    .then(|| session_revision.to_owned()),
                fetched_at: now,
                endpoints,
            },
        );
    }

    pub(crate) fn invalidate_slug(&self, slug: &str) {
        self.entries.write().remove(slug);
    }
}

fn parse_allowed_method(raw: &str) -> Option<String> {
    let upper = raw.trim().to_ascii_uppercase();
    if upper.is_empty() {
        return Some("POST".to_owned());
    }
    match upper.as_str() {
        "POST" | "PUT" | "PATCH" => Some(upper),
        _ => None,
    }
}

fn parse_endpoint_object(
    obj: &serde_json::Map<String, Value>,
    fallback_id: Option<&str>,
    fallback_target: Option<&str>,
    fallback_source: Option<&str>,
) -> Option<WritebackEndpoint> {
    let cfg = obj.get("config").and_then(Value::as_object);
    let url = {
        let top = str_field(obj, &["url", "endpoint", "writebackUrl"]);
        if top.is_empty() {
            cfg.map(|c| str_field(c, &["url", "endpoint", "writebackUrl"]))
                .unwrap_or_default()
        } else {
            top
        }
    };
    let lower_url = url.to_ascii_lowercase();
    if !lower_url.starts_with("http://") && !lower_url.starts_with("https://") {
        return None;
    }

    let raw_method = {
        let top = str_field(obj, &["method", "writebackMethod"]);
        if top.is_empty() {
            cfg.map(|c| str_field(c, &["method", "writebackMethod"]))
                .unwrap_or_default()
        } else {
            top
        }
    };
    let method = parse_allowed_method(&raw_method)?;

    let target_id = {
        let raw = str_field(obj, &["targetId", "target_id"]);
        if raw.is_empty() {
            fallback_target
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        } else {
            Some(raw)
        }
    };
    let source_id = {
        let raw = str_field(obj, &["sourceId", "source_id", "dataSourceId"]);
        if raw.is_empty() {
            fallback_source
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        } else {
            Some(raw)
        }
    };
    let id = {
        let raw = str_field(obj, &["id", "endpointId"]);
        if !raw.is_empty() {
            raw
        } else if let Some(fb) = fallback_id.map(str::trim).filter(|s| !s.is_empty()) {
            fb.to_owned()
        } else if let Some(ref tid) = target_id {
            tid.clone()
        } else if let Some(ref sid) = source_id {
            sid.clone()
        } else {
            return None;
        }
    };

    let headers = extract_string_map(
        obj.get("headers")
            .or_else(|| cfg.and_then(|c| c.get("headers"))),
    );
    let auth = parse_auth(obj.get("auth").or_else(|| cfg.and_then(|c| c.get("auth"))));
    let timeout_ms = obj
        .get("timeoutMs")
        .or_else(|| cfg.and_then(|c| c.get("timeoutMs")))
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_WRITEBACK_TIMEOUT_MS)
        .clamp(MIN_WRITEBACK_TIMEOUT_MS, MAX_WRITEBACK_TIMEOUT_MS);
    let allowed_keys = obj
        .get("allowedKeys")
        .or_else(|| cfg.and_then(|c| c.get("allowedKeys")))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();

    Some(WritebackEndpoint {
        id,
        target_id,
        source_id,
        url,
        method,
        headers,
        auth,
        timeout_ms,
        allowed_keys,
    })
}

/// Extracts all vault-declared writeback endpoints from per-board `DTPJ` runtime JSON objects.
pub(crate) fn extract_writeback_endpoints_from_runtimes(
    runtimes: &[Value],
) -> Vec<WritebackEndpoint> {
    let mut out = Vec::new();
    for scene_val in runtimes {
        let Some(scene_obj) = scene_val.as_object() else {
            continue;
        };

        // 1. Explicit `writebackEndpoints: [...]` allowlist on the scene.
        if let Some(arr) = scene_obj
            .get("writebackEndpoints")
            .and_then(Value::as_array)
        {
            for item in arr {
                if let Some(obj) = item.as_object()
                    && let Some(ep) = parse_endpoint_object(obj, None, None, None)
                {
                    out.push(ep);
                }
            }
        }

        // 2. Scene-level `interactions` with `action/type == "writeback"`.
        if let Some(arr) = scene_obj.get("interactions").and_then(Value::as_array) {
            collect_interaction_writebacks(arr, None, &mut out);
        }

        // 3. Layer-level `cuboids[*].interactions` with `action/type == "writeback"`.
        if let Some(cuboids) = scene_obj.get("cuboids").and_then(Value::as_array) {
            for cuboid in cuboids {
                let Some(c_obj) = cuboid.as_object() else {
                    continue;
                };
                let layer_id = c_obj.get("id").and_then(Value::as_str);
                if let Some(arr) = c_obj.get("interactions").and_then(Value::as_array) {
                    collect_interaction_writebacks(arr, layer_id, &mut out);
                }
            }
        }

        // 4. Explicit opt-in `writeback` block on `dataSources[*]`.
        if let Some(sources) = scene_obj.get("dataSources").and_then(Value::as_array) {
            for ds in sources {
                let Some(ds_obj) = ds.as_object() else {
                    continue;
                };
                let ds_id = ds_obj
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let Some(ds_id) = ds_id else {
                    continue;
                };
                let wb_obj = ds_obj
                    .get("writeback")
                    .and_then(Value::as_object)
                    .or_else(|| {
                        ds_obj
                            .get("config")
                            .and_then(Value::as_object)
                            .and_then(|c| c.get("writeback"))
                            .and_then(Value::as_object)
                    });
                if let Some(wb) = wb_obj
                    && let Some(ep) = parse_endpoint_object(wb, Some(ds_id), None, Some(ds_id))
                {
                    out.push(ep);
                }
            }
        }
    }
    out
}

fn collect_interaction_writebacks(
    interactions: &[Value],
    layer_id: Option<&str>,
    out: &mut Vec<WritebackEndpoint>,
) {
    for item in interactions {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let action = str_field(obj, &["action", "type"]).to_ascii_lowercase();
        if action != "writeback" {
            continue;
        }
        if let Some(ep) = parse_endpoint_object(obj, layer_id, layer_id, None) {
            out.push(ep);
        }
    }
}

async fn load_vault_writeback_endpoints(
    state: &AppState,
    slug: &str,
    revision: &str,
) -> Option<Arc<Vec<WritebackEndpoint>>> {
    if let Some(cached) = state.realtime.writeback_cache().get(slug, revision) {
        return Some(cached);
    }
    let (_, loaded_rev, dtpj_bytes) = publications::load_published_vault_dtpj_by_slug(state, slug)
        .await
        .ok()??;
    let (_, runtimes) = scene::extract_dtpj_runtime_json(&dtpj_bytes).ok()?;
    let endpoints = Arc::new(extract_writeback_endpoints_from_runtimes(&runtimes));
    state
        .realtime
        .writeback_cache()
        .insert(slug, &loaded_rev, revision, Arc::clone(&endpoints));
    Some(endpoints)
}

fn match_allowlisted_endpoint<'a>(
    endpoints: &'a [WritebackEndpoint],
    source_id: Option<&str>,
    target_id: Option<&str>,
) -> Option<&'a WritebackEndpoint> {
    let tid = target_id.map(str::trim).filter(|s| !s.is_empty());
    let sid = source_id.map(str::trim).filter(|s| !s.is_empty());
    if tid.is_none() && sid.is_none() {
        return None;
    }

    if let Some(target) = tid {
        return endpoints.iter().find(|ep| {
            let target_matches = ep.id == target || ep.target_id.as_deref() == Some(target);
            let source_matches = match (sid, ep.source_id.as_deref()) {
                (Some(req_s), Some(ep_s)) => req_s == ep_s,
                _ => true,
            };
            target_matches && source_matches
        });
    }

    let source = sid?;
    endpoints
        .iter()
        .find(|ep| ep.id == source || ep.source_id.as_deref() == Some(source))
}

fn validate_client_payload(
    raw_payload: Option<&str>,
    allowed_keys: &[String],
) -> Result<Value, String> {
    let Some(raw) = raw_payload.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(json!({}));
    };
    if raw.len() > MAX_CLIENT_PAYLOAD_BYTES {
        return Err("writeback payload exceeds 64 KiB limit".to_owned());
    }
    let parsed: Value = serde_json::from_str(raw)
        .map_err(|err| format!("invalid writeback JSON payload: {err}"))?;
    if !allowed_keys.is_empty() {
        let Some(obj) = parsed.as_object() else {
            return Err("writeback payload must be a JSON object".to_owned());
        };
        for key in obj.keys() {
            if !allowed_keys.iter().any(|allowed| allowed == key) {
                return Err(format!("writeback payload field '{key}' is not allowed"));
            }
        }
    }
    Ok(parsed)
}

fn build_ack_summary_json(
    status: u16,
    elapsed_ms: u64,
    body_json: Option<Value>,
    body_text: Option<String>,
) -> String {
    let preview = if let Some(val) = body_json {
        val
    } else if let Some(text) = body_text {
        let truncated: String = text.chars().take(512).collect();
        Value::String(truncated)
    } else {
        Value::Null
    };
    let summary = json!({
        "status": status,
        "elapsedMs": elapsed_ms,
        "body": preview,
    });
    let encoded = summary.to_string();
    if encoded.len() <= MAX_ACK_SUMMARY_BYTES {
        encoded
    } else {
        json!({
            "status": status,
            "elapsedMs": elapsed_ms,
            "truncated": true,
        })
        .to_string()
    }
}

/// Executes an allowlisted, SSRF-verified reverse-control writeback action and produces a
/// [`WritebackOutcome`] suitable for `ControlActionAck`.
pub(crate) async fn execute_writeback_action(
    state: &AppState,
    slug: &str,
    revision: &str,
    request_id: &str,
    source_id: Option<&str>,
    target_id: Option<&str>,
    payload_json: Option<&str>,
) -> WritebackOutcome {
    if !state.realtime.check_writeback_rate_limit(slug).await {
        tracing::warn!(
            slug = %slug,
            revision = %revision,
            request_id = %request_id,
            target_id = ?target_id,
            source_id = ?source_id,
            "realtime writeback rate limited"
        );
        return WritebackOutcome {
            ok: false,
            message: "writeback rate limit exceeded".to_owned(),
            payload_json: None,
        };
    }

    let Some(endpoints) = load_vault_writeback_endpoints(state, slug, revision).await else {
        tracing::warn!(
            slug = %slug,
            revision = %revision,
            request_id = %request_id,
            "realtime writeback rejected: publication vault unavailable"
        );
        return WritebackOutcome {
            ok: false,
            message: "writeback vault unavailable".to_owned(),
            payload_json: None,
        };
    };

    let Some(endpoint) = match_allowlisted_endpoint(&endpoints, source_id, target_id).cloned()
    else {
        tracing::warn!(
            slug = %slug,
            revision = %revision,
            request_id = %request_id,
            target_id = ?target_id,
            source_id = ?source_id,
            "realtime writeback rejected: target is not allowlisted"
        );
        return WritebackOutcome {
            ok: false,
            message: "writeback target is not allowlisted".to_owned(),
            payload_json: None,
        };
    };

    let body = match validate_client_payload(payload_json, &endpoint.allowed_keys) {
        Ok(val) => val,
        Err(msg) => {
            tracing::warn!(
                slug = %slug,
                revision = %revision,
                request_id = %request_id,
                endpoint_id = %endpoint.id,
                reason = %msg,
                "realtime writeback rejected: invalid payload"
            );
            return WritebackOutcome {
                ok: false,
                message: msg,
                payload_json: None,
            };
        }
    };

    let proxy_req = DataProxyRequest {
        url: endpoint.url.clone(),
        method: endpoint.method.clone(),
        headers: endpoint.headers.clone(),
        query: HashMap::new(),
        body: Some(body),
        auth: endpoint.auth.clone(),
        timeout_ms: Some(endpoint.timeout_ms),
        parse_format: None,
    };

    let started = std::time::Instant::now();
    // Strictly disable HTTP redirect following so an allowlisted endpoint can never bounce a
    // writeback payload to an un-allowlisted destination.
    match execute_proxy_with_redirects(&state.data_proxy, proxy_req, false).await {
        Ok(resp) => {
            let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
            let ok = (200..300).contains(&resp.status);
            // Structured audit log: credentials/headers are intentionally omitted.
            tracing::info!(
                slug = %slug,
                revision = %revision,
                request_id = %request_id,
                endpoint_id = %endpoint.id,
                target_id = ?target_id,
                source_id = ?source_id,
                method = %endpoint.method,
                status = resp.status,
                elapsed_ms,
                ok,
                "realtime writeback executed"
            );
            let message = if ok {
                format!("writeback succeeded (HTTP {})", resp.status)
            } else {
                format!("writeback upstream returned HTTP {}", resp.status)
            };
            let summary =
                build_ack_summary_json(resp.status, elapsed_ms, resp.body_json, resp.body_text);
            WritebackOutcome {
                ok,
                message,
                payload_json: Some(summary),
            }
        }
        Err(err) => {
            tracing::warn!(
                slug = %slug,
                revision = %revision,
                request_id = %request_id,
                endpoint_id = %endpoint.id,
                method = %endpoint.method,
                error = ?err,
                "realtime writeback execution failed"
            );
            let public_message = match err {
                ApiError::Forbidden(_) => "writeback blocked by security policy",
                ApiError::GatewayTimeout(_) => "writeback timed out",
                ApiError::Invalid(_) | ApiError::InvalidDetail(_) => {
                    "invalid writeback endpoint configuration"
                }
                _ => "writeback upstream unavailable",
            };
            WritebackOutcome {
                ok: false,
                message: public_message.to_owned(),
                payload_json: None,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_allowlisted_writebacks_and_rejects_disallowed_methods_or_keys() {
        let runtimes = vec![json!({
            "writebackEndpoints": [
                {
                    "id": "valve_ctrl",
                    "targetId": "valve_01",
                    "url": "https://plc.example.com/api/valves/01",
                    "method": "PUT",
                    "auth": { "type": "bearer", "token": "TOP_SECRET_TOKEN" },
                    "allowedKeys": ["open", "setpoint"]
                },
                {
                    "id": "bad_delete",
                    "url": "https://plc.example.com/api/drop",
                    "method": "DELETE"
                },
                {
                    "id": "bad_scheme",
                    "url": "file:///etc/passwd",
                    "method": "POST"
                }
            ],
            "cuboids": [{
                "id": "btn_stop",
                "interactions": [{
                    "action": "writeback",
                    "url": "https://plc.example.com/api/estop",
                    "method": "POST"
                }]
            }],
            "dataSources": [{
                "id": "scada_1",
                "type": "api",
                "writeback": {
                    "url": "https://plc.example.com/api/scada",
                    "method": "PATCH"
                }
            }]
        })];

        let eps = extract_writeback_endpoints_from_runtimes(&runtimes);
        assert_eq!(eps.len(), 3);
        let valve = match_allowlisted_endpoint(&eps, None, Some("valve_01")).expect("valve");
        assert_eq!(valve.method, "PUT");
        assert!(matches!(valve.auth, Some(ProxyAuth::Bearer { .. })));

        assert!(match_allowlisted_endpoint(&eps, None, Some("btn_stop")).is_some());
        assert!(match_allowlisted_endpoint(&eps, Some("scada_1"), None).is_some());
        assert!(match_allowlisted_endpoint(&eps, None, Some("unknown_target")).is_none());

        assert!(
            validate_client_payload(Some(r#"{"open":true,"setpoint":42}"#), &valve.allowed_keys)
                .is_ok()
        );
        assert!(
            validate_client_payload(
                Some(r#"{"url":"http://169.254.169.254/"}"#),
                &valve.allowed_keys
            )
            .is_err()
        );
    }
}
