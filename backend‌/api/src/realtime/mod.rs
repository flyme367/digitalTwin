//! Unified realtime data hub supporting WebTransport (HTTP/3 QUIC via `web-transport-quinn`)
//! and single-connection multiplexed Binary WebSocket (`tokio-tungstenite` via `hyper::upgrade::on`).

pub(crate) mod bus;
pub(crate) mod collector;
pub(crate) mod collector_sources;
#[cfg(test)]
mod integration_tests;
pub(crate) mod script_eval;
pub(crate) mod session;
pub(crate) mod writeback;

use std::{
    borrow::Borrow,
    collections::{HashMap, HashSet, VecDeque},
    env,
    hash::{Hash, Hasher},
    net::SocketAddr,
    path::Path,
    sync::{Arc, LazyLock},
    time::{Duration, Instant},
};

use axum::{
    Json,
    body::Bytes,
    extract::{Path as AxumPath, Request, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::{Datelike, Duration as ChronoDuration, Utc};
use digitaltwin_protocol::{
    data_feed_generated as df_wire, decode_canvas_document,
    realtime_wire::{
        DtrtLane, REALTIME_WS_SUBPROTOCOL, SymbolEntryInput, encode_publication_sync_notice,
        encode_symbol_dictionary_frame, intern_hash64, intern_node_hash64, verify_dtdf_envelope,
    },
};
use digitaltwin_scene::TwinNodePayload;
use hyper_util::rt::TokioIo;
use parking_lot::Mutex;
use rcgen::{CertificateParams, DnType, KeyPair, PKCS_ECDSA_P256_SHA256, SanType, date_time_ymd};
use redis::aio::ConnectionManager;
use ring::hmac;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, pem::PemObject};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{handshake::derive_accept_key, protocol::Role},
};
use web_transport_quinn::proto::ConnectResponse;

use crate::{
    AppState, auth, data_webhook,
    error::ApiError,
    publications,
    realtime::{
        bus::{BusEvent, RealtimeBus},
        collector::{CollectorManager, CollectorSource},
    },
    scene,
};

/// Discovered WebTransport endpoint metadata returned in `GET /api/public/projects/{slug}` headers.
#[derive(Debug, Clone)]
pub(crate) struct WebTransportInfo {
    pub(crate) public_url: String,
    pub(crate) cert_sha256_hex: Option<String>,
}

const MAX_RATE_LIMIT_BUCKETS: usize = 4096;
const DEFAULT_INGEST_RATE_PER_SEC: u32 = 120;
const MAX_SYMBOL_DICT_CACHE_ENTRIES: usize = 32;
const MAX_INGEST_SECRETS_CACHE_ENTRIES: usize = 1024;
const INGEST_SECRETS_CACHE_TTL: Duration = Duration::from_secs(10);
const REDIS_RL_TIMEOUT: Duration = Duration::from_millis(250);

/// Redis 7.4 atomic sliding-window allow script using Redis server `TIME` (`ZREMRANGEBYSCORE` +
/// `ZCARD` + `ZADD` + `PEXPIRE`) so multi-replica windows are immune to host clock skew.
const REDIS_RL_ALLOW_LUA: &str = r"
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
local count = redis.call('ZCARD', KEYS[1])
if count >= limit then
  redis.call('PEXPIRE', KEYS[1], window)
  return 0
end
redis.call('ZADD', KEYS[1], now, ARGV[3])
redis.call('PEXPIRE', KEYS[1], window)
return 1
";

/// Redis 7.4 atomic sliding-window read-only lockout check (`ZREMRANGEBYSCORE` + `ZCARD`).
const REDIS_RL_IS_LIMITED_LUA: &str = r"
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
local count = redis.call('ZCARD', KEYS[1])
if count >= limit then
  return 1
end
return 0
";

/// Redis 7.4 atomic sliding-window hit recorder (`ZREMRANGEBYSCORE` + `ZADD` + `PEXPIRE`).
const REDIS_RL_RECORD_HIT_LUA: &str = r"
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local window = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
redis.call('ZADD', KEYS[1], now, ARGV[2])
redis.call('PEXPIRE', KEYS[1], window)
return redis.call('ZCARD', KEYS[1])
";

static REDIS_RL_ALLOW_SCRIPT: LazyLock<redis::Script> =
    LazyLock::new(|| redis::Script::new(REDIS_RL_ALLOW_LUA));
static REDIS_RL_IS_LIMITED_SCRIPT: LazyLock<redis::Script> =
    LazyLock::new(|| redis::Script::new(REDIS_RL_IS_LIMITED_LUA));
static REDIS_RL_RECORD_HIT_SCRIPT: LazyLock<redis::Script> =
    LazyLock::new(|| redis::Script::new(REDIS_RL_RECORD_HIT_LUA));
static INGEST_RATE_PER_SEC: LazyLock<u32> = LazyLock::new(|| {
    env::var("DT_INGEST_RATE_PER_SEC")
        .ok()
        .and_then(|v| v.trim().parse::<u32>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(DEFAULT_INGEST_RATE_PER_SEC)
});
static WRITEBACK_RATE_PER_10S: LazyLock<u32> = LazyLock::new(|| {
    env::var("DT_WRITEBACK_RATE_PER_10S")
        .ok()
        .and_then(|v| v.trim().parse::<u32>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(writeback::DEFAULT_WRITEBACK_RATE_PER_10S)
});

fn format_redis_rl_key(namespace: &str, key: &str) -> String {
    if key.starts_with("dt:rl:") {
        key.to_owned()
    } else {
        format!("dt:rl:{namespace}:{key}")
    }
}

#[derive(Default)]
struct SlidingWindowLimiter {
    buckets: Mutex<HashMap<String, VecDeque<Instant>>>,
}

impl SlidingWindowLimiter {
    fn evict_expired_or_oldest(
        guard: &mut HashMap<String, VecDeque<Instant>>,
        key: &str,
        cutoff: Instant,
    ) {
        if guard.len() >= MAX_RATE_LIMIT_BUCKETS && !guard.contains_key(key) {
            guard.retain(|_, q| q.back().is_some_and(|&ts| ts > cutoff));
            if guard.len() >= MAX_RATE_LIMIT_BUCKETS
                && let Some(evict) = guard
                    .iter()
                    .min_by_key(|(_, q)| q.back().copied())
                    .map(|(k, _)| k.clone())
            {
                guard.remove(&evict);
            }
        }
    }

    fn allow(&self, key: &str, max_count: u32, window: Duration) -> bool {
        let now = Instant::now();
        let cutoff = now.checked_sub(window).unwrap_or(now);
        let mut guard = self.buckets.lock();
        Self::evict_expired_or_oldest(&mut guard, key, cutoff);
        let q = guard.entry(key.to_owned()).or_default();
        while q.front().is_some_and(|&ts| ts <= cutoff) {
            q.pop_front();
        }
        if q.len() >= usize::try_from(max_count).unwrap_or(usize::MAX) {
            return false;
        }
        q.push_back(now);
        true
    }

    fn is_limited(&self, key: &str, max_count: u32, window: Duration) -> bool {
        let now = Instant::now();
        let cutoff = now.checked_sub(window).unwrap_or(now);
        let mut guard = self.buckets.lock();
        let Some(q) = guard.get_mut(key) else {
            return false;
        };
        while q.front().is_some_and(|&ts| ts <= cutoff) {
            q.pop_front();
        }
        if q.is_empty() {
            guard.remove(key);
            return false;
        }
        q.len() >= usize::try_from(max_count).unwrap_or(usize::MAX)
    }

    fn record_hit(&self, key: &str, window: Duration) {
        let now = Instant::now();
        let cutoff = now.checked_sub(window).unwrap_or(now);
        let mut guard = self.buckets.lock();
        Self::evict_expired_or_oldest(&mut guard, key, cutoff);
        let q = guard.entry(key.to_owned()).or_default();
        while q.front().is_some_and(|&ts| ts <= cutoff) {
            q.pop_front();
        }
        q.push_back(now);
    }
}

#[derive(Clone, Debug)]
pub(crate) struct WebhookChannelConfig {
    pub(crate) patch_mode: Option<df_wire::TablePatchMode>,
    pub(crate) max_rows: usize,
}

impl Default for WebhookChannelConfig {
    fn default() -> Self {
        Self {
            patch_mode: None,
            max_rows: 1000,
        }
    }
}

#[derive(Clone, Default)]
struct CachedIngestSecrets {
    fetched_at: Option<Instant>,
    all_secrets: Vec<String>,
    by_channel: HashMap<String, Vec<String>>,
    webhook_configs: HashMap<String, WebhookChannelConfig>,
}

impl CachedIngestSecrets {
    fn is_fresh(&self, now: Instant) -> bool {
        self.fetched_at
            .is_some_and(|ts| now.saturating_duration_since(ts) < INGEST_SECRETS_CACHE_TTL)
    }

    fn for_channel(&self, channel: Option<&str>) -> &[String] {
        match channel {
            None => &self.all_secrets,
            Some(ch) => self.by_channel.get(ch).map_or(&[], Vec::as_slice),
        }
    }
}

/// Borrowed composite `(&str, &str)` key trait enabling zero-allocation lookups in
/// `std::collections::HashMap<(String, String), V>` while preserving SipHash-1-3 DoS resistance.
pub(crate) trait StrPairKey {
    fn as_pair(&self) -> (&str, &str);
}

impl Hash for dyn StrPairKey + '_ {
    #[inline]
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.as_pair().hash(state);
    }
}

impl PartialEq for dyn StrPairKey + '_ {
    #[inline]
    fn eq(&self, other: &Self) -> bool {
        self.as_pair() == other.as_pair()
    }
}

impl Eq for dyn StrPairKey + '_ {}

impl StrPairKey for (String, String) {
    #[inline]
    fn as_pair(&self) -> (&str, &str) {
        (self.0.as_str(), self.1.as_str())
    }
}

impl StrPairKey for (&str, &str) {
    #[inline]
    fn as_pair(&self) -> (&str, &str) {
        *self
    }
}

impl<'a> Borrow<dyn StrPairKey + 'a> for (String, String) {
    #[inline]
    fn borrow(&self) -> &(dyn StrPairKey + 'a) {
        self
    }
}

struct CachedSymbolDict {
    generation: u64,
    dtdf_bytes: Bytes,
}

struct RealtimeHubInner {
    redis: Option<ConnectionManager>,
    bus: Arc<RealtimeBus>,
    collectors: Arc<CollectorManager>,
    vault_cache: Arc<collector_sources::VaultSourceCache>,
    writeback_cache: Arc<writeback::VaultWritebackCache>,
    wt_info: Option<WebTransportInfo>,
    rate_limiter: SlidingWindowLimiter,
    ingest_rate_limiter: SlidingWindowLimiter,
    auth_fail_limiter: SlidingWindowLimiter,
    writeback_rate_limiter: SlidingWindowLimiter,
    symbol_dicts: Mutex<HashMap<(String, String), CachedSymbolDict>>,
    ingest_secrets: Mutex<HashMap<String, CachedIngestSecrets>>,
    next_dict_gen: std::sync::atomic::AtomicU64,
}

/// Shared realtime hub stored on `AppState`.
#[derive(Clone)]
pub(crate) struct RealtimeHub {
    inner: Arc<RealtimeHubInner>,
}

impl RealtimeHub {
    pub(crate) fn new(redis: Option<ConnectionManager>, wt_info: Option<WebTransportInfo>) -> Self {
        Self {
            inner: Arc::new(RealtimeHubInner {
                bus: Arc::new(RealtimeBus::new(redis.clone())),
                redis,
                collectors: Arc::new(CollectorManager::default()),
                vault_cache: Arc::new(collector_sources::VaultSourceCache::default()),
                writeback_cache: Arc::new(writeback::VaultWritebackCache::default()),
                wt_info,
                rate_limiter: SlidingWindowLimiter::default(),
                ingest_rate_limiter: SlidingWindowLimiter::default(),
                auth_fail_limiter: SlidingWindowLimiter::default(),
                writeback_rate_limiter: SlidingWindowLimiter::default(),
                symbol_dicts: Mutex::new(HashMap::new()),
                ingest_secrets: Mutex::new(HashMap::new()),
                next_dict_gen: std::sync::atomic::AtomicU64::new(1),
            }),
        }
    }

    async fn redis_allow(&self, redis_key: &str, max_count: u32, window_secs: u64) -> Option<bool> {
        let mut conn = self.inner.redis.clone()?;
        let window_ms = window_secs.max(1).saturating_mul(1000);
        let member = uuid::Uuid::new_v4().simple().to_string();
        let mut invocation = REDIS_RL_ALLOW_SCRIPT.prepare_invoke();
        invocation
            .key(redis_key)
            .arg(window_ms)
            .arg(max_count)
            .arg(&member);
        match tokio::time::timeout(REDIS_RL_TIMEOUT, invocation.invoke_async::<i64>(&mut conn))
            .await
        {
            Ok(Ok(val)) => Some(val == 1),
            Ok(Err(err)) => {
                tracing::debug!(key = %redis_key, error = %err, "Redis rate-limit allow failed; falling back to local limiter");
                None
            }
            Err(_) => {
                tracing::debug!(key = %redis_key, "Redis rate-limit allow timed out; falling back to local limiter");
                None
            }
        }
    }

    async fn redis_is_limited(
        &self,
        redis_key: &str,
        max_count: u32,
        window_secs: u64,
    ) -> Option<bool> {
        let mut conn = self.inner.redis.clone()?;
        let window_ms = window_secs.max(1).saturating_mul(1000);
        let mut invocation = REDIS_RL_IS_LIMITED_SCRIPT.prepare_invoke();
        invocation.key(redis_key).arg(window_ms).arg(max_count);
        match tokio::time::timeout(REDIS_RL_TIMEOUT, invocation.invoke_async::<i64>(&mut conn))
            .await
        {
            Ok(Ok(val)) => Some(val == 1),
            Ok(Err(err)) => {
                tracing::debug!(key = %redis_key, error = %err, "Redis lockout check failed; falling back to local limiter");
                None
            }
            Err(_) => None,
        }
    }

    async fn redis_record_hit(&self, redis_key: &str, window_secs: u64) -> bool {
        let Some(mut conn) = self.inner.redis.clone() else {
            return false;
        };
        let window_ms = window_secs.max(1).saturating_mul(1000);
        let member = uuid::Uuid::new_v4().simple().to_string();
        let mut invocation = REDIS_RL_RECORD_HIT_SCRIPT.prepare_invoke();
        invocation.key(redis_key).arg(window_ms).arg(&member);
        match tokio::time::timeout(REDIS_RL_TIMEOUT, invocation.invoke_async::<i64>(&mut conn))
            .await
        {
            Ok(Ok(_)) => true,
            Ok(Err(err)) => {
                tracing::debug!(key = %redis_key, error = %err, "Redis record-hit failed; falling back to local limiter");
                false
            }
            Err(_) => false,
        }
    }

    pub(crate) async fn check_rate_limit(
        &self,
        key: &str,
        max_count: u32,
        window_secs: u64,
    ) -> bool {
        let redis_key = format_redis_rl_key("guest_ip", key);
        if let Some(allowed) = self.redis_allow(&redis_key, max_count, window_secs).await {
            return allowed;
        }
        self.inner
            .rate_limiter
            .allow(key, max_count, Duration::from_secs(window_secs.max(1)))
    }

    pub(crate) async fn is_rate_limited(
        &self,
        key: &str,
        max_count: u32,
        window_secs: u64,
    ) -> bool {
        let redis_key = format_redis_rl_key("auth_fail", key);
        if let Some(limited) = self
            .redis_is_limited(&redis_key, max_count, window_secs)
            .await
        {
            return limited;
        }
        self.inner.auth_fail_limiter.is_limited(
            key,
            max_count,
            Duration::from_secs(window_secs.max(1)),
        )
    }

    pub(crate) async fn record_rate_limit_hit(&self, key: &str, window_secs: u64) {
        let redis_key = format_redis_rl_key("auth_fail", key);
        if !self.redis_record_hit(&redis_key, window_secs).await {
            self.inner
                .auth_fail_limiter
                .record_hit(key, Duration::from_secs(window_secs.max(1)));
        }
    }

    pub(crate) fn invalidate_ingest_secrets(&self, project_id: &str) {
        self.inner.ingest_secrets.lock().remove(project_id);
    }

    fn get_cached_ingest_secrets(&self, project_id: &str) -> Option<CachedIngestSecrets> {
        let now = Instant::now();
        self.inner
            .ingest_secrets
            .lock()
            .get(project_id)
            .filter(|entry| entry.is_fresh(now))
            .cloned()
    }

    fn put_cached_ingest_secrets(&self, project_id: &str, entry: CachedIngestSecrets) {
        let mut guard = self.inner.ingest_secrets.lock();
        if guard.len() >= MAX_INGEST_SECRETS_CACHE_ENTRIES && !guard.contains_key(project_id) {
            let now = Instant::now();
            guard.retain(|_, v| v.is_fresh(now));
            if guard.len() >= MAX_INGEST_SECRETS_CACHE_ENTRIES
                && let Some(evict) = guard.keys().next().cloned()
            {
                guard.remove(&evict);
            }
        }
        guard.insert(project_id.to_owned(), entry);
    }

    pub(crate) fn invalidate_slug_caches(&self, slug: &str) {
        self.inner.vault_cache.invalidate_slug(slug);
        self.inner.writeback_cache.invalidate_slug(slug);
    }

    pub(crate) async fn check_ingest_rate_limit(
        &self,
        project_id: &str,
        channel: Option<&str>,
    ) -> bool {
        let rate = *INGEST_RATE_PER_SEC;
        let redis_key = match channel {
            Some(ch) => format!("dt:rl:ingest:{project_id}:{ch}"),
            None => format!("dt:rl:ingest:{project_id}"),
        };
        if let Some(allowed) = self.redis_allow(&redis_key, rate, 1).await {
            return allowed;
        }
        self.inner
            .ingest_rate_limiter
            .allow(&redis_key, rate, Duration::from_secs(1))
    }

    pub(crate) async fn check_writeback_rate_limit(&self, slug: &str) -> bool {
        let rate = *WRITEBACK_RATE_PER_10S;
        let redis_key = format!("dt:rl:writeback:{slug}");
        if let Some(allowed) = self.redis_allow(&redis_key, rate, 10).await {
            return allowed;
        }
        self.inner
            .writeback_rate_limiter
            .allow(&redis_key, rate, Duration::from_secs(10))
    }

    pub(crate) fn get_cached_symbol_dict(
        &self,
        slug: &str,
        revision: &str,
    ) -> Option<(u64, Bytes)> {
        self.inner
            .symbol_dicts
            .lock()
            .get(&(slug, revision) as &dyn StrPairKey)
            .map(|entry| (entry.generation, entry.dtdf_bytes.clone()))
    }

    #[cfg(test)]
    pub(crate) fn for_test() -> Self {
        Self::new(None, None)
    }

    pub(crate) fn bus(&self) -> &Arc<RealtimeBus> {
        &self.inner.bus
    }

    pub(crate) fn collectors(&self) -> &Arc<CollectorManager> {
        &self.inner.collectors
    }

    pub(crate) fn vault_cache(&self) -> &Arc<collector_sources::VaultSourceCache> {
        &self.inner.vault_cache
    }

    pub(crate) fn writeback_cache(&self) -> &Arc<writeback::VaultWritebackCache> {
        &self.inner.writeback_cache
    }

    pub(crate) fn wt_info(&self) -> Option<&WebTransportInfo> {
        self.inner.wt_info.as_ref()
    }

    /// Broadcasts a `PublicationSyncNotice` (and updated `SymbolDictionaryFrame` when symbols
    /// exist) to all connected viewers of `slug`.
    pub(crate) async fn publish_revision_updated(
        &self,
        slug: &str,
        new_revision: &str,
        etag: &str,
        sync_mode: u8,
        published_at_ms: u64,
    ) {
        self.invalidate_slug_caches(slug);
        if let Some((_, dict_bytes)) = self.get_cached_symbol_dict(slug, new_revision) {
            let dict_ev = Arc::new(BusEvent {
                lane: DtrtLane::Control,
                dtdf_bytes: dict_bytes,
                sequence: published_at_ms,
                drop_eligible: false,
            });
            self.inner.bus.publish_publication(slug, dict_ev).await;
        }
        let dtdf = encode_publication_sync_notice(
            slug,
            new_revision,
            Some(etag),
            sync_mode,
            published_at_ms,
        );
        let event = Arc::new(BusEvent {
            lane: DtrtLane::Control,
            dtdf_bytes: Bytes::from(dtdf),
            sequence: published_at_ms,
            drop_eligible: false,
        });
        self.inner.bus.publish_publication(slug, event).await;
    }

    pub(crate) fn cache_symbol_dict_with_gen(
        &self,
        slug: &str,
        revision: &str,
        dict_gen: u64,
        dtdf_bytes: Bytes,
    ) {
        let mut guard = self.inner.symbol_dicts.lock();
        if let Some(existing) = guard.get_mut(&(slug, revision) as &dyn StrPairKey) {
            existing.generation = dict_gen;
            existing.dtdf_bytes = dtdf_bytes;
            return;
        }
        if guard.len() >= MAX_SYMBOL_DICT_CACHE_ENTRIES
            && let Some(evict) = guard.keys().next().cloned()
        {
            guard.remove(&evict);
        }
        guard.insert(
            (slug.to_owned(), revision.to_owned()),
            CachedSymbolDict {
                generation: dict_gen,
                dtdf_bytes,
            },
        );
    }

    /// Convenience helper caching and publishing the `SymbolDictionaryFrame` extracted from a
    /// freshly published `DTPJ` with a single atomic generation allocation so the embedded frame
    /// generation always matches `RealtimeWelcome.dict_generation`.
    pub(crate) fn register_dtpj_symbol_dict(
        &self,
        slug: &str,
        revision: &str,
        dtpj_bytes: &[u8],
    ) -> Option<(u64, Bytes)> {
        let entries = extract_symbol_entries_from_dtpj(dtpj_bytes);
        if entries.is_empty() {
            return None;
        }
        let dict_gen = self
            .inner
            .next_dict_gen
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dtdf = Bytes::from(encode_symbol_dictionary_frame(dict_gen, &entries));
        self.cache_symbol_dict_with_gen(slug, revision, dict_gen, dtdf.clone());
        Some((dict_gen, dtdf))
    }

    /// Broadcasts a raw verified DTDF v2 payload pushed via webhook or south-bound IoT ingest.
    pub(crate) async fn publish_raw_dtdf(
        &self,
        project_id: &str,
        channel: &str,
        lane: DtrtLane,
        sequence: u64,
        dtdf_bytes: Bytes,
    ) {
        let drop_eligible = lane == DtrtLane::Telemetry3d;
        let event = Arc::new(BusEvent {
            lane,
            dtdf_bytes,
            sequence,
            drop_eligible,
        });
        self.inner
            .bus
            .publish_webhook(project_id, channel, event)
            .await;
    }

    /// Converts a JSON webhook event into a `ColumnarTableFrame` and fans it out without
    /// waiting for clients to poll `/api/data-webhook/poll`.
    ///
    /// Honors `streamMode` / `patchMode` (`"replace"` -> `Replace`, `"snapshot"` -> `Snapshot`,
    /// default `"append"` -> `Append`) so full-table webhook pushes do not accumulate stale rows
    /// (`DEF-PUB-RT-04`).
    #[cfg(test)]
    pub(crate) async fn publish_webhook_event(
        &self,
        project_id: &str,
        channel: &str,
        payload: Value,
        sequence: u64,
        now_ms: u64,
    ) {
        self.publish_webhook_event_with_config(
            project_id,
            channel,
            payload,
            sequence,
            now_ms,
            WebhookChannelConfig::default(),
        )
        .await;
    }

    pub(crate) async fn publish_webhook_event_with_config(
        &self,
        project_id: &str,
        channel: &str,
        payload: Value,
        sequence: u64,
        now_ms: u64,
        channel_cfg: WebhookChannelConfig,
    ) {
        // Vault datasource `config.streamMode` takes precedence over payload hints (`DEF-DATA-10`).
        let patch_mode = channel_cfg
            .patch_mode
            .unwrap_or_else(|| resolve_webhook_patch_mode(&payload));
        let max_rows = channel_cfg.max_rows.clamp(1, 10_000);
        let tables = data_webhook::build_tables_from_webhook_events(&[payload], max_rows);
        let multi_table = tables.len() > 1;
        for table in &tables {
            let table_name = table
                .table_name
                .as_deref()
                .or(table.active_sheet.as_deref())
                .unwrap_or("table");
            let is_named_subtable =
                multi_table || !matches!(table_name, "table" | "data" | "sql_result");
            let emitted_table_id = if is_named_subtable {
                table_name
            } else {
                channel
            };
            let (dtdf, _hash, _unchanged) = collector::encode_parsed_table_columnar(
                channel,
                Some(emitted_table_id),
                Some(table_name),
                sequence,
                now_ms,
                patch_mode,
                table,
                None,
            );
            self.publish_raw_dtdf(
                project_id,
                channel,
                DtrtLane::TableData,
                sequence,
                Bytes::from(dtdf),
            )
            .await;
        }
    }
}

pub(crate) fn resolve_webhook_patch_mode(payload: &Value) -> df_wire::TablePatchMode {
    let raw = payload
        .get("streamMode")
        .or_else(|| payload.get("patchMode"))
        .or_else(|| payload.get("mode"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    match raw.as_str() {
        "realtime" | "replace" | "overwrite" | "snapshot" | "full" => {
            df_wire::TablePatchMode::Snapshot
        }
        "upsert" => df_wire::TablePatchMode::UpsertByKey,
        _ => df_wire::TablePatchMode::Append,
    }
}

/// Resolves a vault-backed [`CollectorSource`] (scheduled DB/HTTP polling OR long-lived upstream
/// WebSocket/Socket.IO fan-out) for `source_id`.
///
/// Webhook sources are pushed directly through `RealtimeBus` (zero polling). For remote DB/API/WS
/// sources, credentials are loaded from `publications_vault` rather than exposed to public viewers.
pub(crate) async fn collector_source_for_source(
    state: &AppState,
    slug: &str,
    revision: &str,
    source_id: &str,
    params: &[(String, String)],
) -> Option<CollectorSource> {
    collector_sources::resolve_vault_collector_source(state, slug, revision, source_id, params)
        .await
}

pub(crate) async fn resolve_vault_webhook_channel(
    state: &AppState,
    slug: &str,
    revision: &str,
    source_id: &str,
) -> collector_sources::VaultWebhookResolution {
    collector_sources::resolve_vault_webhook_channel(state, slug, revision, source_id).await
}

#[cfg(test)]
pub(crate) async fn collector_fetcher_for_source(
    state: &AppState,
    slug: &str,
    revision: &str,
    source_id: &str,
    params: &[(String, String)],
) -> Option<(Duration, Arc<dyn collector::CollectorFetcher>)> {
    match collector_source_for_source(state, slug, revision, source_id, params).await? {
        CollectorSource::Poll {
            interval, fetcher, ..
        } => Some((interval, fetcher)),
        CollectorSource::Push { .. } => None,
    }
}

/// Generates or loads the TLS certificate used by the HTTP/3 WebTransport server.
pub(crate) fn load_or_generate_wt_cert(
    extra_hosts: &[String],
) -> anyhow::Result<(
    Vec<CertificateDer<'static>>,
    PrivateKeyDer<'static>,
    Option<String>,
)> {
    if let (Some(cert_path), Some(key_path)) = (
        env::var_os("WT_TLS_CERT").filter(|v| !v.is_empty()),
        env::var_os("WT_TLS_KEY").filter(|v| !v.is_empty()),
    ) {
        let chain: Vec<CertificateDer<'static>> =
            CertificateDer::pem_file_iter(Path::new(&cert_path))?.collect::<Result<_, _>>()?;
        anyhow::ensure!(!chain.is_empty(), "WT_TLS_CERT contains no certificates");
        let key = PrivateKeyDer::from_pem_file(Path::new(&key_path))?;
        return Ok((chain, key, None));
    }

    // Browser `serverCertificateHashes` requires ECDSA P-256 and validity <= 14 days.
    let now = Utc::now();
    let start = now - ChronoDuration::days(1);
    let end = now + ChronoDuration::days(12);
    let mut params = CertificateParams::default();
    params.not_before = date_time_ymd(
        start.year(),
        u8::try_from(start.month()).unwrap_or(1),
        u8::try_from(start.day()).unwrap_or(1),
    );
    params.not_after = date_time_ymd(
        end.year(),
        u8::try_from(end.month()).unwrap_or(1),
        u8::try_from(end.day()).unwrap_or(1),
    );
    params
        .distinguished_name
        .push(DnType::CommonName, "digitaltwin-webtransport");
    params
        .subject_alt_names
        .push(SanType::DnsName("localhost".try_into()?));
    params
        .subject_alt_names
        .push(SanType::IpAddress("127.0.0.1".parse()?));
    params
        .subject_alt_names
        .push(SanType::IpAddress("::1".parse()?));
    for host in extra_hosts {
        let trimmed = host.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(ip) = trimmed.parse() {
            params.subject_alt_names.push(SanType::IpAddress(ip));
        } else if let Ok(dns) = trimmed.to_owned().try_into() {
            params.subject_alt_names.push(SanType::DnsName(dns));
        }
    }
    let key_pair = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256)?;
    let cert = params.self_signed(&key_pair)?;
    let cert_der = cert.der().clone();
    let digest = Sha256::digest(cert_der.as_ref());
    let fingerprint_hex = hex::encode(digest);
    let key_der = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key_pair.serialize_der()));
    Ok((vec![cert_der], key_der, Some(fingerprint_hex)))
}

/// Binds the `web-transport-quinn` listener and returns `(server, wt_info)`.
pub(crate) fn bind_wt_server()
-> anyhow::Result<Option<(web_transport_quinn::Server, WebTransportInfo)>> {
    let wt_disabled = env::var("WT_DISABLED")
        .ok()
        .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
    if wt_disabled {
        return Ok(None);
    }
    let wt_addr: SocketAddr = env::var("WT_ADDR")
        .unwrap_or_else(|_| "127.0.0.1:4433".to_owned())
        .parse()?;
    let extra_hosts: Vec<String> = env::var("WT_CERT_HOSTS")
        .unwrap_or_default()
        .split(',')
        .map(str::to_owned)
        .collect();
    let public_url = env::var("WT_PUBLIC_URL").unwrap_or_else(|_| {
        let host = if wt_addr.ip().is_unspecified() {
            "127.0.0.1".to_owned()
        } else {
            wt_addr.ip().to_string()
        };
        format!("https://{host}:{}/dt/realtime", wt_addr.port())
    });
    let (chain, key, cert_sha256_hex) = load_or_generate_wt_cert(&extra_hosts)?;
    let server = web_transport_quinn::ServerBuilder::new()
        .with_addr(wt_addr)
        .with_certificate(chain, key)?;
    tracing::info!(
        %wt_addr,
        %public_url,
        self_signed = cert_sha256_hex.is_some(),
        "WebTransport HTTP/3 endpoint listening"
    );
    Ok(Some((
        server,
        WebTransportInfo {
            public_url,
            cert_sha256_hex,
        },
    )))
}

/// Spawns the accept loop for an already-bound `web_transport_quinn::Server`.
pub(crate) fn spawn_wt_accept_loop(
    mut server: web_transport_quinn::Server,
    state: AppState,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        while let Some(request) = server.accept().await {
            let state = state.clone();
            tokio::spawn(async move {
                let slug = extract_wt_slug(&request.url);
                let mut resp = ConnectResponse::default();
                if request
                    .protocols
                    .iter()
                    .any(|p| p == REALTIME_WS_SUBPROTOCOL)
                {
                    resp = resp.with_protocol(REALTIME_WS_SUBPROTOCOL.to_owned());
                }
                match request.respond(resp).await {
                    Ok(wt_session) => {
                        session::run_wt_session(wt_session, state, slug).await;
                    }
                    Err(err) => {
                        tracing::debug!(error = %err, "WebTransport session accept failed");
                    }
                }
            });
        }
    })
}

fn extract_wt_slug(url: &url::Url) -> String {
    if let Some((_, val)) = url.query_pairs().find(|(k, _)| k == "slug")
        && !val.trim().is_empty()
    {
        return val.trim().to_owned();
    }
    url.path()
        .strip_prefix("/dt/realtime/")
        .unwrap_or("")
        .trim_matches('/')
        .to_owned()
}

/// Appends zero-RTT realtime discovery headers onto public `DTPJ` responses.
pub(crate) fn apply_discovery_headers(headers: &mut HeaderMap, slug: &str, hub: &RealtimeHub) {
    let ws_path = format!("/api/public/projects/{slug}/realtime/ws");
    if let Ok(val) = HeaderValue::from_str(&ws_path) {
        headers.insert(header::HeaderName::from_static("x-dt-realtime-ws"), val);
    }
    if let Some(wt) = hub.wt_info() {
        if let Ok(val) = HeaderValue::from_str(&wt.public_url) {
            headers.insert(header::HeaderName::from_static("x-dt-realtime-wt"), val);
        }
        if let Some(fp) = &wt.cert_sha256_hex
            && let Ok(val) = HeaderValue::from_str(fp)
        {
            headers.insert(header::HeaderName::from_static("x-dt-wt-cert-sha256"), val);
        }
    }
}

/// `GET /api/public/projects/{slug}/realtime/ws`
///
/// Performs RFC 6455 upgrade via `hyper::upgrade::on` + `tokio_tungstenite::WebSocketStream::from_raw_socket`
/// (reusing TCP port 8080 without depending on `axum::extract::ws`).
pub(crate) async fn ws_handler(
    State(state): State<AppState>,
    AxumPath(slug): AxumPath<String>,
    req: Request,
) -> Response {
    let headers = req.headers();
    let is_upgrade = headers
        .get(header::CONNECTION)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.to_ascii_lowercase().contains("upgrade"))
        && headers
            .get(header::UPGRADE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.eq_ignore_ascii_case("websocket"));
    let Some(ws_key) = headers
        .get(header::SEC_WEBSOCKET_KEY)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
    else {
        return (StatusCode::BAD_REQUEST, "missing Sec-WebSocket-Key").into_response();
    };
    if !is_upgrade {
        return (StatusCode::UPGRADE_REQUIRED, "expected WebSocket upgrade").into_response();
    }

    let select_dtdf = headers
        .get(header::SEC_WEBSOCKET_PROTOCOL)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|protos| {
            protos
                .split(',')
                .any(|p| p.trim() == REALTIME_WS_SUBPROTOCOL)
        });

    let accept_key = derive_accept_key(ws_key.as_bytes());
    let on_upgrade = hyper::upgrade::on(req);
    tokio::spawn(async move {
        let Ok(Ok(upgraded)) = tokio::time::timeout(Duration::from_secs(10), on_upgrade).await
        else {
            return;
        };
        let ws = WebSocketStream::from_raw_socket(TokioIo::new(upgraded), Role::Server, None).await;
        session::run_ws_session(ws, state, slug).await;
    });

    let mut resp = Response::builder()
        .status(StatusCode::SWITCHING_PROTOCOLS)
        .header(header::CONNECTION, "Upgrade")
        .header(header::UPGRADE, "websocket")
        .header(header::SEC_WEBSOCKET_ACCEPT, accept_key);
    if select_dtdf {
        resp = resp.header(header::SEC_WEBSOCKET_PROTOCOL, REALTIME_WS_SUBPROTOCOL);
    }
    resp.body(axum::body::Body::empty())
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

/// `GET /api/public/projects/{slug}/realtime-info`
pub(crate) async fn realtime_info_handler(
    State(state): State<AppState>,
    AxumPath(slug): AxumPath<String>,
) -> Result<Json<Value>, ApiError> {
    let meta = publications::load_published_meta_by_slug(&state, &slug)
        .await?
        .ok_or(ApiError::NotFound)?;
    let wt = state.realtime.wt_info();
    Ok(Json(json!({
        "slug": slug,
        "revision": meta.revision,
        "syncMode": meta.deployment.sync_mode,
        "wsUrl": format!("/api/public/projects/{slug}/realtime/ws"),
        "wtUrl": wt.map(|w| w.public_url.as_str()),
        "certSha256": wt.and_then(|w| w.cert_sha256_hex.as_deref()),
        "subprotocol": REALTIME_WS_SUBPROTOCOL,
    })))
}

/// Loads or builds the cached `SymbolDictionaryFrame` for `(slug, revision)`.
pub(crate) async fn load_symbol_dict_for_slug(
    state: &AppState,
    slug: &str,
    revision: &str,
) -> Option<(u64, Bytes)> {
    if let Some(hit) = state.realtime.get_cached_symbol_dict(slug, revision) {
        return Some(hit);
    }
    let (_, loaded_rev, dtpj_bytes) = publications::load_published_vault_dtpj_by_slug(state, slug)
        .await
        .ok()??;
    let built = state
        .realtime
        .register_dtpj_symbol_dict(slug, &loaded_rev, &dtpj_bytes)?;
    if loaded_rev != revision {
        state
            .realtime
            .cache_symbol_dict_with_gen(slug, revision, built.0, built.1.clone());
    }
    Some(built)
}

/// Extracts `SymbolKind::{Node, Metric, State}` entries from a `DTPJ`'s `DTCD` boards so
/// connected viewers can map 64-bit hashes back to node IDs, state names, and telemetry metrics.
pub(crate) fn extract_symbol_entries_from_dtpj(dtpj_bytes: &[u8]) -> Vec<SymbolEntryInput> {
    let Ok(project) = scene::validate_dtpj(dtpj_bytes) else {
        return Vec::new();
    };
    let mut seen_nodes: HashSet<(String, String)> = HashSet::new();
    let mut seen_states: HashSet<String> = HashSet::new();
    let mut seen_metrics: HashSet<String> = HashSet::new();
    let mut entries = Vec::new();

    let push_node = |slot_id: &str,
                     node_id: &str,
                     seen: &mut HashSet<(String, String)>,
                     out: &mut Vec<SymbolEntryInput>| {
        let trimmed = node_id.trim();
        if trimmed.is_empty() {
            return;
        }
        let slot = slot_id.trim();
        if seen.insert((slot.to_owned(), trimmed.to_owned())) {
            out.push(SymbolEntryInput {
                hash: intern_node_hash64(slot, trimmed),
                slot_id: (!slot.is_empty()).then(|| slot.to_owned()),
                symbol: trimmed.to_owned(),
                kind: df_wire::SymbolKind::Node,
            });
        }
    };
    let push_state =
        |state_name: &str, seen: &mut HashSet<String>, out: &mut Vec<SymbolEntryInput>| {
            let trimmed = state_name.trim();
            if !trimmed.is_empty() && seen.insert(trimmed.to_owned()) {
                out.push(SymbolEntryInput {
                    hash: intern_hash64(trimmed),
                    slot_id: None,
                    symbol: trimmed.to_owned(),
                    kind: df_wire::SymbolKind::State,
                });
            }
        };
    let push_metric =
        |metric_name: &str, seen: &mut HashSet<String>, out: &mut Vec<SymbolEntryInput>| {
            let trimmed = metric_name.trim();
            if !trimmed.is_empty() && seen.insert(trimmed.to_owned()) {
                out.push(SymbolEntryInput {
                    hash: intern_hash64(trimmed),
                    slot_id: None,
                    symbol: trimmed.to_owned(),
                    kind: df_wire::SymbolKind::Metric,
                });
            }
        };

    let collect_board = |board_stack: &digitaltwin_scene::BoardLayerStack,
                         seen_nodes: &mut HashSet<(String, String)>,
                         seen_states: &mut HashSet<String>,
                         seen_metrics: &mut HashSet<String>,
                         entries: &mut Vec<SymbolEntryInput>| {
        if let Some(twin) = board_stack.twin_scene_doc.as_ref() {
            for node in &twin.nodes {
                push_node("", &node.id, seen_nodes, entries);
                if let Some(TwinNodePayload::Marker { states, .. }) = node.payload.as_ref() {
                    for st in states {
                        push_state(&st.state_id, seen_states, entries);
                        if !st.label.is_empty() {
                            push_state(&st.label, seen_states, entries);
                        }
                    }
                }
                for key in node.extra_props.keys() {
                    if let Some(metric) = key.strip_prefix("metric:") {
                        push_metric(metric, seen_metrics, entries);
                    }
                }
            }
        }
        for layer in &board_stack.layers {
            if let Some(ext) = layer.node_ext.as_ref()
                && let Some(TwinNodePayload::Marker { states, .. }) = ext.payload.as_ref()
            {
                for st in states {
                    push_state(&st.state_id, seen_states, entries);
                    if !st.label.is_empty() {
                        push_state(&st.label, seen_states, entries);
                    }
                }
            }
            if let Some(embedded) = layer.twin_scene.as_ref()
                && let Some(twin) = embedded.twin_scene_doc.as_ref()
            {
                for node in &twin.nodes {
                    push_node(&layer.id, &node.id, seen_nodes, entries);
                    if let Some(TwinNodePayload::Marker { states, .. }) = node.payload.as_ref() {
                        for st in states {
                            push_state(&st.state_id, seen_states, entries);
                            if !st.label.is_empty() {
                                push_state(&st.label, seen_states, entries);
                            }
                        }
                    }
                    for key in node.extra_props.keys() {
                        if let Some(metric) = key.strip_prefix("metric:") {
                            push_metric(metric, seen_metrics, entries);
                        }
                    }
                }
            }
        }
    };

    for board in project.boards() {
        let Ok(decoded) = decode_canvas_document(board.canvas_snapshot().bytes()) else {
            continue;
        };
        collect_board(
            &decoded.document.active_board,
            &mut seen_nodes,
            &mut seen_states,
            &mut seen_metrics,
            &mut entries,
        );
        if let Some(fore) = decoded.document.foreboard.as_ref() {
            collect_board(
                fore,
                &mut seen_nodes,
                &mut seen_states,
                &mut seen_metrics,
                &mut entries,
            );
        }
        if let Some(back) = decoded.document.backboard.as_ref() {
            collect_board(
                back,
                &mut seen_nodes,
                &mut seen_states,
                &mut seen_metrics,
                &mut entries,
            );
        }
    }

    if let Ok((_, runtimes)) = scene::extract_dtpj_runtime_json(dtpj_bytes) {
        for scene_val in runtimes {
            if let Some(sources) = scene_val
                .as_object()
                .and_then(|o| o.get("dataSources"))
                .and_then(Value::as_array)
            {
                for src in sources {
                    if let Some(tables) = src.get("tables").and_then(Value::as_array) {
                        for t in tables {
                            if let Some(cols) = t.get("columns").and_then(Value::as_array) {
                                for c in cols {
                                    if let Some(name) =
                                        c.as_str().or_else(|| c.get("name").and_then(Value::as_str))
                                    {
                                        push_metric(name, &mut seen_metrics, &mut entries);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    entries
}

fn extract_provided_token(headers: &HeaderMap) -> Option<&str> {
    for hdr in ["x-dt-ingest-token", "x-webhook-secret", "x-webhook-token"] {
        if let Some(val) = headers
            .get(hdr)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(val);
        }
    }
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|raw| {
            let t = raw.trim();
            t.strip_prefix("Bearer ")
                .or_else(|| t.strip_prefix("bearer "))
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn extract_sig_bytes(headers: &HeaderMap) -> Option<Vec<u8>> {
    let sig_hdr = [
        "x-dt-signature-256",
        "x-webhook-signature-256",
        "x-hub-signature-256",
    ]
    .into_iter()
    .find_map(|hdr| {
        headers
            .get(hdr)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
    })?;
    let hex_sig = sig_hdr
        .strip_prefix("sha256=")
        .or_else(|| sig_hdr.strip_prefix("SHA256="))?;
    hex::decode(hex_sig.trim()).ok()
}

fn matches_any_secret(
    secrets: &[String],
    provided_token: Option<&str>,
    sig_bytes: Option<&[u8]>,
    body: &[u8],
) -> bool {
    if let Some(tok) = provided_token
        && secrets
            .iter()
            .any(|secret| publications::ct_eq_str(secret, tok))
    {
        return true;
    }
    if let Some(sig) = sig_bytes {
        for secret in secrets {
            let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
            if hmac::verify(&key, body, sig).is_ok() {
                return true;
            }
        }
    }
    false
}

/// Checks workspace session or `DT_REALTIME_INGEST_TOKEN` before hitting MySQL/S3.
fn verify_global_ingest_auth(state: &AppState, headers: &HeaderMap, body: &[u8]) -> (bool, bool) {
    if auth::has_valid_session(&state.auth, headers) {
        return (true, true);
    }
    if let Ok(global_token) = env::var("DT_REALTIME_INGEST_TOKEN") {
        let trimmed = global_token.trim();
        if !trimmed.is_empty() {
            let tok = extract_provided_token(headers);
            let sig = extract_sig_bytes(headers);
            if matches_any_secret(&[trimmed.to_owned()], tok, sig.as_deref(), body) {
                return (true, true);
            }
            return (false, true);
        }
    }
    (false, false)
}

/// Verifies bearer/header token, HMAC-SHA256 body signature (`X-DT-Signature-256`), or workspace
/// session authentication before accepting south-bound binary DTDF ingest frames.
pub(crate) async fn verify_ingest_auth(
    state: &AppState,
    headers: &HeaderMap,
    project_id: &str,
    channel: Option<&str>,
    body: &[u8],
) -> Result<(), ApiError> {
    let (global_ok, has_global_secret) = verify_global_ingest_auth(state, headers, body);
    if global_ok {
        return Ok(());
    }
    let cached = load_project_ingest_secrets(state, project_id).await?;
    let scoped = cached.for_channel(channel);
    if scoped.is_empty() && !has_global_secret {
        return Err(ApiError::Unauthorized(
            "未配置二进制遥测接入令牌（请设置 X-DT-Ingest-Token 或项目 Webhook secret）",
        ));
    }
    let tok = extract_provided_token(headers);
    let sig = extract_sig_bytes(headers);
    if matches_any_secret(scoped, tok, sig.as_deref(), body) {
        return Ok(());
    }
    Err(ApiError::Unauthorized("二进制遥测接入鉴权失败"))
}

/// Verifies optional JSON Webhook authentication (enforced strictly whenever the channel has a
/// configured `secret`/`token` in the project or vault DTPJ, `DEF-DATA-10`) and returns the
/// channel's resolved [`WebhookChannelConfig`] (`streamMode` + `maxRows`).
pub(crate) async fn verify_json_webhook_auth_and_config(
    state: &AppState,
    headers: &HeaderMap,
    project_id: &str,
    channel: &str,
    body: &[u8],
) -> Result<WebhookChannelConfig, ApiError> {
    // Fail closed on database/storage errors so transient outages cannot bypass webhook auth (`DEF-DATA-10`).
    let cached = load_project_ingest_secrets(state, project_id).await?;
    let cfg = cached
        .webhook_configs
        .get(channel)
        .cloned()
        .unwrap_or_default();
    let scoped = cached.for_channel(Some(channel));
    if scoped.is_empty() {
        return Ok(cfg);
    }
    if auth::has_valid_session(&state.auth, headers) {
        return Ok(cfg);
    }
    let tok = extract_provided_token(headers);
    let sig = extract_sig_bytes(headers);
    if matches_any_secret(scoped, tok, sig.as_deref(), body) {
        return Ok(cfg);
    }
    Err(ApiError::Unauthorized(
        "Webhook 鉴权失败（请提供有效的 X-Webhook-Secret / Bearer Token 或 X-Webhook-Signature-256 签名）",
    ))
}

async fn load_project_ingest_secrets(
    state: &AppState,
    project_id: &str,
) -> Result<CachedIngestSecrets, ApiError> {
    if let Some(hit) = state.realtime.get_cached_ingest_secrets(project_id) {
        return Ok(hit);
    }
    #[derive(sqlx::FromRow)]
    struct VaultHashRow {
        published_vault_snapshot: Option<String>,
        draft_snapshot: Option<String>,
    }
    let mut entry = CachedIngestSecrets {
        fetched_at: Some(Instant::now()),
        all_secrets: Vec::new(),
        by_channel: HashMap::new(),
        webhook_configs: HashMap::new(),
    };
    let Some(row) = sqlx::query_as::<_, VaultHashRow>(
        "SELECT published_vault_snapshot, draft_snapshot FROM projects WHERE id = ? AND deleted_at IS NULL",
    )
    .bind(project_id)
    .fetch_optional(&state.mysql)
    .await?
    else {
        state.realtime.put_cached_ingest_secrets(project_id, entry.clone());
        return Ok(entry);
    };
    // Load published vault first (authoritative for live channels), then merge any draft-only
    // webhook channels so newly created/edited draft webhooks also enforce secrets & streamMode.
    let mut snapshots: Vec<(&str, String)> = Vec::new();
    if let Some(h) = row.published_vault_snapshot {
        snapshots.push(("publications_vault", h));
    }
    if let Some(h) = row.draft_snapshot
        && !snapshots.iter().any(|(_, existing)| existing == &h)
    {
        snapshots.push(("drafts", h));
    }
    if snapshots.is_empty() {
        state
            .realtime
            .put_cached_ingest_secrets(project_id, entry.clone());
        return Ok(entry);
    }
    let mut loaded_runtimes: Vec<Value> = Vec::new();
    for (ns, hash) in snapshots {
        if let Some(bytes) = state.storage.get_immutable(ns, "dtpj", &hash).await?
            && let Ok((_, runtimes)) = scene::extract_dtpj_runtime_json(&bytes)
        {
            loaded_runtimes.extend(runtimes);
        }
    }
    for scene_val in loaded_runtimes {
        let Some(scene_obj) = scene_val.as_object() else {
            continue;
        };
        for sources in [
            scene_obj.get("dataSources").and_then(Value::as_array),
            scene_obj
                .get("projectSettings")
                .and_then(Value::as_object)
                .and_then(|ps| ps.get("dataSources"))
                .and_then(Value::as_array),
        ]
        .into_iter()
        .flatten()
        {
            for src in sources {
                let Some(obj) = src.as_object() else {
                    continue;
                };
                let cfg = obj.get("config").and_then(Value::as_object);
                let mut ch_keys: Vec<String> = Vec::new();
                if let Some(id) = obj
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    ch_keys.push(id.to_owned());
                }
                for field in ["channel", "webhookChannel"] {
                    if let Some(ch) = cfg
                        .and_then(|c| c.get(field))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        && !ch_keys.iter().any(|k| k == ch)
                    {
                        ch_keys.push(ch.to_owned());
                    }
                }
                if let Some(ep_ch) = collector_sources::extract_webhook_channel_from_source(src)
                    && !ch_keys.iter().any(|k| k == &ep_ch)
                {
                    ch_keys.push(ep_ch);
                }
                let wh_cfg = WebhookChannelConfig {
                    patch_mode: collector_sources::extract_webhook_patch_mode_from_source(src),
                    max_rows: collector_sources::extract_webhook_max_rows_from_source(src),
                };
                for ch in &ch_keys {
                    entry
                        .webhook_configs
                        .entry(ch.clone())
                        .or_insert_with(|| wh_cfg.clone());
                }
                for key in [
                    "secret",
                    "ingestToken",
                    "webhookSecret",
                    "signingKey",
                    "token",
                ] {
                    if let Some(val) = cfg
                        .and_then(|c| c.get(key))
                        .or_else(|| obj.get(key))
                        .and_then(Value::as_str)
                    {
                        let trimmed = val.trim();
                        if !trimmed.is_empty() {
                            if !entry.all_secrets.iter().any(|s| s == trimmed) {
                                entry.all_secrets.push(trimmed.to_owned());
                            }
                            for ch in &ch_keys {
                                let bucket = entry.by_channel.entry(ch.clone()).or_default();
                                if !bucket.iter().any(|s| s == trimmed) {
                                    bucket.push(trimmed.to_owned());
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    state
        .realtime
        .put_cached_ingest_secrets(project_id, entry.clone());
    Ok(entry)
}

/// `POST /api/realtime/ingest/{project_id}` — authenticated, rate-limited south-bound DTDF v2 ingest.
pub(crate) async fn ingest_dtdf_handler(
    State(state): State<AppState>,
    AxumPath(project_id): AxumPath<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let project_id = data_webhook::validate_project_id(&project_id)?;
    // Authenticate (using global token/session or cached project secrets) and rate-limit
    // BEFORE parsing untrusted DTDF bytes, then re-check channel scope purely in memory.
    let (global_ok, has_global_secret) = verify_global_ingest_auth(&state, &headers, &body);
    let cached_secrets = if global_ok {
        None
    } else {
        let loaded = load_project_ingest_secrets(&state, &project_id).await?;
        let tok = extract_provided_token(&headers);
        let sig = extract_sig_bytes(&headers);
        let all = loaded.for_channel(None);
        if all.is_empty() && !has_global_secret {
            return Err(ApiError::Unauthorized(
                "未配置二进制遥测接入令牌（请设置 X-DT-Ingest-Token 或项目 Webhook secret）",
            ));
        }
        if !matches_any_secret(all, tok, sig.as_deref(), &body) {
            return Err(ApiError::Unauthorized("二进制遥测接入鉴权失败"));
        }
        Some(loaded)
    };
    if !state
        .realtime
        .check_ingest_rate_limit(&project_id, None)
        .await
    {
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            [(header::RETRY_AFTER, HeaderValue::from_static("1"))],
            Json(json!({ "ok": false, "error": "遥测写入频率超限" })),
        )
            .into_response());
    }
    let (lane, channel, seq) = classify_ingested_dtdf(&body)?;
    if let Some(loaded) = cached_secrets.as_ref() {
        let tok = extract_provided_token(&headers);
        let sig = extract_sig_bytes(&headers);
        if !matches_any_secret(
            loaded.for_channel(Some(&channel)),
            tok,
            sig.as_deref(),
            &body,
        ) {
            return Err(ApiError::Unauthorized("二进制遥测接入鉴权失败"));
        }
    }
    if !state
        .realtime
        .check_ingest_rate_limit(&project_id, Some(&channel))
        .await
    {
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            [(header::RETRY_AFTER, HeaderValue::from_static("1"))],
            Json(json!({ "ok": false, "error": "遥测写入频率超限" })),
        )
            .into_response());
    }
    state
        .realtime
        .publish_raw_dtdf(&project_id, &channel, lane, seq, body)
        .await;
    Ok((
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "channel": channel,
            "sequence": seq,
        })),
    )
        .into_response())
}

/// Validates and classifies a south-bound DTDF v2 binary payload pushed by IoT gateways/PLC.
pub(crate) fn classify_ingested_dtdf(bytes: &[u8]) -> Result<(DtrtLane, String, u64), ApiError> {
    let env = verify_dtdf_envelope(bytes)
        .map_err(|err| ApiError::InvalidDetail(format!("DTDF v2 帧无效: {err}")))?;
    match env.kind() {
        df_wire::DataFeedKind::ColumnarTableFrame => {
            let frame = env
                .columnar_table()
                .ok_or(ApiError::Invalid("缺少 columnar_table 载荷"))?;
            let channel = data_webhook::validate_channel(frame.source_id())?;
            Ok((DtrtLane::TableData, channel, frame.sequence()))
        }
        df_wire::DataFeedKind::TwinTelemetryFrame => {
            let frame = env
                .twin_telemetry()
                .ok_or(ApiError::Invalid("缺少 twin_telemetry 载荷"))?;
            let channel = data_webhook::validate_channel(frame.source_id())?;
            Ok((DtrtLane::Telemetry3d, channel, frame.sequence()))
        }
        other => Err(ApiError::InvalidDetail(format!(
            "仅支持 ColumnarTableFrame 或 TwinTelemetryFrame，收到 {other:?}"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use digitaltwin_protocol::realtime_wire::{
        TwinPoseInput, encode_twin_telemetry_frame, intern_node_hash64,
    };

    use super::*;

    #[test]
    fn generates_ecdsa_p256_cert_with_valid_sha256_fingerprint_under_14_days() {
        let (chain, _key, fp) =
            load_or_generate_wt_cert(&["twin.local".to_owned(), "10.0.0.5".to_owned()])
                .expect("self-signed cert");
        assert_eq!(chain.len(), 1);
        let hex_fp = fp.expect("fingerprint");
        assert_eq!(hex_fp.len(), 64);
        assert!(hex_fp.bytes().all(|b| b.is_ascii_hexdigit()));
    }

    #[test]
    fn classifies_ingested_dtdf_telemetry_and_rejects_wrong_kind() {
        let tel = encode_twin_telemetry_frame(
            "plc_01",
            12,
            1_700_000_000_000,
            1,
            &[TwinPoseInput {
                node_hash: intern_node_hash64("", "valve"),
                patch_mask: 1,
                state_hash_low32: 0,
                position: [1.0, 2.0, 3.0],
                rotation_deg: [0.0, 0.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                opacity: 1.0,
            }],
            &[],
        );
        let (lane, ch, seq) = classify_ingested_dtdf(&tel).expect("valid telemetry");
        assert_eq!(lane, DtrtLane::Telemetry3d);
        assert_eq!(ch, "plc_01");
        assert_eq!(seq, 12);

        let notice = encode_publication_sync_notice("s", "r", None, 0, 1);
        assert!(classify_ingested_dtdf(&notice).is_err());
    }

    #[test]
    fn extract_wt_slug_prefers_query_then_path() {
        let q = url::Url::parse("https://localhost:4433/dt/realtime?slug=alpha").expect("url");
        assert_eq!(extract_wt_slug(&q), "alpha");
        let p = url::Url::parse("https://localhost:4433/dt/realtime/beta/").expect("url");
        assert_eq!(extract_wt_slug(&p), "beta");
    }

    #[tokio::test]
    async fn webtransport_quic_loopback_stream_and_datagram_roundtrip() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let (chain, key, fp_hex) = load_or_generate_wt_cert(&[]).expect("cert");
        let fp_bytes = hex::decode(fp_hex.expect("fingerprint")).expect("hex");
        let mut server = web_transport_quinn::ServerBuilder::new()
            .with_addr("127.0.0.1:0".parse().expect("addr"))
            .with_certificate(chain, key)
            .expect("bind wt server");
        let addr = server.local_addr().expect("local addr");

        let server_task = tokio::spawn(async move {
            let req = server.accept().await.expect("accept request");
            let mut resp = ConnectResponse::default();
            if req.protocols.iter().any(|p| p == REALTIME_WS_SUBPROTOCOL) {
                resp = resp.with_protocol(REALTIME_WS_SUBPROTOCOL.to_owned());
            }
            let sess = req.respond(resp).await.expect("respond");
            let (mut send, mut recv) = sess.accept_bi().await.expect("accept bi");
            let mut buf = [0u8; 256];
            let n = recv.read(&mut buf).await.expect("read").expect("bytes");
            send.write_all(&buf[..n]).await.expect("echo stream");
            let dg = sess.read_datagram().await.expect("read dg");
            sess.send_datagram(dg).expect("echo dg");
            tokio::time::sleep(Duration::from_millis(50)).await;
        });

        let client = web_transport_quinn::ClientBuilder::new()
            .with_server_certificate_hashes(vec![fp_bytes])
            .expect("client builder");
        let url: url::Url = format!("https://127.0.0.1:{}/dt/realtime?slug=demo", addr.port())
            .parse()
            .expect("url");
        let sess = client.connect(url).await.expect("connect wt");
        let (mut send, mut recv) = sess.open_bi().await.expect("open bi");
        let hello = digitaltwin_protocol::realtime_wire::encode_dtrt_frame(
            DtrtLane::Control,
            1,
            0,
            &digitaltwin_protocol::realtime_wire::encode_realtime_heartbeat(7, 100, 0, false),
            false,
        )
        .expect("frame");
        send.write_all(&hello).await.expect("send bi");
        let mut echoed = [0u8; 256];
        let n = recv
            .read(&mut echoed)
            .await
            .expect("read bi")
            .expect("some");
        assert_eq!(&echoed[..n], hello.as_slice());

        let dg_payload = digitaltwin_protocol::realtime_wire::encode_twin_telemetry_frame(
            "sim",
            99,
            1000,
            1,
            &[TwinPoseInput {
                node_hash: intern_node_hash64("", "pump"),
                patch_mask: 1,
                state_hash_low32: 0,
                position: [1.5, 2.5, 3.5],
                rotation_deg: [0.0, 0.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                opacity: 1.0,
            }],
            &[],
        );
        let dg_frame = digitaltwin_protocol::realtime_wire::encode_dtrt_frame(
            DtrtLane::Telemetry3d,
            99,
            digitaltwin_protocol::realtime_wire::DTRT_FLAG_DROP_ELIGIBLE,
            &dg_payload,
            false,
        )
        .expect("dg frame");
        sess.send_datagram(Bytes::from(dg_frame.clone()))
            .expect("send dg");
        let echoed_dg = sess.read_datagram().await.expect("echo dg");
        assert_eq!(echoed_dg.as_ref(), dg_frame.as_slice());

        server_task.await.expect("server task");
    }

    #[tokio::test]
    async fn auth_fail_lockout_survives_ingest_and_ip_rate_limit_flood() {
        let hub = RealtimeHub::for_test();
        let lock_key = "dt:rl:auth_fail:target-slug";
        for _ in 0..20 {
            hub.record_rate_limit_hit(lock_key, 60).await;
        }
        assert!(hub.is_rate_limited(lock_key, 20, 60).await);

        // Sleep past the 1s ingest window so a shared limiter would prune the 60s lockout bucket.
        tokio::time::sleep(Duration::from_millis(1100)).await;
        for idx in 0..(MAX_RATE_LIMIT_BUCKETS + 200) {
            let _ = hub
                .check_ingest_rate_limit(&format!("proj-{idx}"), Some("ch"))
                .await;
            let _ = hub
                .check_rate_limit(&format!("dt:rl:guest_ip:fake-{idx}:1.2.3.4"), 20, 60)
                .await;
        }
        assert!(
            hub.is_rate_limited(lock_key, 20, 60).await,
            "60s auth lockout must survive 1s ingest pruning and per-IP bucket churn"
        );
    }

    #[test]
    fn webhook_patch_mode_respects_replace_and_snapshot() {
        assert_eq!(
            resolve_webhook_patch_mode(&serde_json::json!({ "streamMode": "replace", "rows": [] })),
            df_wire::TablePatchMode::Snapshot
        );
        assert_eq!(
            resolve_webhook_patch_mode(&serde_json::json!({ "patchMode": "snapshot", "rows": [] })),
            df_wire::TablePatchMode::Snapshot
        );
        assert_eq!(
            resolve_webhook_patch_mode(&serde_json::json!({ "patchMode": "upsert", "rows": [] })),
            df_wire::TablePatchMode::UpsertByKey
        );
        assert_eq!(
            resolve_webhook_patch_mode(&serde_json::json!({ "rows": [] })),
            df_wire::TablePatchMode::Append
        );
    }

    #[test]
    fn str_pair_key_matches_owned_tuple_hash_and_lookup() {
        use std::collections::hash_map::DefaultHasher;

        let owned = ("demo-slug".to_owned(), "rev-42".to_owned());
        let borrowed: &dyn StrPairKey = &("demo-slug", "rev-42");

        let mut h_owned = DefaultHasher::new();
        owned.hash(&mut h_owned);
        let mut h_borrowed = DefaultHasher::new();
        borrowed.hash(&mut h_borrowed);
        assert_eq!(h_owned.finish(), h_borrowed.finish());

        let mut map: HashMap<(String, String), u32> = HashMap::new();
        map.insert(owned, 7);
        assert_eq!(map.get(borrowed), Some(&7));
        assert!(map.contains_key(borrowed));
        assert_eq!(map.get(&("demo-slug", "rev-99") as &dyn StrPairKey), None);
        assert_eq!(map.remove(borrowed), Some(7));
        assert!(map.is_empty());

        // Exercise RealtimeHub::cache_symbol_dict_with_gen in-place update + lookup.
        let hub = RealtimeHub::for_test();
        hub.cache_symbol_dict_with_gen("demo-slug", "rev-1", 1, Bytes::from_static(b"v1"));
        assert_eq!(
            hub.get_cached_symbol_dict("demo-slug", "rev-1"),
            Some((1, Bytes::from_static(b"v1")))
        );
        hub.cache_symbol_dict_with_gen("demo-slug", "rev-1", 2, Bytes::from_static(b"v2"));
        assert_eq!(
            hub.get_cached_symbol_dict("demo-slug", "rev-1"),
            Some((2, Bytes::from_static(b"v2")))
        );
        assert_eq!(hub.get_cached_symbol_dict("demo-slug", "rev-2"), None);
    }
}
