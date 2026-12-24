//! Vault-backed upstream data collector builders for published projects.
//!
//! Credentials never leave the backend: public `DTPJ` snapshots are redacted, while this module
//! loads the unredacted `dataSources` definition from `publications_vault` (cached in-memory per
//! `(slug, revision)`) and constructs SSRF-checked `CollectorFetcher` actors for `api` and DB
//! connectors (`mysql`, `postgresql`, `sqlserver`, `mongodb`, `influxdb`, `sqlite`).

use std::{collections::HashMap, sync::Arc, time::Duration};

use axum::body::Bytes;
use base64::Engine;
use digitaltwin_protocol::{data_feed_generated as df_wire, realtime_wire::decode_dtrt_frame};
use futures_util::{SinkExt, StreamExt};
use http::{Method, Request as HttpRequest, Uri};
use http_body_util::{BodyExt, Full};
use md5::Digest as _;
use parking_lot::RwLock;
use ring::hmac;
use rustls::pki_types::ServerName;
use serde_json::{Map, Value};
use tokio::sync::watch;
use tokio_tungstenite::{
    client_async,
    tungstenite::{Message, http::Request},
};

use crate::{
    AppState,
    data_db::{
        DataDbConfig, DbConnectParams, DbKind, DbQueryMode, DbQueryParams, SqlDialect,
        execute_db_query, validate_readonly_sql,
    },
    data_proxy::{
        DataProxyConfig, DataProxyRequest, ParseFormat, ParsedTable, ProxyAuth, connect_pinned_tcp,
        execute_proxy, parse_json_to_tables, send_http1, tls_connector, tls_connector_for_config,
        validate_and_resolve_ws,
    },
    data_webhook, publications,
    realtime::{
        StrPairKey,
        collector::{
            CollectorEmitContext, CollectorFetchFuture, CollectorFetcher, CollectorSource,
            CollectorStreamFuture, CollectorStreamRunner,
        },
        script_eval::{PostScriptInput, PreScriptContext, run_api_post_script, run_api_pre_script},
    },
    scene,
};

const MAX_VAULT_CACHE_ENTRIES: usize = 32;
const DEFAULT_REFRESH_SECS: u64 = 5;
const MIN_REFRESH_SECS: u64 = 1;
const MAX_REFRESH_SECS: u64 = 86_400;
const DEFAULT_MAX_ROWS: u32 = 1000;

type VaultCacheMap = HashMap<(String, String), Arc<Vec<Value>>>;

#[derive(Default)]
pub(crate) struct VaultSourceCache {
    entries: RwLock<VaultCacheMap>,
}

impl VaultSourceCache {
    pub(crate) fn get(&self, slug: &str, revision: &str) -> Option<Arc<Vec<Value>>> {
        self.entries
            .read()
            .get(&(slug, revision) as &dyn StrPairKey)
            .cloned()
    }

    pub(crate) fn insert(&self, slug: &str, revision: &str, sources: Arc<Vec<Value>>) {
        let mut guard = self.entries.write();
        if let Some(existing) = guard.get_mut(&(slug, revision) as &dyn StrPairKey) {
            *existing = sources;
            return;
        }
        if guard.len() >= MAX_VAULT_CACHE_ENTRIES
            && let Some(evict_key) = guard.keys().next().cloned()
        {
            guard.remove(&evict_key);
        }
        guard.insert((slug.to_owned(), revision.to_owned()), sources);
    }

    pub(crate) fn invalidate_slug(&self, slug: &str) {
        self.entries.write().retain(|(s, _), _| s != slug);
    }
}

/// Loads all unredacted `dataSources` for `(slug, revision)` from `publications_vault`.
async fn load_vault_sources(
    state: &AppState,
    slug: &str,
    revision: &str,
) -> Option<Arc<Vec<Value>>> {
    if let Some(cached) = state.realtime.vault_cache().get(slug, revision) {
        return Some(cached);
    }
    let (_, loaded_rev, dtpj_bytes) = publications::load_published_vault_dtpj_by_slug(state, slug)
        .await
        .ok()??;
    let (_, runtimes) = scene::extract_dtpj_runtime_json(&dtpj_bytes).ok()?;
    let mut all_sources = Vec::new();
    let mut seen_ids = std::collections::HashSet::new();
    for scene_val in runtimes {
        if let Some(obj) = scene_val.as_object() {
            for arr in [
                obj.get("dataSources").and_then(Value::as_array),
                obj.get("projectSettings")
                    .and_then(Value::as_object)
                    .and_then(|ps| ps.get("dataSources"))
                    .and_then(Value::as_array),
            ]
            .into_iter()
            .flatten()
            {
                for item in arr {
                    let id = item
                        .get("id")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_owned();
                    if id.is_empty() || seen_ids.insert(id) {
                        all_sources.push(item.clone());
                    }
                }
            }
        }
    }
    let arc = Arc::new(all_sources);
    state
        .realtime
        .vault_cache()
        .insert(slug, &loaded_rev, Arc::clone(&arc));
    // Only cache under the exact loaded revision to avoid poisoning a newer revision key.
    Some(arc)
}

/// Extracts `tableName -> tableId` (and `eventName -> tableId`) from a vault dataSource's `tables`
/// array so emitted `ColumnarTableFrame`s preserve frontend UUID `table_id`s across multi-table sources.
pub(crate) fn extract_table_id_by_name(source: &Value) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Some(tables) = source.get("tables").and_then(Value::as_array) else {
        return map;
    };
    for tbl in tables {
        let Some(obj) = tbl.as_object() else {
            continue;
        };
        let id = str_field(obj, &["id"]);
        if id.is_empty() {
            continue;
        }
        let name = str_field(obj, &["name"]);
        if !name.is_empty() {
            map.insert(name, id.clone());
        }
        let event_name = str_field(obj, &["eventName"]);
        if !event_name.is_empty() {
            map.entry(event_name).or_insert_with(|| id.clone());
        }
    }
    map
}

/// Resolution result for mapping a published viewer's subscribed `source_id` to a Webhook channel.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum VaultWebhookResolution {
    /// Vault confirmed this `source_id` is a webhook datasource bound to `channel`.
    Mapped {
        channel: String,
        patch_mode: Option<df_wire::TablePatchMode>,
        max_rows: usize,
    },
    /// Vault confirmed this `source_id` is a non-webhook source (DB/API/WS/etc.).
    NotWebhook,
    /// `source_id` was not found in vault `dataSources` (caller may fall back to direct channel).
    Unknown,
}

pub(crate) fn extract_webhook_patch_mode_from_source(
    source: &Value,
) -> Option<df_wire::TablePatchMode> {
    let obj = source.as_object()?;
    let cfg = obj.get("config").and_then(Value::as_object);
    let raw = cfg
        .map(|c| str_field(c, &["streamMode", "patchMode", "mode"]))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| str_field(obj, &["streamMode", "patchMode", "mode"]))
        .to_ascii_lowercase();
    match raw.as_str() {
        "realtime" | "replace" | "overwrite" | "snapshot" | "full" => {
            Some(df_wire::TablePatchMode::Snapshot)
        }
        "upsert" => Some(df_wire::TablePatchMode::UpsertByKey),
        "append" => Some(df_wire::TablePatchMode::Append),
        _ => None,
    }
}

pub(crate) fn extract_webhook_max_rows_from_source(source: &Value) -> usize {
    let Some(obj) = source.as_object() else {
        return 1000;
    };
    let cfg = obj.get("config").and_then(Value::as_object);
    cfg.and_then(|c| c.get("maxRows"))
        .or_else(|| obj.get("maxRows"))
        .and_then(Value::as_u64)
        .and_then(|n| usize::try_from(n).ok())
        .unwrap_or(1000)
        .clamp(1, 10_000)
}

pub(crate) fn extract_webhook_channel_from_source(source: &Value) -> Option<String> {
    let obj = source.as_object()?;
    let cfg = obj.get("config").and_then(Value::as_object);
    let direct = cfg
        .map(|c| str_field(c, &["channel"]))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| str_field(obj, &["channel"]));
    if !direct.is_empty()
        && let Ok(valid) = data_webhook::validate_channel(&direct)
    {
        return Some(valid);
    }
    let endpoint = {
        let ep = str_field(obj, &["endpoint", "url"]);
        if ep.is_empty() {
            cfg.map(|c| str_field(c, &["endpoint", "url"]))
                .unwrap_or_default()
        } else {
            ep
        }
    };
    if let Some(ch) = parse_channel_from_webhook_endpoint(&endpoint)
        && let Ok(valid) = data_webhook::validate_channel(&ch)
    {
        return Some(valid);
    }
    let id = str_field(obj, &["id"]);
    data_webhook::validate_channel(&id).ok()
}

fn parse_channel_from_webhook_endpoint(endpoint: &str) -> Option<String> {
    let lower = endpoint.to_ascii_lowercase();
    let marker = "/api/webhooks/";
    let idx = lower.find(marker)?;
    let rest = &endpoint[idx + marker.len()..];
    let path_only = rest.split(['?', '#']).next().unwrap_or(rest);
    let mut parts = path_only.split('/').filter(|s| !s.is_empty());
    let _project_id = parts.next()?;
    let raw_channel = parts.next()?;
    let decoded = url::form_urlencoded::parse(format!("c={raw_channel}").as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .unwrap_or_else(|| raw_channel.to_owned());
    let trimmed = decoded.trim().to_owned();
    (!trimmed.is_empty()).then_some(trimmed)
}

pub(crate) async fn resolve_vault_webhook_channel(
    state: &AppState,
    slug: &str,
    revision: &str,
    source_id: &str,
) -> VaultWebhookResolution {
    let Some(sources) = load_vault_sources(state, slug, revision).await else {
        return VaultWebhookResolution::Unknown;
    };
    let Some(source) = sources
        .iter()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(source_id))
    else {
        return VaultWebhookResolution::Unknown;
    };
    let source_type = source
        .get("connectorType")
        .or_else(|| source.get("type"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let bare_type = source_type
        .strip_prefix("connectors_")
        .unwrap_or(&source_type);
    if bare_type != "webhook" {
        return VaultWebhookResolution::NotWebhook;
    }
    match extract_webhook_channel_from_source(source) {
        Some(channel) => VaultWebhookResolution::Mapped {
            channel,
            patch_mode: extract_webhook_patch_mode_from_source(source),
            max_rows: extract_webhook_max_rows_from_source(source),
        },
        None => VaultWebhookResolution::NotWebhook,
    }
}

fn extract_table_refresh_overrides(source: &Value) -> HashMap<String, Duration> {
    let mut out = HashMap::new();
    let Some(tables) = source.get("tables").and_then(Value::as_array) else {
        return out;
    };
    for tbl in tables {
        let Some(obj) = tbl.as_object() else {
            continue;
        };
        let Some(policy) = obj.get("refreshPolicy").and_then(Value::as_object) else {
            continue;
        };
        let mode = policy
            .get("mode")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim();
        let enabled = policy.get("enabled").and_then(Value::as_bool);
        let resolved = if enabled == Some(false) || mode == "none" {
            Some(Duration::ZERO)
        } else if mode == "custom"
            && let Some(custom_sec) = policy.get("customSec").and_then(Value::as_f64)
        {
            Some(clamp_positive_refresh_secs(custom_sec))
        } else if mode == "preset"
            && let Some(preset_id) = policy.get("presetId").and_then(Value::as_str)
            && let Some(secs) = preset_refresh_secs(preset_id)
        {
            Some(if secs == 0 {
                Duration::ZERO
            } else {
                Duration::from_secs(secs.clamp(MIN_REFRESH_SECS, MAX_REFRESH_SECS))
            })
        } else {
            policy
                .get("intervalSec")
                .and_then(Value::as_f64)
                .map(clamp_positive_refresh_secs)
        };
        if let Some(dur) = resolved {
            let tid = str_field(obj, &["id"]);
            if !tid.is_empty() {
                out.insert(tid, dur);
            }
            let tname = str_field(obj, &["name"]);
            if !tname.is_empty() {
                out.insert(tname, dur);
            }
        }
    }
    out
}

/// Resolves a vault-backed [`CollectorSource`] (polling API/DB/HTTP-SQL fetcher OR server-side
/// upstream WebSocket/Socket.IO fan-out actor) for `source_id`.
///
/// Returns `None` for webhook/postmessage/static/file connectors (which push directly or stay local).
pub(crate) async fn resolve_vault_collector_source(
    state: &AppState,
    slug: &str,
    revision: &str,
    source_id: &str,
    params: &[(String, String)],
) -> Option<CollectorSource> {
    let sources = load_vault_sources(state, slug, revision).await?;
    let source = sources
        .iter()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(source_id))?;

    let source_type = source
        .get("connectorType")
        .or_else(|| source.get("type"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let bare_type = source_type
        .strip_prefix("connectors_")
        .unwrap_or(&source_type)
        .to_owned();
    let interval = resolve_refresh_interval(source);
    let table_refresh_overrides = extract_table_refresh_overrides(source);
    let params_map: HashMap<String, String> = params.iter().cloned().collect();
    let table_id_by_name = extract_table_id_by_name(source);

    if matches!(
        bare_type.as_str(),
        "websocket" | "ws" | "wss" | "socketio" | "socket.io"
    ) {
        let spec = build_ws_spec(source, &bare_type, &params_map, interval)?;
        let runner: Arc<dyn CollectorStreamRunner> = Arc::new(UpstreamWsCollector {
            cfg: state.data_proxy.clone(),
            spec,
        });
        return Some(CollectorSource::Push {
            runner,
            table_id_by_name,
        });
    }

    if matches!(
        bare_type.as_str(),
        "api" | "apiv2" | "http" | "rest" | "geojson"
    ) {
        let spec = build_api_spec(source, &params_map)?;
        let fetcher: Arc<dyn CollectorFetcher> = Arc::new(ApiCollectorFetcher {
            cfg: state.data_proxy.clone(),
            spec,
        });
        return Some(CollectorSource::Poll {
            interval,
            fetcher,
            table_id_by_name,
            table_refresh_overrides,
        });
    }

    // DEF-DATA-02: ShanHaiBi Data Manager (`山海鲸数据管家`) online published collector
    if matches!(
        bare_type.as_str(),
        "shanhaibi-manager" | "shb-data-manager" | "radium-data"
    ) {
        let spec = build_shanhaibi_manager_spec(source, &params_map)?;
        let fetcher: Arc<dyn CollectorFetcher> = Arc::new(ApiCollectorFetcher {
            cfg: state.data_proxy.clone(),
            spec,
        });
        return Some(CollectorSource::Poll {
            interval,
            fetcher,
            table_id_by_name,
            table_refresh_overrides,
        });
    }

    if let Some(http_sql_kind) = parse_http_sql_kind_str(&bare_type) {
        let spec = build_http_sql_spec(http_sql_kind, source, &params_map)?;
        let fetcher: Arc<dyn CollectorFetcher> = Arc::new(HttpSqlCollectorFetcher {
            cfg: state.data_db.clone(),
            spec,
        });
        return Some(CollectorSource::Poll {
            interval,
            fetcher,
            table_id_by_name,
            table_refresh_overrides,
        });
    }

    // DEF-DATA-04: Proprietary / HTTP-Bridge database connectors (Oracle, DM8, HANA, Hive,
    // OSCAR/Shentong, GBase 8s, Presto/Trino) routed through SSRF-checked bridgeUrl POST.
    if is_bridge_db_kind_str(&bare_type) {
        let spec = build_bridge_db_spec(&bare_type, source, &params_map)?;
        let fetcher: Arc<dyn CollectorFetcher> = Arc::new(ApiCollectorFetcher {
            cfg: state.data_proxy.clone(),
            spec,
        });
        return Some(CollectorSource::Poll {
            interval,
            fetcher,
            table_id_by_name,
            table_refresh_overrides,
        });
    }

    if let Some(kind) = parse_db_kind_str(&bare_type) {
        let query_params = build_db_query_params(kind, source, params_map)?;
        let fetcher: Arc<dyn CollectorFetcher> = Arc::new(DbCollectorFetcher {
            cfg: state.data_db.clone(),
            params: query_params,
        });
        return Some(CollectorSource::Poll {
            interval,
            fetcher,
            table_id_by_name,
            table_refresh_overrides,
        });
    }

    None
}

fn preset_refresh_secs(preset_id: &str) -> Option<u64> {
    match preset_id.trim() {
        "none" | "off" | "0" => Some(0),
        "1s" => Some(1),
        "3s" => Some(3),
        "5s" => Some(5),
        "10s" => Some(10),
        "30s" => Some(30),
        "1m" => Some(60),
        "5m" => Some(300),
        "15m" => Some(900),
        "1h" => Some(3600),
        "3h" => Some(10_800),
        "1d" => Some(86_400),
        _ => None,
    }
}

fn clamp_positive_refresh_secs(secs: f64) -> Duration {
    if !secs.is_finite() || secs <= 0.0 {
        return Duration::ZERO;
    }
    let rounded = secs.round();
    let clamped = if rounded >= MAX_REFRESH_SECS as f64 {
        MAX_REFRESH_SECS
    } else if rounded <= MIN_REFRESH_SECS as f64 {
        MIN_REFRESH_SECS
    } else {
        rounded as u64
    };
    Duration::from_secs(clamped)
}

/// Resolves the upstream polling interval for a vault data source (`DEF-PUB-RT-02`).
///
/// Returns [`Duration::ZERO`] when automatic polling is explicitly disabled (`refreshSec <= 0`,
/// `refreshPolicy.enabled == false`, or `refreshPolicy.mode == "none"`), meaning the collector
/// performs one initial fetch and refreshes only on explicit parameter/manual triggers.
/// Falls back to [`DEFAULT_REFRESH_SECS`] only when no refresh settings are specified at all.
fn resolve_refresh_interval(source: &Value) -> Duration {
    if source.get("autoRefresh").and_then(Value::as_bool) == Some(false)
        || source.get("refreshEnabled").and_then(Value::as_bool) == Some(false)
    {
        return Duration::ZERO;
    }

    if let Some(policy) = source.get("refreshPolicy").and_then(Value::as_object) {
        if policy.get("enabled").and_then(Value::as_bool) == Some(false) {
            return Duration::ZERO;
        }
        let mode = policy
            .get("mode")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim();
        if mode == "none" {
            return Duration::ZERO;
        }
        if mode == "custom"
            && let Some(custom_sec) = policy.get("customSec").and_then(Value::as_f64)
        {
            return clamp_positive_refresh_secs(custom_sec);
        }
        if mode == "preset"
            && let Some(preset_id) = policy.get("presetId").and_then(Value::as_str)
            && let Some(secs) = preset_refresh_secs(preset_id)
        {
            return if secs == 0 {
                Duration::ZERO
            } else {
                Duration::from_secs(secs.clamp(MIN_REFRESH_SECS, MAX_REFRESH_SECS))
            };
        }
        if let Some(interval_sec) = policy.get("intervalSec").and_then(Value::as_f64) {
            return clamp_positive_refresh_secs(interval_sec);
        }
        if let Some(interval_ms) = policy.get("intervalMs").and_then(Value::as_f64) {
            return clamp_positive_refresh_secs(interval_ms / 1000.0);
        }
    }

    if let Some(raw_secs) = source.get("refreshSec").and_then(Value::as_f64) {
        return clamp_positive_refresh_secs(raw_secs);
    }

    Duration::from_secs(DEFAULT_REFRESH_SECS)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum HttpSqlKind {
    ClickHouse,
    Tdengine,
}

fn parse_http_sql_kind_str(raw: &str) -> Option<HttpSqlKind> {
    match raw {
        "clickhouse" => Some(HttpSqlKind::ClickHouse),
        "tdengine" => Some(HttpSqlKind::Tdengine),
        _ => None,
    }
}

fn is_bridge_db_kind_str(raw: &str) -> bool {
    matches!(
        raw,
        "oracle"
            | "dm"
            | "dm8"
            | "hana"
            | "sap-hana"
            | "saphana"
            | "hive"
            | "shentong"
            | "oscar"
            | "shentongdb"
            | "gbase8s"
            | "gbase"
            | "presto"
            | "trino"
    )
}

fn parse_db_kind_str(raw: &str) -> Option<DbKind> {
    match raw {
        "mysql" | "mariadb" | "tidb" | "doris" | "starrocks" | "oceanbase" => Some(DbKind::Mysql),
        "postgresql" | "postgres" | "pg" | "pgsql" | "kingbase" | "gaussdb" | "highgo" => {
            Some(DbKind::Postgres)
        }
        "sqlserver" | "mssql" => Some(DbKind::Mssql),
        "mongodb" | "mongo" => Some(DbKind::Mongodb),
        "influxdb" | "influx" => Some(DbKind::Influxdb),
        "sqlite" => Some(DbKind::Sqlite),
        _ => None,
    }
}

pub(crate) fn str_field(obj: &serde_json::Map<String, Value>, keys: &[&str]) -> String {
    for key in keys {
        if let Some(s) = obj.get(*key).and_then(Value::as_str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return trimmed.to_owned();
            }
        }
    }
    String::new()
}

fn u16_field(obj: &serde_json::Map<String, Value>, keys: &[&str], default_port: u16) -> u16 {
    for key in keys {
        if let Some(v) = obj.get(*key) {
            if let Some(n) = v.as_u64()
                && let Ok(p) = u16::try_from(n)
            {
                return p;
            }
            if let Some(s) = v.as_str()
                && let Ok(p) = s.trim().parse::<u16>()
            {
                return p;
            }
        }
    }
    default_port
}

fn bool_field(obj: &serde_json::Map<String, Value>, keys: &[&str]) -> bool {
    for key in keys {
        if let Some(v) = obj.get(*key) {
            if let Some(b) = v.as_bool() {
                return b;
            }
            if let Some(s) = v.as_str() {
                return s.eq_ignore_ascii_case("true") || s == "1";
            }
        }
    }
    false
}

fn default_port_for_kind(kind: DbKind) -> u16 {
    match kind {
        DbKind::Mysql => 3306,
        DbKind::Postgres => 5432,
        DbKind::Mssql => 1433,
        DbKind::Mongodb => 27017,
        DbKind::Influxdb => 8086,
        DbKind::Sqlite => 0,
    }
}

fn build_db_query_params(
    kind: DbKind,
    source: &Value,
    params: HashMap<String, String>,
) -> Option<DbQueryParams> {
    let obj = source.as_object()?;
    let cfg = obj.get("config").and_then(Value::as_object).unwrap_or(obj);

    let sqlite_bytes = cfg
        .get("sqliteBytes")
        .or_else(|| obj.get("sqliteBytes"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_u64().and_then(|n| u8::try_from(n).ok()))
                .collect::<Vec<u8>>()
        })
        .or_else(|| {
            let b64 = str_field(cfg, &["sqliteBase64"]);
            if b64.is_empty() {
                let b64_top = str_field(obj, &["sqliteBase64"]);
                (!b64_top.is_empty())
                    .then(|| {
                        base64::engine::general_purpose::STANDARD
                            .decode(b64_top)
                            .ok()
                    })
                    .flatten()
            } else {
                base64::engine::general_purpose::STANDARD.decode(b64).ok()
            }
        })
        .unwrap_or_default();

    let host = str_field(cfg, &["host", "hostname"]);
    if kind != DbKind::Sqlite && host.is_empty() {
        return None;
    }

    let mode_str = str_field(cfg, &["mode"]).to_ascii_lowercase();
    let sql = {
        let s = str_field(cfg, &["sql", "flux", "query"]);
        if s.is_empty() {
            str_field(obj, &["sql", "flux"])
        } else {
            s
        }
    };
    let mode = match mode_str.as_str() {
        "sql" => DbQueryMode::Sql,
        "flux" => DbQueryMode::Flux,
        "collection" => DbQueryMode::Collection,
        _ if !sql.is_empty() => {
            if kind == DbKind::Influxdb && cfg.get("flux").is_some() {
                DbQueryMode::Flux
            } else {
                DbQueryMode::Sql
            }
        }
        _ if kind == DbKind::Mongodb => DbQueryMode::Collection,
        _ => DbQueryMode::Tables,
    };

    let mut selected_tables = Vec::new();
    if let Some(arr) = cfg
        .get("selectedTables")
        .or_else(|| obj.get("selectedTables"))
        .and_then(Value::as_array)
    {
        for item in arr {
            if let Some(s) = item.as_str()
                && !s.trim().is_empty()
            {
                selected_tables.push(s.trim().to_owned());
            }
        }
    }
    if selected_tables.is_empty() {
        let collection = str_field(cfg, &["collection"]);
        if !collection.is_empty() {
            selected_tables.push(collection);
        }
    }
    if selected_tables.is_empty()
        && let Some(tables) = obj.get("tables").and_then(Value::as_array)
    {
        for t in tables {
            if let Some(name) = t
                .get("name")
                .or_else(|| t.get("id"))
                .and_then(Value::as_str)
                && !name.trim().is_empty()
            {
                selected_tables.push(name.trim().to_owned());
            }
        }
    }

    let max_rows = obj
        .get("maxRows")
        .or_else(|| cfg.get("maxRows"))
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(DEFAULT_MAX_ROWS)
        .clamp(1, 50_000);

    Some(DbQueryParams {
        conn: DbConnectParams {
            kind,
            host,
            port: u16_field(cfg, &["port"], default_port_for_kind(kind)),
            username: str_field(cfg, &["username", "user"]),
            password: str_field(cfg, &["password", "pwd"]),
            database: str_field(cfg, &["database", "db", "defaultDatabase"]),
            schema: match kind {
                DbKind::Mongodb => str_field(cfg, &["authSource", "schema"]),
                DbKind::Influxdb => str_field(cfg, &["rangeStart", "schema"]),
                _ => str_field(cfg, &["schema"]),
            },
            charset: str_field(cfg, &["charset"]),
            ssl: bool_field(cfg, &["ssl"]),
            trust_server_certificate: bool_field(cfg, &["trustServerCertificate"]),
            server_version: str_field(cfg, &["serverVersion"]),
            deployment: str_field(cfg, &["deployment"]),
            influx_version: str_field(cfg, &["influxVersion"]),
            org: str_field(cfg, &["org"]),
            token: str_field(cfg, &["token"]),
            sqlite_bytes,
        },
        mode,
        selected_tables,
        sql,
        params,
        max_rows,
    })
}

#[derive(Clone)]
struct ApiTableJsonPath {
    name: String,
    json_path: String,
    extra_fields: HashMap<String, String>,
}

#[derive(Clone)]
struct JwtAuthSpec {
    algorithm: String,
    secret: String,
    secret_base64_encoded: bool,
    payload_json: String,
    headers_json: String,
    add_to: String,
    header_prefix: String,
    query_param_name: String,
}

#[derive(Clone)]
struct OAuth1AuthSpec {
    signature_method: String,
    consumer_key: String,
    consumer_secret: String,
    access_token: String,
    token_secret: String,
    callback: String,
    verifier: String,
    realm: String,
    version: String,
    add_to: String,
    nonce: String,
    timestamp: String,
}

#[derive(Clone)]
enum ExtendedApiAuth {
    Proxy(ProxyAuth),
    Jwt(JwtAuthSpec),
    OAuth1(OAuth1AuthSpec),
}

#[derive(Clone)]
struct ApiCollectorSpec {
    url: String,
    method: String,
    headers: HashMap<String, String>,
    query: HashMap<String, String>,
    body: Option<Value>,
    auth: Option<ExtendedApiAuth>,
    parse_format: Option<ParseFormat>,
    json_path: Option<String>,
    table_json_paths: Vec<ApiTableJsonPath>,
    signing_key: Option<String>,
    extra_fields: HashMap<String, String>,
    pre_script: Option<String>,
    post_script: Option<String>,
    variables: HashMap<String, String>,
    params: HashMap<String, String>,
}

fn build_merged_vars(source: &Value, params: &HashMap<String, String>) -> HashMap<String, String> {
    let mut vars = params.clone();
    if let Some(obj) = source.as_object() {
        let cfg = obj.get("config").and_then(Value::as_object);
        let src_vars = extract_string_map(
            obj.get("variables")
                .or_else(|| cfg.and_then(|c| c.get("variables"))),
        );
        for (k, v) in src_vars {
            vars.insert(k, v);
        }
    }
    vars
}

fn interpolate_json_value_with_pools(
    value: &Value,
    vars: &HashMap<String, String>,
    params: &HashMap<String, String>,
) -> Value {
    match value {
        Value::String(text) => {
            Value::String(interpolate_template_with_pools(text, vars, params, false))
        }
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|item| interpolate_json_value_with_pools(item, vars, params))
                .collect(),
        ),
        Value::Object(map) => {
            let mut out = Map::with_capacity(map.len());
            for (k, v) in map {
                out.insert(
                    interpolate_template_with_pools(k, vars, params, false),
                    interpolate_json_value_with_pools(v, vars, params),
                );
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn interpolate_auth_with_pools(
    auth: ProxyAuth,
    vars: &HashMap<String, String>,
    params: &HashMap<String, String>,
) -> ProxyAuth {
    match auth {
        ProxyAuth::Bearer { token } => ProxyAuth::Bearer {
            token: interpolate_template_with_pools(&token, vars, params, false),
        },
        ProxyAuth::Basic { username, password } => ProxyAuth::Basic {
            username: interpolate_template_with_pools(&username, vars, params, false),
            password: interpolate_template_with_pools(&password, vars, params, false),
        },
        ProxyAuth::ApiKey { header, value } => ProxyAuth::ApiKey {
            header: interpolate_template_with_pools(&header, vars, params, false),
            value: interpolate_template_with_pools(&value, vars, params, false),
        },
        ProxyAuth::None => ProxyAuth::None,
    }
}

fn interpolate_extended_auth_with_pools(
    auth: ExtendedApiAuth,
    vars: &HashMap<String, String>,
    params: &HashMap<String, String>,
) -> ExtendedApiAuth {
    match auth {
        ExtendedApiAuth::Proxy(pa) => {
            ExtendedApiAuth::Proxy(interpolate_auth_with_pools(pa, vars, params))
        }
        ExtendedApiAuth::Jwt(mut jwt) => {
            jwt.secret = interpolate_template_with_pools(&jwt.secret, vars, params, false);
            jwt.payload_json =
                interpolate_template_with_pools(&jwt.payload_json, vars, params, false);
            jwt.headers_json =
                interpolate_template_with_pools(&jwt.headers_json, vars, params, false);
            ExtendedApiAuth::Jwt(jwt)
        }
        ExtendedApiAuth::OAuth1(mut oa) => {
            oa.consumer_key =
                interpolate_template_with_pools(&oa.consumer_key, vars, params, false);
            oa.consumer_secret =
                interpolate_template_with_pools(&oa.consumer_secret, vars, params, false);
            oa.access_token =
                interpolate_template_with_pools(&oa.access_token, vars, params, false);
            oa.token_secret =
                interpolate_template_with_pools(&oa.token_secret, vars, params, false);
            oa.callback = interpolate_template_with_pools(&oa.callback, vars, params, false);
            oa.verifier = interpolate_template_with_pools(&oa.verifier, vars, params, false);
            oa.realm = interpolate_template_with_pools(&oa.realm, vars, params, false);
            oa.nonce = interpolate_template_with_pools(&oa.nonce, vars, params, false);
            oa.timestamp = interpolate_template_with_pools(&oa.timestamp, vars, params, false);
            ExtendedApiAuth::OAuth1(oa)
        }
    }
}

fn interpolate_auth(auth: ProxyAuth, params: &HashMap<String, String>) -> ProxyAuth {
    interpolate_auth_with_pools(auth, params, params)
}

fn encode_rfc5849(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for &b in input.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            use std::fmt::Write;
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

fn sign_jwt_hs(spec: &JwtAuthSpec) -> Result<String, String> {
    let mut header_map = Map::new();
    header_map.insert("alg".to_owned(), Value::String(spec.algorithm.clone()));
    header_map.insert("typ".to_owned(), Value::String("JWT".to_owned()));
    if !spec.headers_json.trim().is_empty()
        && let Ok(Value::Object(extra)) = serde_json::from_str::<Value>(&spec.headers_json)
    {
        for (k, v) in extra {
            header_map.insert(k, v);
        }
    }
    let payload_val: Value = if spec.payload_json.trim().is_empty() {
        Value::Object(Map::new())
    } else {
        serde_json::from_str(&spec.payload_json)
            .map_err(|err| format!("invalid JWT payload JSON: {err}"))?
    };
    if !payload_val.is_object() {
        return Err("JWT payload must be a JSON object".to_owned());
    }
    let b64url = base64::engine::general_purpose::URL_SAFE_NO_PAD;
    let h_str = serde_json::to_string(&Value::Object(header_map)).unwrap_or_default();
    let p_str = serde_json::to_string(&payload_val).unwrap_or_default();
    let signing_input = format!(
        "{}.{}",
        b64url.encode(h_str.as_bytes()),
        b64url.encode(p_str.as_bytes())
    );
    let key_bytes = if spec.secret_base64_encoded {
        base64::engine::general_purpose::STANDARD
            .decode(spec.secret.trim().as_bytes())
            .ok()
            .filter(|b| !b.is_empty())
            .unwrap_or_else(|| spec.secret.as_bytes().to_vec())
    } else {
        spec.secret.as_bytes().to_vec()
    };
    if key_bytes.is_empty() {
        return Err("JWT HMAC secret must not be empty".to_owned());
    }
    let alg = match spec.algorithm.to_ascii_uppercase().as_str() {
        "HS256" => hmac::HMAC_SHA256,
        "HS384" => hmac::HMAC_SHA384,
        "HS512" => hmac::HMAC_SHA512,
        other => return Err(format!("unsupported server-side JWT algorithm '{other}'")),
    };
    let key = hmac::Key::new(alg, &key_bytes);
    let sig = hmac::sign(&key, signing_input.as_bytes());
    Ok(format!("{signing_input}.{}", b64url.encode(sig.as_ref())))
}

fn apply_oauth1(
    spec: &OAuth1AuthSpec,
    method: &str,
    url_str: &str,
    headers: &mut HashMap<String, String>,
    query: &mut HashMap<String, String>,
    body: &mut Option<Value>,
) -> Result<(), String> {
    let now_secs = publications::now_millis() / 1000;
    let timestamp = if spec.timestamp.trim().is_empty() {
        now_secs.to_string()
    } else {
        spec.timestamp.trim().to_owned()
    };
    let nonce = if spec.nonce.trim().is_empty() {
        uuid::Uuid::new_v4().simple().to_string()
    } else {
        spec.nonce.trim().to_owned()
    };
    let sig_method = if spec.signature_method.trim().is_empty() {
        "HMAC-SHA1".to_owned()
    } else {
        spec.signature_method.trim().to_ascii_uppercase()
    };
    let mut oauth_params: Vec<(String, String)> = vec![
        ("oauth_consumer_key".to_owned(), spec.consumer_key.clone()),
        ("oauth_nonce".to_owned(), nonce),
        ("oauth_signature_method".to_owned(), sig_method.clone()),
        ("oauth_timestamp".to_owned(), timestamp),
        (
            "oauth_version".to_owned(),
            if spec.version.trim().is_empty() {
                "1.0".to_owned()
            } else {
                spec.version.trim().to_owned()
            },
        ),
    ];
    if !spec.access_token.is_empty() {
        oauth_params.push(("oauth_token".to_owned(), spec.access_token.clone()));
    }
    if !spec.callback.is_empty() {
        oauth_params.push(("oauth_callback".to_owned(), spec.callback.clone()));
    }
    if !spec.verifier.is_empty() {
        oauth_params.push(("oauth_verifier".to_owned(), spec.verifier.clone()));
    }

    let parsed_url =
        url::Url::parse(url_str).map_err(|err| format!("invalid OAuth1 URL: {err}"))?;
    let base_url = match parsed_url.port() {
        Some(p) => format!(
            "{}://{}:{}{}",
            parsed_url.scheme().to_ascii_lowercase(),
            parsed_url
                .host_str()
                .unwrap_or_default()
                .to_ascii_lowercase(),
            p,
            parsed_url.path()
        ),
        None => format!(
            "{}://{}{}",
            parsed_url.scheme().to_ascii_lowercase(),
            parsed_url
                .host_str()
                .unwrap_or_default()
                .to_ascii_lowercase(),
            parsed_url.path()
        ),
    };
    let mut collected: Vec<(String, String)> = parsed_url
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    for (k, v) in query.iter() {
        collected.push((k.clone(), v.clone()));
    }
    collected.extend(oauth_params.iter().cloned());

    let mut encoded_pairs: Vec<(String, String)> = collected
        .into_iter()
        .map(|(k, v)| (encode_rfc5849(&k), encode_rfc5849(&v)))
        .collect();
    encoded_pairs.sort();
    let param_string = encoded_pairs
        .into_iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&");
    let base_string = format!(
        "{}&{}&{}",
        method.to_ascii_uppercase(),
        encode_rfc5849(&base_url),
        encode_rfc5849(&param_string)
    );
    let signing_key = format!(
        "{}&{}",
        encode_rfc5849(&spec.consumer_secret),
        encode_rfc5849(&spec.token_secret)
    );
    let signature = match sig_method.as_str() {
        "PLAINTEXT" => signing_key,
        "HMAC-SHA1" => {
            let key = hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, signing_key.as_bytes());
            base64::engine::general_purpose::STANDARD
                .encode(hmac::sign(&key, base_string.as_bytes()).as_ref())
        }
        "HMAC-SHA256" => {
            let key = hmac::Key::new(hmac::HMAC_SHA256, signing_key.as_bytes());
            base64::engine::general_purpose::STANDARD
                .encode(hmac::sign(&key, base_string.as_bytes()).as_ref())
        }
        "HMAC-SHA512" => {
            let key = hmac::Key::new(hmac::HMAC_SHA512, signing_key.as_bytes());
            base64::engine::general_purpose::STANDARD
                .encode(hmac::sign(&key, base_string.as_bytes()).as_ref())
        }
        other => return Err(format!("unsupported OAuth1 signature method '{other}'")),
    };
    oauth_params.push(("oauth_signature".to_owned(), signature));

    if spec.add_to.eq_ignore_ascii_case("query_or_body") {
        let is_form = headers.iter().any(|(k, v)| {
            k.eq_ignore_ascii_case("content-type")
                && v.to_ascii_lowercase()
                    .contains("application/x-www-form-urlencoded")
        });
        if is_form && !matches!(method, "GET" | "HEAD") {
            let mut pairs: Vec<(String, String)> = match body.as_ref() {
                Some(Value::String(s)) => url::form_urlencoded::parse(s.as_bytes())
                    .map(|(k, v)| (k.into_owned(), v.into_owned()))
                    .collect(),
                _ => Vec::new(),
            };
            pairs.extend(oauth_params);
            let encoded = serde_urlencoded::to_string(&pairs).unwrap_or_default();
            *body = Some(Value::String(encoded));
        } else {
            for (k, v) in oauth_params {
                query.insert(k, v);
            }
        }
    } else {
        oauth_params.sort_by(|a, b| a.0.cmp(&b.0));
        let mut parts = Vec::with_capacity(oauth_params.len() + 1);
        if !spec.realm.is_empty() {
            parts.push(format!("realm=\"{}\"", encode_rfc5849(&spec.realm)));
        }
        for (k, v) in oauth_params {
            parts.push(format!("{}=\"{}\"", encode_rfc5849(&k), encode_rfc5849(&v)));
        }
        headers.insert(
            "Authorization".to_owned(),
            format!("OAuth {}", parts.join(", ")),
        );
    }
    Ok(())
}

const MAX_JSONPATH_FILTER_DEPTH: usize = 16;

/// Evaluates JSONPath expressions including dot/bracket keys, wildcards (`[*]`), recursive
/// descent (`..`), array slices (`[start:end:step]`), multi-index unions (`[0,2]`), and filter
/// predicates (`[?(@.field == 'val')]`, `!=`, `>`, `>=`, `<`, `<=`) (`DEF-DATA-09`).
fn extract_json_path(root: &Value, raw_path: &str) -> Option<Value> {
    extract_json_path_with_depth(root, raw_path, 0)
}

fn extract_json_path_with_depth(root: &Value, raw_path: &str, depth: usize) -> Option<Value> {
    if depth > MAX_JSONPATH_FILTER_DEPTH {
        return None;
    }
    let trimmed = raw_path.trim();
    if trimmed.is_empty() || trimmed == "$" {
        return Some(root.clone());
    }
    let rest = trimmed.strip_prefix('$').unwrap_or(trimmed);
    let tokens = parse_json_path_segments(rest)?;
    if tokens.is_empty() {
        return Some(root.clone());
    }

    let mut nodes: Vec<&Value> = vec![root];
    let mut multi_output = false;

    for seg in &tokens {
        let mut next: Vec<&Value> = Vec::new();
        match seg {
            JsonPathSeg::Child(key) => {
                for node in nodes {
                    match node {
                        Value::Object(map) => {
                            if let Some(v) = map.get(key) {
                                next.push(v);
                            }
                        }
                        Value::Array(arr) => {
                            if let Ok(idx) = key.parse::<usize>()
                                && let Some(v) = arr.get(idx)
                            {
                                next.push(v);
                            }
                        }
                        _ => {}
                    }
                }
            }
            JsonPathSeg::Index(raw_idx) => {
                for node in nodes {
                    if let Value::Array(arr) = node {
                        let resolved = if *raw_idx < 0 {
                            let len = isize::try_from(arr.len()).unwrap_or(isize::MAX);
                            let target = len.saturating_add(*raw_idx);
                            usize::try_from(target).ok()
                        } else {
                            usize::try_from(*raw_idx).ok()
                        };
                        if let Some(i) = resolved
                            && let Some(v) = arr.get(i)
                        {
                            next.push(v);
                        }
                    }
                }
            }
            JsonPathSeg::Wildcard => {
                multi_output = true;
                for node in nodes {
                    match node {
                        Value::Array(arr) => next.extend(arr.iter()),
                        Value::Object(map) => next.extend(map.values()),
                        _ => {}
                    }
                }
            }
            JsonPathSeg::Recursive(key) => {
                multi_output = true;
                for node in nodes {
                    collect_recursive_key(node, key, &mut next);
                }
            }
            JsonPathSeg::Slice { start, end, step } => {
                multi_output = true;
                let step_val = step.unwrap_or(1);
                if step_val <= 0 {
                    return None;
                }
                for node in nodes {
                    if let Value::Array(arr) = node {
                        let len = isize::try_from(arr.len()).unwrap_or(isize::MAX);
                        let norm = |raw: isize| -> usize {
                            if raw < 0 {
                                usize::try_from(len.saturating_add(raw).max(0)).unwrap_or(0)
                            } else {
                                usize::try_from(raw.min(len)).unwrap_or(arr.len())
                            }
                        };
                        let s = start.map(norm).unwrap_or(0);
                        let e = end.map(norm).unwrap_or(arr.len());
                        let mut i = s;
                        while i < e {
                            if let Some(v) = arr.get(i) {
                                next.push(v);
                            }
                            i = i.saturating_add(usize::try_from(step_val).unwrap_or(1));
                        }
                    }
                }
            }
            JsonPathSeg::UnionIndices(indices) => {
                multi_output = true;
                for node in nodes {
                    if let Value::Array(arr) = node {
                        let len = isize::try_from(arr.len()).unwrap_or(isize::MAX);
                        for &raw_idx in indices {
                            let target = if raw_idx < 0 {
                                len.saturating_add(raw_idx)
                            } else {
                                raw_idx
                            };
                            if let Ok(i) = usize::try_from(target)
                                && let Some(v) = arr.get(i)
                            {
                                next.push(v);
                            }
                        }
                    }
                }
            }
            JsonPathSeg::UnionKeys(keys) => {
                multi_output = true;
                for node in nodes {
                    if let Value::Object(map) = node {
                        for k in keys {
                            if let Some(v) = map.get(k) {
                                next.push(v);
                            }
                        }
                    }
                }
            }
            JsonPathSeg::Filter(expr) => {
                multi_output = true;
                for node in nodes {
                    if let Value::Array(arr) = node {
                        for item in arr {
                            if eval_json_path_filter(item, expr, depth + 1) {
                                next.push(item);
                            }
                        }
                    }
                }
            }
        }
        nodes = next;
        if nodes.is_empty() {
            return None;
        }
    }

    if multi_output || nodes.len() > 1 {
        Some(Value::Array(nodes.into_iter().cloned().collect()))
    } else {
        nodes.into_iter().next().cloned()
    }
}

#[derive(Debug)]
enum JsonPathSeg {
    Child(String),
    Index(isize),
    Wildcard,
    Recursive(String),
    Slice {
        start: Option<isize>,
        end: Option<isize>,
        step: Option<isize>,
    },
    UnionIndices(Vec<isize>),
    UnionKeys(Vec<String>),
    Filter(String),
}

fn collect_recursive_key<'a>(node: &'a Value, key: &str, out: &mut Vec<&'a Value>) {
    match node {
        Value::Object(map) => {
            if key == "*" {
                out.extend(map.values());
            } else if let Some(v) = map.get(key) {
                out.push(v);
            }
            for child in map.values() {
                collect_recursive_key(child, key, out);
            }
        }
        Value::Array(arr) => {
            for item in arr {
                collect_recursive_key(item, key, out);
            }
        }
        _ => {}
    }
}

fn parse_json_path_segments(rest: &str) -> Option<Vec<JsonPathSeg>> {
    let mut segs = Vec::new();
    let bytes = rest.as_bytes();
    let mut pos = 0usize;
    while pos < bytes.len() {
        if bytes[pos] == b'.' && bytes.get(pos + 1) == Some(&b'.') {
            pos += 2;
            if pos >= bytes.len() {
                break;
            }
            let start = pos;
            while pos < bytes.len() && bytes[pos] != b'.' && bytes[pos] != b'[' {
                pos += 1;
            }
            let key = rest[start..pos].trim();
            if !key.is_empty() {
                segs.push(JsonPathSeg::Recursive(key.to_owned()));
            }
            continue;
        }
        if bytes[pos] == b'.' {
            pos += 1;
            continue;
        }
        if bytes[pos] == b'[' {
            pos += 1;
            let start = pos;
            let mut depth = 1usize;
            let mut in_quote: Option<u8> = None;
            while pos < bytes.len() && depth > 0 {
                let b = bytes[pos];
                if let Some(q) = in_quote {
                    if b == b'\\' {
                        pos += 2;
                        continue;
                    }
                    if b == q {
                        in_quote = None;
                    }
                } else {
                    match b {
                        b'\'' | b'"' => in_quote = Some(b),
                        b'[' => depth += 1,
                        b']' => depth -= 1,
                        _ => {}
                    }
                }
                if depth > 0 {
                    pos += 1;
                }
            }
            if depth != 0 {
                return None;
            }
            let inside = rest[start..pos].trim();
            pos += 1; // consume ']'

            if inside == "*" {
                segs.push(JsonPathSeg::Wildcard);
            } else if let Some(filter_inner) =
                inside.strip_prefix("?(").and_then(|s| s.strip_suffix(')'))
            {
                segs.push(JsonPathSeg::Filter(filter_inner.trim().to_owned()));
            } else if let Some(filter_inner) = inside.strip_prefix('?') {
                segs.push(JsonPathSeg::Filter(filter_inner.trim().to_owned()));
            } else if inside.contains(':') && !inside.starts_with('\'') && !inside.starts_with('"')
            {
                let parts: Vec<&str> = inside.split(':').collect();
                let parse_opt = |s: Option<&&str>| -> Option<isize> {
                    s.map(|v| v.trim())
                        .filter(|v| !v.is_empty())
                        .and_then(|v| v.parse::<isize>().ok())
                };
                segs.push(JsonPathSeg::Slice {
                    start: parse_opt(parts.first()),
                    end: parse_opt(parts.get(1)),
                    step: parse_opt(parts.get(2)),
                });
            } else if inside.contains(',') {
                let parts: Vec<&str> = inside.split(',').map(str::trim).collect();
                if parts.iter().all(|p| p.parse::<isize>().is_ok()) {
                    segs.push(JsonPathSeg::UnionIndices(
                        parts
                            .iter()
                            .filter_map(|p| p.parse::<isize>().ok())
                            .collect(),
                    ));
                } else {
                    let keys: Vec<String> = parts
                        .iter()
                        .map(|p| {
                            p.strip_prefix('\'')
                                .and_then(|s| s.strip_suffix('\''))
                                .or_else(|| p.strip_prefix('"').and_then(|s| s.strip_suffix('"')))
                                .unwrap_or(p)
                                .to_owned()
                        })
                        .collect();
                    segs.push(JsonPathSeg::UnionKeys(keys));
                }
            } else if let Some(unquoted) = inside
                .strip_prefix('\'')
                .and_then(|s| s.strip_suffix('\''))
                .or_else(|| inside.strip_prefix('"').and_then(|s| s.strip_suffix('"')))
            {
                segs.push(JsonPathSeg::Child(unquoted.to_owned()));
            } else if let Ok(idx) = inside.parse::<isize>() {
                segs.push(JsonPathSeg::Index(idx));
            } else {
                segs.push(JsonPathSeg::Child(inside.to_owned()));
            }
        } else {
            let start = pos;
            while pos < bytes.len() && bytes[pos] != b'.' && bytes[pos] != b'[' {
                pos += 1;
            }
            let segment = rest[start..pos].trim();
            if segment == "*" {
                segs.push(JsonPathSeg::Wildcard);
            } else if !segment.is_empty() {
                segs.push(JsonPathSeg::Child(segment.to_owned()));
            }
        }
    }
    Some(segs)
}

fn json_values_equal(lhs: &Value, rhs: &Value) -> bool {
    match (lhs, rhs) {
        (Value::Number(a), Value::Number(b)) => match (a.as_f64(), b.as_f64()) {
            (Some(x), Some(y)) => x == y,
            _ => a == b,
        },
        _ => lhs == rhs,
    }
}

fn eval_json_path_filter(item: &Value, raw_expr: &str, depth: usize) -> bool {
    if depth > MAX_JSONPATH_FILTER_DEPTH {
        return false;
    }
    let expr = raw_expr.trim();
    if expr.is_empty() {
        return true;
    }
    let ops = ["===", "!==", "==", "!=", ">=", "<=", ">", "<"];
    for op in ops {
        if let Some((lhs_raw, rhs_raw)) = expr.split_once(op) {
            let lhs_path = lhs_raw.trim().strip_prefix('@').unwrap_or(lhs_raw.trim());
            let lhs_val = extract_json_path_with_depth(item, lhs_path, depth + 1);
            let rhs_trimmed = rhs_raw.trim();
            let rhs_val: Value = if let Some(s) = rhs_trimmed
                .strip_prefix('\'')
                .and_then(|x| x.strip_suffix('\''))
                .or_else(|| {
                    rhs_trimmed
                        .strip_prefix('"')
                        .and_then(|x| x.strip_suffix('"'))
                }) {
                Value::String(s.to_owned())
            } else if rhs_trimmed == "true" {
                Value::Bool(true)
            } else if rhs_trimmed == "false" {
                Value::Bool(false)
            } else if rhs_trimmed == "null" {
                Value::Null
            } else if let Ok(i) = rhs_trimmed.parse::<i64>() {
                Value::Number(serde_json::Number::from(i))
            } else if let Ok(n) = rhs_trimmed.parse::<f64>()
                && let Some(num) = serde_json::Number::from_f64(n)
            {
                Value::Number(num)
            } else {
                Value::String(rhs_trimmed.to_owned())
            };
            let Some(lv) = lhs_val else {
                return matches!(op, "!=" | "!==");
            };
            return match op {
                "==" | "===" => json_values_equal(&lv, &rhs_val),
                "!=" | "!==" => !json_values_equal(&lv, &rhs_val),
                ">" | ">=" | "<" | "<=" => {
                    let a = lv
                        .as_f64()
                        .or_else(|| lv.as_str().and_then(|s| s.parse().ok()));
                    let b = rhs_val.as_f64();
                    match (a, b) {
                        (Some(x), Some(y)) => match op {
                            ">" => x > y,
                            ">=" => x >= y,
                            "<" => x < y,
                            "<=" => x <= y,
                            _ => false,
                        },
                        _ => false,
                    }
                }
                _ => false,
            };
        }
    }
    let path = expr.strip_prefix('@').unwrap_or(expr);
    match extract_json_path_with_depth(item, path, depth + 1) {
        Some(Value::Null) | Some(Value::Bool(false)) | None => false,
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0),
        _ => true,
    }
}

fn interpolate_template_with_pools(
    template: &str,
    vars: &HashMap<String, String>,
    params: &HashMap<String, String>,
    url_encode: bool,
) -> String {
    let encode_val = |v: &str| -> String {
        if url_encode {
            url::form_urlencoded::byte_serialize(v.as_bytes()).collect()
        } else {
            v.to_owned()
        }
    };
    let bytes = template.as_bytes();
    let mut out = String::with_capacity(template.len());
    let mut i = 0usize;
    while i < bytes.len() {
        // Handle `{{ var }}` (reads `vars`, falling back to `params`)
        if bytes[i] == b'{'
            && bytes.get(i + 1) == Some(&b'{')
            && let Some(rel_end) = template[i + 2..].find("}}")
        {
            let inner = template[i + 2..i + 2 + rel_end].trim();
            if !inner.is_empty()
                && inner
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
            {
                if let Some(val) = vars.get(inner).or_else(|| params.get(inner)) {
                    out.push_str(&encode_val(val));
                }
                i += 2 + rel_end + 2;
                continue;
            }
        }
        // Handle `{:param}` and `{param:default}` (reads runtime `params` first, matching frontend `interpolateVariables`)
        if bytes[i] == b'{'
            && let Some(rel_end) = template[i + 1..].find('}')
        {
            let inner = &template[i + 1..i + 1 + rel_end];
            if !inner.contains('{') && !inner.contains('\n') && !inner.contains('\r') {
                if let Some(key) = inner.strip_prefix(':')
                    && !key.is_empty()
                    && (key.as_bytes()[0].is_ascii_alphabetic() || key.as_bytes()[0] == b'_')
                    && key
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                {
                    if let Some(val) = params.get(key) {
                        out.push_str(&encode_val(val));
                    }
                    i += 1 + rel_end + 1;
                    continue;
                } else if let Some((key, default_val)) = inner.split_once(':')
                    && !key.is_empty()
                    && (key.as_bytes()[0].is_ascii_alphabetic() || key.as_bytes()[0] == b'_')
                    && key
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                {
                    let resolved = params
                        .get(key)
                        .filter(|v| !v.is_empty())
                        .map(String::as_str)
                        .unwrap_or(default_val);
                    out.push_str(&encode_val(resolved));
                    i += 1 + rel_end + 1;
                    continue;
                }
            }
        }
        if let Some(ch) = template[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            i += 1;
        }
    }
    out
}

fn interpolate_template(
    template: &str,
    params: &HashMap<String, String>,
    url_encode: bool,
) -> String {
    interpolate_template_with_pools(template, params, params, url_encode)
}

fn interpolate_params(template: &str, params: &HashMap<String, String>) -> String {
    interpolate_template(template, params, false)
}

pub(crate) fn extract_string_map(val: Option<&Value>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    match val {
        Some(Value::Object(obj)) => {
            for (k, v) in obj {
                let s = match v {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                };
                map.insert(k.clone(), s);
            }
        }
        Some(Value::Array(items)) => {
            for item in items {
                if let Some(obj) = item.as_object()
                    && let Some(k) = obj
                        .get("key")
                        .or_else(|| obj.get("name"))
                        .and_then(Value::as_str)
                    && let Some(v) = obj.get("value").and_then(Value::as_str)
                    && !k.trim().is_empty()
                {
                    map.insert(k.trim().to_owned(), v.to_owned());
                }
            }
        }
        _ => {}
    }
    map
}

pub(crate) fn parse_auth(val: Option<&Value>) -> Option<ProxyAuth> {
    let obj = val?.as_object()?;
    let kind = str_field(obj, &["type", "kind"]).to_ascii_lowercase();
    match kind.as_str() {
        "bearer" => {
            let token = str_field(obj, &["token"]);
            (!token.is_empty()).then_some(ProxyAuth::Bearer { token })
        }
        "basic" => Some(ProxyAuth::Basic {
            username: str_field(obj, &["username", "user"]),
            password: str_field(obj, &["password", "pwd"]),
        }),
        "apikey" | "api_key" | "api-key" => {
            let header = str_field(obj, &["header", "headerName", "name"]);
            let value = str_field(obj, &["value", "key", "token"]);
            (!header.is_empty() && !value.is_empty()).then_some(ProxyAuth::ApiKey { header, value })
        }
        _ => None,
    }
}

fn parse_extended_auth(
    val: Option<&Value>,
    vars: &HashMap<String, String>,
) -> Option<ExtendedApiAuth> {
    let obj = val?.as_object()?;
    let kind = str_field(obj, &["type", "kind"]).to_ascii_lowercase();
    match kind.as_str() {
        "jwt" => {
            let algorithm = {
                let a = str_field(obj, &["algorithm", "alg"]);
                if a.is_empty() { "HS256".to_owned() } else { a }
            };
            let secret = interpolate_params(&str_field(obj, &["secret", "jwtSecret"]), vars);
            Some(ExtendedApiAuth::Jwt(JwtAuthSpec {
                algorithm,
                secret,
                secret_base64_encoded: bool_field(obj, &["secretBase64Encoded"]),
                payload_json: interpolate_params(
                    &str_field(obj, &["payloadJson", "payload"]),
                    vars,
                ),
                headers_json: interpolate_params(
                    &str_field(obj, &["headersJson", "headers"]),
                    vars,
                ),
                add_to: str_field(obj, &["addTo"]),
                header_prefix: str_field(obj, &["headerPrefix"]),
                query_param_name: str_field(obj, &["queryParamName"]),
            }))
        }
        "oauth1" | "oauth1.0" => Some(ExtendedApiAuth::OAuth1(OAuth1AuthSpec {
            signature_method: str_field(obj, &["signatureMethod"]),
            consumer_key: interpolate_params(&str_field(obj, &["consumerKey"]), vars),
            consumer_secret: interpolate_params(&str_field(obj, &["consumerSecret"]), vars),
            access_token: interpolate_params(&str_field(obj, &["accessToken", "token"]), vars),
            token_secret: interpolate_params(&str_field(obj, &["tokenSecret"]), vars),
            callback: interpolate_params(&str_field(obj, &["callback"]), vars),
            verifier: interpolate_params(&str_field(obj, &["verifier"]), vars),
            realm: interpolate_params(&str_field(obj, &["realm"]), vars),
            version: str_field(obj, &["version"]),
            add_to: str_field(obj, &["addTo"]),
            nonce: interpolate_params(&str_field(obj, &["nonce"]), vars),
            timestamp: interpolate_params(&str_field(obj, &["timestamp"]), vars),
        })),
        _ => parse_auth(val).map(|a| ExtendedApiAuth::Proxy(interpolate_auth(a, vars))),
    }
}

fn attach_extra_fields(tables: &mut [ParsedTable], extra: &HashMap<String, String>) {
    if extra.is_empty() {
        return;
    }
    for tbl in tables.iter_mut() {
        for k in extra.keys() {
            if !tbl.columns.iter().any(|c| c == k) {
                tbl.columns.push(k.clone());
            }
        }
        for row in tbl.rows.iter_mut() {
            if let Some(map) = row.as_object_mut() {
                for (k, v) in extra {
                    map.entry(k.clone())
                        .or_insert_with(|| Value::String(v.clone()));
                }
            }
        }
    }
}

fn join_platform_url(base_url: &str, api_path: &str) -> String {
    let base = base_url.trim();
    let path = api_path.trim();
    if path.is_empty() {
        return base.to_owned();
    }
    if path.starts_with("http://") || path.starts_with("https://") {
        return path.to_owned();
    }
    let clean_base = base.trim_end_matches('/');
    let clean_path = path.trim_start_matches('/');
    format!("{clean_base}/{clean_path}")
}

/// Builds an SSRF-checked [`ApiCollectorSpec`] for `山海鲸数据管家` (`shanhaibi-manager`, `DEF-DATA-02`).
fn build_shanhaibi_manager_spec(
    source: &Value,
    params: &HashMap<String, String>,
) -> Option<ApiCollectorSpec> {
    let obj = source.as_object()?;
    let cfg = obj.get("config").and_then(Value::as_object);
    let vars = build_merged_vars(source, params);
    let raw_ep = {
        let ep = str_field(obj, &["endpoint", "url"]);
        if ep.is_empty() {
            cfg.map(|c| str_field(c, &["endpoint", "url"]))
                .unwrap_or_default()
        } else {
            ep
        }
    };
    let base_url = interpolate_template_with_pools(&raw_ep, &vars, params, true)
        .trim()
        .to_owned();
    if base_url.is_empty() {
        return None;
    }
    let api_path = cfg
        .map(|c| interpolate_template_with_pools(&str_field(c, &["apiPath"]), &vars, params, true))
        .unwrap_or_default();
    let url = join_platform_url(&base_url, &api_path);
    let method = {
        let m = cfg
            .map(|c| str_field(c, &["method"]))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| str_field(obj, &["method"]));
        if m.is_empty() {
            "GET".to_owned()
        } else {
            m.to_ascii_uppercase()
        }
    };
    let mut headers = extract_string_map(
        obj.get("headers")
            .or_else(|| cfg.and_then(|c| c.get("headers"))),
    );
    for v in headers.values_mut() {
        *v = interpolate_params(v, &vars);
    }
    let mut query = extract_string_map(
        obj.get("query")
            .or_else(|| cfg.and_then(|c| c.get("query"))),
    );
    for v in query.values_mut() {
        *v = interpolate_params(v, &vars);
    }
    let app_key = cfg
        .map(|c| interpolate_params(&str_field(c, &["appKey"]), &vars))
        .unwrap_or_default();
    let token = cfg
        .map(|c| interpolate_params(&str_field(c, &["token", "accessToken"]), &vars))
        .unwrap_or_default();
    let auth_method = cfg
        .map(|c| str_field(c, &["authMethod"]))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "bearer".to_owned());
    let custom_header = cfg
        .map(|c| str_field(c, &["authHeaderName"]))
        .unwrap_or_default();

    let mut auth: Option<ExtendedApiAuth> = None;
    let mut token_header_name: Option<String> = None;
    if !token.is_empty() {
        if auth_method == "apiKey" {
            let hdr = if custom_header.is_empty() {
                "X-Access-Token".to_owned()
            } else {
                custom_header.clone()
            };
            token_header_name = Some(hdr.clone());
            auth = Some(ExtendedApiAuth::Proxy(ProxyAuth::ApiKey {
                header: hdr,
                value: token.clone(),
            }));
        } else if auth_method == "appKeyToken" {
            auth = Some(ExtendedApiAuth::Proxy(ProxyAuth::Bearer {
                token: token.clone(),
            }));
            headers.insert("X-Access-Token".to_owned(), token);
        } else {
            auth = Some(ExtendedApiAuth::Proxy(ProxyAuth::Bearer { token }));
        }
    }

    let app_key_header_name = if auth_method == "apiKey" {
        if token_header_name
            .as_deref()
            .is_some_and(|h| h.eq_ignore_ascii_case("x-app-key"))
        {
            "X-App-Id".to_owned()
        } else {
            "X-App-Key".to_owned()
        }
    } else if !custom_header.is_empty() {
        custom_header
    } else {
        "X-App-Key".to_owned()
    };
    if !app_key.is_empty()
        && !headers
            .keys()
            .any(|k| k.eq_ignore_ascii_case(&app_key_header_name))
    {
        headers.insert(app_key_header_name, app_key);
    }

    let dataset_id = cfg
        .map(|c| interpolate_params(&str_field(c, &["datasetId"]), &vars))
        .unwrap_or_default();
    let body = if matches!(method.as_str(), "GET" | "HEAD") {
        if !dataset_id.is_empty() {
            query.insert("datasetId".to_owned(), dataset_id);
        }
        None
    } else {
        if !headers
            .keys()
            .any(|k| k.eq_ignore_ascii_case("content-type"))
        {
            headers.insert("Content-Type".to_owned(), "application/json".to_owned());
        }
        let mut payload = Map::new();
        if !dataset_id.is_empty() {
            payload.insert("datasetId".to_owned(), Value::String(dataset_id));
        }
        Some(Value::Object(payload))
    };

    Some(ApiCollectorSpec {
        url,
        method,
        headers,
        query,
        body,
        auth,
        parse_format: Some(ParseFormat::Json),
        json_path: None,
        table_json_paths: Vec::new(),
        signing_key: None,
        extra_fields: HashMap::new(),
        pre_script: None,
        post_script: None,
        variables: vars,
        params: params.clone(),
    })
}

/// Builds an SSRF-checked HTTP Bridge collector for proprietary/bridge databases (`DEF-DATA-04`).
fn build_bridge_db_spec(
    connector_type: &str,
    source: &Value,
    params: &HashMap<String, String>,
) -> Option<ApiCollectorSpec> {
    let obj = source.as_object()?;
    let cfg = obj.get("config").and_then(Value::as_object);
    let vars = build_merged_vars(source, params);
    let raw_bridge = cfg
        .map(|c| str_field(c, &["bridgeUrl"]))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| str_field(obj, &["bridgeUrl", "endpoint", "url"]));
    let bridge_url = interpolate_template_with_pools(&raw_bridge, &vars, params, true)
        .trim()
        .to_owned();
    if bridge_url.is_empty()
        || (!bridge_url.starts_with("http://") && !bridge_url.starts_with("https://"))
    {
        return None;
    }

    let raw_sql = cfg
        .map(|c| str_field(c, &["sql", "query"]))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| str_field(obj, &["sql"]));
    let interpolated_sql = interpolate_template_with_pools(&raw_sql, &vars, params, false);
    if !interpolated_sql.trim().is_empty() && validate_readonly_http_sql(&interpolated_sql).is_err()
    {
        tracing::warn!(connector = %connector_type, "bridge DB collector rejected non-readonly SQL");
        return None;
    }
    if let Some(tables) = obj.get("tables").and_then(Value::as_array) {
        for t in tables {
            if let Some(tsql) = t.get("sql").and_then(Value::as_str) {
                let interp_tsql = interpolate_template_with_pools(tsql, &vars, params, false);
                if !interp_tsql.trim().is_empty()
                    && validate_readonly_http_sql(&interp_tsql).is_err()
                {
                    tracing::warn!(connector = %connector_type, "bridge DB collector rejected non-readonly table SQL");
                    return None;
                }
            }
        }
    }

    let interpolated_cfg = cfg
        .map(|c| interpolate_json_value_with_pools(&Value::Object(c.clone()), &vars, params))
        .unwrap_or_else(|| Value::Object(Map::new()));
    let mut headers = HashMap::new();
    headers.insert("Content-Type".to_owned(), "application/json".to_owned());

    Some(ApiCollectorSpec {
        url: bridge_url,
        method: "POST".to_owned(),
        headers,
        query: HashMap::new(),
        body: Some(serde_json::json!({
            "connectorType": connector_type,
            "config": interpolated_cfg,
            "sql": interpolated_sql,
        })),
        auth: None,
        parse_format: Some(ParseFormat::Json),
        json_path: None,
        table_json_paths: Vec::new(),
        signing_key: None,
        extra_fields: HashMap::new(),
        pre_script: None,
        post_script: None,
        variables: vars,
        params: params.clone(),
    })
}

fn build_api_spec(source: &Value, params: &HashMap<String, String>) -> Option<ApiCollectorSpec> {
    let obj = source.as_object()?;
    let cfg = obj.get("config").and_then(Value::as_object);
    let vars = build_merged_vars(source, params);
    let raw_url = {
        let ep = str_field(obj, &["endpoint", "url"]);
        if ep.is_empty() {
            cfg.map(|c| str_field(c, &["endpoint", "url"]))
                .unwrap_or_default()
        } else {
            ep
        }
    };
    if raw_url.is_empty() {
        return None;
    }
    let pre_script = {
        let s = str_field(obj, &["preScript"]);
        let s = if s.is_empty() {
            cfg.map(|c| str_field(c, &["preScript"]))
                .unwrap_or_default()
        } else {
            s
        };
        (!s.is_empty()).then_some(s)
    };
    let post_script = {
        let s = str_field(obj, &["postScript"]);
        let s = if s.is_empty() {
            cfg.map(|c| str_field(c, &["postScript"]))
                .unwrap_or_default()
        } else {
            s
        };
        (!s.is_empty()).then_some(s)
    };
    let defer_interp_for_pre_script = pre_script.is_some();

    let url = if defer_interp_for_pre_script {
        raw_url
    } else {
        interpolate_template_with_pools(&raw_url, &vars, params, true)
    };
    let method = {
        let m = str_field(obj, &["method"]);
        let m = if m.is_empty() {
            cfg.map(|c| str_field(c, &["method"])).unwrap_or_default()
        } else {
            m
        };
        if m.is_empty() {
            "GET".to_owned()
        } else {
            m.to_ascii_uppercase()
        }
    };
    let mut headers = extract_string_map(
        obj.get("headers")
            .or_else(|| cfg.and_then(|c| c.get("headers"))),
    );
    let body_mode = {
        let bm = str_field(obj, &["bodyMode"]);
        let bm = if bm.is_empty() {
            cfg.map(|c| str_field(c, &["bodyMode"])).unwrap_or_default()
        } else {
            bm
        };
        bm.to_ascii_lowercase()
    };
    if matches!(body_mode.as_str(), "urlencoded" | "x-www-form-urlencoded")
        && !headers
            .keys()
            .any(|k| k.eq_ignore_ascii_case("content-type"))
    {
        headers.insert(
            "Content-Type".to_owned(),
            "application/x-www-form-urlencoded".to_owned(),
        );
    }
    if !defer_interp_for_pre_script {
        for value in headers.values_mut() {
            *value = interpolate_template_with_pools(value, &vars, params, false);
        }
    }
    let mut query = extract_string_map(
        obj.get("query")
            .or_else(|| cfg.and_then(|c| c.get("query"))),
    );
    if !defer_interp_for_pre_script {
        for value in query.values_mut() {
            *value = interpolate_template_with_pools(value, &vars, params, false);
        }
    }
    let raw_auth_val = obj.get("auth").or_else(|| cfg.and_then(|c| c.get("auth")));
    let auth = if defer_interp_for_pre_script {
        let empty = HashMap::new();
        parse_extended_auth(raw_auth_val, &empty)
    } else {
        parse_extended_auth(raw_auth_val, &vars)
            .map(|a| interpolate_extended_auth_with_pools(a, &vars, params))
    };
    let body = obj
        .get("body")
        .or_else(|| cfg.and_then(|c| c.get("body")))
        .map(|b| {
            if defer_interp_for_pre_script {
                b.clone()
            } else {
                interpolate_json_value_with_pools(b, &vars, params)
            }
        });
    let format_raw = {
        let f = str_field(obj, &["format", "parseFormat"]);
        if f.is_empty() {
            cfg.map(|c| str_field(c, &["format", "parseFormat"]))
                .unwrap_or_default()
        } else {
            f
        }
    };
    let parse_format = match format_raw.to_ascii_lowercase().as_str() {
        "csv" => Some(ParseFormat::Csv),
        "geojson" => Some(ParseFormat::GeoJson),
        "json" | "" => Some(ParseFormat::Json),
        _ => None,
    };
    let raw_json_path = {
        let p = str_field(obj, &["jsonPath", "json_path", "dataPath", "data_path"]);
        if p.is_empty() {
            cfg.map(|c| str_field(c, &["jsonPath", "json_path", "dataPath", "data_path"]))
                .unwrap_or_default()
        } else {
            p
        }
    };
    let json_path = (!raw_json_path.is_empty()).then(|| interpolate_params(&raw_json_path, &vars));

    let mut extra_fields = extract_string_map(
        obj.get("extraFields")
            .or_else(|| cfg.and_then(|c| c.get("extraFields"))),
    );
    for v in extra_fields.values_mut() {
        *v = interpolate_params(v, &vars);
    }

    let table_extra_fields_map = cfg
        .and_then(|c| c.get("tableExtraFields"))
        .or_else(|| obj.get("tableExtraFields"))
        .and_then(Value::as_object);

    let mut table_json_paths = Vec::new();
    if let Some(tables) = obj.get("tables").and_then(Value::as_array) {
        for tbl in tables {
            let Some(tbl_obj) = tbl.as_object() else {
                continue;
            };
            let tbl_jp = str_field(tbl_obj, &["jsonPath", "json_path"]);
            if tbl_jp.is_empty() {
                continue;
            }
            let tbl_id = str_field(tbl_obj, &["id"]);
            let tbl_name = str_field(tbl_obj, &["name", "id"]);
            let resolved_name = if tbl_name.is_empty() {
                "table".to_owned()
            } else {
                tbl_name
            };
            let mut tbl_extra = extra_fields.clone();
            if let Some(map) = table_extra_fields_map {
                let raw_te = map
                    .get(&tbl_id)
                    .or_else(|| map.get(&resolved_name))
                    .or_else(|| map.get(&tbl_jp));
                for (k, v) in extract_string_map(raw_te) {
                    tbl_extra.insert(k, interpolate_params(&v, &vars));
                }
            }
            for (k, v) in extract_string_map(tbl_obj.get("extraFields")) {
                tbl_extra.insert(k, interpolate_params(&v, &vars));
            }
            table_json_paths.push(ApiTableJsonPath {
                name: resolved_name,
                json_path: interpolate_params(&tbl_jp, &vars),
                extra_fields: tbl_extra,
            });
        }
    }

    let signing_key = {
        let sk = str_field(obj, &["signingKey"]);
        let sk = if sk.is_empty() {
            cfg.map(|c| str_field(c, &["signingKey"]))
                .unwrap_or_default()
        } else {
            sk
        };
        (!sk.is_empty()).then(|| interpolate_template_with_pools(&sk, &vars, params, false))
    };

    Some(ApiCollectorSpec {
        url,
        method,
        headers,
        query,
        body,
        auth,
        parse_format,
        json_path,
        table_json_paths,
        signing_key,
        extra_fields,
        pre_script,
        post_script,
        variables: vars,
        params: params.clone(),
    })
}

struct DbCollectorFetcher {
    cfg: DataDbConfig,
    params: DbQueryParams,
}

impl CollectorFetcher for DbCollectorFetcher {
    fn fetch(&self) -> CollectorFetchFuture<'_> {
        let cfg = self.cfg.clone();
        let params = self.params.clone();
        Box::pin(async move {
            let (tables, _elapsed_ms, _warnings) = execute_db_query(&cfg, params)
                .await
                .map_err(|err| format!("{err:?}"))?;
            Ok(tables)
        })
    }
}

struct ApiCollectorFetcher {
    cfg: DataProxyConfig,
    spec: ApiCollectorSpec,
}

impl CollectorFetcher for ApiCollectorFetcher {
    fn fetch(&self) -> CollectorFetchFuture<'_> {
        let cfg = self.cfg.clone();
        let spec = self.spec.clone();
        Box::pin(async move {
            let mut url = spec.url.clone();
            let mut method = spec.method.clone();
            let mut headers = spec.headers.clone();
            let mut query = spec.query.clone();
            let mut body = spec.body.clone();
            let mut variables = spec.variables.clone();

            // DEF-DATA-08: execute preScript inside bounded pure-Rust sandbox before request,
            // then interpolate `{{var}}`, `{:param}`, and `{param:default}` matching Editor order.
            let mut effective_auth = spec.auth.clone();
            if let Some(pre) = spec.pre_script.as_deref() {
                let updated = run_api_pre_script(
                    pre,
                    PreScriptContext {
                        url,
                        method,
                        headers,
                        query,
                        body,
                        variables,
                    },
                )?;
                variables = updated.variables;
                url = interpolate_template_with_pools(&updated.url, &variables, &spec.params, true);
                method = updated.method;
                headers = updated
                    .headers
                    .into_iter()
                    .map(|(k, v)| {
                        (
                            k,
                            interpolate_template_with_pools(&v, &variables, &spec.params, false),
                        )
                    })
                    .collect();
                query = updated
                    .query
                    .into_iter()
                    .map(|(k, v)| {
                        (
                            k,
                            interpolate_template_with_pools(&v, &variables, &spec.params, false),
                        )
                    })
                    .collect();
                body = updated
                    .body
                    .map(|b| interpolate_json_value_with_pools(&b, &variables, &spec.params));
                effective_auth = effective_auth
                    .map(|a| interpolate_extended_auth_with_pools(a, &variables, &spec.params));
            }

            // DEF-DATA-09: apply MD5 signingKey auto-signature (`ts` + `sign = md5(ts + key)`)
            if let Some(sk) = spec.signing_key.as_deref() {
                let ts = publications::now_millis().to_string();
                let sign = hex::encode(md5::Md5::digest(format!("{ts}{sk}").as_bytes()));
                query.insert("ts".to_owned(), ts);
                query.insert("sign".to_owned(), sign);
            }

            // DEF-DATA-09: resolve JWT / OAuth1 / ProxyAuth dynamically per fetch tick
            let wire_auth = match effective_auth.as_ref() {
                Some(ExtendedApiAuth::Proxy(pa)) => Some(pa.clone()),
                Some(ExtendedApiAuth::Jwt(jwt_spec)) => {
                    let token = sign_jwt_hs(jwt_spec)?;
                    if jwt_spec.add_to.eq_ignore_ascii_case("query") {
                        let qk = if jwt_spec.query_param_name.trim().is_empty() {
                            "token"
                        } else {
                            jwt_spec.query_param_name.trim()
                        };
                        query.insert(qk.to_owned(), token);
                    } else {
                        let prefix = if jwt_spec.header_prefix.trim().is_empty() {
                            "Bearer"
                        } else {
                            jwt_spec.header_prefix.trim()
                        };
                        headers.insert("Authorization".to_owned(), format!("{prefix} {token}"));
                    }
                    None
                }
                Some(ExtendedApiAuth::OAuth1(oa_spec)) => {
                    apply_oauth1(oa_spec, &method, &url, &mut headers, &mut query, &mut body)?;
                    None
                }
                None => None,
            };

            let req = DataProxyRequest {
                url,
                method,
                headers,
                query,
                body,
                auth: wire_auth,
                timeout_ms: Some(15_000),
                parse_format: spec.parse_format,
            };
            let resp = execute_proxy(&cfg, req)
                .await
                .map_err(|err| format!("{err:?}"))?;
            if resp.status >= 400 {
                return Err(format!("upstream API returned HTTP {}", resp.status));
            }
            let mut parsed_json_doc = resp.body_json.or_else(|| {
                resp.body_text
                    .as_deref()
                    .and_then(|text| serde_json::from_str::<Value>(text).ok())
            });

            // DEF-DATA-08: execute postScript inside bounded pure-Rust sandbox
            if let Some(post) = spec.post_script.as_deref() {
                let post_out = run_api_post_script(
                    post,
                    PostScriptInput {
                        status: resp.status,
                        headers: resp.headers.clone(),
                        body_text: resp.body_text.clone().unwrap_or_default(),
                        body_json: parsed_json_doc.clone(),
                        variables,
                    },
                )?;
                if let Some(transformed) = post_out.transformed_payload {
                    parsed_json_doc = Some(transformed);
                }
            }

            if let Some(root_json) = parsed_json_doc.as_ref() {
                if !spec.table_json_paths.is_empty() {
                    let mut extracted = Vec::with_capacity(spec.table_json_paths.len());
                    for entry in &spec.table_json_paths {
                        let Some(sub) = extract_json_path(root_json, &entry.json_path) else {
                            continue;
                        };
                        let text = serde_json::to_string(&sub).unwrap_or_default();
                        if let Ok(mut tbls) = parse_json_to_tables(&text, ParseFormat::Json)
                            && let Some(mut first) = tbls.drain(..).next()
                        {
                            first.table_name = Some(entry.name.clone());
                            attach_extra_fields(
                                std::slice::from_mut(&mut first),
                                &entry.extra_fields,
                            );
                            extracted.push(first);
                        }
                    }
                    return Ok(extracted);
                }
                if let Some(jp) = spec.json_path.as_deref() {
                    let Some(sub) = extract_json_path(root_json, jp) else {
                        return Ok(Vec::new());
                    };
                    let text = serde_json::to_string(&sub).unwrap_or_default();
                    if let Ok(mut tables) = parse_json_to_tables(&text, ParseFormat::Json) {
                        attach_extra_fields(&mut tables, &spec.extra_fields);
                        return Ok(tables);
                    }
                    return Ok(Vec::new());
                }
            }
            if spec.post_script.is_none()
                && let Some(mut table) = resp.parsed_table
            {
                attach_extra_fields(std::slice::from_mut(&mut table), &spec.extra_fields);
                return Ok(vec![table]);
            }
            if let Some(json_val) = parsed_json_doc {
                let text = serde_json::to_string(&json_val).unwrap_or_default();
                if let Ok(mut tables) = parse_json_to_tables(&text, ParseFormat::Json) {
                    attach_extra_fields(&mut tables, &spec.extra_fields);
                    return Ok(tables);
                }
            }
            if let Some(text) = resp.body_text
                && let Ok(mut tables) = parse_json_to_tables(&text, ParseFormat::Json)
            {
                attach_extra_fields(&mut tables, &spec.extra_fields);
                return Ok(tables);
            }
            Ok(Vec::new())
        })
    }
}

const HTTP_SQL_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_HTTP_SQL_RESPONSE_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone, Debug)]
struct HttpSqlCollectorSpec {
    kind: HttpSqlKind,
    base_url: String,
    database: String,
    username: String,
    password: String,
    token: String,
    mode_sql: bool,
    sql: String,
    selected_tables: Vec<String>,
    max_rows: u32,
}

fn build_http_sql_base_url(
    obj: &serde_json::Map<String, Value>,
    cfg: &serde_json::Map<String, Value>,
    default_port: u16,
    default_path: &str,
    params: &HashMap<String, String>,
) -> Option<String> {
    let raw_ep = {
        let c = str_field(cfg, &["endpoint", "url"]);
        if c.is_empty() {
            str_field(obj, &["endpoint", "url"])
        } else {
            c
        }
    };
    let mut relative_path_override: Option<String> = None;
    if !raw_ep.is_empty() {
        let ep = interpolate_params(&raw_ep, params);
        let trimmed = ep.trim();
        if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
            return Some(trimmed.to_owned());
        }
        if trimmed.starts_with('/') {
            relative_path_override = Some(trimmed.to_owned());
        }
    }
    let effective_path = relative_path_override.as_deref().unwrap_or(default_path);
    let raw_host = interpolate_params(&str_field(cfg, &["host", "hostname"]), params);
    let host = raw_host.trim();
    if host.is_empty() {
        return None;
    }
    if host.starts_with("http://") || host.starts_with("https://") {
        let clean = host.trim_end_matches('/');
        return Some(if effective_path == "/" {
            format!("{clean}/")
        } else if clean.ends_with(effective_path) {
            clean.to_owned()
        } else {
            format!("{clean}{effective_path}")
        });
    }
    let port = u16_field(cfg, &["port"], default_port);
    let scheme = if bool_field(cfg, &["ssl"]) {
        "https"
    } else {
        "http"
    };
    let authority = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_owned()
    };
    Some(format!("{scheme}://{authority}:{port}{effective_path}"))
}

fn build_http_sql_spec(
    kind: HttpSqlKind,
    source: &Value,
    params: &HashMap<String, String>,
) -> Option<HttpSqlCollectorSpec> {
    let obj = source.as_object()?;
    let cfg = obj.get("config").and_then(Value::as_object).unwrap_or(obj);
    let (default_port, default_path) = match kind {
        HttpSqlKind::ClickHouse => (8123, "/"),
        HttpSqlKind::Tdengine => (6041, "/rest/sql"),
    };
    let base_url = build_http_sql_base_url(obj, cfg, default_port, default_path, params)?;
    let database = interpolate_params(&str_field(cfg, &["database", "db"]), params)
        .trim()
        .to_owned();
    let username = interpolate_params(&str_field(cfg, &["username", "user"]), params);
    let password = interpolate_params(&str_field(cfg, &["password", "pwd"]), params);
    let token = interpolate_params(&str_field(cfg, &["token"]), params)
        .trim()
        .to_owned();

    let table_sql = obj
        .get("tables")
        .and_then(Value::as_array)
        .and_then(|arr| {
            arr.iter().find_map(|t| {
                t.get("sql")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
        })
        .unwrap_or("")
        .to_owned();
    let raw_sql = {
        let c = str_field(cfg, &["sql", "query"]);
        if !c.is_empty() {
            c
        } else if !table_sql.is_empty() {
            table_sql
        } else {
            str_field(obj, &["sql"])
        }
    };
    let sql = interpolate_params(&raw_sql, params);

    let mut explicit_selected_tables = Vec::new();
    if let Some(arr) = cfg
        .get("selectedTables")
        .or_else(|| obj.get("selectedTables"))
        .and_then(Value::as_array)
    {
        for item in arr {
            if let Some(s) = item.as_str()
                && !s.trim().is_empty()
            {
                explicit_selected_tables.push(s.trim().to_owned());
            }
        }
    }

    let mode_str = str_field(cfg, &["mode"]).to_ascii_lowercase();
    let mode_sql = match mode_str.as_str() {
        "sql" => !sql.trim().is_empty(),
        "tables" => false,
        _ => !sql.trim().is_empty() && explicit_selected_tables.is_empty(),
    };

    let mut selected_tables = explicit_selected_tables;
    if !mode_sql
        && selected_tables.is_empty()
        && let Some(tables) = obj.get("tables").and_then(Value::as_array)
    {
        for t in tables {
            if let Some(name) = t
                .get("name")
                .or_else(|| t.get("id"))
                .and_then(Value::as_str)
                && !name.trim().is_empty()
            {
                selected_tables.push(name.trim().to_owned());
            }
        }
    }
    if !mode_sql && selected_tables.is_empty() {
        return None;
    }

    let max_rows = obj
        .get("maxRows")
        .or_else(|| cfg.get("maxRows"))
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(DEFAULT_MAX_ROWS)
        .clamp(1, 50_000);

    Some(HttpSqlCollectorSpec {
        kind,
        base_url,
        database,
        username,
        password,
        token,
        mode_sql,
        sql,
        selected_tables,
        max_rows,
    })
}

/// Validates HTTP-SQL queries (`ClickHouse` / `TDengine` / Bridge) using the shared strict SQL
/// lexer and dangerous-function/keyword guard from [`crate::data_db`] (`DEF-DATA-05`).
fn validate_readonly_http_sql(raw_sql: &str) -> Result<(), String> {
    let trimmed = raw_sql.trim();
    if trimmed.is_empty() {
        return Err("empty SQL query".to_owned());
    }
    validate_readonly_sql(trimmed, SqlDialect::HttpSql).map_err(|err| format!("{err:?}"))
}

/// Appends `FORMAT JSONCompact` to a ClickHouse SQL query only when its last top-level lexical
/// clause is not already `FORMAT <name>` (respecting string literals and comments, `DEF-DATA-05`).
fn append_clickhouse_format(raw_sql: &str) -> String {
    let cleaned = raw_sql.trim().trim_end_matches(';').trim();
    if cleaned.is_empty() {
        return String::new();
    }
    let bytes = cleaned.as_bytes();
    let mut words: Vec<(String, usize)> = Vec::new();
    let mut paren_depth = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if (b == b'-' && bytes.get(i + 1) == Some(&b'-')) || b == b'#' {
            i += if b == b'#' { 1 } else { 2 };
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if b == b'/' && bytes.get(i + 1) == Some(&b'*') {
            i += 2;
            let mut closed = false;
            while i + 1 < bytes.len() {
                if bytes[i] == b'*' && bytes[i + 1] == b'/' {
                    i += 2;
                    closed = true;
                    break;
                }
                i += 1;
            }
            if !closed {
                i = bytes.len();
            }
            continue;
        }
        if matches!(b, b'\'' | b'"' | b'`') {
            let quote = b;
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    i += 2;
                    continue;
                }
                if bytes[i] == quote {
                    if bytes.get(i + 1) == Some(&quote) {
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                i += 1;
            }
            words.push((String::new(), paren_depth));
            continue;
        }
        if b == b'(' {
            paren_depth += 1;
            i += 1;
            continue;
        }
        if b == b')' {
            paren_depth = paren_depth.saturating_sub(1);
            i += 1;
            continue;
        }
        if b.is_ascii_alphabetic() || b == b'_' {
            let start = i;
            i += 1;
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            let word = cleaned[start..i].to_ascii_uppercase();
            words.push((word, paren_depth));
            continue;
        }
        i += 1;
    }
    if words.len() >= 2
        && let (Some((prev, prev_depth)), Some((last, last_depth))) =
            (words.get(words.len() - 2), words.last())
        && *prev_depth == 0
        && *last_depth == 0
        && prev == "FORMAT"
        && !last.is_empty()
    {
        return cleaned.to_owned();
    }
    format!("{cleaned}\nFORMAT JSONCompact")
}

fn escape_backtick_ident(ident: &str) -> String {
    ident.replace('\\', "\\\\").replace('`', "``")
}

fn parse_clickhouse_json_response(raw_text: &str, table_name: &str) -> Result<ParsedTable, String> {
    let trimmed = raw_text.trim();
    if trimmed.is_empty() {
        return Ok(ParsedTable {
            sheets: None,
            active_sheet: Some(table_name.to_owned()),
            table_name: Some(table_name.to_owned()),
            columns: Vec::new(),
            rows: Vec::new(),
        });
    }
    if let Ok(val) = serde_json::from_str::<Value>(trimmed)
        && let Some(obj) = val.as_object()
    {
        if let Some(exc) = obj.get("exception").and_then(Value::as_str)
            && !exc.trim().is_empty()
        {
            return Err(exc.trim().to_owned());
        }
        if let Some(data_arr) = obj.get("data").and_then(Value::as_array) {
            let meta_cols: Vec<String> = obj
                .get("meta")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| m.get("name").and_then(Value::as_str).map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default();
            let mut rows = Vec::with_capacity(data_arr.len());
            let mut cols = meta_cols.clone();
            for entry in data_arr {
                if let Some(vals) = entry.as_array() {
                    let mut map = Map::new();
                    let col_count = cols.len().max(vals.len());
                    while cols.len() < col_count {
                        cols.push(format!("col_{}", cols.len() + 1));
                    }
                    for (idx, col_name) in cols.iter().enumerate() {
                        map.insert(
                            col_name.clone(),
                            vals.get(idx).cloned().unwrap_or(Value::Null),
                        );
                    }
                    rows.push(Value::Object(map));
                } else if let Some(row_obj) = entry.as_object() {
                    for k in row_obj.keys() {
                        if !cols.contains(k) {
                            cols.push(k.clone());
                        }
                    }
                    rows.push(Value::Object(row_obj.clone()));
                }
            }
            return Ok(ParsedTable {
                sheets: None,
                active_sheet: Some(table_name.to_owned()),
                table_name: Some(table_name.to_owned()),
                columns: cols,
                rows,
            });
        }
    }
    // NDJSON (`JSONEachRow`) fallback
    let lines: Vec<&str> = trimmed
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    if !lines.is_empty() && lines.iter().all(|l| l.starts_with('{')) {
        let mut cols: Vec<String> = Vec::new();
        let mut rows: Vec<Value> = Vec::new();
        for line in lines {
            if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(line) {
                for k in obj.keys() {
                    if !cols.contains(k) {
                        cols.push(k.clone());
                    }
                }
                rows.push(Value::Object(obj));
            }
        }
        if !rows.is_empty() {
            return Ok(ParsedTable {
                sheets: None,
                active_sheet: Some(table_name.to_owned()),
                table_name: Some(table_name.to_owned()),
                columns: cols,
                rows,
            });
        }
    }
    if trimmed.contains("DB::Exception:") || trimmed.starts_with("Code:") {
        return Err(trimmed.to_owned());
    }
    if let Ok(mut tables) = parse_json_to_tables(trimmed, ParseFormat::Json)
        && !tables.is_empty()
    {
        let mut first = tables.swap_remove(0);
        first.table_name = Some(table_name.to_owned());
        first.active_sheet = Some(table_name.to_owned());
        return Ok(first);
    }
    Ok(ParsedTable {
        sheets: None,
        active_sheet: Some(table_name.to_owned()),
        table_name: Some(table_name.to_owned()),
        columns: Vec::new(),
        rows: Vec::new(),
    })
}

fn parse_tdengine_json_response(raw_text: &str, table_name: &str) -> Result<ParsedTable, String> {
    let trimmed = raw_text.trim();
    if trimmed.is_empty() {
        return Ok(ParsedTable {
            sheets: None,
            active_sheet: Some(table_name.to_owned()),
            table_name: Some(table_name.to_owned()),
            columns: Vec::new(),
            rows: Vec::new(),
        });
    }
    let val: Value =
        serde_json::from_str(trimmed).map_err(|err| format!("TDengine JSON parse error: {err}"))?;
    let Some(obj) = val.as_object() else {
        return Err("TDengine response is not a JSON object".to_owned());
    };
    let code_err = obj
        .get("code")
        .and_then(Value::as_i64)
        .is_some_and(|c| c != 0);
    let status_err = obj.get("status").and_then(Value::as_str) == Some("error");
    if code_err || status_err {
        let desc = str_field(obj, &["desc", "message"]);
        return Err(if desc.is_empty() {
            format!(
                "TDengine query failed (code={})",
                obj.get("code").unwrap_or(&Value::Null)
            )
        } else {
            desc
        });
    }
    let mut cols: Vec<String> = if let Some(meta) = obj.get("column_meta").and_then(Value::as_array)
    {
        meta.iter()
            .filter_map(|m| {
                m.as_array()
                    .and_then(|a| a.first())
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            })
            .collect()
    } else if let Some(head) = obj.get("head").and_then(Value::as_array) {
        head.iter()
            .filter_map(|h| h.as_str().map(str::to_owned))
            .collect()
    } else {
        Vec::new()
    };
    let data_arr = obj
        .get("data")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let mut rows = Vec::with_capacity(data_arr.len());
    for entry in data_arr {
        if let Some(row_obj) = entry.as_object() {
            for k in row_obj.keys() {
                if !cols.contains(k) {
                    cols.push(k.clone());
                }
            }
            rows.push(Value::Object(row_obj.clone()));
        } else if let Some(vals) = entry.as_array() {
            let col_count = cols.len().max(vals.len());
            while cols.len() < col_count {
                cols.push(format!("col_{}", cols.len() + 1));
            }
            let mut map = Map::new();
            for (idx, col_name) in cols.iter().enumerate() {
                map.insert(
                    col_name.clone(),
                    vals.get(idx).cloned().unwrap_or(Value::Null),
                );
            }
            rows.push(Value::Object(map));
        }
    }
    Ok(ParsedTable {
        sheets: None,
        active_sheet: Some(table_name.to_owned()),
        table_name: Some(table_name.to_owned()),
        columns: cols,
        rows,
    })
}

async fn execute_http_sql_post(
    cfg: &DataDbConfig,
    raw_url: &str,
    auth_header: Option<&str>,
    sql_body: &str,
) -> Result<(u16, String), String> {
    let parsed = url::Url::parse(raw_url).map_err(|err| format!("invalid HTTP-SQL URL: {err}"))?;
    let is_https = match parsed.scheme() {
        "http" => false,
        "https" => true,
        other => return Err(format!("unsupported HTTP-SQL scheme '{other}'")),
    };
    let host_raw = parsed
        .host_str()
        .ok_or_else(|| "HTTP-SQL URL missing host".to_owned())?;
    let port = parsed
        .port_or_known_default()
        .ok_or_else(|| "HTTP-SQL URL missing port".to_owned())?;
    let addrs = cfg
        .validate_and_resolve(host_raw, port)
        .await
        .map_err(|err| format!("HTTP-SQL host check failed: {err:?}"))?;
    let default_port = if is_https { 443 } else { 80 };
    let host_header = if port == default_port {
        host_raw.to_owned()
    } else {
        format!("{host_raw}:{port}")
    };
    let path_and_query = match parsed.query() {
        Some(q) => format!("{}?{q}", parsed.path()),
        None => parsed.path().to_owned(),
    };
    let uri = path_and_query
        .parse::<Uri>()
        .map_err(|err| format!("invalid HTTP-SQL URI: {err}"))?;
    let mut req_builder = HttpRequest::builder()
        .method(Method::POST)
        .uri(uri)
        .header(http::header::HOST, host_header)
        .header(http::header::CONNECTION, "close")
        .header(http::header::CONTENT_TYPE, "text/plain; charset=utf-8");
    if let Some(auth) = auth_header {
        req_builder = req_builder.header(http::header::AUTHORIZATION, auth);
    }
    let request = req_builder
        .body(Full::new(Bytes::from(sql_body.to_owned())))
        .map_err(|err| format!("failed to build HTTP-SQL request: {err}"))?;

    let sni_name = host_raw.trim_matches(['[', ']']).to_owned();
    let response = tokio::time::timeout(HTTP_SQL_TIMEOUT, async {
        let tcp = connect_pinned_tcp(&addrs)
            .await
            .map_err(|err| format!("HTTP-SQL TCP connect failed: {err:?}"))?;
        if is_https {
            let connector =
                tls_connector().map_err(|err| format!("HTTP-SQL TLS config failed: {err:?}"))?;
            let server_name = ServerName::try_from(sni_name)
                .map_err(|err| format!("invalid HTTP-SQL TLS SNI: {err}"))?;
            let tls_stream = connector
                .connect(server_name, tcp)
                .await
                .map_err(|err| format!("HTTP-SQL TLS handshake failed: {err}"))?;
            send_http1(tls_stream, request)
                .await
                .map_err(|err| format!("HTTP-SQL HTTPS request failed: {err:?}"))
        } else {
            send_http1(tcp, request)
                .await
                .map_err(|err| format!("HTTP-SQL HTTP request failed: {err:?}"))
        }
    })
    .await
    .map_err(|_| "HTTP-SQL request timed out".to_owned())??;

    let status = response.status().as_u16();
    let mut body_stream = response.into_body();
    let mut collected = Vec::new();
    while let Some(frame_res) = body_stream.frame().await {
        let frame = frame_res.map_err(|err| format!("HTTP-SQL body read error: {err}"))?;
        if let Some(chunk) = frame.data_ref() {
            if chunk.len() > MAX_HTTP_SQL_RESPONSE_BYTES.saturating_sub(collected.len()) {
                return Err("HTTP-SQL response exceeds 16 MB limit".to_owned());
            }
            collected.extend_from_slice(chunk);
        }
    }
    let text = String::from_utf8_lossy(&collected).into_owned();
    Ok((status, text))
}

struct HttpSqlCollectorFetcher {
    cfg: DataDbConfig,
    spec: HttpSqlCollectorSpec,
}

impl HttpSqlCollectorFetcher {
    async fn run_single_sql(&self, sql: &str, table_name: &str) -> Result<ParsedTable, String> {
        validate_readonly_http_sql(sql)?;
        match self.spec.kind {
            HttpSqlKind::ClickHouse => {
                let mut url = url::Url::parse(&self.spec.base_url)
                    .map_err(|err| format!("invalid ClickHouse URL: {err}"))?;
                if !self.spec.database.is_empty()
                    && !url.query_pairs().any(|(k, _)| k == "database")
                {
                    url.query_pairs_mut()
                        .append_pair("database", &self.spec.database);
                }
                let auth_header =
                    if !self.spec.username.is_empty() || !self.spec.password.is_empty() {
                        let user = if self.spec.username.is_empty() {
                            "default"
                        } else {
                            self.spec.username.as_str()
                        };
                        let b64 = base64::engine::general_purpose::STANDARD
                            .encode(format!("{user}:{}", self.spec.password));
                        Some(format!("Basic {b64}"))
                    } else {
                        None
                    };
                let body = append_clickhouse_format(sql);
                let (status, text) =
                    execute_http_sql_post(&self.cfg, url.as_str(), auth_header.as_deref(), &body)
                        .await?;
                if status >= 400 {
                    return Err(format!("ClickHouse HTTP {status}: {}", text.trim()));
                }
                parse_clickhouse_json_response(&text, table_name)
            }
            HttpSqlKind::Tdengine => {
                let mut url = self.spec.base_url.clone();
                if !self.spec.database.is_empty() {
                    let trimmed = url.trim_end_matches('/');
                    if trimmed.to_ascii_lowercase().ends_with("/rest/sql") {
                        let encoded_db: String =
                            url::form_urlencoded::byte_serialize(self.spec.database.as_bytes())
                                .collect();
                        url = format!("{trimmed}/{encoded_db}");
                    }
                }
                let auth_header = if !self.spec.token.is_empty() {
                    format!("Taosd {}", self.spec.token)
                } else {
                    let user = if self.spec.username.is_empty() {
                        "root"
                    } else {
                        self.spec.username.as_str()
                    };
                    let b64 = base64::engine::general_purpose::STANDARD
                        .encode(format!("{user}:{}", self.spec.password));
                    format!("Basic {b64}")
                };
                let clean_sql = sql.trim().trim_end_matches(';').trim();
                let (status, text) =
                    execute_http_sql_post(&self.cfg, &url, Some(&auth_header), clean_sql).await?;
                if status >= 400 {
                    return Err(format!("TDengine HTTP {status}: {}", text.trim()));
                }
                parse_tdengine_json_response(&text, table_name)
            }
        }
    }
}

impl CollectorFetcher for HttpSqlCollectorFetcher {
    fn fetch(&self) -> CollectorFetchFuture<'_> {
        let cfg = self.cfg.clone();
        let spec = self.spec.clone();
        Box::pin(async move {
            let helper = HttpSqlCollectorFetcher { cfg, spec };
            if helper.spec.mode_sql {
                let tbl = helper
                    .run_single_sql(&helper.spec.sql, "sql_result")
                    .await?;
                return Ok(vec![tbl]);
            }
            let mut out = Vec::with_capacity(helper.spec.selected_tables.len());
            for tbl_name in &helper.spec.selected_tables {
                let safe_tbl = escape_backtick_ident(tbl_name);
                let sql = if helper.spec.kind == HttpSqlKind::ClickHouse
                    && !helper.spec.database.is_empty()
                {
                    let safe_db = escape_backtick_ident(&helper.spec.database);
                    format!(
                        "SELECT * FROM `{safe_db}`.`{safe_tbl}` LIMIT {}",
                        helper.spec.max_rows
                    )
                } else {
                    format!("SELECT * FROM `{safe_tbl}` LIMIT {}", helper.spec.max_rows)
                };
                let tbl = helper.run_single_sql(&sql, tbl_name).await?;
                out.push(tbl);
            }
            Ok(out)
        })
    }
}

const WS_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const WS_RECONNECT_BASE: Duration = Duration::from_millis(500);
const WS_RECONNECT_MAX: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WsMode {
    Push,
    Pull,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct WsPullTarget {
    table_name: String,
    event_name: String,
    event_params: String,
    explicit_event_name: bool,
}

#[derive(Clone)]
struct UpstreamWsSpec {
    url: String,
    headers: HashMap<String, String>,
    auth: Option<ProxyAuth>,
    subprotocol: Option<String>,
    subscribe_message: Option<String>,
    socketio_v4: bool,
    socketio_namespace: Option<String>,
    socketio_event: Option<String>,
    ws_mode: WsMode,
    pull_targets: Vec<WsPullTarget>,
    pull_interval: Duration,
    patch_mode: df_wire::TablePatchMode,
}

fn normalize_ws_url(raw: &str, socketio_v4: bool) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let converted = if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("ws://{rest}")
    } else if trimmed.starts_with("ws://") || trimmed.starts_with("wss://") {
        trimmed.to_owned()
    } else {
        return None;
    };
    let mut parsed = url::Url::parse(&converted).ok()?;
    if socketio_v4 {
        let path = parsed.path().to_owned();
        if !path.contains("socket.io") {
            let trimmed_path = path.trim_end_matches('/');
            parsed.set_path(&format!("{trimmed_path}/socket.io/"));
        }
        let has_eio = parsed.query_pairs().any(|(k, _)| k == "EIO");
        let has_transport = parsed.query_pairs().any(|(k, _)| k == "transport");
        if !has_eio || !has_transport {
            let mut qp = parsed.query_pairs_mut();
            if !has_eio {
                qp.append_pair("EIO", "4");
            }
            if !has_transport {
                qp.append_pair("transport", "websocket");
            }
        }
    }
    Some(parsed.to_string())
}

fn extract_subprotocol_header(
    obj: &serde_json::Map<String, Value>,
    cfg: Option<&serde_json::Map<String, Value>>,
) -> Option<String> {
    let parse_val = |v: &Value| -> Option<String> {
        match v {
            Value::String(s) => {
                let parts: Vec<&str> = s
                    .split(',')
                    .map(str::trim)
                    .filter(|p| !p.is_empty())
                    .collect();
                (!parts.is_empty()).then(|| parts.join(", "))
            }
            Value::Array(arr) => {
                let parts: Vec<&str> = arr
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|p| !p.is_empty())
                    .collect();
                (!parts.is_empty()).then(|| parts.join(", "))
            }
            _ => None,
        }
    };
    for key in ["subprotocol", "subProtocol", "protocols"] {
        if let Some(v) = obj.get(key)
            && let Some(parsed) = parse_val(v)
        {
            return Some(parsed);
        }
        if let Some(c) = cfg
            && let Some(v) = c.get(key)
            && let Some(parsed) = parse_val(v)
        {
            return Some(parsed);
        }
    }
    None
}

fn parse_event_params_value(raw: &str) -> Value {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Value::Object(Map::new());
    }
    if trimmed.starts_with('{')
        && let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(trimmed)
    {
        let mut out = Map::new();
        for (k, v) in obj {
            let s = match v {
                Value::Null => String::new(),
                Value::String(s) => s,
                other => other.to_string(),
            };
            out.insert(k, Value::String(s));
        }
        return Value::Object(out);
    }
    let mut out = Map::new();
    for (k, v) in url::form_urlencoded::parse(trimmed.as_bytes()) {
        out.insert(k.into_owned(), Value::String(v.into_owned()));
    }
    Value::Object(out)
}

fn build_ws_spec(
    source: &Value,
    source_type: &str,
    params: &HashMap<String, String>,
    pull_interval: Duration,
) -> Option<UpstreamWsSpec> {
    let obj = source.as_object()?;
    let cfg = obj.get("config").and_then(Value::as_object);
    let raw_url = {
        let ep = str_field(obj, &["endpoint", "url", "wsUrl"]);
        if ep.is_empty() {
            cfg.map(|c| str_field(c, &["endpoint", "url", "wsUrl"]))
                .unwrap_or_default()
        } else {
            ep
        }
    };
    if raw_url.is_empty() {
        return None;
    }
    let vars = build_merged_vars(source, params);
    let interpolated = interpolate_template_with_pools(&raw_url, &vars, params, true);
    let protocol_hint = {
        let top = str_field(obj, &["protocol", "wsProtocol", "mode"]);
        if top.is_empty() {
            cfg.map(|c| str_field(c, &["protocol", "wsProtocol", "mode"]))
                .unwrap_or_default()
        } else {
            top
        }
    }
    .to_ascii_lowercase();
    let socketio_v4 = matches!(source_type, "socketio" | "socket.io")
        || matches!(
            protocol_hint.as_str(),
            "socketio" | "socket.io" | "socketio-v4"
        )
        || interpolated.contains("socket.io");

    let url = normalize_ws_url(&interpolated, socketio_v4)?;
    // DEF-DATA-16: interpolate headers, auth, namespace, and eventName with params & variables
    let mut headers = extract_string_map(
        obj.get("headers")
            .or_else(|| cfg.and_then(|c| c.get("headers"))),
    );
    for value in headers.values_mut() {
        *value = interpolate_template_with_pools(value, &vars, params, false);
    }
    let auth = parse_auth(obj.get("auth").or_else(|| cfg.and_then(|c| c.get("auth"))))
        .map(|a| interpolate_auth_with_pools(a, &vars, params));
    let subprotocol = extract_subprotocol_header(obj, cfg);
    let subscribe_message = obj
        .get("subscribeMessage")
        .or_else(|| cfg.and_then(|c| c.get("subscribeMessage")))
        .and_then(|val| match val {
            Value::String(s) if !s.trim().is_empty() => {
                Some(interpolate_template_with_pools(s, &vars, params, false))
            }
            Value::Object(_) | Value::Array(_) => Some(interpolate_template_with_pools(
                &val.to_string(),
                &vars,
                params,
                false,
            )),
            _ => None,
        });
    let socketio_namespace = {
        let raw = cfg
            .map(|c| str_field(c, &["namespace"]))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| str_field(obj, &["namespace"]));
        let interp = interpolate_template_with_pools(&raw, &vars, params, false);
        (!interp.is_empty() && interp != "/").then_some(interp)
    };
    let socketio_event = {
        let raw = cfg
            .map(|c| str_field(c, &["event", "eventName"]))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| str_field(obj, &["event", "eventName"]));
        let interp = interpolate_template_with_pools(&raw, &vars, params, false);
        (!interp.is_empty()).then_some(interp)
    };
    let cfg_event_params = cfg
        .map(|c| str_field(c, &["eventParams"]))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| str_field(obj, &["eventParams"]));

    let ws_mode_raw = cfg
        .map(|c| str_field(c, &["wsMode"]))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| str_field(obj, &["wsMode"]))
        .to_ascii_lowercase();
    // Align with Editor default (`cfg.wsMode === "push" ? "push" : "pull"`), while keeping
    // legacy Push specs with an explicit `subscribeMessage` and no `wsMode` in Push mode.
    let ws_mode = match ws_mode_raw.as_str() {
        "push" => WsMode::Push,
        "pull" => WsMode::Pull,
        _ if subscribe_message.is_some() => WsMode::Push,
        _ => WsMode::Pull,
    };

    let mut pull_targets = Vec::new();
    if let Some(tables) = obj.get("tables").and_then(Value::as_array) {
        for tbl in tables {
            let Some(t_obj) = tbl.as_object() else {
                continue;
            };
            let table_name = {
                let n = str_field(t_obj, &["name", "id"]);
                if n.is_empty() { "table".to_owned() } else { n }
            };
            let explicit_ev = interpolate_template_with_pools(
                &str_field(t_obj, &["eventName"]),
                &vars,
                params,
                false,
            );
            let explicit_event_name = !explicit_ev.is_empty();
            let event_name = if explicit_event_name {
                explicit_ev
            } else if let Some(ev) = socketio_event.as_ref() {
                ev.clone()
            } else if socketio_v4 {
                table_name.clone()
            } else {
                String::new()
            };
            let raw_params = {
                let tp = str_field(t_obj, &["eventParams"]);
                if tp.is_empty() {
                    cfg_event_params.clone()
                } else {
                    tp
                }
            };
            let event_params = interpolate_template_with_pools(&raw_params, &vars, params, false);
            pull_targets.push(WsPullTarget {
                table_name,
                event_name,
                event_params,
                explicit_event_name,
            });
        }
    }
    if pull_targets.is_empty() && ws_mode == WsMode::Pull {
        let ev = socketio_event.clone().unwrap_or_else(|| {
            if socketio_v4 {
                "table".to_owned()
            } else {
                String::new()
            }
        });
        let event_params = interpolate_template_with_pools(&cfg_event_params, &vars, params, false);
        if !ev.is_empty() || !event_params.is_empty() {
            pull_targets.push(WsPullTarget {
                table_name: if ev.is_empty() {
                    "table".to_owned()
                } else {
                    ev.clone()
                },
                event_name: ev,
                event_params,
                explicit_event_name: socketio_event.is_some(),
            });
        }
    }

    let patch_mode_raw = {
        let raw = cfg
            .map(|c| str_field(c, &["patchMode", "streamMode"]))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| str_field(obj, &["patchMode", "streamMode"]));
        raw.to_ascii_lowercase()
    };
    let patch_mode = if patch_mode_raw == "append" {
        df_wire::TablePatchMode::Append
    } else {
        df_wire::TablePatchMode::Snapshot
    };

    Some(UpstreamWsSpec {
        url,
        headers,
        auth,
        subprotocol,
        subscribe_message,
        socketio_v4,
        socketio_namespace,
        socketio_event,
        ws_mode,
        pull_targets,
        pull_interval,
        patch_mode,
    })
}

/// Server-side upstream WebSocket / Socket.IO v4 collector maintaining a single SSRF-verified
/// connection per `CollectorKey` and fanning out `ColumnarTableFrame` updates to all viewers.
pub(crate) struct UpstreamWsCollector {
    cfg: DataProxyConfig,
    spec: UpstreamWsSpec,
}

impl CollectorStreamRunner for UpstreamWsCollector {
    fn run(
        &self,
        mut ctx: CollectorEmitContext,
        mut cancel_rx: watch::Receiver<bool>,
    ) -> CollectorStreamFuture<'_> {
        let cfg = self.cfg.clone();
        let spec = self.spec.clone();
        Box::pin(async move {
            let mut attempt = 0_u32;
            while !*cancel_rx.borrow() {
                match run_upstream_ws_once(&cfg, &spec, &mut ctx, &mut cancel_rx).await {
                    Ok(received_any) => {
                        if received_any {
                            attempt = 0;
                        }
                    }
                    Err(err) => {
                        tracing::warn!(
                            source_id = %ctx.source_id(),
                            error = %err,
                            "upstream WS collector connection error"
                        );
                    }
                }
                if *cancel_rx.borrow() {
                    break;
                }
                attempt = attempt.saturating_add(1);
                let shift = attempt.saturating_sub(1).min(5);
                let delay = WS_RECONNECT_BASE
                    .saturating_mul(1_u32 << shift)
                    .min(WS_RECONNECT_MAX);
                tokio::select! {
                    _ = tokio::time::sleep(delay) => {}
                    res = cancel_rx.changed() => {
                        if res.is_err() || *cancel_rx.borrow() {
                            break;
                        }
                    }
                }
            }
        })
    }
}

fn build_ws_handshake_request(
    spec: &UpstreamWsSpec,
    host_header: &str,
) -> Result<Request<()>, String> {
    let mut builder = Request::builder()
        .uri(spec.url.as_str())
        .header("Host", host_header)
        .header("Connection", "Upgrade")
        .header("Upgrade", "websocket")
        .header("Sec-WebSocket-Version", "13")
        .header(
            "Sec-WebSocket-Key",
            tokio_tungstenite::tungstenite::handshake::client::generate_key(),
        );
    if let Some(proto) = spec.subprotocol.as_deref() {
        builder = builder.header("Sec-WebSocket-Protocol", proto);
    }
    let has_auth_override = matches!(
        &spec.auth,
        Some(ProxyAuth::Bearer { .. } | ProxyAuth::Basic { .. })
    );
    let api_key_header_lower = match &spec.auth {
        Some(ProxyAuth::ApiKey { header, .. }) => Some(header.to_ascii_lowercase()),
        _ => None,
    };
    for (k, v) in &spec.headers {
        let lower = k.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "host"
                | "connection"
                | "upgrade"
                | "sec-websocket-key"
                | "sec-websocket-version"
                | "sec-websocket-accept"
        ) || (spec.subprotocol.is_some() && lower == "sec-websocket-protocol")
            || (has_auth_override && lower == "authorization")
            || api_key_header_lower.as_deref() == Some(lower.as_str())
        {
            continue;
        }
        builder = builder.header(k.as_str(), v.as_str());
    }
    if let Some(auth) = &spec.auth {
        match auth {
            ProxyAuth::Bearer { token } => {
                builder = builder.header("Authorization", format!("Bearer {token}"));
            }
            ProxyAuth::Basic { username, password } => {
                let b64 = base64::engine::general_purpose::STANDARD
                    .encode(format!("{username}:{password}"));
                builder = builder.header("Authorization", format!("Basic {b64}"));
            }
            ProxyAuth::ApiKey { header, value } => {
                builder = builder.header(header.as_str(), value.as_str());
            }
            ProxyAuth::None => {}
        }
    }
    builder
        .body(())
        .map_err(|err| format!("failed to construct WS handshake request: {err}"))
}

async fn run_upstream_ws_once(
    cfg: &DataProxyConfig,
    spec: &UpstreamWsSpec,
    ctx: &mut CollectorEmitContext,
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<bool, String> {
    let parsed_url =
        url::Url::parse(&spec.url).map_err(|err| format!("invalid upstream WS URL: {err}"))?;
    let (addrs, host_header, sni_name, is_tls) = validate_and_resolve_ws(&parsed_url, cfg)
        .await
        .map_err(|err| format!("upstream WS SSRF check failed: {err:?}"))?;
    let req = build_ws_handshake_request(spec, &host_header)?;

    let tcp = tokio::select! {
        res = tokio::time::timeout(WS_CONNECT_TIMEOUT, connect_pinned_tcp(&addrs)) => {
            res.map_err(|_| "upstream WS TCP connect timeout".to_owned())?
                .map_err(|err| format!("upstream WS TCP connect failed: {err}"))?
        }
        changed = cancel_rx.changed() => {
            if changed.is_err() || *cancel_rx.borrow() {
                return Ok(false);
            }
            return Ok(false);
        }
    };

    if is_tls {
        let connector =
            tls_connector_for_config(cfg).map_err(|err| format!("TLS config failed: {err:?}"))?;
        let server_name =
            ServerName::try_from(sni_name).map_err(|err| format!("invalid TLS SNI name: {err}"))?;
        let tls_stream = tokio::select! {
            res = tokio::time::timeout(WS_CONNECT_TIMEOUT, connector.connect(server_name, tcp)) => {
                res.map_err(|_| "upstream WSS TLS handshake timeout".to_owned())?
                    .map_err(|err| format!("upstream WSS TLS handshake failed: {err}"))?
            }
            _ = cancel_rx.changed() => return Ok(false),
        };
        let (ws, _) = tokio::select! {
            res = tokio::time::timeout(WS_CONNECT_TIMEOUT, client_async(req, tls_stream)) => {
                res.map_err(|_| "upstream WSS upgrade timeout".to_owned())?
                    .map_err(|err| format!("upstream WSS upgrade failed: {err}"))?
            }
            _ = cancel_rx.changed() => return Ok(false),
        };
        pump_upstream_ws_stream(ws, spec, ctx, cancel_rx).await
    } else {
        let (ws, _) = tokio::select! {
            res = tokio::time::timeout(WS_CONNECT_TIMEOUT, client_async(req, tcp)) => {
                res.map_err(|_| "upstream WS upgrade timeout".to_owned())?
                    .map_err(|err| format!("upstream WS upgrade failed: {err}"))?
            }
            _ = cancel_rx.changed() => return Ok(false),
        };
        pump_upstream_ws_stream(ws, spec, ctx, cancel_rx).await
    }
}

fn build_ws_pull_frames(spec: &UpstreamWsSpec) -> Vec<String> {
    if spec.ws_mode != WsMode::Pull {
        return Vec::new();
    }
    let mut frames = Vec::new();
    if spec.socketio_v4 {
        let ns_prefix = match spec.socketio_namespace.as_deref() {
            Some(ns) => {
                let norm = if ns.starts_with('/') {
                    ns.to_owned()
                } else {
                    format!("/{ns}")
                };
                format!("42{norm},")
            }
            None => "42".to_owned(),
        };
        if spec.pull_targets.is_empty() {
            let ev = spec.socketio_event.as_deref().unwrap_or("table");
            let payload = serde_json::json!([ev, {}]);
            frames.push(format!("{ns_prefix}{payload}"));
        } else {
            for target in &spec.pull_targets {
                let ev = if target.event_name.is_empty() {
                    "table"
                } else {
                    target.event_name.as_str()
                };
                let params_val = parse_event_params_value(&target.event_params);
                let payload = serde_json::json!([ev, params_val]);
                frames.push(format!("{ns_prefix}{payload}"));
            }
        }
    } else {
        for target in &spec.pull_targets {
            if target.event_name.is_empty() && target.event_params.is_empty() {
                continue;
            }
            let mut obj = Map::new();
            if !target.event_name.is_empty() {
                obj.insert("event".to_owned(), Value::String(target.event_name.clone()));
            }
            obj.insert(
                "params".to_owned(),
                parse_event_params_value(&target.event_params),
            );
            frames.push(Value::Object(obj).to_string());
        }
    }
    frames
}

fn is_socketio_v4_connect_ack(frame: &str, expected_namespace: Option<&str>) -> bool {
    let Some(rest) = frame.strip_prefix("40") else {
        return false;
    };
    match expected_namespace {
        None => rest.is_empty() || rest.starts_with('{'),
        Some(expected_ns) => {
            let norm_expected = expected_ns.trim_start_matches('/');
            let ns_part = rest
                .split(',')
                .next()
                .unwrap_or("")
                .trim()
                .trim_start_matches('/');
            ns_part == norm_expected
        }
    }
}

async fn pump_upstream_ws_stream<S>(
    ws: tokio_tungstenite::WebSocketStream<S>,
    spec: &UpstreamWsSpec,
    ctx: &mut CollectorEmitContext,
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<bool, String>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let (mut sink, mut stream) = ws.split();
    let pull_frames = build_ws_pull_frames(spec);
    let mut pull_active = false;
    let mut pull_timer = tokio::time::interval(spec.pull_interval.max(Duration::from_millis(250)));
    pull_timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    // Consume the immediate tick so periodic pulls fire after the initial pull.
    pull_timer.tick().await;

    if !spec.socketio_v4 {
        if let Some(sub_msg) = spec.subscribe_message.as_deref()
            && sink.send(Message::Text(sub_msg.into())).await.is_err()
        {
            return Ok(false);
        }
        if !pull_frames.is_empty() {
            for frame in &pull_frames {
                if sink
                    .send(Message::Text(frame.clone().into()))
                    .await
                    .is_err()
                {
                    return Ok(false);
                }
            }
            pull_active = true;
            pull_timer.reset();
        }
    }

    let mut socketio_connected = false;
    let mut received_any = false;
    loop {
        tokio::select! {
            changed = cancel_rx.changed() => {
                if changed.is_err() || *cancel_rx.borrow() {
                    let _ = sink.send(Message::Close(None)).await;
                    break;
                }
            }
            _ = pull_timer.tick(), if pull_active && !pull_frames.is_empty() => {
                for frame in &pull_frames {
                    if sink.send(Message::Text(frame.clone().into())).await.is_err() {
                        return Ok(received_any);
                    }
                }
            }
            maybe_msg = stream.next() => {
                match maybe_msg {
                    Some(Ok(Message::Text(text))) => {
                        received_any = true;
                        let s = text.as_str();
                        if spec.socketio_v4 {
                            if s.starts_with('0') {
                                let ns_connect = match spec.socketio_namespace.as_deref() {
                                    Some(ns) => {
                                        let norm = if ns.starts_with('/') { ns.to_owned() } else { format!("/{ns}") };
                                        format!("40{norm},")
                                    }
                                    None => "40".to_owned(),
                                };
                                if sink.send(Message::Text(ns_connect.into())).await.is_err() {
                                    break;
                                }
                                continue;
                            }
                            if is_socketio_v4_connect_ack(s, spec.socketio_namespace.as_deref()) {
                                if !socketio_connected {
                                    socketio_connected = true;
                                    if let Some(sub_msg) = spec.subscribe_message.as_deref()
                                        && sink.send(Message::Text(sub_msg.into())).await.is_err()
                                    {
                                        break;
                                    }
                                    if !pull_frames.is_empty() {
                                        for frame in &pull_frames {
                                            if sink.send(Message::Text(frame.clone().into())).await.is_err() {
                                                return Ok(received_any);
                                            }
                                        }
                                        pull_active = true;
                                        pull_timer.reset();
                                    }
                                }
                                continue;
                            }
                            if s == "2" {
                                if sink.send(Message::Text("3".into())).await.is_err() {
                                    break;
                                }
                                continue;
                            }
                            if let Some((event_name, payload_json)) = extract_socketio_v4_event_payload(
                                s,
                                spec.socketio_namespace.as_deref(),
                                spec.socketio_event.as_deref(),
                                spec.ws_mode,
                                &spec.pull_targets,
                            ) && let Ok(mut tables) = parse_json_to_tables(&payload_json, ParseFormat::Json)
                                && !tables.is_empty()
                            {
                                let matched_table_name = spec
                                    .pull_targets
                                    .iter()
                                    .find(|t| t.event_name == event_name || t.table_name == event_name)
                                    .map(|t| t.table_name.as_str())
                                    .unwrap_or(event_name.as_str());
                                if tables.len() == 1 {
                                    tables[0].table_name = Some(matched_table_name.to_owned());
                                    tables[0].active_sheet = Some(matched_table_name.to_owned());
                                }
                                ctx.emit_tables(&tables, spec.patch_mode);
                            }
                        } else if let Ok(tables) = parse_json_to_tables(s, ParseFormat::Json)
                            && !tables.is_empty()
                        {
                            ctx.emit_tables(&tables, spec.patch_mode);
                        }
                    }
                    Some(Ok(Message::Binary(bin))) => {
                        received_any = true;
                        if bin.len() >= 8 && &bin[4..8] == b"DTDF" {
                            ctx.emit_raw_dtdf_columnar(bin);
                        } else if let Ok((_, body)) = decode_dtrt_frame(&bin)
                            && body.len() >= 8
                            && &body[4..8] == b"DTDF"
                        {
                            ctx.emit_raw_dtdf_columnar(Bytes::from(body.into_owned()));
                        } else if let Ok(text) = std::str::from_utf8(&bin)
                            && let Ok(tables) = parse_json_to_tables(text, ParseFormat::Json)
                            && !tables.is_empty()
                        {
                            ctx.emit_tables(&tables, spec.patch_mode);
                        }
                    }
                    Some(Ok(Message::Ping(p))) => {
                        if sink.send(Message::Pong(p)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(_)) => {}
                    Some(Err(err)) => return Err(format!("upstream WS read error: {err}")),
                }
            }
        }
    }
    Ok(received_any)
}

/// Parses Socket.IO v4 EVENT packet (`42["event", payload]` or `42/ns,["event", payload]`).
fn extract_socketio_v4_event_payload(
    frame: &str,
    expected_namespace: Option<&str>,
    expected_event: Option<&str>,
    ws_mode: WsMode,
    pull_targets: &[WsPullTarget],
) -> Option<(String, String)> {
    let rest = frame.strip_prefix("42")?;
    let json_start = rest.find('[')?;
    let prefix = &rest[..json_start];
    let packet_ns = if let Some(comma) = prefix.find(',') {
        let raw_ns = prefix[..comma].trim();
        (!raw_ns.is_empty()).then_some(raw_ns)
    } else {
        None
    };
    if let Some(expected_ns) = expected_namespace {
        let norm_expected = expected_ns.trim_start_matches('/');
        let norm_actual = packet_ns.unwrap_or("").trim_start_matches('/');
        if norm_actual != norm_expected {
            return None;
        }
    }
    let arr: Value = serde_json::from_str(&rest[json_start..]).ok()?;
    let items = arr.as_array()?;
    let event_name = items.first()?.as_str()?;
    let filter_events: Vec<&str> = pull_targets
        .iter()
        .filter(|t| t.explicit_event_name || ws_mode == WsMode::Pull)
        .map(|t| t.event_name.as_str())
        .filter(|e| !e.is_empty())
        .collect();
    if !filter_events.is_empty() {
        let matches_target = filter_events.contains(&event_name)
            || expected_event.is_some_and(|exp| exp == event_name);
        if !matches_target {
            return None;
        }
    } else if let Some(expected) = expected_event
        && event_name != expected
    {
        return None;
    }
    let payload = items.get(1)?;
    let payload_str = match payload {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    Some((event_name.to_owned(), payload_str))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn builds_api_spec_and_db_query_params_with_refresh_clamping() {
        let api_src = json!({
            "id": "src_api",
            "connectorType": "api",
            "endpoint": "https://example.com/metrics/{:line}",
            "refreshSec": 0,
            "auth": { "type": "bearer", "token": "tok-{:unit}" },
            "headers": [{ "key": "X-Custom", "value": "v1-{:unit}" }],
            "query": { "unit": "{:unit}" },
            "body": { "filter": { "unit": "{:unit}" }, "tags": ["{:line}"] },
            "jsonPath": "$.payload.{:unit}"
        });
        assert_eq!(resolve_refresh_interval(&api_src), Duration::ZERO);
        let default_src = json!({ "id": "src_default", "connectorType": "api" });
        assert_eq!(
            resolve_refresh_interval(&default_src),
            Duration::from_secs(5)
        );
        let disabled_policy_src = json!({
            "id": "src_disabled",
            "refreshSec": 2,
            "refreshPolicy": { "enabled": false, "intervalSec": 2 }
        });
        assert_eq!(
            resolve_refresh_interval(&disabled_policy_src),
            Duration::ZERO
        );
        let preset_1s_src = json!({
            "id": "src_1s",
            "refreshPolicy": { "enabled": true, "mode": "preset", "presetId": "1s" }
        });
        assert_eq!(
            resolve_refresh_interval(&preset_1s_src),
            Duration::from_secs(1)
        );
        let clamped_high_src = json!({ "id": "src_high", "refreshSec": 99999 });
        assert_eq!(
            resolve_refresh_interval(&clamped_high_src),
            Duration::from_secs(86_400)
        );

        let mut params = HashMap::new();
        params.insert("line".to_owned(), "A1/../../secret".to_owned());
        params.insert("unit".to_owned(), "kW".to_owned());
        let spec = build_api_spec(&api_src, &params).expect("api spec");
        assert_eq!(
            spec.url,
            "https://example.com/metrics/A1%2F..%2F..%2Fsecret"
        );
        assert_eq!(spec.query.get("unit").map(String::as_str), Some("kW"));
        assert_eq!(
            spec.headers.get("X-Custom").map(String::as_str),
            Some("v1-kW")
        );
        assert_eq!(
            spec.body,
            Some(json!({ "filter": { "unit": "kW" }, "tags": ["A1/../../secret"] }))
        );
        assert_eq!(spec.json_path.as_deref(), Some("$.payload.kW"));
        assert!(matches!(
            spec.auth,
            Some(ExtendedApiAuth::Proxy(ProxyAuth::Bearer { ref token })) if token == "tok-kW"
        ));

        let doc = json!({ "payload": { "kW": [{ "name": "A", "v": 42 }] } });
        assert_eq!(
            extract_json_path(&doc, spec.json_path.as_deref().unwrap_or("")),
            Some(json!([{ "name": "A", "v": 42 }]))
        );

        let db_src = json!({
            "id": "src_mysql",
            "type": "mysql",
            "refreshSec": 2,
            "config": {
                "host": "127.0.0.1",
                "port": 3307,
                "username": "root",
                "password": "secret",
                "database": "digitaltwin",
                "mode": "sql",
                "sql": "SELECT temp FROM sensors WHERE line = {:line}"
            }
        });
        assert_eq!(resolve_refresh_interval(&db_src), Duration::from_secs(2));
        let qp = build_db_query_params(DbKind::Mysql, &db_src, params).expect("db query params");
        assert_eq!(qp.conn.port, 3307);
        assert_eq!(qp.mode, DbQueryMode::Sql);
        assert_eq!(
            qp.params.get("line").map(String::as_str),
            Some("A1/../../secret")
        );
    }

    #[test]
    fn builds_ws_pull_spec_reads_protocols_and_extracts_webhook_channel() {
        let ws_src = json!({
            "id": "ds_ws_1",
            "connectorType": "websocket",
            "endpoint": "ws://127.0.0.1:9001",
            "tables": [
                { "id": "tbl_a", "name": "kpi", "eventName": "get_kpi", "eventParams": "site={:site}&limit=10" },
                { "id": "tbl_b", "name": "orders", "eventName": "get_orders", "eventParams": "{\"region\":\"{:site}\"}" }
            ],
            "config": {
                "protocol": "Socket.io",
                "wsMode": "pull",
                "protocols": "dt-proto-v1, json-rpc"
            }
        });
        let mut params = HashMap::new();
        params.insert("site".to_owned(), "east".to_owned());
        let spec =
            build_ws_spec(&ws_src, "websocket", &params, Duration::from_secs(2)).expect("ws spec");
        assert!(spec.socketio_v4);
        assert_eq!(spec.ws_mode, WsMode::Pull);
        assert_eq!(spec.subprotocol.as_deref(), Some("dt-proto-v1, json-rpc"));
        let frames = build_ws_pull_frames(&spec);
        assert_eq!(frames.len(), 2);
        assert!(frames[0].starts_with("42[\"get_kpi\","));
        assert!(frames[0].contains("\"site\":\"east\""));
        assert!(frames[1].starts_with("42[\"get_orders\","));
        assert!(frames[1].contains("\"region\":\"east\""));

        assert!(is_socketio_v4_connect_ack("40", None));
        assert!(is_socketio_v4_connect_ack(r#"40{"sid":"abc"}"#, None));
        assert!(!is_socketio_v4_connect_ack(r#"42["ev",{}]"#, None));
        assert!(is_socketio_v4_connect_ack(
            r#"40/metrics,{"sid":"x"}"#,
            Some("/metrics")
        ));

        let table_map = extract_table_id_by_name(&ws_src);
        assert_eq!(table_map.get("kpi").map(String::as_str), Some("tbl_a"));
        assert_eq!(table_map.get("get_kpi").map(String::as_str), Some("tbl_a"));

        let wh_src = json!({
            "id": "ds_wh_auto_123",
            "connectorType": "webhook",
            "endpoint": "http://127.0.0.1:8080/api/webhooks/11111111-1111-4111-8111-111111111111/wh_chan_abc",
            "config": { "channel": "wh_chan_abc" }
        });
        assert_eq!(
            extract_webhook_channel_from_source(&wh_src).as_deref(),
            Some("wh_chan_abc")
        );

        let wh_ep_only = json!({
            "id": "ds_wh_auto_456",
            "connectorType": "webhook",
            "endpoint": "http://127.0.0.1:8080/api/webhooks/11111111-1111-4111-8111-111111111111/wh_from_ep?foo=1"
        });
        assert_eq!(
            extract_webhook_channel_from_source(&wh_ep_only).as_deref(),
            Some("wh_from_ep")
        );
    }

    #[tokio::test]
    async fn clickhouse_and_tdengine_collectors_fetch_tables_over_http() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let ch_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind ch");
        let ch_port = ch_listener.local_addr().expect("addr").port();
        let ch_srv = tokio::spawn(async move {
            let Ok((mut sock, _)) = ch_listener.accept().await else {
                return;
            };
            let mut buf = [0u8; 4096];
            let n = sock.read(&mut buf).await.unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            assert!(
                req.contains("FORMAT JSONCompact"),
                "expected ClickHouse JSONCompact: {req}"
            );
            let body = r#"{"meta":[{"name":"city","type":"String"},{"name":"v","type":"Int64"}],"data":[["HZ",42],["SH",88]]}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = sock.write_all(resp.as_bytes()).await;
        });

        let td_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind td");
        let td_port = td_listener.local_addr().expect("addr").port();
        let td_srv = tokio::spawn(async move {
            let Ok((mut sock, _)) = td_listener.accept().await else {
                return;
            };
            let mut buf = [0u8; 4096];
            let n = sock.read(&mut buf).await.unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            assert!(
                req.starts_with("POST /rest/sql/iot_db"),
                "expected TDengine /rest/sql/iot_db: {req}"
            );
            let body = r#"{"code":0,"column_meta":[["ts","TIMESTAMP",8],["temp","FLOAT",4]],"data":[["2026-01-01",26.5]]}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = sock.write_all(resp.as_bytes()).await;
        });

        let db_cfg = DataDbConfig::parse("127.0.0.1", true);
        let ch_src = json!({
            "id": "ds_ch",
            "connectorType": "clickhouse",
            "config": {
                "host": "127.0.0.1",
                "port": ch_port,
                "database": "analytics",
                "mode": "tables",
                "selectedTables": ["sales"]
            }
        });
        let ch_spec = build_http_sql_spec(HttpSqlKind::ClickHouse, &ch_src, &HashMap::new())
            .expect("ch spec");
        let ch_fetcher = HttpSqlCollectorFetcher {
            cfg: db_cfg.clone(),
            spec: ch_spec,
        };
        let ch_tables = ch_fetcher.fetch().await.expect("ch fetch");
        assert_eq!(ch_tables.len(), 1);
        assert_eq!(ch_tables[0].table_name.as_deref(), Some("sales"));
        assert_eq!(ch_tables[0].rows.len(), 2);
        assert_eq!(ch_tables[0].rows[0].get("city"), Some(&json!("HZ")));

        let td_src = json!({
            "id": "ds_td",
            "connectorType": "tdengine",
            "config": {
                "host": "127.0.0.1",
                "port": td_port,
                "database": "iot_db",
                "mode": "sql",
                "sql": "SELECT ts, temp FROM meters LIMIT 10"
            }
        });
        let td_spec =
            build_http_sql_spec(HttpSqlKind::Tdengine, &td_src, &HashMap::new()).expect("td spec");
        let td_fetcher = HttpSqlCollectorFetcher {
            cfg: db_cfg,
            spec: td_spec,
        };
        let td_tables = td_fetcher.fetch().await.expect("td fetch");
        assert_eq!(td_tables.len(), 1);
        assert_eq!(td_tables[0].rows.len(), 1);
        assert_eq!(td_tables[0].rows[0].get("temp"), Some(&json!(26.5)));

        ch_srv.abort();
        td_srv.abort();
    }

    #[tokio::test]
    async fn socketio_pull_waits_for_40_ack_before_subscribe_and_pull_frames() {
        use tokio::net::TcpListener;
        use tokio_tungstenite::{
            accept_hdr_async,
            tungstenite::handshake::server::{Request as SrvReq, Response as SrvResp},
        };

        let seen_proto = Arc::new(parking_lot::Mutex::new(String::new()));
        let seen_msgs = Arc::new(parking_lot::Mutex::new(Vec::<String>::new()));
        let proto_c = Arc::clone(&seen_proto);
        let msgs_c = Arc::clone(&seen_msgs);

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind ws");
        let port = listener.local_addr().expect("addr").port();
        let srv = tokio::spawn(async move {
            let Ok((stream, _)) = listener.accept().await else {
                return;
            };
            #[allow(clippy::result_large_err)]
            let Ok(mut ws) = accept_hdr_async(stream, move |req: &SrvReq, mut resp: SrvResp| {
                if let Some(p) = req
                    .headers()
                    .get("sec-websocket-protocol")
                    .and_then(|v| v.to_str().ok())
                {
                    *proto_c.lock() = p.to_owned();
                    resp.headers_mut()
                        .insert("sec-websocket-protocol", p.parse().unwrap());
                }
                Ok(resp)
            })
            .await
            else {
                return;
            };
            // 1. Send Engine.IO open
            let _ = ws.send(Message::Text(r#"0{"sid":"s-ack"}"#.into())).await;
            // 2. Receive client "40" connect
            if let Some(Ok(Message::Text(m1))) = ws.next().await {
                msgs_c.lock().push(m1.to_string());
            }
            // Wait briefly to prove client does NOT send subscribe/pull BEFORE 40 ACK!
            let premature = tokio::time::timeout(Duration::from_millis(80), ws.next()).await;
            assert!(
                premature.is_err(),
                "client sent frame before server 40 ACK: {premature:?}"
            );
            // 3. Send server 40 ACK
            let _ = ws.send(Message::Text(r#"40{"sid":"ns-ok"}"#.into())).await;
            // 4. Receive subscribeMessage then pull 42[...]
            for _ in 0..2 {
                if let Some(Ok(Message::Text(m))) = ws.next().await {
                    msgs_c.lock().push(m.to_string());
                }
            }
            // 5. Reply with matching event payload
            let _ = ws
                .send(Message::Text(
                    r#"42["metrics_ev",[{"k":"cpu","v":77}]]"#.into(),
                ))
                .await;
            tokio::time::sleep(Duration::from_millis(100)).await;
        });

        let src = json!({
            "id": "ds_sio_pull",
            "connectorType": "websocket",
            "endpoint": format!("ws://127.0.0.1:{port}"),
            "tables": [{ "id": "tbl_metrics_uuid", "name": "metrics_tbl", "eventName": "metrics_ev", "eventParams": "env=prod" }],
            "config": {
                "protocol": "Socket.io",
                "wsMode": "pull",
                "protocols": "custom-subproto",
                "subscribeMessage": "42[\"auth\",{\"ok\":true}]"
            }
        });
        let spec = build_ws_spec(&src, "websocket", &HashMap::new(), Duration::from_secs(5))
            .expect("spec");
        let collector = UpstreamWsCollector {
            cfg: DataProxyConfig::parse_with_options("127.0.0.1", true),
            spec,
        };
        let manager = crate::realtime::collector::CollectorManager::new(Duration::from_millis(50));
        let mut sub = manager.subscribe_source(
            crate::realtime::collector::CollectorKey {
                project_id: "p1".to_owned(),
                revision: "r1".to_owned(),
                source_id: "ds_sio_pull".to_owned(),
                param_hash: 0,
            },
            CollectorSource::Push {
                runner: Arc::new(collector),
                table_id_by_name: extract_table_id_by_name(&src),
            },
        );

        let snap = tokio::time::timeout(Duration::from_secs(3), sub.updates_rx.recv())
            .await
            .expect("recv timeout")
            .expect("recv snap");
        let env = digitaltwin_protocol::realtime_wire::verify_dtdf_envelope(&snap.dtdf_bytes)
            .expect("dtdf");
        let tbl = env.columnar_table().expect("columnar");
        assert_eq!(tbl.source_id(), "ds_sio_pull");
        assert_eq!(tbl.table_id(), Some("tbl_metrics_uuid"));
        assert_eq!(tbl.table_name(), Some("metrics_tbl"));
        assert_eq!(tbl.row_count(), 1);

        assert_eq!(seen_proto.lock().as_str(), "custom-subproto");
        let recorded = seen_msgs.lock().clone();
        assert_eq!(recorded.len(), 3);
        assert_eq!(recorded[0], "40");
        assert_eq!(recorded[1], r#"42["auth",{"ok":true}]"#);
        assert_eq!(recorded[2], r#"42["metrics_ev",{"env":"prod"}]"#);

        drop(sub);
        srv.abort();
    }

    #[test]
    fn http_sql_prefers_sql_mode_even_when_saved_tables_exist_and_socketio_push_allows_unfiltered_events()
     {
        // ClickHouse SQL source with Editor-saved `tables` and omitted `config.mode` must stay in SQL mode.
        let ch_sql_src = json!({
            "id": "ds_ch_sql",
            "connectorType": "clickhouse",
            "tables": [{ "id": "tbl_uuid_sql", "name": "sql_result" }],
            "config": {
                "host": "127.0.0.1",
                "port": 8123,
                "database": "metrics",
                "sql": "SELECT ts, temp FROM sensors LIMIT 10"
            }
        });
        let ch_spec = build_http_sql_spec(HttpSqlKind::ClickHouse, &ch_sql_src, &HashMap::new())
            .expect("ch sql spec");
        assert!(
            ch_spec.mode_sql,
            "omitted mode with sql + saved tables must use SQL mode"
        );
        assert_eq!(ch_spec.sql, "SELECT ts, temp FROM sensors LIMIT 10");

        // Socket.IO Push with Editor-saved preview table (no explicit eventName) must NOT drop arbitrary events!
        let sio_push_src = json!({
            "id": "ds_sio_push",
            "connectorType": "websocket",
            "endpoint": "ws://127.0.0.1:9001",
            "tables": [{ "id": "t1", "name": "数据表1" }],
            "config": { "protocol": "Socket.io", "wsMode": "push" }
        });
        let push_spec = build_ws_spec(
            &sio_push_src,
            "websocket",
            &HashMap::new(),
            Duration::from_secs(5),
        )
        .expect("push spec");
        assert_eq!(push_spec.ws_mode, WsMode::Push);
        let parsed = extract_socketio_v4_event_payload(
            r#"42["telemetry",[{"v":42}]]"#,
            push_spec.socketio_namespace.as_deref(),
            push_spec.socketio_event.as_deref(),
            push_spec.ws_mode,
            &push_spec.pull_targets,
        );
        assert_eq!(
            parsed,
            Some(("telemetry".to_owned(), r#"[{"v":42}]"#.to_owned()))
        );

        // Omitted wsMode defaults to Pull (matching Editor), while omitted wsMode + subscribeMessage stays Push.
        let sio_default_pull = json!({
            "id": "ds_sio_default",
            "connectorType": "websocket",
            "endpoint": "ws://127.0.0.1:9001",
            "config": { "protocol": "Socket.io", "eventName": "metrics" }
        });
        let def_spec = build_ws_spec(
            &sio_default_pull,
            "websocket",
            &HashMap::new(),
            Duration::from_secs(5),
        )
        .expect("default spec");
        assert_eq!(def_spec.ws_mode, WsMode::Pull);

        let sio_sub_push = json!({
            "id": "ds_sio_sub",
            "connectorType": "websocket",
            "endpoint": "ws://127.0.0.1:9001",
            "config": { "protocol": "Socket.io", "subscribeMessage": "42[\"sub\",{}]" }
        });
        let sub_spec = build_ws_spec(
            &sio_sub_push,
            "websocket",
            &HashMap::new(),
            Duration::from_secs(5),
        )
        .expect("sub spec");
        assert_eq!(sub_spec.ws_mode, WsMode::Push);
    }

    #[test]
    fn def_data_02_04_05_09_11_16_18_collector_builders_and_jsonpath() {
        // DEF-DATA-02: ShanHaiBi Data Manager collector spec
        let mgr_src = json!({
            "id": "ds-mgr-1",
            "connectorType": "shanhaibi-manager",
            "endpoint": "http://127.0.0.1:19291",
            "config": {
                "apiPath": "/api/data",
                "method": "POST",
                "appKey": "ak-audit-123",
                "token": "tok-audit-456",
                "authMethod": "appKeyToken",
                "datasetId": "ds_sales_{region:001}"
            }
        });
        let mgr_spec = build_shanhaibi_manager_spec(&mgr_src, &HashMap::new())
            .expect("shanhaibi-manager spec");
        assert_eq!(mgr_spec.url, "http://127.0.0.1:19291/api/data");
        assert_eq!(mgr_spec.method, "POST");
        assert_eq!(
            mgr_spec.headers.get("X-App-Key").map(String::as_str),
            Some("ak-audit-123")
        );
        assert_eq!(
            mgr_spec.headers.get("X-Access-Token").map(String::as_str),
            Some("tok-audit-456")
        );
        assert_eq!(mgr_spec.body, Some(json!({ "datasetId": "ds_sales_001" })));

        // DEF-DATA-04: PG-wire & MySQL-wire flavors + all 7 bridge DBs
        assert_eq!(parse_db_kind_str("kingbase"), Some(DbKind::Postgres));
        assert_eq!(parse_db_kind_str("gaussdb"), Some(DbKind::Postgres));
        assert_eq!(parse_db_kind_str("oceanbase"), Some(DbKind::Mysql));
        for bridge_kind in [
            "oracle", "dm", "dm8", "hana", "sap-hana", "hive", "shentong", "oscar", "gbase8s",
            "presto",
        ] {
            assert!(
                is_bridge_db_kind_str(bridge_kind),
                "expected bridge kind {bridge_kind}"
            );
        }
        let ora_src = json!({
            "id": "ds-ora-1",
            "connectorType": "oracle",
            "config": {
                "bridgeUrl": "http://127.0.0.1:19290/query",
                "host": "10.0.0.2",
                "port": 1521,
                "sql": "SELECT metric, val FROM metrics WHERE region = '{region:east}'"
            }
        });
        let ora_spec =
            build_bridge_db_spec("oracle", &ora_src, &HashMap::new()).expect("oracle bridge spec");
        assert_eq!(ora_spec.url, "http://127.0.0.1:19290/query");
        assert_eq!(
            ora_spec
                .body
                .as_ref()
                .and_then(|b| b.get("sql"))
                .and_then(Value::as_str),
            Some("SELECT metric, val FROM metrics WHERE region = 'east'")
        );
        // Reject malicious bridge SQL
        let evil_ora = json!({
            "id": "ds-ora-evil",
            "connectorType": "oracle",
            "config": {
                "bridgeUrl": "http://127.0.0.1:19290/query",
                "sql": "SELECT * FROM url('http://169.254.169.254/latest/meta-data/')"
            }
        });
        assert!(build_bridge_db_spec("oracle", &evil_ora, &HashMap::new()).is_none());

        // DEF-DATA-05: Lexical append_clickhouse_format ignores FORMAT inside string literals
        assert_eq!(
            append_clickhouse_format("SELECT 'FORMAT JSON' AS note FROM t"),
            "SELECT 'FORMAT JSON' AS note FROM t\nFORMAT JSONCompact"
        );
        assert_eq!(
            append_clickhouse_format("SELECT 1 FORMAT JSONEachRow;"),
            "SELECT 1 FORMAT JSONEachRow"
        );

        // DEF-DATA-09 & DEF-DATA-11: Advanced JSONPath + {param:default} + source.variables
        let doc = json!({
            "groups": [
                { "items": [{ "name": "A", "val": 50 }, { "name": "B", "val": 200 }] },
                { "items": [{ "name": "C", "val": 300 }] }
            ]
        });
        assert_eq!(
            extract_json_path(&doc, "$.groups[*].items[*].name"),
            Some(json!(["A", "B", "C"]))
        );
        assert_eq!(
            extract_json_path(&doc, "$..val"),
            Some(json!([50, 200, 300]))
        );
        assert_eq!(
            extract_json_path(&doc, "$.groups[0].items[?(@.val > 100)]"),
            Some(json!([{ "name": "B", "val": 200 }]))
        );
        // Integer equality (`10 == 10.0` in serde_json must match!)
        assert_eq!(
            extract_json_path(&doc, "$.groups[0].items[?(@.val == 200)]"),
            Some(json!([{ "name": "B", "val": 200 }]))
        );
        assert_eq!(
            extract_json_path(&doc, "$.groups[0].items[?(@.val == 200.0)]"),
            Some(json!([{ "name": "B", "val": 200 }]))
        );
        assert_eq!(
            extract_json_path(&doc, "$.groups[0].items[0:1]"),
            Some(json!([{ "name": "A", "val": 50 }]))
        );
        // Runtime params must take precedence over static source.variables for `{:region}`,
        // while `{{region}}` reads source.variables (matching frontend `interpolateVariables`).
        let p = HashMap::from([("region".to_owned(), "south".to_owned())]);
        let v = HashMap::from([("region".to_owned(), "east_var".to_owned())]);
        assert_eq!(
            interpolate_template_with_pools(
                "?r={:region}&var={{region}}&min={min:150}",
                &v,
                &p,
                false
            ),
            "?r=south&var=east_var&min=150"
        );
        // `bodyMode: "urlencoded"` sets Content-Type header automatically
        let form_spec = build_api_spec(
            &json!({
                "id": "ds-form",
                "connectorType": "api",
                "endpoint": "https://api.example.com/submit",
                "method": "POST",
                "bodyMode": "urlencoded",
                "body": { "tags": ["a", "b"] }
            }),
            &HashMap::new(),
        )
        .expect("form spec");
        assert_eq!(
            form_spec.headers.get("Content-Type").map(String::as_str),
            Some("application/x-www-form-urlencoded")
        );
        // MongoDB `authSource` and InfluxDB `rangeStart` take priority over leftover `schema`
        let mongo_q = build_db_query_params(
            DbKind::Mongodb,
            &json!({ "config": { "host": "127.0.0.1", "schema": "public", "authSource": "app_auth" } }),
            HashMap::new(),
        )
        .expect("mongo query");
        assert_eq!(mongo_q.conn.schema, "app_auth");
        let influx_q = build_db_query_params(
            DbKind::Influxdb,
            &json!({ "config": { "host": "127.0.0.1", "schema": "public", "rangeStart": "-7d" } }),
            HashMap::new(),
        )
        .expect("influx query");
        assert_eq!(influx_q.conn.schema, "-7d");
        // Unclosed block comment in ClickHouse SQL does not swallow trailing FORMAT append
        assert!(
            append_clickhouse_format("SELECT 1 /* FORMAT JSON").ends_with("\nFORMAT JSONCompact")
        );
        assert_eq!(
            interpolate_params("?region={:region}&min={min:150}&env={{env}}", &p),
            "?region=south&min=150&env="
        );

        // DEF-DATA-16: WS headers, auth, eventName interpolation
        let ws_src = json!({
            "id": "ds-ws-p",
            "connectorType": "websocket",
            "endpoint": "ws://127.0.0.1:19286",
            "headers": { "X-Tenant": "{tenant:default_t}" },
            "auth": { "type": "bearer", "token": "tok_{:region}" },
            "config": { "protocol": "Socket.io", "wsMode": "pull" },
            "tables": [{ "id": "t1", "name": "m", "eventName": "metrics_{:region}" }]
        });
        let ws_spec =
            build_ws_spec(&ws_src, "websocket", &p, Duration::from_secs(2)).expect("ws spec");
        assert_eq!(
            ws_spec.headers.get("X-Tenant").map(String::as_str),
            Some("default_t")
        );
        assert!(
            matches!(ws_spec.auth, Some(ProxyAuth::Bearer { ref token }) if token == "tok_south")
        );
        assert_eq!(ws_spec.pull_targets[0].event_name, "metrics_south");

        // DEF-DATA-18: 3h preset (10800s) & 1d (86400s) not clamped to 3600s + per-table overrides
        assert_eq!(preset_refresh_secs("3h"), Some(10_800));
        let r3h = resolve_refresh_interval(&json!({
            "refreshPolicy": { "enabled": true, "mode": "preset", "presetId": "3h" }
        }));
        assert_eq!(r3h, Duration::from_secs(10_800));
        let r1d = resolve_refresh_interval(&json!({
            "refreshPolicy": { "enabled": true, "mode": "preset", "presetId": "1d" }
        }));
        assert_eq!(r1d, Duration::from_secs(86_400));
        let tbl_overrides = extract_table_refresh_overrides(&json!({
            "tables": [
                { "id": "t1", "name": "sales", "refreshPolicy": { "enabled": false, "mode": "none" } },
                { "id": "t2", "name": "live", "refreshPolicy": { "enabled": true, "mode": "preset", "presetId": "10s" } }
            ]
        }));
        assert_eq!(tbl_overrides.get("t1"), Some(&Duration::ZERO));
        assert_eq!(tbl_overrides.get("t2"), Some(&Duration::from_secs(10)));
    }

    #[tokio::test]
    async fn def_data_02_04_08_live_http_mock_collectors_e2e() {
        use axum::{
            Router,
            extract::Request,
            routing::{get, post},
        };

        let app = Router::new()
            .route(
                "/shb/dataset",
                get(|req: Request| async move {
                    let has_token = req
                        .headers()
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .is_some_and(|s| s == "Bearer shb-token-42");
                    if !has_token {
                        return axum::Json(json!({ "error": "unauthorized" }));
                    }
                    axum::Json(json!([{ "city": "杭州", "total": 520 }]))
                }),
            )
            .route(
                "/bridge/oracle",
                post(|axum::Json(body): axum::Json<Value>| async move {
                    let sql = body.get("sql").and_then(Value::as_str).unwrap_or("");
                    axum::Json(json!({
                        "ok": true,
                        "rows": [{ "sql_seen": sql, "amount": 99.5 }]
                    }))
                }),
            )
            .route(
                "/api/scripted",
                get(|req: Request| async move {
                    let md5_hdr = req
                        .headers()
                        .get("x-md5")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_owned();
                    let dyn_hdr = req
                        .headers()
                        .get("x-dyn")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_owned();
                    (
                        [("x-trace-id", "trace-99")],
                        axum::Json(json!({
                            "meta": { "hdr": md5_hdr, "dyn": dyn_hdr },
                            "items": [{ "name": "A", "v": 10 }, { "name": "B", "v": 25 }]
                        })),
                    )
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock http");
        let port = listener.local_addr().expect("addr").port();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let proxy_cfg = DataProxyConfig::parse_with_options("127.0.0.1", true);

        // 1. DEF-DATA-02: shanhaibi-manager live HTTP fetch
        let shb_src = json!({
            "id": "ds-shb-live",
            "connectorType": "shanhaibi-manager",
            "config": {
                "endpoint": format!("http://127.0.0.1:{port}/shb/dataset"),
                "token": "shb-token-42"
            }
        });
        let shb_spec = build_shanhaibi_manager_spec(&shb_src, &HashMap::new()).expect("shb spec");
        let shb_fetcher = ApiCollectorFetcher {
            cfg: proxy_cfg.clone(),
            spec: shb_spec,
        };
        let shb_tables = shb_fetcher.fetch().await.expect("shb live fetch");
        assert_eq!(shb_tables.len(), 1);
        assert_eq!(shb_tables[0].rows[0]["city"], json!("杭州"));
        assert_eq!(shb_tables[0].rows[0]["total"], json!(520));

        // 2. DEF-DATA-04: Oracle HTTP Bridge live fetch
        let ora_src = json!({
            "id": "ds-ora-live",
            "connectorType": "oracle",
            "config": {
                "bridgeUrl": format!("http://127.0.0.1:{port}/bridge/oracle"),
                "sql": "SELECT 99.5 AS amount FROM DUAL"
            }
        });
        let ora_spec = build_bridge_db_spec("oracle", &ora_src, &HashMap::new()).expect("ora spec");
        let ora_fetcher = ApiCollectorFetcher {
            cfg: proxy_cfg.clone(),
            spec: ora_spec,
        };
        let ora_tables = ora_fetcher.fetch().await.expect("oracle bridge live fetch");
        assert_eq!(ora_tables.len(), 1);
        assert_eq!(ora_tables[0].rows[0]["amount"], json!(99.5));

        // 3. DEF-DATA-08: API preScript (setting {{dynTok}} + headers.add) + postScript (reading pm.response.headers)
        let api_src = json!({
            "id": "ds-api-live",
            "connectorType": "api",
            "endpoint": format!("http://127.0.0.1:{port}/api/scripted"),
            "headers": { "X-Dyn": "tok_{{dynTok}}" },
            "preScript": r#"
                const h = CryptoJS.MD5("abc").toString();
                pm.variables.set("dynTok", "live_42");
                pm.request.headers.add({ key: "X-Md5", value: h });
            "#,
            "postScript": r#"
                const body = pm.response.json();
                const trace = pm.response.headers["x-trace-id"];
                return body.items.map(r => ({ ...r, doubled: r.v * 2, md5: body.meta.hdr, dyn: body.meta.dyn, trace }));
            "#
        });
        let api_spec = build_api_spec(&api_src, &HashMap::new()).expect("api spec");
        let api_fetcher = ApiCollectorFetcher {
            cfg: proxy_cfg,
            spec: api_spec,
        };
        let api_tables = api_fetcher.fetch().await.expect("api scripted live fetch");
        assert_eq!(api_tables.len(), 1);
        assert_eq!(api_tables[0].rows.len(), 2);
        assert_eq!(api_tables[0].rows[0]["doubled"], json!(20));
        assert_eq!(api_tables[0].rows[1]["doubled"], json!(50));
        assert_eq!(
            api_tables[0].rows[0]["md5"],
            json!("900150983cd24fb0d6963f7d28e17f72")
        );
        assert_eq!(api_tables[0].rows[0]["dyn"], json!("tok_live_42"));
        assert_eq!(api_tables[0].rows[0]["trace"], json!("trace-99"));

        srv.abort();
    }
}
