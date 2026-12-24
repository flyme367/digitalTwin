use std::{
    net::IpAddr,
    path::{Path, PathBuf},
    time::Duration,
};

use axum::{
    Extension,
    extract::{Path as AxumPath, Query},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use http::{Method, Request, Uri};
use http_body_util::{BodyExt, Full};
use hyper::body::Bytes;
use rustls::pki_types::ServerName;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use url::Url;
use uuid::Uuid;

use crate::{data_proxy, map3d_geo};

const MAX_TILE_BYTES: usize = 2 * 1024 * 1024;
const TILE_FETCH_TIMEOUT: Duration = Duration::from_secs(4);
const MAX_REDIRECT_HOPS: usize = 2;
const MAX_TILE_ZOOM: u8 = 18;
const WEB_MERCATOR_HALF_CIRCUMFERENCE: f64 = 20_037_508.342_789_244;

/// Allowlisted HTTPS hostnames used by hardcoded [`Map2dTilePreset::upstream_urls`].
const TRUSTED_PRESET_HOSTS: &[&str] = &[
    "webrd01.is.autonavi.com",
    "webrd02.is.autonavi.com",
    "webrd03.is.autonavi.com",
    "webrd04.is.autonavi.com",
    "webst01.is.autonavi.com",
    "webst02.is.autonavi.com",
    "webst03.is.autonavi.com",
    "webst04.is.autonavi.com",
    "server.arcgisonline.com",
    "tile.openstreetmap.org",
];

/// Security policy governing DNS IP checks and redirect targets for map2d tile fetches.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TileUpstreamPolicy {
    /// Hardcoded upstream URLs in [`Map2dTilePreset::upstream_urls`].
    /// Permits RFC 2544 `198.18.0.0/15` (used by local TUN fake-IP DNS proxies on macOS)
    /// during DNS resolution while keeping private/loopback/link-local/metadata/unspecified/
    /// multicast ranges blocked and confining redirects to [`TRUSTED_PRESET_HOSTS`] over HTTPS.
    TrustedPreset,
    /// Arbitrary user-supplied URLs via `/api/map2d/tile-proxy`.
    /// Enforces strict [`data_proxy::is_forbidden_ip`] without any exceptions.
    UserProxy,
}

const fn is_tun_fake_ipv4(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            o[0] == 198 && (o[1] == 18 || o[1] == 19)
        }
        IpAddr::V6(_) => false,
    }
}

pub(crate) fn is_forbidden_tile_ip(ip: IpAddr, policy: TileUpstreamPolicy) -> bool {
    match policy {
        TileUpstreamPolicy::UserProxy => data_proxy::is_forbidden_ip(ip),
        TileUpstreamPolicy::TrustedPreset => {
            !is_tun_fake_ipv4(ip) && data_proxy::is_forbidden_ip(ip)
        }
    }
}

fn is_allowed_preset_url(url: &Url) -> bool {
    if url.scheme() != "https" || !matches!(url.port(), None | Some(443)) {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let lower = host.trim_matches(['[', ']']).to_ascii_lowercase();
    TRUSTED_PRESET_HOSTS.contains(&lower.as_str())
}

#[cfg(test)]
fn validate_tile_url_with_policy(
    raw: &str,
    policy: TileUpstreamPolicy,
) -> Result<Url, &'static str> {
    validate_tile_url_with_proxy(raw, policy, None)
}

fn validate_tile_url_with_proxy(
    raw: &str,
    policy: TileUpstreamPolicy,
    proxy_cfg: Option<&data_proxy::DataProxyConfig>,
) -> Result<Url, &'static str> {
    let url = match policy {
        TileUpstreamPolicy::UserProxy => validate_external_tile_url_with_proxy(raw, proxy_cfg)?,
        TileUpstreamPolicy::TrustedPreset => validate_external_tile_url(raw)?,
    };
    if policy == TileUpstreamPolicy::TrustedPreset && !is_allowed_preset_url(&url) {
        return Err("tile upstream host is not in trusted preset allowlist");
    }
    Ok(url)
}

/// Directories injected into `/api/map2d/*` routes via Axum `Extension`.
#[derive(Clone, Debug)]
pub(crate) struct Map2dConfig {
    pub(crate) kits_dir: PathBuf,
    pub(crate) cache_dir: PathBuf,
    pub(crate) offline: bool,
    pub(crate) proxy: data_proxy::DataProxyConfig,
}

impl Map2dConfig {
    pub(crate) fn from_dirs_with_proxy(
        kits_dir: PathBuf,
        project_data_dir: &Path,
        proxy: data_proxy::DataProxyConfig,
    ) -> Self {
        let offline = std::env::var("MAP2D_OFFLINE")
            .ok()
            .is_some_and(|v| matches!(v.trim(), "1" | "true" | "TRUE" | "yes"));
        Self {
            kits_dir,
            cache_dir: project_data_dir.join("map2d_tile_cache"),
            offline,
            proxy,
        }
    }
}

/// Canonical 2D tile theme preset identifiers matching ShanHaiBi's 7 GIS map presets.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Map2dTilePreset {
    Satellite,
    Basic,
    BlackGold,
    BlueBlack,
    GrassGreen,
    LightBlue,
    DarkBlue,
}

impl Map2dTilePreset {
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        let norm = raw.trim().to_ascii_lowercase();
        match norm.as_str() {
            "satellite" | "map-gis-satellite" | "img" => Some(Self::Satellite),
            "basic" | "streets" | "light" | "vector" | "map-gis" | "map-gis-vector" => {
                Some(Self::Basic)
            }
            "blackgold" | "black-gold" | "map-gis-blackgold" => Some(Self::BlackGold),
            "blueblack" | "blue-black" | "dark" | "map-gis-blueblack" => Some(Self::BlueBlack),
            "grassgreen" | "grass-green" | "map-gis-grassgreen" => Some(Self::GrassGreen),
            "lightblue" | "light-blue" | "map-gis-lightblue" => Some(Self::LightBlue),
            "darkblue" | "dark-blue" | "map-gis-darkblue" => Some(Self::DarkBlue),
            _ => None,
        }
    }

    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Satellite => "satellite",
            Self::Basic => "basic",
            Self::BlackGold => "blackgold",
            Self::BlueBlack => "blueblack",
            Self::GrassGreen => "grassgreen",
            Self::LightBlue => "lightblue",
            Self::DarkBlue => "darkblue",
        }
    }

    /// Upstream disk-cache bucket shared by themes graded from the same base imagery.
    pub(crate) const fn cache_bucket(self) -> &'static str {
        match self {
            Self::Satellite | Self::BlackGold | Self::GrassGreen | Self::BlueBlack => {
                "world_satellite"
            }
            Self::DarkBlue => "amap_road_nolbl",
            Self::Basic | Self::LightBlue => "amap_road_zh",
        }
    }

    pub(crate) const fn upstream_urls(self) -> [&'static str; 3] {
        match self {
            Self::Satellite | Self::BlackGold | Self::GrassGreen | Self::BlueBlack => [
                "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
                "https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}",
                "https://webst0{s2}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}",
            ],
            Self::DarkBlue => [
                "https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=2&style=8&ltype=3&x={x}&y={y}&z={z}",
                "https://webrd0{s2}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=2&style=8&ltype=3&x={x}&y={y}&z={z}",
                "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
            ],
            Self::Basic | Self::LightBlue => [
                "https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=2&style=8&x={x}&y={y}&z={z}",
                "https://webrd0{s2}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=2&style=8&x={x}&y={y}&z={z}",
                "https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer/tile/{z}/{y}/{x}",
            ],
        }
    }

    pub(crate) fn formatted_upstream_urls(self, z: u8, x: u32, y: u32) -> Vec<String> {
        let templates = self.upstream_urls();
        let shard1 = ((x.wrapping_add(y)) % 4) + 1;
        let shard2 = ((shard1) % 4) + 1;
        let mut urls = Vec::with_capacity(3);
        for tmpl in templates {
            let expanded = tmpl
                .replace("{s2}", &shard2.to_string())
                .replace("{s}", &shard1.to_string())
                .replace("{z}", &z.to_string())
                .replace("{x}", &x.to_string())
                .replace("{y}", &y.to_string());
            if !urls.contains(&expanded) {
                urls.push(expanded);
            }
        }
        urls
    }
}

#[derive(Deserialize)]
pub(crate) struct TileProxyQuery {
    url: String,
}

fn validate_tile_coords(z: u8, x: u32, y: u32) -> Result<(), StatusCode> {
    if z > MAX_TILE_ZOOM {
        return Err(StatusCode::BAD_REQUEST);
    }
    let dim = 1u32
        .checked_shl(u32::from(z))
        .ok_or(StatusCode::BAD_REQUEST)?;
    if x >= dim || y >= dim {
        return Err(StatusCode::BAD_REQUEST);
    }
    Ok(())
}

fn json_error(status: StatusCode, message: &str, source_tag: Option<&'static str>) -> Response {
    let mut resp = (status, json!({ "error": message }).to_string()).into_response();
    let headers = resp.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json; charset=utf-8"),
    );
    if let Some(tag) = source_tag {
        headers.insert(
            header::HeaderName::from_static("x-map2d-tile-source"),
            HeaderValue::from_static(tag),
        );
    }
    resp
}

fn detect_tile_content_type(bytes: &[u8], fallback_ct: Option<&str>) -> &'static str {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return "image/png";
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return "image/jpeg";
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return "image/webp";
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return "image/gif";
    }
    if let Some(ct) = fallback_ct {
        let lower = ct
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        match lower.as_str() {
            "image/png" => return "image/png",
            "image/jpeg" | "image/jpg" => return "image/jpeg",
            "image/webp" => return "image/webp",
            "image/gif" => return "image/gif",
            "application/vnd.mapbox-vector-tile" | "application/x-protobuf" => {
                return "application/vnd.mapbox-vector-tile";
            }
            _ => {}
        }
    }
    "application/octet-stream"
}

fn is_allowed_tile_content_type(ct: &str) -> bool {
    let lower = ct
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    lower.is_empty()
        || matches!(
            lower.as_str(),
            "image/png"
                | "image/jpeg"
                | "image/jpg"
                | "image/webp"
                | "image/gif"
                | "application/vnd.mapbox-vector-tile"
                | "application/x-protobuf"
                | "application/octet-stream"
        )
}

fn is_valid_tile_payload(bytes: &[u8], content_type: Option<&str>) -> bool {
    if bytes.is_empty() || bytes.len() > MAX_TILE_BYTES {
        return false;
    }
    // Reject obvious HTML/XML/JSON error pages disguised as 200 OK (including cached files).
    let head = bytes
        .iter()
        .take(32)
        .copied()
        .skip_while(u8::is_ascii_whitespace)
        .take(8)
        .collect::<Vec<u8>>();
    if head.starts_with(b"<!DOC")
        || head.starts_with(b"<html")
        || head.starts_with(b"<HTML")
        || head.starts_with(b"<xml")
        || head.starts_with(b"<?xml")
        || head.starts_with(b"<svg")
        || head.starts_with(b"{")
        || head.starts_with(b"[")
    {
        return false;
    }
    if let Some(ct) = content_type {
        let lower = ct
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "text/html"
                | "text/plain"
                | "application/json"
                | "text/xml"
                | "application/xml"
                | "image/svg+xml"
        ) {
            return false;
        }
        return is_allowed_tile_content_type(&lower);
    }
    true
}

fn tile_response(
    bytes: Vec<u8>,
    content_type: &'static str,
    source_tag: &'static str,
    theme: Option<&'static str>,
) -> Response {
    let mut resp = (StatusCode::OK, bytes).into_response();
    let headers = resp.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=86400"),
    );
    headers.insert(
        header::HeaderName::from_static("x-map2d-tile-source"),
        HeaderValue::from_static(source_tag),
    );
    if let Some(theme_name) = theme {
        headers.insert(
            header::HeaderName::from_static("x-map2d-theme"),
            HeaderValue::from_static(theme_name),
        );
    }
    resp
}

fn validate_external_tile_url(raw: &str) -> Result<Url, &'static str> {
    validate_external_tile_url_with_proxy(raw, None)
}

pub(crate) fn validate_external_tile_url_with_proxy(
    raw: &str,
    proxy_cfg: Option<&data_proxy::DataProxyConfig>,
) -> Result<Url, &'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err("invalid tile URL length");
    }
    let url = Url::parse(trimmed).map_err(|_| "malformed tile URL")?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("only http and https tile URLs are permitted");
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("tile URLs must not embed credentials");
    }
    let port = url.port_or_known_default().ok_or("invalid tile URL port")?;
    let host = url.host_str().ok_or("tile URL missing host")?;
    let lower_host = host
        .trim_matches(['[', ']'])
        .trim_end_matches('.')
        .to_ascii_lowercase();
    let host_allowed = proxy_cfg.is_some_and(|cfg| cfg.is_host_allowed(&lower_host, port));
    let allow_private = proxy_cfg.is_some_and(data_proxy::DataProxyConfig::allow_private);
    if (lower_host == "localhost"
        || lower_host.ends_with(".localhost")
        || lower_host.ends_with(".internal")
        || lower_host.ends_with(".local"))
        && !host_allowed
        && !allow_private
    {
        return Err("private or local tile host is forbidden");
    }
    if let Ok(ip) = lower_host.parse::<IpAddr>() {
        let explicitly_allowed =
            host_allowed || proxy_cfg.is_some_and(|cfg| cfg.is_ip_allowed(ip, port));
        if !explicitly_allowed {
            if data_proxy::is_always_blocked_proxy_ip(ip) {
                return Err("forbidden IP address in tile URL");
            }
            if !allow_private && data_proxy::is_forbidden_ip(ip) {
                return Err("forbidden IP address in tile URL");
            }
        }
    }
    Ok(url)
}

async fn resolve_safe_tile_addrs(
    url: &Url,
    policy: TileUpstreamPolicy,
    proxy_cfg: Option<&data_proxy::DataProxyConfig>,
) -> Result<(Vec<std::net::SocketAddr>, String, String, bool), &'static str> {
    let is_https = url.scheme() == "https";
    let port = url.port_or_known_default().ok_or("invalid tile URL port")?;
    let host_raw = url.host_str().ok_or("tile URL missing host")?;
    let host = host_raw.trim_matches(['[', ']']).to_owned();
    let host_lower = host.trim_end_matches('.').to_ascii_lowercase();
    let host_header = if url.port().is_some() {
        format!("{host_raw}:{port}")
    } else {
        host_raw.to_owned()
    };

    let addrs: Vec<_> = if let Ok(ip) = host.parse::<IpAddr>() {
        vec![std::net::SocketAddr::new(ip, port)]
    } else {
        tokio::net::lookup_host((host.as_str(), port))
            .await
            .map_err(|_| "failed to resolve tile upstream host")?
            .collect()
    };
    if addrs.is_empty() {
        return Err("tile upstream host resolved to no addresses");
    }
    for addr in &addrs {
        let ip = addr.ip();
        match policy {
            TileUpstreamPolicy::TrustedPreset => {
                if is_forbidden_tile_ip(ip, policy) {
                    return Err("tile upstream resolved to a forbidden IP address");
                }
            }
            TileUpstreamPolicy::UserProxy => {
                let explicitly_allowed = proxy_cfg.is_some_and(|cfg| {
                    cfg.is_ip_allowed(ip, addr.port()) || cfg.is_host_allowed(&host_lower, port)
                });
                if explicitly_allowed {
                    continue;
                }
                if data_proxy::is_always_blocked_proxy_ip(ip) {
                    return Err("tile upstream resolved to a forbidden IP address");
                }
                let allow_private =
                    proxy_cfg.is_some_and(data_proxy::DataProxyConfig::allow_private);
                if !allow_private && is_forbidden_tile_ip(ip, policy) {
                    return Err("tile upstream resolved to a forbidden IP address");
                }
            }
        }
    }
    Ok((addrs, host, host_header, is_https))
}

#[cfg(test)]
async fn fetch_remote_tile(
    initial_url: &str,
    policy: TileUpstreamPolicy,
) -> Result<(Vec<u8>, Option<String>), &'static str> {
    fetch_remote_tile_with_proxy(initial_url, policy, None).await
}

async fn fetch_remote_tile_with_proxy(
    initial_url: &str,
    policy: TileUpstreamPolicy,
    proxy_cfg: Option<&data_proxy::DataProxyConfig>,
) -> Result<(Vec<u8>, Option<String>), &'static str> {
    let mut current = validate_tile_url_with_proxy(initial_url, policy, proxy_cfg)?;
    for _hop in 0..=MAX_REDIRECT_HOPS {
        let (addrs, sni_name, host_header, is_https) =
            resolve_safe_tile_addrs(&current, policy, proxy_cfg).await?;
        let path_and_query = match current.query() {
            Some(q) => format!("{}?{q}", current.path()),
            None => current.path().to_owned(),
        };
        let uri = path_and_query
            .parse::<Uri>()
            .map_err(|_| "invalid upstream request URI")?;
        let request = Request::builder()
            .method(Method::GET)
            .uri(uri)
            .header(http::header::HOST, host_header)
            .header(http::header::CONNECTION, "close")
            .header(
                http::header::USER_AGENT,
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            )
            .header(http::header::ACCEPT, "image/*,application/vnd.mapbox-vector-tile,*/*;q=0.5")
            .body(Full::new(Bytes::new()))
            .map_err(|_| "failed to construct upstream tile request")?;

        let response = tokio::time::timeout(TILE_FETCH_TIMEOUT, async {
            let tcp = data_proxy::connect_pinned_tcp(&addrs)
                .await
                .map_err(|_| "failed to connect to tile upstream")?;
            if is_https {
                let connector = data_proxy::tls_connector()
                    .map_err(|_| "failed to initialize TLS connector")?;
                let server_name =
                    ServerName::try_from(sni_name).map_err(|_| "invalid TLS server name")?;
                let tls_stream = connector
                    .connect(server_name, tcp)
                    .await
                    .map_err(|_| "tile upstream TLS handshake failed")?;
                data_proxy::send_http1(tls_stream, request)
                    .await
                    .map_err(|_| "tile upstream HTTP request failed")
            } else {
                data_proxy::send_http1(tcp, request)
                    .await
                    .map_err(|_| "tile upstream HTTP request failed")
            }
        })
        .await
        .map_err(|_| "tile upstream request timed out")??;

        let status = response.status();
        if status.is_redirection() {
            let location = response
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or("redirect response missing Location header")?;
            let next_url = current.join(location).map_err(|_| "invalid redirect URL")?;
            current = validate_tile_url_with_proxy(next_url.as_str(), policy, proxy_cfg)?;
            continue;
        }
        if status != StatusCode::OK {
            return Err("tile upstream returned non-200 status");
        }

        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let mut body_stream = response.into_body();
        let mut collected = Vec::new();
        while let Some(frame_res) = body_stream.frame().await {
            let frame = frame_res.map_err(|_| "failed reading tile upstream body")?;
            if let Some(chunk) = frame.data_ref() {
                if chunk.len() > MAX_TILE_BYTES.saturating_sub(collected.len()) {
                    return Err("tile payload exceeds 2 MB limit");
                }
                collected.extend_from_slice(chunk);
            }
        }
        if !is_valid_tile_payload(&collected, content_type.as_deref()) {
            return Err("invalid or unsupported tile response payload");
        }
        return Ok((collected, content_type));
    }
    Err("too many tile upstream redirects")
}

async fn persist_cache_atomic(cache_path: &Path, bytes: &[u8]) {
    let Some(parent) = cache_path.parent() else {
        return;
    };
    if tokio::fs::create_dir_all(parent).await.is_err() {
        return;
    }
    let tmp_name = format!(
        ".{}.tmp.{}",
        cache_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("tile"),
        Uuid::new_v4().simple()
    );
    let tmp_path = parent.join(tmp_name);
    if tokio::fs::write(&tmp_path, bytes).await.is_err() {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return;
    }
    if tokio::fs::rename(&tmp_path, cache_path).await.is_err() {
        let _ = tokio::fs::remove_file(&tmp_path).await;
    }
}

fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

pub(crate) async fn serve_preset_tile(
    cfg: &Map2dConfig,
    preset: Map2dTilePreset,
    z: u8,
    x: u32,
    y: u32,
) -> Response {
    let cache_path = cfg
        .cache_dir
        .join(preset.cache_bucket())
        .join(z.to_string())
        .join(x.to_string())
        .join(format!("{y}.tile"));

    if let Ok(bytes) = tokio::fs::read(&cache_path).await
        && is_valid_tile_payload(&bytes, None)
    {
        let ct = detect_tile_content_type(&bytes, None);
        return tile_response(bytes, ct, "cache", Some(preset.as_str()));
    }

    if cfg.offline {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "map2d tile proxy is in offline mode",
            Some("offline"),
        );
    }

    for url in preset.formatted_upstream_urls(z, x, y) {
        match fetch_remote_tile_with_proxy(&url, TileUpstreamPolicy::TrustedPreset, None).await {
            Ok((bytes, ct_opt)) => {
                persist_cache_atomic(&cache_path, &bytes).await;
                let ct = detect_tile_content_type(&bytes, ct_opt.as_deref());
                return tile_response(bytes, ct, "upstream", Some(preset.as_str()));
            }
            Err(err) => {
                tracing::warn!(preset = preset.as_str(), %url, error = err, "map2d preset upstream fetch failed");
            }
        }
    }

    json_error(
        StatusCode::BAD_GATEWAY,
        "upstream tile providers unavailable",
        Some("unavailable"),
    )
}

/// `GET /api/map2d/tile/{preset}/{z}/{x}/{y}`
pub(crate) async fn get_preset_tile(
    Extension(cfg): Extension<Map2dConfig>,
    AxumPath((preset_raw, z, x, y)): AxumPath<(String, u8, u32, u32)>,
) -> Response {
    let Some(preset) = Map2dTilePreset::parse(&preset_raw) else {
        return json_error(StatusCode::BAD_REQUEST, "unknown map2d tile preset", None);
    };
    if validate_tile_coords(z, x, y).is_err() {
        return json_error(StatusCode::BAD_REQUEST, "invalid tile coordinates", None);
    }
    serve_preset_tile(&cfg, preset, z, x, y).await
}

/// `GET /api/map2d/tile-proxy?url=<encoded>`
pub(crate) async fn get_tile_proxy(
    Extension(cfg): Extension<Map2dConfig>,
    Query(query): Query<TileProxyQuery>,
) -> Response {
    let validated = match validate_external_tile_url_with_proxy(&query.url, Some(&cfg.proxy)) {
        Ok(u) => u,
        Err(msg) => return json_error(StatusCode::BAD_REQUEST, msg, None),
    };
    let digest = sha256_hex(validated.as_str());
    let shard = &digest[..2];
    let cache_path = cfg
        .cache_dir
        .join("proxy")
        .join(shard)
        .join(format!("{digest}.tile"));

    if let Ok(bytes) = tokio::fs::read(&cache_path).await
        && is_valid_tile_payload(&bytes, None)
    {
        let ct = detect_tile_content_type(&bytes, None);
        return tile_response(bytes, ct, "cache", None);
    }

    if cfg.offline {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "map2d tile proxy is in offline mode",
            Some("offline"),
        );
    }

    match fetch_remote_tile_with_proxy(
        validated.as_str(),
        TileUpstreamPolicy::UserProxy,
        Some(&cfg.proxy),
    )
    .await
    {
        Ok((bytes, ct_opt)) => {
            persist_cache_atomic(&cache_path, &bytes).await;
            let ct = detect_tile_content_type(&bytes, ct_opt.as_deref());
            tile_response(bytes, ct, "upstream", None)
        }
        Err(msg) => json_error(StatusCode::BAD_GATEWAY, msg, Some("unavailable")),
    }
}

fn json_geo_response(bytes: Vec<u8>, source_tag: &'static str) -> Response {
    let mut resp = (StatusCode::OK, bytes).into_response();
    let headers = resp.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json; charset=utf-8"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=86400"),
    );
    headers.insert(
        header::HeaderName::from_static("x-map2d-geo-source"),
        HeaderValue::from_static(source_tag),
    );
    resp
}

fn mercator_to_lon_lat(mx: f64, my: f64) -> [f64; 2] {
    let lon = (mx / WEB_MERCATOR_HALF_CIRCUMFERENCE) * 180.0;
    let lat_rad = (my / WEB_MERCATOR_HALF_CIRCUMFERENCE) * std::f64::consts::PI;
    let lat = lat_rad
        .exp()
        .atan()
        .mul_add(2.0, -std::f64::consts::FRAC_PI_2)
        .to_degrees();
    [lon.clamp(-180.0, 180.0), lat.clamp(-85.051_129, 85.051_129)]
}

/// Converts legacy local-scene `kits/map3d/geo/{adcode}.json` into standard WGS84 GeoJSON
/// `FeatureCollection` using `bboxMercator` (exact inverse Web Mercator) and `localBounds`.
pub(crate) fn convert_map3d_local_pack_to_geojson(bytes: &[u8]) -> Option<Vec<u8>> {
    let val: Value = serde_json::from_slice(bytes).ok()?;
    let obj = val.as_object()?;
    if obj.get("type").and_then(Value::as_str) == Some("FeatureCollection") {
        return Some(bytes.to_vec());
    }
    let adcode = obj.get("adcode").and_then(Value::as_u64)?;
    let local = obj.get("localBounds")?.as_array()?;
    let merc = obj.get("bboxMercator")?.as_array()?;
    if local.len() < 4 || merc.len() < 4 {
        return None;
    }
    let min_lx = local[0].as_f64()?;
    let min_lz = local[1].as_f64()?;
    let max_lx = local[2].as_f64()?;
    let max_lz = local[3].as_f64()?;
    let span_lx = max_lx - min_lx;
    let span_lz = max_lz - min_lz;
    if !span_lx.is_finite() || !span_lz.is_finite() || span_lx.abs() < 1e-6 || span_lz.abs() < 1e-6
    {
        return None;
    }
    let min_mx = merc[0].as_f64()?;
    let min_my = merc[1].as_f64()?;
    let max_mx = merc[2].as_f64()?;
    let max_my = merc[3].as_f64()?;

    let map_uv_bounds = obj.get("mapUvBounds").and_then(Value::as_array);
    let uv_flip_x = map_uv_bounds.is_some_and(|uv| {
        uv.len() >= 4 && uv[0].as_f64().unwrap_or(0.0) > uv[2].as_f64().unwrap_or(0.0)
    });
    let uv_flip_z = map_uv_bounds.is_some_and(|uv| {
        uv.len() >= 4 && uv[1].as_f64().unwrap_or(0.0) > uv[3].as_f64().unwrap_or(0.0)
    });

    let raw_features = obj.get("features")?.as_array()?;
    let mut out_features = Vec::with_capacity(raw_features.len());
    for feat in raw_features {
        let f_obj = feat.as_object()?;
        let name = f_obj.get("name").and_then(Value::as_str).unwrap_or("");
        let feat_adcode = f_obj.get("adcode").and_then(Value::as_u64);
        let Some(polygons) = f_obj.get("polygons").and_then(Value::as_array) else {
            continue;
        };
        let mut multi_coords: Vec<Value> = Vec::new();
        for ring_val in polygons {
            let Some(ring_arr) = ring_val.as_array() else {
                continue;
            };
            let mut ring_coords: Vec<Value> = Vec::with_capacity(ring_arr.len() + 1);
            for pt in ring_arr {
                let Some(pair) = pt.as_array() else { continue };
                if pair.len() < 2 {
                    continue;
                }
                let (Some(lx), Some(lz)) = (pair[0].as_f64(), pair[1].as_f64()) else {
                    continue;
                };
                // `map3d/geo` flips X/Z relative to Mercator per `mapUvBounds`:
                // `[max_lx, min_lz, min_lx, max_lz, 0, 0, 1, 1]` means `max_lx -> west`, `min_lz -> north`.
                let u = if uv_flip_x {
                    (max_lx - lx) / span_lx
                } else {
                    (lx - min_lx) / span_lx
                };
                let v = if uv_flip_z {
                    (lz - min_lz) / span_lz
                } else {
                    (max_lz - lz) / span_lz
                };
                let mx = min_mx + u * (max_mx - min_mx);
                let my = min_my + v * (max_my - min_my);
                let [lon, lat] = mercator_to_lon_lat(mx, my);
                ring_coords.push(json!([
                    (lon * 1e5).round() / 1e5,
                    (lat * 1e5).round() / 1e5
                ]));
            }
            if ring_coords.len() >= 3 {
                if ring_coords.first() != ring_coords.last()
                    && let Some(first) = ring_coords.first().cloned()
                {
                    ring_coords.push(first);
                }
                multi_coords.push(json!([ring_coords]));
            }
        }
        if multi_coords.is_empty() {
            continue;
        }
        let mut props = json!({ "name": name });
        if let Some(code) = feat_adcode
            && let Some(m) = props.as_object_mut()
        {
            m.insert("adcode".to_owned(), json!(code));
        }
        out_features.push(json!({
            "type": "Feature",
            "properties": props,
            "geometry": {
                "type": "MultiPolygon",
                "coordinates": multi_coords,
            }
        }));
    }
    serde_json::to_vec(&json!({
        "type": "FeatureCollection",
        "adcode": adcode,
        "features": out_features,
    }))
    .ok()
}

pub(crate) async fn serve_geo_scope(
    cfg: &Map2dConfig,
    scope_raw: &str,
    allow_upstream: bool,
) -> Response {
    let scope = scope_raw.trim().to_ascii_lowercase();
    let static_rel = match scope.as_str() {
        "china" | "100000" => Some("map2d/geo/china-provinces.geojson"),
        "world" => Some("map2d/geo/ne_110m_admin_0_countries.geojson"),
        "land" => Some("map2d/geo/ne_110m_land.geojson"),
        "usa" => Some("map2d/geo/us-states.geojson"),
        "basemap" | "basemap-vectors" => Some("map2d/geo/basemap-vectors.json"),
        "labels" | "basemap-labels" => Some("map2d/geo/basemap-labels.json"),
        _ => None,
    };

    if let Some(rel) = static_rel {
        let full = cfg.kits_dir.join(rel);
        if let Ok(bytes) = tokio::fs::read(&full).await
            && !bytes.is_empty()
        {
            return json_geo_response(bytes, "local-map2d");
        }
    }

    if let Ok(adcode) = map3d_geo::validate_adcode(&scope) {
        let upstream_resp = map3d_geo::serve_map3d_geo_from_dirs(
            &cfg.kits_dir,
            &cfg.cache_dir.join("map3d_geo"),
            adcode,
            allow_upstream && !cfg.offline,
        )
        .await;
        if upstream_resp.status() == StatusCode::OK {
            let source_is_local = upstream_resp
                .headers()
                .get("x-map3d-geo-source")
                .and_then(|v| v.to_str().ok())
                == Some("local");
            if let Ok(collected) = upstream_resp.into_body().collect().await {
                let bytes = collected.to_bytes();
                if source_is_local
                    && let Some(converted) = convert_map3d_local_pack_to_geojson(&bytes)
                {
                    return json_geo_response(converted, "local-converted");
                }
                return json_geo_response(bytes.to_vec(), "map3d-cache");
            }
        }
        return json_error(StatusCode::NOT_FOUND, "map2d geo scope not found", None);
    }

    json_error(StatusCode::BAD_REQUEST, "invalid map2d geo scope", None)
}

/// `GET /api/map2d/geo/{scope}`
pub(crate) async fn get_geo_scope(
    Extension(cfg): Extension<Map2dConfig>,
    AxumPath(scope_raw): AxumPath<String>,
) -> Response {
    serve_geo_scope(&cfg, &scope_raw, true).await
}

const MAX_GEO_PROXY_BYTES: usize = 8 * 1024 * 1024;

fn is_valid_geojson_payload(bytes: &[u8]) -> bool {
    if bytes.is_empty() || bytes.len() > MAX_GEO_PROXY_BYTES {
        return false;
    }
    let Ok(val) = serde_json::from_slice::<serde_json::Value>(bytes) else {
        return false;
    };
    val.as_object()
        .and_then(|o| o.get("features"))
        .and_then(serde_json::Value::as_array)
        .is_some()
}

async fn fetch_remote_geojson(
    initial_url: &str,
    proxy_cfg: Option<&data_proxy::DataProxyConfig>,
) -> Result<Vec<u8>, &'static str> {
    let mut current =
        validate_tile_url_with_proxy(initial_url, TileUpstreamPolicy::UserProxy, proxy_cfg)?;
    for _hop in 0..=MAX_REDIRECT_HOPS {
        let (addrs, sni_name, host_header, is_https) =
            resolve_safe_tile_addrs(&current, TileUpstreamPolicy::UserProxy, proxy_cfg).await?;
        let path_and_query = match current.query() {
            Some(q) => format!("{}?{q}", current.path()),
            None => current.path().to_owned(),
        };
        let uri = path_and_query
            .parse::<Uri>()
            .map_err(|_| "invalid upstream geojson URI")?;
        let request = Request::builder()
            .method(Method::GET)
            .uri(uri)
            .header(http::header::HOST, host_header)
            .header(http::header::CONNECTION, "close")
            .header(
                http::header::ACCEPT,
                "application/geo+json,application/json,*/*;q=0.5",
            )
            .header(
                http::header::USER_AGENT,
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
            )
            .body(Full::new(Bytes::new()))
            .map_err(|_| "failed to construct upstream geojson request")?;
        let response = tokio::time::timeout(Duration::from_secs(8), async {
            let tcp = data_proxy::connect_pinned_tcp(&addrs)
                .await
                .map_err(|_| "failed to connect to geojson upstream")?;
            if is_https {
                let connector = data_proxy::tls_connector()
                    .map_err(|_| "failed to initialize TLS connector")?;
                let server_name =
                    ServerName::try_from(sni_name).map_err(|_| "invalid TLS server name")?;
                let tls_stream = connector
                    .connect(server_name, tcp)
                    .await
                    .map_err(|_| "geojson upstream TLS handshake failed")?;
                data_proxy::send_http1(tls_stream, request)
                    .await
                    .map_err(|_| "geojson upstream HTTP request failed")
            } else {
                data_proxy::send_http1(tcp, request)
                    .await
                    .map_err(|_| "geojson upstream HTTP request failed")
            }
        })
        .await
        .map_err(|_| "geojson upstream request timed out")??;
        let status = response.status();
        if status.is_redirection() {
            let location = response
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or("redirect response missing Location header")?;
            let next_url = current.join(location).map_err(|_| "invalid redirect URL")?;
            current = validate_tile_url_with_proxy(
                next_url.as_str(),
                TileUpstreamPolicy::UserProxy,
                proxy_cfg,
            )?;
            continue;
        }
        if status != StatusCode::OK {
            return Err("geojson upstream returned non-200 status");
        }
        let mut body_stream = response.into_body();
        let mut collected = Vec::new();
        while let Some(frame_res) = body_stream.frame().await {
            let frame = frame_res.map_err(|_| "failed reading geojson upstream body")?;
            if let Some(chunk) = frame.data_ref() {
                if chunk.len() > MAX_GEO_PROXY_BYTES.saturating_sub(collected.len()) {
                    return Err("geojson payload exceeds 8 MB limit");
                }
                collected.extend_from_slice(chunk);
            }
        }
        if !is_valid_geojson_payload(&collected) {
            return Err("invalid or non-FeatureCollection GeoJSON payload");
        }
        return Ok(collected);
    }
    Err("too many geojson upstream redirects")
}

/// `GET /api/map2d/geo-proxy?url=<encoded>` — SSRF-guarded proxy for user GeoJSON & WFS GetFeature endpoints.
pub(crate) async fn get_geo_proxy(
    Extension(cfg): Extension<Map2dConfig>,
    Query(query): Query<TileProxyQuery>,
) -> Response {
    let validated = match validate_external_tile_url_with_proxy(&query.url, Some(&cfg.proxy)) {
        Ok(u) => u,
        Err(msg) => return json_error(StatusCode::BAD_REQUEST, msg, None),
    };
    let digest = sha256_hex(validated.as_str());
    let shard = &digest[..2];
    let cache_path = cfg
        .cache_dir
        .join("geo_proxy")
        .join(shard)
        .join(format!("{digest}.json"));
    if let Ok(bytes) = tokio::fs::read(&cache_path).await
        && is_valid_geojson_payload(&bytes)
    {
        return json_geo_response(bytes, "geo-cache");
    }
    if cfg.offline {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "map2d geo proxy is in offline mode",
            Some("offline"),
        );
    }
    match fetch_remote_geojson(validated.as_str(), Some(&cfg.proxy)).await {
        Ok(bytes) => {
            persist_cache_atomic(&cache_path, &bytes).await;
            json_geo_response(bytes, "geo-upstream")
        }
        Err(msg) => json_error(StatusCode::BAD_GATEWAY, msg, Some("unavailable")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preset_parsing_and_coord_validation_reject_invalid_inputs() {
        assert_eq!(
            Map2dTilePreset::parse("darkblue"),
            Some(Map2dTilePreset::DarkBlue)
        );
        assert_eq!(
            Map2dTilePreset::parse("map-gis-darkblue"),
            Some(Map2dTilePreset::DarkBlue)
        );
        assert_eq!(
            Map2dTilePreset::parse("satellite"),
            Some(Map2dTilePreset::Satellite)
        );
        assert_eq!(Map2dTilePreset::parse("unknown"), None);

        assert_eq!(validate_tile_coords(0, 0, 0), Ok(()));
        assert_eq!(validate_tile_coords(4, 15, 15), Ok(()));
        assert_eq!(validate_tile_coords(4, 16, 0), Err(StatusCode::BAD_REQUEST));
        assert_eq!(validate_tile_coords(19, 0, 0), Err(StatusCode::BAD_REQUEST));
    }

    #[test]
    fn ssrf_guard_blocks_private_loopback_metadata_and_bad_schemes() {
        for bad in [
            "http://127.0.0.1/tile.png",
            "http://localhost:8080/tile.png",
            "http://localhost./tile.png",
            "http://localhost.:8080/tile.png",
            "http://sub.localhost./tile.png",
            "http://printer.local./tile.png",
            "http://svc.internal./tile.png",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.5/tile.png",
            "http://192.168.1.1/tile.png",
            "http://[::1]/tile.png",
            "file:///etc/passwd",
            "ftp://example.com/a.png",
            "https://user:pass@example.com/tile.png",
        ] {
            assert!(
                validate_external_tile_url(bad).is_err(),
                "expected SSRF guard to reject {bad}"
            );
        }
        assert!(validate_external_tile_url("https://tile.openstreetmap.org/4/13/6.png").is_ok());
        assert!(is_valid_geojson_payload(
            br#"{"type":"FeatureCollection","features":[]}"#
        ));
        assert!(!is_valid_geojson_payload(b"<html><body>err</body></html>"));
        assert!(!is_valid_geojson_payload(br#"{"error":"nope"}"#));
    }

    #[test]
    fn upstream_policy_allows_tun_fake_ip_only_for_trusted_presets() {
        let fake_ip: IpAddr = "198.18.0.70".parse().expect("valid ip");
        let fake_ip_upper: IpAddr = "198.19.255.254".parse().expect("valid ip");
        assert!(!is_forbidden_tile_ip(
            fake_ip,
            TileUpstreamPolicy::TrustedPreset
        ));
        assert!(!is_forbidden_tile_ip(
            fake_ip_upper,
            TileUpstreamPolicy::TrustedPreset
        ));
        assert!(is_forbidden_tile_ip(fake_ip, TileUpstreamPolicy::UserProxy));
        assert!(is_forbidden_tile_ip(
            fake_ip_upper,
            TileUpstreamPolicy::UserProxy
        ));

        for forbidden in [
            "127.0.0.1",
            "10.0.0.1",
            "169.254.169.254",
            "192.168.1.1",
            "172.16.0.1",
            "0.0.0.0",
            "224.0.0.1",
            "198.51.100.1",
            "::1",
            "::ffff:198.18.0.70",
        ] {
            let ip: IpAddr = forbidden.parse().expect("valid ip");
            assert!(
                is_forbidden_tile_ip(ip, TileUpstreamPolicy::TrustedPreset),
                "TrustedPreset must reject {forbidden}"
            );
            assert!(
                is_forbidden_tile_ip(ip, TileUpstreamPolicy::UserProxy),
                "UserProxy must reject {forbidden}"
            );
        }

        for preset in [
            Map2dTilePreset::Satellite,
            Map2dTilePreset::Basic,
            Map2dTilePreset::BlackGold,
            Map2dTilePreset::BlueBlack,
            Map2dTilePreset::GrassGreen,
            Map2dTilePreset::LightBlue,
            Map2dTilePreset::DarkBlue,
        ] {
            for url in preset.formatted_upstream_urls(4, 13, 6) {
                assert!(
                    validate_tile_url_with_policy(&url, TileUpstreamPolicy::TrustedPreset).is_ok(),
                    "preset {:?} url {url} must satisfy TrustedPreset policy",
                    preset
                );
            }
        }

        assert_eq!(Map2dTilePreset::Satellite.cache_bucket(), "world_satellite");
        assert_eq!(Map2dTilePreset::BlackGold.cache_bucket(), "world_satellite");
        assert_eq!(
            Map2dTilePreset::GrassGreen.cache_bucket(),
            "world_satellite"
        );
        assert_eq!(Map2dTilePreset::BlueBlack.cache_bucket(), "world_satellite");
        assert_eq!(Map2dTilePreset::Basic.cache_bucket(), "amap_road_zh");
        assert_eq!(Map2dTilePreset::LightBlue.cache_bucket(), "amap_road_zh");
        assert_eq!(Map2dTilePreset::DarkBlue.cache_bucket(), "amap_road_nolbl");

        for rejected in [
            "https://evil.example/4/13/6.png",
            "http://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/4/6/13",
            "https://server.arcgisonline.com:8443/ArcGIS/rest/services/World_Imagery/MapServer/tile/4/6/13",
            "https://198.18.0.70/4/13/6.png",
            "https://[::ffff:198.18.0.70]/4/13/6.png",
            "https://basemaps.cartocdn.com/dark_all/4/13/6.png",
            "https://basemaps.cartocdn.com/light_all/4/13/6.png",
            "https://sub.basemaps.cartocdn.com/dark_all/4/13/6.png",
        ] {
            assert!(
                validate_tile_url_with_policy(rejected, TileUpstreamPolicy::TrustedPreset).is_err(),
                "TrustedPreset must reject redirect/url target {rejected}"
            );
        }

        for rejected in [
            "https://198.18.0.70/4/13/6.png",
            "http://198.18.0.70/4/13/6.png",
            "https://[::ffff:198.18.0.70]/4/13/6.png",
        ] {
            assert!(
                validate_tile_url_with_policy(rejected, TileUpstreamPolicy::UserProxy).is_err(),
                "UserProxy must reject fake-IP literal {rejected}"
            );
        }
    }

    #[tokio::test]
    #[ignore = "requires outbound network and local TUN fake-IP DNS environment"]
    async fn live_trusted_preset_fetches_succeed_and_user_proxy_blocks_fake_ip() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        for url in [
            "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/4/6/13",
            "https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/4/6/13",
            "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/4/6/13",
            "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/4/6/13",
        ] {
            let (bytes, ct) = fetch_remote_tile(url, TileUpstreamPolicy::TrustedPreset)
                .await
                .unwrap_or_else(|e| panic!("TrustedPreset fetch failed for {url}: {e}"));
            assert!(!bytes.is_empty(), "empty payload for {url}");
            assert!(
                is_valid_tile_payload(&bytes, ct.as_deref()),
                "invalid payload for {url} (ct={ct:?}, len={})",
                bytes.len()
            );
        }

        let blocked = fetch_remote_tile(
            "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/4/6/13",
            TileUpstreamPolicy::UserProxy,
        )
        .await;
        assert_eq!(
            blocked.unwrap_err(),
            "tile upstream resolved to a forbidden IP address"
        );
    }

    #[tokio::test]
    async fn preset_tile_serves_disk_cache_and_respects_offline_flag() {
        let tmp = std::env::temp_dir().join(format!("dt_map2d_tile_test_{}", Uuid::new_v4()));
        let cfg = Map2dConfig {
            kits_dir: tmp.join("kits"),
            cache_dir: tmp.join("cache"),
            offline: true,
            proxy: data_proxy::DataProxyConfig::default(),
        };
        let png_bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4];
        let tile_path = cfg.cache_dir.join("amap_road_nolbl/4/13/6.tile");
        tokio::fs::create_dir_all(tile_path.parent().expect("parent"))
            .await
            .expect("mkdir");
        tokio::fs::write(&tile_path, &png_bytes)
            .await
            .expect("write");

        let hit = serve_preset_tile(&cfg, Map2dTilePreset::DarkBlue, 4, 13, 6).await;
        assert_eq!(hit.status(), StatusCode::OK);
        assert_eq!(
            hit.headers()
                .get("x-map2d-tile-source")
                .and_then(|v| v.to_str().ok()),
            Some("cache")
        );
        assert_eq!(
            hit.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("image/png")
        );
        assert_eq!(
            hit.headers()
                .get("x-map2d-theme")
                .and_then(|v| v.to_str().ok()),
            Some("darkblue")
        );

        let miss = serve_preset_tile(&cfg, Map2dTilePreset::DarkBlue, 4, 0, 0).await;
        assert_eq!(miss.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            miss.headers()
                .get("x-map2d-tile-source")
                .and_then(|v| v.to_str().ok()),
            Some("offline")
        );

        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }

    #[tokio::test]
    async fn geo_scope_serves_local_map2d_assets_and_converts_map3d_province_pack() {
        let kits_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../kits");
        let cfg = Map2dConfig {
            kits_dir,
            cache_dir: std::env::temp_dir().join(format!("dt_map2d_geo_{}", Uuid::new_v4())),
            offline: true,
            proxy: data_proxy::DataProxyConfig::default(),
        };

        for scope in [
            "china",
            "world",
            "usa",
            "basemap",
            "basemap-vectors",
            "labels",
            "basemap-labels",
        ] {
            let resp = serve_geo_scope(&cfg, scope, false).await;
            assert_eq!(
                resp.status(),
                StatusCode::OK,
                "scope {scope} should succeed"
            );
            assert_eq!(
                resp.headers()
                    .get("x-map2d-geo-source")
                    .and_then(|v| v.to_str().ok()),
                Some("local-map2d")
            );
        }

        let zj = serve_geo_scope(&cfg, "330000", false).await;
        assert_eq!(zj.status(), StatusCode::OK);
        assert_eq!(
            zj.headers()
                .get("x-map2d-geo-source")
                .and_then(|v| v.to_str().ok()),
            Some("local-converted")
        );
        let body = zj.into_body().collect().await.expect("body").to_bytes();
        let parsed: Value = serde_json::from_slice(&body).expect("json");
        assert_eq!(
            parsed.get("type").and_then(Value::as_str),
            Some("FeatureCollection")
        );
        let feats = parsed
            .get("features")
            .and_then(Value::as_array)
            .expect("features");
        assert!(
            feats.len() >= 10,
            "Zhejiang should have 11 prefecture cities, got {}",
            feats.len()
        );

        let bad = serve_geo_scope(&cfg, "../etc", false).await;
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
    }

    #[test]
    fn payload_validator_rejects_html_json_svg_and_empty_error_bodies() {
        assert!(!is_valid_tile_payload(b"", Some("image/png")));
        assert!(!is_valid_tile_payload(
            b"<!DOCTYPE html><html>",
            Some("image/png")
        ));
        assert!(!is_valid_tile_payload(
            b"{\"error\":\"nope\"}",
            Some("application/json")
        ));
        assert!(!is_valid_tile_payload(b"{\"error\":\"nope\"}", None));
        assert!(!is_valid_tile_payload(
            b"<svg xmlns='http://www.w3.org/2000/svg'/>",
            None
        ));
        assert!(!is_valid_tile_payload(b"not found", Some("text/plain")));
        assert!(is_valid_tile_payload(
            &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A],
            Some("image/png")
        ));
    }

    #[test]
    fn converts_map3d_local_packs_to_accurate_wgs84_city_coordinates() {
        let kits_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../kits/map3d/geo");
        let avg_center = |val: &Value, target: &str| -> [f64; 2] {
            let feats = val
                .get("features")
                .and_then(Value::as_array)
                .expect("features");
            let feat = feats
                .iter()
                .find(|f| f.pointer("/properties/name").and_then(Value::as_str) == Some(target))
                .expect("feature present");
            let mut sum = [0.0_f64; 2];
            let mut count = 0usize;
            for poly in feat
                .pointer("/geometry/coordinates")
                .and_then(Value::as_array)
                .expect("polys")
            {
                for ring in poly.as_array().expect("rings") {
                    for pt in ring.as_array().expect("pts") {
                        sum[0] += pt[0].as_f64().expect("lon");
                        sum[1] += pt[1].as_f64().expect("lat");
                        count += 1;
                    }
                }
            }
            [sum[0] / count as f64, sum[1] / count as f64]
        };

        for (file, feature, expected) in [
            ("100000.json", "北京市", [116.39, 40.20]),
            ("330000.json", "杭州市", [119.50, 29.87]),
            ("110000.json", "东城区", [116.42, 39.92]),
            ("650000.json", "乌鲁木齐市", [87.84, 43.65]),
        ] {
            let raw = std::fs::read(kits_dir.join(file)).expect("read pack");
            let converted = convert_map3d_local_pack_to_geojson(&raw).expect("convert");
            let parsed: Value = serde_json::from_slice(&converted).expect("parse geojson");
            let got = avg_center(&parsed, feature);
            assert!(
                (got[0] - expected[0]).abs() < 0.8 && (got[1] - expected[1]).abs() < 0.8,
                "{file} {feature}: got {got:?}, expected near {expected:?}"
            );
        }
    }

    #[tokio::test]
    async fn user_proxy_respects_data_proxy_allowlist_and_allow_private_while_blocking_metadata() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let png_bytes: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4];
        let geo_bytes = br#"{"type":"FeatureCollection","features":[]}"#;

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let srv = tokio::spawn(async move {
            for _ in 0..4 {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = [0u8; 2048];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                if req.starts_with("GET /geo.json") {
                    let header = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        geo_bytes.len()
                    );
                    let _ = sock.write_all(header.as_bytes()).await;
                    let _ = sock.write_all(geo_bytes).await;
                } else {
                    let header = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        png_bytes.len()
                    );
                    let _ = sock.write_all(header.as_bytes()).await;
                    let _ = sock.write_all(png_bytes).await;
                }
            }
        });

        let tmp = std::env::temp_dir().join(format!("dt_map2d_proxy_policy_{}", Uuid::new_v4()));
        let tile_url = format!("http://127.0.0.1:{port}/tile.png");
        let geo_url = format!("http://127.0.0.1:{port}/geo.json");

        // 1. Default strict config blocks loopback with 400.
        let strict_cfg = Map2dConfig {
            kits_dir: tmp.join("kits"),
            cache_dir: tmp.join("cache_strict"),
            offline: false,
            proxy: data_proxy::DataProxyConfig::default(),
        };
        let blocked_tile = get_tile_proxy(
            Extension(strict_cfg.clone()),
            Query(TileProxyQuery {
                url: tile_url.clone(),
            }),
        )
        .await;
        assert_eq!(blocked_tile.status(), StatusCode::BAD_REQUEST);
        let blocked_geo = get_geo_proxy(
            Extension(strict_cfg.clone()),
            Query(TileProxyQuery {
                url: geo_url.clone(),
            }),
        )
        .await;
        assert_eq!(blocked_geo.status(), StatusCode::BAD_REQUEST);
        let blocked_trailing_dot_tile = get_tile_proxy(
            Extension(strict_cfg.clone()),
            Query(TileProxyQuery {
                url: format!("http://localhost.:{port}/tile.png"),
            }),
        )
        .await;
        assert_eq!(blocked_trailing_dot_tile.status(), StatusCode::BAD_REQUEST);
        let blocked_trailing_dot_geo = get_geo_proxy(
            Extension(strict_cfg),
            Query(TileProxyQuery {
                url: format!("http://localhost.:{port}/geo.json"),
            }),
        )
        .await;
        assert_eq!(blocked_trailing_dot_geo.status(), StatusCode::BAD_REQUEST);

        // 2. DATA_PROXY_ALLOWLIST permits matching host:port on both tile-proxy and geo-proxy.
        let allowlist_cfg = Map2dConfig {
            kits_dir: tmp.join("kits"),
            cache_dir: tmp.join("cache_allowlist"),
            offline: false,
            proxy: data_proxy::DataProxyConfig::parse_with_options(
                &format!("127.0.0.1:{port}"),
                false,
            ),
        };
        let ok_tile = get_tile_proxy(
            Extension(allowlist_cfg.clone()),
            Query(TileProxyQuery {
                url: tile_url.clone(),
            }),
        )
        .await;
        assert_eq!(ok_tile.status(), StatusCode::OK);
        let ok_geo = get_geo_proxy(
            Extension(allowlist_cfg),
            Query(TileProxyQuery {
                url: geo_url.clone(),
            }),
        )
        .await;
        assert_eq!(ok_geo.status(), StatusCode::OK);

        // 3. DATA_PROXY_ALLOW_PRIVATE=true permits loopback/private/TUN while still blocking metadata IP.
        let priv_cfg = Map2dConfig {
            kits_dir: tmp.join("kits"),
            cache_dir: tmp.join("cache_private"),
            offline: false,
            proxy: data_proxy::DataProxyConfig::parse_with_options("", true),
        };
        let ok_tile_priv = get_tile_proxy(
            Extension(priv_cfg.clone()),
            Query(TileProxyQuery { url: tile_url }),
        )
        .await;
        assert_eq!(ok_tile_priv.status(), StatusCode::OK);
        let ok_geo_priv = get_geo_proxy(
            Extension(priv_cfg.clone()),
            Query(TileProxyQuery { url: geo_url }),
        )
        .await;
        assert_eq!(ok_geo_priv.status(), StatusCode::OK);
        let blocked_meta = get_geo_proxy(
            Extension(priv_cfg.clone()),
            Query(TileProxyQuery {
                url: "http://169.254.169.254/latest/meta-data/".to_owned(),
            }),
        )
        .await;
        assert_eq!(blocked_meta.status(), StatusCode::BAD_REQUEST);
        assert!(
            validate_external_tile_url_with_proxy(
                "http://198.18.0.70/4/13/6.png",
                Some(&priv_cfg.proxy)
            )
            .is_ok()
        );

        srv.abort();
        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }
}
