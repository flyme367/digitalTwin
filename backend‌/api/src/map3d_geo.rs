use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use axum::{
    Extension,
    extract::Path as AxumPath,
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use http::{Method, Request, Uri};
use http_body_util::{BodyExt, Full};
use hyper::body::Bytes;
use rustls::pki_types::ServerName;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::data_proxy;

/// Kits + runtime cache configuration injected into `/api/map3d/geo/{adcode}` via Axum `Extension`.
#[derive(Clone, Debug)]
pub(crate) struct Map3dGeoConfig {
    pub(crate) kits_dir: PathBuf,
    pub(crate) cache_dir: PathBuf,
    pub(crate) offline: bool,
}

const DATAV_HOST: &str = "geo.datav.aliyun.com";
const DATAV_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_GEOJSON_BYTES: usize = 8 * 1024 * 1024;

/// Validates a 6-digit GB/T 2260 administrative division adcode (`100000..=999999`).
pub(crate) fn validate_adcode(raw: &str) -> Result<u32, StatusCode> {
    let trimmed = raw.trim();
    if trimmed.len() != 6 || !trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let code = trimmed
        .parse::<u32>()
        .map_err(|_| StatusCode::BAD_REQUEST)?;
    if !(100_000..=999_999).contains(&code) {
        return Err(StatusCode::BAD_REQUEST);
    }
    Ok(code)
}

fn json_bytes_response(body: Vec<u8>, source_tag: &'static str) -> Response {
    let mut resp = (StatusCode::OK, body).into_response();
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
        header::HeaderName::from_static("x-map3d-geo-source"),
        HeaderValue::from_static(source_tag),
    );
    resp
}

fn not_found_response(adcode: u32) -> Response {
    let payload = json!({
        "error": "map3d geo boundary not found",
        "adcode": adcode,
    });
    let mut resp = (StatusCode::NOT_FOUND, payload.to_string()).into_response();
    resp.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json; charset=utf-8"),
    );
    resp
}

fn is_valid_geojson_feature_collection(bytes: &[u8]) -> bool {
    let Ok(val) = serde_json::from_slice::<Value>(bytes) else {
        return false;
    };
    let Some(obj) = val.as_object() else {
        return false;
    };
    if obj.get("type").and_then(Value::as_str) != Some("FeatureCollection") {
        return false;
    }
    obj.get("features")
        .and_then(Value::as_array)
        .is_some_and(|arr| !arr.is_empty())
}

async fn fetch_datav_path(path: &str) -> Option<Vec<u8>> {
    let uri = path.parse::<Uri>().ok()?;
    let request = Request::builder()
        .method(Method::GET)
        .uri(uri)
        .header(http::header::HOST, DATAV_HOST)
        .header(http::header::CONNECTION, "close")
        .header(http::header::USER_AGENT, "DigitalTwin-Map3D-GeoCache/1.0")
        .header(http::header::ACCEPT, "application/json")
        .body(Full::new(Bytes::new()))
        .ok()?;

    let fetch_future = async move {
        let addrs: Vec<_> = tokio::net::lookup_host((DATAV_HOST, 443))
            .await
            .ok()?
            .collect();
        if addrs.is_empty() {
            return None;
        }
        let tcp = data_proxy::connect_pinned_tcp(&addrs).await.ok()?;
        let connector = data_proxy::tls_connector().ok()?;
        let server_name = ServerName::try_from(DATAV_HOST.to_owned()).ok()?;
        let tls_stream = connector.connect(server_name, tcp).await.ok()?;
        let response = data_proxy::send_http1(tls_stream, request).await.ok()?;
        if response.status() != StatusCode::OK {
            return None;
        }
        let mut body_stream = response.into_body();
        let mut collected = Vec::new();
        while let Some(frame_res) = body_stream.frame().await {
            let frame = frame_res.ok()?;
            if let Some(chunk) = frame.data_ref() {
                if chunk.len() > MAX_GEOJSON_BYTES.saturating_sub(collected.len()) {
                    return None;
                }
                collected.extend_from_slice(chunk);
            }
        }
        if is_valid_geojson_feature_collection(&collected) {
            Some(collected)
        } else {
            None
        }
    };

    tokio::time::timeout(DATAV_TIMEOUT, fetch_future)
        .await
        .ok()
        .flatten()
}

async fn fetch_datav_geojson(adcode: u32) -> Option<Vec<u8>> {
    // Prefer `_full.json` (child subdivisions); fall back to `{adcode}.json` for leaf counties/districts
    // and direct-administered cities (e.g. 510104, 110108, 441900, 710000).
    let full_path = format!("/areas_v3/bound/{adcode}_full.json");
    if let Some(bytes) = fetch_datav_path(&full_path).await {
        return Some(bytes);
    }
    let leaf_path = format!("/areas_v3/bound/{adcode}.json");
    fetch_datav_path(&leaf_path).await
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
            .unwrap_or("geo"),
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

pub(crate) async fn serve_map3d_geo_from_dirs(
    kits_dir: &Path,
    runtime_cache_dir: &Path,
    adcode: u32,
    allow_upstream_fetch: bool,
) -> Response {
    let geo_dir: PathBuf = kits_dir.join("map3d/geo");
    let local_pack = geo_dir.join(format!("{adcode}.json"));
    if let Ok(bytes) = tokio::fs::read(&local_pack).await
        && !bytes.is_empty()
    {
        return json_bytes_response(bytes, "local");
    }

    let runtime_cache_path = runtime_cache_dir.join(format!("{adcode}_datav.json"));
    if let Ok(bytes) = tokio::fs::read(&runtime_cache_path).await
        && !bytes.is_empty()
    {
        return json_bytes_response(bytes, "cache");
    }

    let bundled_cache_path = geo_dir.join("cache").join(format!("{adcode}_datav.json"));
    if let Ok(bytes) = tokio::fs::read(&bundled_cache_path).await
        && !bytes.is_empty()
    {
        return json_bytes_response(bytes, "cache");
    }

    if allow_upstream_fetch && let Some(bytes) = fetch_datav_geojson(adcode).await {
        persist_cache_atomic(&runtime_cache_path, &bytes).await;
        return json_bytes_response(bytes, "datav-fetched");
    }

    not_found_response(adcode)
}

#[cfg(test)]
pub(crate) async fn serve_map3d_geo_from_dir(
    kits_dir: &Path,
    adcode: u32,
    allow_upstream_fetch: bool,
) -> Response {
    serve_map3d_geo_from_dirs(
        kits_dir,
        &kits_dir.join("map3d/geo/cache"),
        adcode,
        allow_upstream_fetch,
    )
    .await
}

/// Serves 3D map administrative boundaries with a 3-tier lookup:
/// 1) Pre-baked local GeoPacks (`kits/map3d/geo/{adcode}.json`)
/// 2) Disk-persisted DataV county GeoJSON cache (writable runtime cache dir, falling back to read-only `kits/map3d/geo/cache/`)
/// 3) Live fetch from DataV GeoAtlas persisted atomically to the writable runtime cache dir (disabled when offline).
pub(crate) async fn get_map3d_geo(
    Extension(cfg): Extension<Map3dGeoConfig>,
    AxumPath(adcode_raw): AxumPath<String>,
) -> Response {
    let adcode = match validate_adcode(&adcode_raw) {
        Ok(code) => code,
        Err(status) => {
            let mut resp = (
                status,
                json!({ "error": "invalid 6-digit administrative adcode" }).to_string(),
            )
                .into_response();
            resp.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json; charset=utf-8"),
            );
            return resp;
        }
    };

    serve_map3d_geo_from_dirs(&cfg.kits_dir, &cfg.cache_dir, adcode, !cfg.offline).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;

    #[test]
    fn validate_adcode_accepts_six_digits_and_rejects_traversal() {
        assert_eq!(validate_adcode("650000"), Ok(650_000));
        assert_eq!(validate_adcode("650100"), Ok(650_100));
        assert_eq!(validate_adcode("100000"), Ok(100_000));
        assert_eq!(validate_adcode("../etc"), Err(StatusCode::BAD_REQUEST));
        assert_eq!(validate_adcode("65010"), Err(StatusCode::BAD_REQUEST));
        assert_eq!(validate_adcode("050100"), Err(StatusCode::BAD_REQUEST));
        assert_eq!(validate_adcode("650100a"), Err(StatusCode::BAD_REQUEST));
    }

    #[tokio::test]
    async fn serve_map3d_geo_prefers_local_then_disk_cache_then_404() {
        let tmp_root = std::env::temp_dir().join(format!("dt_map3d_geo_test_{}", Uuid::new_v4()));
        let geo_dir = tmp_root.join("map3d/geo");
        let cache_dir = geo_dir.join("cache");
        tokio::fs::create_dir_all(&cache_dir)
            .await
            .expect("create test cache dir");

        let local_body = br#"{"adcode":650000,"features":[]}"#;
        tokio::fs::write(geo_dir.join("650000.json"), local_body)
            .await
            .expect("write local pack");

        let cached_body =
            r#"{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"name":"天山区"}}]}"#
                .as_bytes();
        tokio::fs::write(cache_dir.join("650100_datav.json"), cached_body)
            .await
            .expect("write cache pack");

        let local_resp = serve_map3d_geo_from_dir(&tmp_root, 650_000, false).await;
        assert_eq!(local_resp.status(), StatusCode::OK);
        assert_eq!(
            local_resp
                .headers()
                .get("x-map3d-geo-source")
                .and_then(|v| v.to_str().ok()),
            Some("local")
        );
        let local_bytes = local_resp
            .into_body()
            .collect()
            .await
            .expect("read local body")
            .to_bytes();
        assert_eq!(local_bytes.as_ref(), local_body);

        let cache_resp = serve_map3d_geo_from_dir(&tmp_root, 650_100, false).await;
        assert_eq!(cache_resp.status(), StatusCode::OK);
        assert_eq!(
            cache_resp
                .headers()
                .get("x-map3d-geo-source")
                .and_then(|v| v.to_str().ok()),
            Some("cache")
        );

        let missing_resp = serve_map3d_geo_from_dir(&tmp_root, 659_999, false).await;
        assert_eq!(missing_resp.status(), StatusCode::NOT_FOUND);

        // Runtime cache dir is preferred over bundled read-only kits cache dir.
        let runtime_cache_dir = tmp_root.join("runtime_cache");
        tokio::fs::create_dir_all(&runtime_cache_dir)
            .await
            .expect("create runtime cache dir");
        tokio::fs::write(
            runtime_cache_dir.join("650100_datav.json"),
            br#"{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"name":"runtime"}}]}"#,
        )
        .await
        .expect("write runtime cache");
        let rt_resp =
            serve_map3d_geo_from_dirs(&tmp_root, &runtime_cache_dir, 650_100, false).await;
        assert_eq!(rt_resp.status(), StatusCode::OK);
        let rt_bytes = rt_resp
            .into_body()
            .collect()
            .await
            .expect("read runtime body")
            .to_bytes();
        assert!(std::str::from_utf8(&rt_bytes).unwrap().contains("runtime"));

        let _ = tokio::fs::remove_dir_all(&tmp_root).await;
    }
}
