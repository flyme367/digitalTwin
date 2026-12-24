use std::{
    env,
    fmt::Write as _,
    io,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use anyhow::{Context, bail};
use axum::body::Bytes;
use chrono::{DateTime, Utc};
use http::{Method, Request, StatusCode, Uri, header};
use http_body_util::{BodyExt, Full};
use hyper_util::{
    client::legacy::{Client, connect::HttpConnector},
    rt::{TokioExecutor, TokioIo},
};
use quick_xml::{Reader as XmlReader, events::Event as XmlEvent};
use ring::hmac;
use rustls::{ClientConfig, RootCertStore, pki_types::ServerName};
use sha2::{Digest, Sha256};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use url::Url;

use crate::error::ApiError;

const DEFAULT_ENDPOINT: &str = "http://127.0.0.1:9000";
const DEFAULT_REGION: &str = "cn-east-1";
const DEFAULT_BUCKET: &str = "digitaltwin";
const DEFAULT_ACCESS_KEY: &str = "digitaltwin";
const DEFAULT_SECRET_KEY: &str = "digitaltwin-rustfs-local";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const HEALTH_TIMEOUT: Duration = Duration::from_secs(2);
const BLOCKING_HASH_THRESHOLD_BYTES: usize = 64 * 1024;
const EMPTY_SHA256_HEX: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

#[derive(Clone)]
pub(crate) struct ObjectStore {
    inner: Arc<ObjectStoreInner>,
}

struct ObjectStoreInner {
    config: S3Config,
    http_client: Client<HttpConnector, Full<Bytes>>,
    tls_connector: TlsConnector,
    local_fallback_root: PathBuf,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct S3Config {
    pub(crate) scheme: String,
    pub(crate) host: String,
    pub(crate) port: Option<u16>,
    pub(crate) region: String,
    pub(crate) bucket: String,
    pub(crate) access_key: String,
    pub(crate) secret_key: String,
    /// `true` for Path-Style (`http://127.0.0.1:9000/<bucket>/<key>`, default for RustFS/MinIO);
    /// `false` for Virtual-Hosted Style (`https://<bucket>.oss-cn-hangzhou.aliyuncs.com/<key>`,
    /// required by Alibaba Cloud OSS).
    pub(crate) force_path_style: bool,
    pub(crate) key_prefix: String,
    pub(crate) auto_create_bucket: bool,
}

#[derive(Debug, PartialEq, Eq)]
struct TargetEndpoint {
    scheme: String,
    connect_host: String,
    connect_port: u16,
    host_header: String,
    canonical_uri: String,
}

impl S3Config {
    pub(crate) fn from_env() -> anyhow::Result<Self> {
        let endpoint = env_or("S3_ENDPOINT", DEFAULT_ENDPOINT);
        let region = env_or("S3_REGION", DEFAULT_REGION);
        let bucket = env_or("S3_BUCKET", DEFAULT_BUCKET);
        let access_key = env_or("S3_ACCESS_KEY", DEFAULT_ACCESS_KEY);
        let secret_key = env_or("S3_SECRET_KEY", DEFAULT_SECRET_KEY);
        let force_path_style = env::var("S3_FORCE_PATH_STYLE")
            .ok()
            .and_then(|val| parse_bool(&val));
        let key_prefix = env::var("S3_KEY_PREFIX").unwrap_or_default();
        let auto_create_bucket = env::var("S3_AUTO_CREATE_BUCKET")
            .ok()
            .and_then(|val| parse_bool(&val))
            .unwrap_or(true);

        Self::parse(
            &endpoint,
            &region,
            &bucket,
            &access_key,
            &secret_key,
            force_path_style,
            &key_prefix,
            auto_create_bucket,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn parse(
        endpoint: &str,
        region: &str,
        bucket: &str,
        access_key: &str,
        secret_key: &str,
        force_path_style: Option<bool>,
        key_prefix: &str,
        auto_create_bucket: bool,
    ) -> anyhow::Result<Self> {
        let parsed = Url::parse(endpoint).context("parse S3_ENDPOINT URL")?;
        let scheme = match parsed.scheme() {
            "http" | "https" => parsed.scheme().to_owned(),
            other => bail!("unsupported S3_ENDPOINT scheme: {other}"),
        };
        let host = parsed
            .host_str()
            .filter(|h| !h.is_empty())
            .context("S3_ENDPOINT missing host")?
            .to_owned();
        let port = parsed.port();

        let bucket = bucket.trim();
        if bucket.is_empty() {
            bail!("S3_BUCKET must not be empty");
        }
        let region = region.trim();
        if region.is_empty() {
            bail!("S3_REGION must not be empty");
        }

        // Alibaba Cloud OSS requires virtual-hosted style (`<bucket>.oss-*.aliyuncs.com`),
        // whereas local RustFS / IP endpoints use path style (`127.0.0.1:9000/<bucket>`).
        let resolved_path_style = force_path_style
            .unwrap_or_else(|| !host.to_ascii_lowercase().ends_with(".aliyuncs.com"));

        let normalized_prefix = key_prefix.trim_matches('/');
        let key_prefix = if normalized_prefix.is_empty() {
            String::new()
        } else {
            format!("{normalized_prefix}/")
        };

        Ok(Self {
            scheme,
            host,
            port,
            region: region.to_owned(),
            bucket: bucket.to_owned(),
            access_key: access_key.trim().to_owned(),
            secret_key: secret_key.trim().to_owned(),
            force_path_style: resolved_path_style,
            key_prefix,
            auto_create_bucket,
        })
    }

    fn resolve_target(&self, object_key: Option<&str>) -> TargetEndpoint {
        let default_port = if self.scheme == "https" { 443 } else { 80 };
        let connect_port = self.port.unwrap_or(default_port);
        let connect_host = if self.force_path_style {
            self.host.clone()
        } else {
            format!("{}.{}", self.bucket, self.host)
        };
        let host_header = match self.port {
            Some(port) if port != default_port => format!("{connect_host}:{port}"),
            _ => connect_host.clone(),
        };

        let canonical_uri = match (self.force_path_style, object_key) {
            (true, None) => format!("/{}", s3_uri_encode(&self.bucket, false)),
            (true, Some(key)) => format!(
                "/{}/{}",
                s3_uri_encode(&self.bucket, false),
                s3_uri_encode(key.trim_start_matches('/'), true)
            ),
            (false, None) => "/".to_owned(),
            (false, Some(key)) => format!("/{}", s3_uri_encode(key.trim_start_matches('/'), true)),
        };

        TargetEndpoint {
            scheme: self.scheme.clone(),
            connect_host,
            connect_port,
            host_header,
            canonical_uri,
        }
    }

    fn object_key(&self, namespace: &str, hash: &str, ext: &str) -> String {
        format!("{}{namespace}/{hash}{ext}", self.key_prefix)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct StoredObjectEntry {
    pub(crate) key: String,
    pub(crate) hash: String,
    pub(crate) byte_len: u64,
    pub(crate) last_modified: Option<DateTime<Utc>>,
    pub(crate) from_local_fallback: bool,
}

impl ObjectStore {
    pub(crate) fn from_env(local_fallback_root: PathBuf) -> anyhow::Result<Self> {
        let config = S3Config::from_env()?;
        Self::from_config(config, local_fallback_root)
    }

    pub(crate) fn local_fallback_root(&self) -> &Path {
        &self.inner.local_fallback_root
    }

    #[cfg(test)]
    pub(crate) fn for_test(endpoint: &str, local_fallback_root: PathBuf) -> anyhow::Result<Self> {
        let config = S3Config::parse(
            endpoint,
            DEFAULT_REGION,
            DEFAULT_BUCKET,
            DEFAULT_ACCESS_KEY,
            DEFAULT_SECRET_KEY,
            Some(true),
            "",
            false,
        )?;
        Self::from_config(config, local_fallback_root)
    }

    fn from_config(config: S3Config, local_fallback_root: PathBuf) -> anyhow::Result<Self> {
        let mut connector = HttpConnector::new();
        connector.set_connect_timeout(Some(Duration::from_secs(5)));
        connector.enforce_http(true);
        let http_client = Client::builder(TokioExecutor::new())
            .pool_idle_timeout(Duration::from_secs(60))
            .build(connector);

        let _ = rustls::crypto::ring::default_provider().install_default();
        let mut root_store = RootCertStore::empty();
        root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let tls_config = ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .context("configure rustls protocol versions")?
            .with_root_certificates(root_store)
            .with_no_client_auth();
        let tls_connector = TlsConnector::from(Arc::new(tls_config));

        Ok(Self {
            inner: Arc::new(ObjectStoreInner {
                config,
                http_client,
                tls_connector,
                local_fallback_root,
            }),
        })
    }

    pub(crate) async fn ensure_bucket(&self) -> anyhow::Result<()> {
        let (status, _) = self
            .send_s3(Method::HEAD, None, "", None, Bytes::new(), REQUEST_TIMEOUT)
            .await
            .context("HEAD S3 bucket")?;
        if status.is_success() {
            return Ok(());
        }
        if status == StatusCode::NOT_FOUND && self.inner.config.auto_create_bucket {
            let (create_status, body) = self
                .send_s3(Method::PUT, None, "", None, Bytes::new(), REQUEST_TIMEOUT)
                .await
                .context("PUT S3 bucket")?;
            if create_status.is_success() || create_status == StatusCode::CONFLICT {
                tracing::info!(bucket = %self.inner.config.bucket, "created object storage bucket");
                return Ok(());
            }
            let detail = String::from_utf8_lossy(&body);
            bail!(
                "create bucket '{}' failed with HTTP {}: {}",
                self.inner.config.bucket,
                create_status,
                detail
            );
        }
        if !self.inner.config.auto_create_bucket && status == StatusCode::FORBIDDEN {
            return Ok(());
        }
        bail!(
            "check bucket '{}' failed with HTTP {}",
            self.inner.config.bucket,
            status
        )
    }

    pub(crate) async fn health_check(&self) -> bool {
        self.send_s3(Method::HEAD, None, "", None, Bytes::new(), HEALTH_TIMEOUT)
            .await
            .is_ok_and(|(status, _)| {
                status.is_success()
                    || (!self.inner.config.auto_create_bucket && status == StatusCode::FORBIDDEN)
            })
    }

    pub(crate) async fn put_immutable(
        &self,
        namespace: &str,
        ext: &str,
        bytes: Bytes,
        content_type: &str,
    ) -> Result<String, ApiError> {
        let hash = content_hash_async(bytes.clone()).await?;
        self.put_immutable_with_hash(namespace, ext, bytes, content_type, &hash)
            .await
    }

    pub(crate) async fn put_immutable_with_hash(
        &self,
        namespace: &str,
        ext: &str,
        bytes: Bytes,
        content_type: &str,
        hash: &str,
    ) -> Result<String, ApiError> {
        debug_assert!(is_valid_hash(hash));
        let key = self.inner.config.object_key(namespace, hash, ext);

        if let Ok((status, _)) = self
            .send_s3(
                Method::HEAD,
                Some(&key),
                "",
                None,
                Bytes::new(),
                REQUEST_TIMEOUT,
            )
            .await
            && status.is_success()
        {
            return Ok(hash.to_owned());
        }

        let (status, response_body) = self
            .send_s3_with_payload_hash(
                Method::PUT,
                Some(&key),
                "",
                Some(content_type),
                bytes,
                Some(hash),
                REQUEST_TIMEOUT,
            )
            .await
            .map_err(|err| {
                tracing::error!(error = %err, key = %key, "upload object to S3 failed");
                io::Error::other(err)
            })?;

        if !status.is_success() {
            let detail = String::from_utf8_lossy(&response_body);
            tracing::error!(%status, key = %key, detail = %detail, "S3 PUT returned error status");
            return Err(io::Error::other(format!("S3 PUT {key} failed with {status}")).into());
        }

        Ok(hash.to_owned())
    }

    pub(crate) async fn get_immutable(
        &self,
        namespace: &str,
        ext: &str,
        hash: &str,
    ) -> Result<Option<Bytes>, ApiError> {
        if !is_valid_hash(hash) {
            return Ok(None);
        }
        let key = self.inner.config.object_key(namespace, hash, ext);
        let (status, body) = self
            .send_s3(
                Method::GET,
                Some(&key),
                "",
                None,
                Bytes::new(),
                REQUEST_TIMEOUT,
            )
            .await
            .map_err(|err| {
                tracing::error!(error = %err, key = %key, "fetch object from S3 failed");
                io::Error::other(err)
            })?;

        if status.is_success() {
            return Ok(Some(body));
        }
        if status == StatusCode::NOT_FOUND {
            let fallback_path = self.inner.local_fallback_root.join(namespace).join(hash);
            if let Ok(local_bytes) = tokio::fs::read(&fallback_path).await {
                return Ok(Some(Bytes::from(local_bytes)));
            }
            return Ok(None);
        }

        let detail = String::from_utf8_lossy(&body);
        tracing::error!(%status, key = %key, detail = %detail, "S3 GET returned error status");
        Err(io::Error::other(format!("S3 GET {key} failed with {status}")).into())
    }

    pub(crate) async fn delete_immutable(
        &self,
        namespace: &str,
        ext: &str,
        hash: &str,
    ) -> Result<bool, ApiError> {
        if !is_valid_hash(hash) {
            return Ok(false);
        }
        let key = self.inner.config.object_key(namespace, hash, ext);
        let (status, body) = self
            .send_s3(
                Method::DELETE,
                Some(&key),
                "",
                None,
                Bytes::new(),
                REQUEST_TIMEOUT,
            )
            .await
            .map_err(|err| {
                tracing::error!(error = %err, key = %key, "delete object from S3 failed");
                io::Error::other(err)
            })?;
        let deleted_s3 = if status == StatusCode::NO_CONTENT || status.is_success() {
            true
        } else if status == StatusCode::NOT_FOUND {
            false
        } else {
            let detail = String::from_utf8_lossy(&body);
            tracing::error!(%status, key = %key, detail = %detail, "S3 DELETE returned error status");
            return Err(io::Error::other(format!("S3 DELETE {key} failed with {status}")).into());
        };

        let fallback_path = self.inner.local_fallback_root.join(namespace).join(hash);
        let deleted_local = match tokio::fs::remove_file(&fallback_path).await {
            Ok(()) => true,
            Err(err) if err.kind() == io::ErrorKind::NotFound => false,
            Err(err) => return Err(err.into()),
        };
        Ok(deleted_s3 || deleted_local)
    }

    pub(crate) async fn list_namespace_objects(
        &self,
        namespace: &str,
    ) -> Result<Vec<StoredObjectEntry>, ApiError> {
        let trimmed_ns = namespace.trim_matches('/');
        let prefix = format!("{}{trimmed_ns}/", self.inner.config.key_prefix);
        let mut out = Vec::new();
        let mut seen_hashes = std::collections::HashSet::new();
        let mut continuation_token: Option<String> = None;

        loop {
            let mut params = Vec::with_capacity(3);
            if let Some(ref token) = continuation_token {
                params.push(("continuation-token", token.as_str()));
            }
            params.push(("list-type", "2"));
            params.push(("prefix", prefix.as_str()));
            params.sort_by_key(|(k, _)| *k);
            let canonical_query = params
                .iter()
                .map(|(k, v)| format!("{}={}", s3_uri_encode(k, false), s3_uri_encode(v, false)))
                .collect::<Vec<_>>()
                .join("&");

            let (status, body) = self
                .send_s3(
                    Method::GET,
                    None,
                    &canonical_query,
                    None,
                    Bytes::new(),
                    REQUEST_TIMEOUT,
                )
                .await
                .map_err(|err| {
                    tracing::error!(error = %err, namespace = %trimmed_ns, "list S3 objects failed");
                    io::Error::other(err)
                })?;
            if !status.is_success() {
                let detail = String::from_utf8_lossy(&body);
                tracing::error!(%status, namespace = %trimmed_ns, detail = %detail, "S3 ListObjectsV2 returned error status");
                return Err(io::Error::other(format!(
                    "S3 ListObjectsV2 {trimmed_ns} failed with {status}"
                ))
                .into());
            }

            let page = parse_list_objects_v2_xml(&body)
                .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
            for item in page.entries {
                seen_hashes.insert(item.hash.clone());
                out.push(item);
            }
            if page.is_truncated
                && let Some(next) = page.next_continuation_token.filter(|s| !s.is_empty())
            {
                continuation_token = Some(next);
            } else {
                break;
            }
        }

        let fallback_dir = self.inner.local_fallback_root.join(trimmed_ns);
        if let Ok(mut rd) = tokio::fs::read_dir(&fallback_dir).await {
            while let Ok(Some(entry)) = rd.next_entry().await {
                let file_name = entry.file_name();
                let Some(name) = file_name.to_str() else {
                    continue;
                };
                if !is_valid_hash(name) {
                    continue;
                }
                let lower = name.to_ascii_lowercase();
                if seen_hashes.contains(&lower) {
                    continue;
                }
                let Ok(meta) = entry.metadata().await else {
                    continue;
                };
                if !meta.is_file() {
                    continue;
                }
                let last_modified = meta.modified().ok().map(DateTime::<Utc>::from);
                seen_hashes.insert(lower.clone());
                out.push(StoredObjectEntry {
                    key: format!("{prefix}{lower}"),
                    hash: lower,
                    byte_len: meta.len(),
                    last_modified,
                    from_local_fallback: true,
                });
            }
        }

        Ok(out)
    }

    #[allow(clippy::too_many_arguments)]
    async fn send_s3(
        &self,
        method: Method,
        object_key: Option<&str>,
        canonical_query: &str,
        content_type: Option<&str>,
        body: Bytes,
        timeout: Duration,
    ) -> anyhow::Result<(StatusCode, Bytes)> {
        self.send_s3_with_payload_hash(
            method,
            object_key,
            canonical_query,
            content_type,
            body,
            None,
            timeout,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn send_s3_with_payload_hash(
        &self,
        method: Method,
        object_key: Option<&str>,
        canonical_query: &str,
        content_type: Option<&str>,
        body: Bytes,
        precomputed_payload_hash: Option<&str>,
        timeout: Duration,
    ) -> anyhow::Result<(StatusCode, Bytes)> {
        let now = Utc::now();
        let target = self.inner.config.resolve_target(object_key);
        let computed_hash;
        let payload_hash = if let Some(hash) = precomputed_payload_hash {
            hash
        } else if body.is_empty() {
            EMPTY_SHA256_HEX
        } else {
            computed_hash = content_hash_async(body.clone()).await?;
            &computed_hash
        };
        let signed = build_sigv4_headers(
            &self.inner.config,
            &method,
            &target,
            canonical_query,
            content_type,
            payload_hash,
            now,
        );
        let query_suffix = if canonical_query.is_empty() {
            String::new()
        } else {
            format!("?{canonical_query}")
        };

        tokio::time::timeout(timeout, async {
            if target.scheme == "http" {
                let uri: Uri = format!(
                    "http://{}{}{}",
                    target.host_header, target.canonical_uri, query_suffix
                )
                .parse()
                .context("build HTTP S3 URI")?;
                let req = build_http_request(
                    &method,
                    uri,
                    &target.host_header,
                    content_type,
                    &signed,
                    body,
                )?;
                let res = self
                    .inner
                    .http_client
                    .request(req)
                    .await
                    .context("send HTTP S3 request")?;
                let status = res.status();
                let bytes = res
                    .into_body()
                    .collect()
                    .await
                    .context("read HTTP S3 response body")?
                    .to_bytes();
                Ok((status, bytes))
            } else {
                let tcp = TcpStream::connect((target.connect_host.as_str(), target.connect_port))
                    .await
                    .context("connect HTTPS S3 TCP socket")?;
                let server_name = ServerName::try_from(target.connect_host.clone())
                    .context("parse TLS SNI server name")?;
                let tls = self
                    .inner
                    .tls_connector
                    .connect(server_name, tcp)
                    .await
                    .context("complete S3 TLS handshake")?;
                let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(tls))
                    .await
                    .context("complete HTTPS/1.1 handshake")?;
                tokio::spawn(async move {
                    let _ = conn.await;
                });
                let uri: Uri = format!("{}{}", target.canonical_uri, query_suffix)
                    .parse()
                    .context("build HTTPS request target URI")?;
                let req = build_http_request(
                    &method,
                    uri,
                    &target.host_header,
                    content_type,
                    &signed,
                    body,
                )?;
                let res = sender
                    .send_request(req)
                    .await
                    .context("send HTTPS S3 request")?;
                let status = res.status();
                let bytes = res
                    .into_body()
                    .collect()
                    .await
                    .context("read HTTPS S3 response body")?
                    .to_bytes();
                Ok((status, bytes))
            }
        })
        .await
        .context("S3 request timed out")?
    }
}

struct SignedHeaders {
    amz_date: String,
    payload_hash: String,
    authorization: String,
}

fn build_http_request(
    method: &Method,
    uri: Uri,
    host_header: &str,
    content_type: Option<&str>,
    signed: &SignedHeaders,
    body: Bytes,
) -> anyhow::Result<Request<Full<Bytes>>> {
    let mut builder = Request::builder()
        .method(method.clone())
        .uri(uri)
        .header(header::HOST, host_header)
        .header("x-amz-date", &signed.amz_date)
        .header("x-amz-content-sha256", &signed.payload_hash)
        .header(header::AUTHORIZATION, &signed.authorization);
    if let Some(ct) = content_type {
        builder = builder.header(header::CONTENT_TYPE, ct);
    }
    if method == Method::PUT && content_type.is_some() {
        builder = builder
            .header(header::CONTENT_LENGTH, body.len())
            .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable");
    } else if method == Method::PUT {
        builder = builder.header(header::CONTENT_LENGTH, 0);
    }
    builder
        .body(Full::new(body))
        .context("construct HTTP S3 request")
}

struct ListObjectsV2Page {
    entries: Vec<StoredObjectEntry>,
    is_truncated: bool,
    next_continuation_token: Option<String>,
}

fn extract_hash_from_key(key: &str) -> Option<String> {
    let tail = key.rsplit('/').next()?;
    let stem = tail.split('.').next()?;
    if is_valid_hash(stem) {
        Some(stem.to_ascii_lowercase())
    } else {
        None
    }
}

fn parse_list_objects_v2_xml(xml: &[u8]) -> anyhow::Result<ListObjectsV2Page> {
    let mut reader = XmlReader::from_reader(xml);
    reader.config_mut().trim_text(true);
    let mut buf = Vec::new();
    let mut entries = Vec::new();
    let mut is_truncated = false;
    let mut next_continuation_token = None;

    let mut in_contents = false;
    let mut current_tag = String::new();
    let mut cur_key = String::new();
    let mut cur_size: u64 = 0;
    let mut cur_modified: Option<DateTime<Utc>> = None;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(XmlEvent::Start(ev)) => {
                let local = ev.local_name();
                let name = String::from_utf8_lossy(local.as_ref()).into_owned();
                if name == "Contents" {
                    in_contents = true;
                    cur_key.clear();
                    cur_size = 0;
                    cur_modified = None;
                } else {
                    current_tag = name;
                }
            }
            Ok(XmlEvent::Text(ev)) => {
                let text = ev.decode().map(|c| c.into_owned()).unwrap_or_default();
                if in_contents {
                    match current_tag.as_str() {
                        "Key" => cur_key.push_str(&text),
                        "Size" => cur_size = text.trim().parse::<u64>().unwrap_or(0),
                        "LastModified" => {
                            if let Ok(dt) = DateTime::parse_from_rfc3339(text.trim()) {
                                cur_modified = Some(dt.with_timezone(&Utc));
                            }
                        }
                        _ => {}
                    }
                } else {
                    match current_tag.as_str() {
                        "IsTruncated" => is_truncated = text.trim().eq_ignore_ascii_case("true"),
                        "NextContinuationToken" => {
                            let trimmed = text.trim();
                            if !trimmed.is_empty() {
                                next_continuation_token = Some(trimmed.to_owned());
                            }
                        }
                        _ => {}
                    }
                }
            }
            Ok(XmlEvent::End(ev)) => {
                let local = ev.local_name();
                let name = String::from_utf8_lossy(local.as_ref());
                if name == "Contents" {
                    in_contents = false;
                    if let Some(hash) = extract_hash_from_key(&cur_key) {
                        entries.push(StoredObjectEntry {
                            key: std::mem::take(&mut cur_key),
                            hash,
                            byte_len: cur_size,
                            last_modified: cur_modified,
                            from_local_fallback: false,
                        });
                    }
                }
                current_tag.clear();
            }
            Ok(XmlEvent::Eof) => break,
            Err(err) => bail!("parse S3 ListObjectsV2 XML failed: {err}"),
            _ => {}
        }
        buf.clear();
    }

    Ok(ListObjectsV2Page {
        entries,
        is_truncated,
        next_continuation_token,
    })
}

fn build_sigv4_headers(
    config: &S3Config,
    method: &Method,
    target: &TargetEndpoint,
    canonical_query: &str,
    content_type: Option<&str>,
    payload_hash: &str,
    now: DateTime<Utc>,
) -> SignedHeaders {
    let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = now.format("%Y%m%d").to_string();

    let mut headers = Vec::with_capacity(4);
    if let Some(ct) = content_type {
        headers.push(("content-type", ct.trim()));
    }
    headers.push(("host", target.host_header.as_str()));
    headers.push(("x-amz-content-sha256", payload_hash));
    headers.push(("x-amz-date", amz_date.as_str()));
    headers.sort_by_key(|(name, _)| *name);

    let mut canonical_headers = String::new();
    let mut signed_headers = String::new();
    for (idx, (name, value)) in headers.iter().enumerate() {
        let _ = writeln!(canonical_headers, "{name}:{value}");
        if idx > 0 {
            signed_headers.push(';');
        }
        signed_headers.push_str(name);
    }

    let canonical_request = format!(
        "{}\n{}\n{}\n{canonical_headers}\n{signed_headers}\n{payload_hash}",
        method.as_str(),
        target.canonical_uri,
        canonical_query,
    );
    let canonical_request_hash = content_hash(canonical_request.as_bytes());
    let credential_scope = format!("{date_stamp}/{}/s3/aws4_request", config.region);
    let string_to_sign =
        format!("AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n{canonical_request_hash}");

    let k_secret = format!("AWS4{}", config.secret_key);
    let k_date = hmac_sha256(k_secret.as_bytes(), date_stamp.as_bytes());
    let k_region = hmac_sha256(k_date.as_ref(), config.region.as_bytes());
    let k_service = hmac_sha256(k_region.as_ref(), b"s3");
    let k_signing = hmac_sha256(k_service.as_ref(), b"aws4_request");
    let signature =
        hex::encode(hmac_sha256(k_signing.as_ref(), string_to_sign.as_bytes()).as_ref());

    let authorization = format!(
        "AWS4-HMAC-SHA256 Credential={}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}",
        config.access_key,
    );

    SignedHeaders {
        amz_date,
        payload_hash: payload_hash.to_owned(),
        authorization,
    }
}

fn hmac_sha256(key_bytes: &[u8], data: &[u8]) -> hmac::Tag {
    let key = hmac::Key::new(hmac::HMAC_SHA256, key_bytes);
    hmac::sign(&key, data)
}

pub(crate) fn content_hash(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub(crate) async fn content_hash_async(bytes: Bytes) -> Result<String, ApiError> {
    if bytes.is_empty() {
        return Ok(EMPTY_SHA256_HEX.to_owned());
    }
    if bytes.len() < BLOCKING_HASH_THRESHOLD_BYTES {
        return Ok(content_hash(&bytes));
    }
    tokio::task::spawn_blocking(move || content_hash(&bytes))
        .await
        .map_err(|err| {
            tracing::error!(error = %err, "sha256 content_hash blocking task failed");
            ApiError::ServiceUnavailable("内容摘要计算服务暂时不可用")
        })
}

pub(crate) fn is_valid_hash(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn s3_uri_encode(input: &str, preserve_slash: bool) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        let is_unreserved =
            byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if is_unreserved || (preserve_slash && byte == b'/') {
            out.push(char::from(byte));
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

fn env_or(name: &str, default: &str) -> String {
    env::var(name)
        .ok()
        .map(|val| val.trim().to_owned())
        .filter(|val| !val.is_empty())
        .unwrap_or_else(|| default.to_owned())
}

fn parse_bool(raw: &str) -> Option<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => Some(true),
        "0" | "false" | "no" | "off" => Some(false),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;

    #[test]
    fn resolves_rustfs_path_style_and_aliyun_oss_virtual_host_style() {
        let rustfs = S3Config::parse(
            "http://127.0.0.1:9000",
            "cn-east-1",
            "digitaltwin",
            "ak",
            "sk",
            None,
            "",
            true,
        )
        .expect("parse rustfs config");
        assert!(rustfs.force_path_style);
        let rustfs_target = rustfs.resolve_target(Some("drafts/abcd.json"));
        assert_eq!(rustfs_target.host_header, "127.0.0.1:9000");
        assert_eq!(rustfs_target.canonical_uri, "/digitaltwin/drafts/abcd.json");

        let oss = S3Config::parse(
            "https://oss-cn-hangzhou.aliyuncs.com",
            "cn-hangzhou",
            "dt-prod-bucket",
            "oss-ak",
            "oss-sk",
            None,
            "env-prod",
            false,
        )
        .expect("parse aliyun oss config");
        assert!(!oss.force_path_style);
        let key = oss.object_key("drafts", "0123", ".json");
        assert_eq!(key, "env-prod/drafts/0123.json");
        let oss_target = oss.resolve_target(Some(&key));
        assert_eq!(
            oss_target.host_header,
            "dt-prod-bucket.oss-cn-hangzhou.aliyuncs.com"
        );
        assert_eq!(oss_target.connect_port, 443);
        assert_eq!(oss_target.canonical_uri, "/env-prod/drafts/0123.json");
    }

    #[test]
    fn computes_standard_aws_sigv4_authorization_vector() {
        // Standard AWS S3 SigV4 reference vector (GET examplebucket/test.txt)
        let config = S3Config::parse(
            "https://s3.amazonaws.com",
            "us-east-1",
            "examplebucket",
            "AKIAIOSFODNN7EXAMPLE",
            "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
            Some(false),
            "",
            false,
        )
        .expect("reference config");
        let target = config.resolve_target(Some("test.txt"));
        assert_eq!(target.host_header, "examplebucket.s3.amazonaws.com");
        assert_eq!(target.canonical_uri, "/test.txt");

        let now = Utc.with_ymd_and_hms(2013, 5, 24, 0, 0, 0).unwrap();
        let empty_hash = content_hash(b"");
        let signed =
            build_sigv4_headers(&config, &Method::GET, &target, "", None, &empty_hash, now);
        assert_eq!(signed.amz_date, "20130524T000000Z");
        assert!(signed.authorization.contains(
            "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request"
        ));
        assert!(
            signed
                .authorization
                .contains("SignedHeaders=host;x-amz-content-sha256;x-amz-date")
        );

        let bucket_target = config.resolve_target(None);
        let q_signed = build_sigv4_headers(
            &config,
            &Method::GET,
            &bucket_target,
            "list-type=2&prefix=assets%2F",
            None,
            &empty_hash,
            now,
        );
        assert_ne!(
            q_signed.authorization, signed.authorization,
            "canonical query must affect SigV4 signature"
        );
    }

    #[test]
    fn parses_list_objects_v2_xml_and_extracts_valid_hashes() {
        let valid_hash = "a".repeat(64);
        let valid_hash_2 = "b".repeat(64);
        let xml = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult>
  <IsTruncated>true</IsTruncated>
  <NextContinuationToken>tok-123</NextContinuationToken>
  <Contents>
    <Key>assets/{valid_hash}</Key>
    <LastModified>2026-12-01T00:00:00.000Z</LastModified>
    <Size>4096</Size>
  </Contents>
  <Contents>
    <Key>env/assets/{valid_hash_2}.glb</Key>
    <LastModified>2026-12-02T01:02:03.000Z</LastModified>
    <Size>8192</Size>
  </Contents>
  <Contents>
    <Key>assets/not-a-hash</Key>
    <Size>12</Size>
  </Contents>
</ListBucketResult>"#
        );
        let page = parse_list_objects_v2_xml(xml.as_bytes()).expect("parse xml");
        assert!(page.is_truncated);
        assert_eq!(page.next_continuation_token.as_deref(), Some("tok-123"));
        assert_eq!(page.entries.len(), 2);
        assert_eq!(page.entries[0].hash, valid_hash);
        assert_eq!(page.entries[0].byte_len, 4096);
        assert!(page.entries[0].last_modified.is_some());
        assert_eq!(page.entries[1].hash, valid_hash_2);
        assert_eq!(page.entries[1].byte_len, 8192);
    }
}
