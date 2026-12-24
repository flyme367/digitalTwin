use std::{
    collections::{HashMap, HashSet},
    io::{Cursor, Read},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    str::FromStr,
    sync::{Arc, OnceLock},
    time::{Duration, Instant},
};

use axum::{extract::State, response::Response};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STANDARD};
use calamine::{Data, Reader, Xls};
use digitaltwin_protocol::data_feed_generated as df_wire;
use flatbuffers::{FlatBufferBuilder, WIPOffset};
use http::{HeaderMap, HeaderName, HeaderValue, Method, Request, Uri};
use http_body_util::{BodyExt, Full};
use hyper::body::Bytes;
use hyper_util::rt::TokioIo;
use quick_xml::{
    Reader as XmlReader, XmlVersion,
    events::{BytesRef, Event as XmlEvent},
};
use rustls::{ClientConfig, RootCertStore, pki_types::ServerName};
use serde_json::{Map, Number, Value, json};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use url::{Host, Url};
use zip::ZipArchive;

use crate::{AppState, error::ApiError, scene};

const DEFAULT_TIMEOUT_MS: u64 = 10_000;
const MIN_TIMEOUT_MS: u64 = 500;
const MAX_TIMEOUT_MS: u64 = 30_000;
const MAX_REDIRECTS: usize = 5;
const MAX_RESPONSE_BYTES: usize = 10 * 1024 * 1024;
const MAX_ASSET_PROXY_BYTES: usize = 64 * 1024 * 1024;
const MAX_PARSE_INPUT_BYTES: usize = 10 * 1024 * 1024;
const MAX_XLSX_XML_BYTES: usize = 16 * 1024 * 1024;
const MAX_XLSX_COLS: usize = 16_384;
const MAX_XLSX_ROWS: usize = 200_000;
const MAX_XLSX_CELLS: usize = 1_000_000;
const DEFAULT_PROXY_MAX_CONCURRENCY: usize = 64;
const MAX_PROXY_CONCURRENCY_CAP: usize = 1024;
const BLOCKING_PARSE_THRESHOLD_BYTES: usize = 64 * 1024;
const OLE2_MAGIC: &[u8; 8] = b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1";

fn proxy_upstream_semaphore() -> &'static Arc<tokio::sync::Semaphore> {
    static SEM: OnceLock<Arc<tokio::sync::Semaphore>> = OnceLock::new();
    SEM.get_or_init(|| {
        let permits = std::env::var("DATA_PROXY_MAX_CONCURRENCY")
            .ok()
            .and_then(|v| v.trim().parse::<usize>().ok())
            .unwrap_or(DEFAULT_PROXY_MAX_CONCURRENCY)
            .clamp(1, MAX_PROXY_CONCURRENCY_CAP);
        Arc::new(tokio::sync::Semaphore::new(permits))
    })
}

fn data_parse_semaphore() -> &'static tokio::sync::Semaphore {
    static SEM: OnceLock<tokio::sync::Semaphore> = OnceLock::new();
    SEM.get_or_init(|| {
        let default_permits = std::thread::available_parallelism()
            .map(|n| n.get().saturating_mul(2))
            .unwrap_or(8)
            .clamp(4, 64);
        let permits = std::env::var("DATA_PARSE_MAX_CONCURRENCY")
            .ok()
            .and_then(|v| v.trim().parse::<usize>().ok())
            .unwrap_or(default_permits)
            .clamp(1, 256);
        tokio::sync::Semaphore::new(permits)
    })
}

#[derive(Clone, Debug, Default)]
pub(crate) struct DataProxyConfig {
    allowlist: Vec<AllowlistEntry>,
    allow_private: bool,
    #[cfg(test)]
    pub(crate) extra_tls_roots: Vec<Vec<u8>>,
}

#[derive(Clone, Debug)]
pub(crate) enum AllowlistEntry {
    HostPort { host: String, port: u16 },
    Host(String),
    Cidr { network: IpAddr, prefix_len: u8 },
}

impl DataProxyConfig {
    pub(crate) fn from_env() -> Self {
        let raw = std::env::var("DATA_PROXY_ALLOWLIST").unwrap_or_default();
        let allow_private = std::env::var("DATA_PROXY_ALLOW_PRIVATE").is_ok_and(|val| {
            let norm = val.trim().to_ascii_lowercase();
            matches!(norm.as_str(), "true" | "1" | "yes")
        });
        Self::parse_with_options(&raw, allow_private)
    }

    #[cfg(test)]
    pub(crate) fn parse(raw: &str) -> Self {
        Self::parse_with_options(raw, false)
    }

    pub(crate) fn parse_with_options(raw: &str, allow_private: bool) -> Self {
        let mut entries = Vec::new();
        for item in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(entry) = AllowlistEntry::parse(item) {
                entries.push(entry);
            }
        }
        Self {
            allowlist: entries,
            allow_private,
            #[cfg(test)]
            extra_tls_roots: Vec::new(),
        }
    }

    pub(crate) fn allow_private(&self) -> bool {
        self.allow_private
    }

    pub(crate) fn is_host_allowed(&self, host: &str, port: u16) -> bool {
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

    pub(crate) fn is_ip_allowed(&self, ip: IpAddr, port: u16) -> bool {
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
}

impl AllowlistEntry {
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        if let Some((ip_part, prefix_part)) = raw.split_once('/')
            && let (Ok(network), Ok(prefix_len)) =
                (ip_part.parse::<IpAddr>(), prefix_part.parse::<u8>())
        {
            let max_prefix = match network {
                IpAddr::V4(_) => 32,
                IpAddr::V6(_) => 128,
            };
            if prefix_len <= max_prefix {
                return Some(Self::Cidr {
                    network,
                    prefix_len,
                });
            }
        }
        if let Ok(sock) = raw.parse::<SocketAddr>() {
            return Some(Self::HostPort {
                host: sock.ip().to_string(),
                port: sock.port(),
            });
        }
        if let Some((host_part, port_part)) = raw.rsplit_once(':')
            && !host_part.contains(':')
            && let Ok(port) = port_part.parse::<u16>()
        {
            return Some(Self::HostPort {
                host: host_part.trim_end_matches('.').to_ascii_lowercase(),
                port,
            });
        }
        Some(Self::Host(raw.trim_end_matches('.').to_ascii_lowercase()))
    }
}

pub(crate) fn ip_in_cidr(ip: IpAddr, network: IpAddr, prefix_len: u8) -> bool {
    match (ip, network) {
        (IpAddr::V4(ip_v4), IpAddr::V4(net_v4)) => {
            if prefix_len == 0 {
                return true;
            }
            let mask = u32::MAX
                .checked_shl(u32::from(32 - prefix_len))
                .unwrap_or(0);
            (u32::from(ip_v4) & mask) == (u32::from(net_v4) & mask)
        }
        (IpAddr::V6(ip_v6), IpAddr::V6(net_v6)) => {
            if prefix_len == 0 {
                return true;
            }
            let mask = u128::MAX
                .checked_shl(u32::from(128 - prefix_len))
                .unwrap_or(0);
            (u128::from(ip_v6) & mask) == (u128::from(net_v6) & mask)
        }
        _ => false,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ParseFormat {
    Json,
    Csv,
    Xlsx,
    Xls,
    Text,
    GeoJson,
}

#[derive(Clone, Debug)]
pub(crate) enum ProxyAuth {
    None,
    Basic { username: String, password: String },
    Bearer { token: String },
    ApiKey { header: String, value: String },
}

#[derive(Debug)]
pub(crate) struct DataProxyRequest {
    pub(crate) url: String,
    pub(crate) method: String,
    pub(crate) headers: HashMap<String, String>,
    pub(crate) query: HashMap<String, String>,
    pub(crate) body: Option<Value>,
    pub(crate) auth: Option<ProxyAuth>,
    pub(crate) timeout_ms: Option<u64>,
    pub(crate) parse_format: Option<ParseFormat>,
}

#[derive(Debug)]
pub(crate) struct DataProxyResponse {
    pub(crate) status: u16,
    pub(crate) headers: HashMap<String, String>,
    body_bytes: Vec<u8>,
    pub(crate) body_json: Option<Value>,
    pub(crate) body_text: Option<String>,
    pub(crate) parsed_table: Option<ParsedTable>,
    pub(crate) parsed_tables: Vec<ParsedTable>,
    elapsed_ms: u64,
}

#[derive(Debug)]
pub(crate) struct DataParseResponse {
    pub(crate) sheets: Option<Vec<String>>,
    pub(crate) active_sheet: Option<String>,
    pub(crate) table_name: Option<String>,
    pub(crate) columns: Vec<String>,
    pub(crate) rows: Vec<Value>,
    pub(crate) tables: Vec<ParsedTable>,
}

#[derive(Clone, Debug)]
pub(crate) struct ParsedTable {
    pub(crate) sheets: Option<Vec<String>>,
    pub(crate) active_sheet: Option<String>,
    pub(crate) table_name: Option<String>,
    pub(crate) columns: Vec<String>,
    pub(crate) rows: Vec<Value>,
}

#[cfg(test)]
#[derive(Debug)]
pub(crate) struct DataParseRequest {
    format: ParseFormat,
    filename: Option<String>,
    content_text: Option<String>,
    content_base64: Option<String>,
    delimiter: Option<String>,
    sheet_name: Option<String>,
    header_row: Option<bool>,
}

pub(crate) async fn proxy(
    State(state): State<AppState>,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let input = decode_dtdf_proxy_request(&bytes)?;
    let response = execute_proxy(&state.data_proxy, input).await?;
    let large_response = response.body_bytes.len() >= BLOCKING_PARSE_THRESHOLD_BYTES
        || response
            .parsed_tables
            .iter()
            .map(|t| t.rows.len())
            .sum::<usize>()
            >= 512;
    let encoded = if large_response {
        tokio::task::spawn_blocking(move || encode_dtdf_proxy_response(&response))
            .await
            .map_err(|err| {
                tracing::error!(error = %err, "data_proxy response encode blocking task failed");
                ApiError::ServiceUnavailable("数据代理编码服务暂时不可用")
            })?
    } else {
        encode_dtdf_proxy_response(&response)
    };
    Ok(scene::fb_response(encoded))
}

pub(crate) async fn parse_data(bytes: Bytes) -> Result<Response, ApiError> {
    let _permit = data_parse_semaphore()
        .acquire()
        .await
        .map_err(|_| ApiError::ServiceUnavailable("数据解析服务暂时不可用"))?;
    let encoded = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, ApiError> {
        let parsed = parse_dtdf_request_bytes(&bytes)?;
        Ok(encode_dtdf_parse_response(&parsed))
    })
    .await
    .map_err(|err| {
        tracing::error!(error = %err, "data_parse blocking task failed");
        ApiError::ServiceUnavailable("数据解析服务暂时不可用")
    })??;
    Ok(scene::fb_response(encoded))
}

fn decode_parse_format(f: df_wire::DataParseFormat) -> ParseFormat {
    match f {
        df_wire::DataParseFormat::Csv => ParseFormat::Csv,
        df_wire::DataParseFormat::Xlsx => ParseFormat::Xlsx,
        df_wire::DataParseFormat::Xls => ParseFormat::Xls,
        df_wire::DataParseFormat::Text => ParseFormat::Text,
        df_wire::DataParseFormat::GeoJson => ParseFormat::GeoJson,
        _ => ParseFormat::Json,
    }
}

pub(crate) fn is_dtdf_envelope_bytes(bytes: &[u8]) -> bool {
    bytes.len() >= 8 && df_wire::data_feed_envelope_buffer_has_identifier(bytes)
}

fn decode_dtdf_proxy_request(bytes: &[u8]) -> Result<DataProxyRequest, ApiError> {
    if !is_dtdf_envelope_bytes(bytes) {
        return Err(ApiError::Invalid("代理请求必须使用 DTDF FlatBuffers 格式"));
    }
    let env = df_wire::root_as_data_feed_envelope_with_opts(&scene::dtdf_verifier_options(), bytes)
        .map_err(|err| ApiError::InvalidDetail(format!("DTDF 请求格式无效: {err}")))?;
    if env.kind() != df_wire::DataFeedKind::ProxyRequest {
        return Err(ApiError::Invalid("DTDF 消息类型必须为 ProxyRequest"));
    }
    let req = env
        .proxy_request()
        .ok_or(ApiError::Invalid("DTDF 请求缺少 proxy_request"))?;

    let mut headers = HashMap::new();
    if let Some(raw_headers) = req.headers() {
        for h in raw_headers {
            headers.insert(h.name().to_owned(), h.value().to_owned());
        }
    }
    if let Some(ct) = req.body_content_type().filter(|s| !s.trim().is_empty())
        && !headers
            .keys()
            .any(|k| k.eq_ignore_ascii_case("content-type"))
    {
        headers.insert("content-type".to_owned(), ct.to_owned());
    }

    let mut query = HashMap::new();
    if let Some(raw_query) = req.query() {
        for q in raw_query {
            query.insert(q.name().to_owned(), q.value().to_owned());
        }
    }

    let body = req.body_bytes().and_then(|b| {
        if b.bytes().is_empty() {
            None
        } else {
            Some(Value::String(
                String::from_utf8_lossy(b.bytes()).into_owned(),
            ))
        }
    });

    let auth = req.auth().map(|a| match a.kind() {
        df_wire::DataProxyAuthKind::Basic => ProxyAuth::Basic {
            username: a.username().unwrap_or_default().to_owned(),
            password: a.password().unwrap_or_default().to_owned(),
        },
        df_wire::DataProxyAuthKind::Bearer => ProxyAuth::Bearer {
            token: a.token().unwrap_or_default().to_owned(),
        },
        df_wire::DataProxyAuthKind::ApiKey => ProxyAuth::ApiKey {
            header: a.header_name().unwrap_or_default().to_owned(),
            value: a.header_value().unwrap_or_default().to_owned(),
        },
        _ => ProxyAuth::None,
    });

    let method = req
        .method()
        .filter(|m| !m.trim().is_empty())
        .unwrap_or("GET")
        .to_owned();

    Ok(DataProxyRequest {
        url: req.url().to_owned(),
        method,
        headers,
        query,
        body,
        auth,
        timeout_ms: (req.timeout_ms() > 0).then(|| u64::from(req.timeout_ms())),
        parse_format: req
            .has_parse_format()
            .then(|| decode_parse_format(req.parse_format())),
    })
}

fn parse_dtdf_request_bytes(bytes: &[u8]) -> Result<DataParseResponse, ApiError> {
    if !is_dtdf_envelope_bytes(bytes) {
        return Err(ApiError::Invalid("解析请求必须使用 DTDF FlatBuffers 格式"));
    }
    let env = df_wire::root_as_data_feed_envelope_with_opts(&scene::dtdf_verifier_options(), bytes)
        .map_err(|err| ApiError::InvalidDetail(format!("DTDF 解析请求无效: {err}")))?;
    if env.kind() != df_wire::DataFeedKind::ParseRequest {
        return Err(ApiError::Invalid("DTDF 消息类型必须为 ParseRequest"));
    }
    let req = env
        .parse_request()
        .ok_or(ApiError::Invalid("DTDF 请求缺少 parse_request"))?;
    let format = decode_parse_format(req.format());
    let raw_bytes = req
        .content_bytes()
        .map(|v| v.bytes())
        .ok_or(ApiError::Invalid("解析请求缺少文件字节内容"))?;
    if raw_bytes.len() > MAX_PARSE_INPUT_BYTES {
        return Err(ApiError::Invalid("解析文件大小超过 10 MB 限制"));
    }
    let has_header = req.header_row();
    let sheet_name = req.sheet_name();

    let tables = match format {
        ParseFormat::Xlsx => parse_excel_to_tables(raw_bytes, sheet_name, has_header)?,
        ParseFormat::Xls => parse_xls_to_tables(raw_bytes, sheet_name, has_header)?,
        ParseFormat::Csv => {
            let text = std::str::from_utf8(raw_bytes)
                .map_err(|_| ApiError::Invalid("CSV 文件必须为 UTF-8 编码"))?;
            let delimiter = parse_delimiter(req.delimiter())?;
            vec![parse_csv_to_table(text, delimiter, has_header)?]
        }
        fmt @ (ParseFormat::Json | ParseFormat::GeoJson) => {
            let text = std::str::from_utf8(raw_bytes)
                .map_err(|_| ApiError::Invalid("文本数据文件必须为 UTF-8 编码"))?;
            parse_json_to_tables(text, fmt)?
        }
        ParseFormat::Text => {
            let text = std::str::from_utf8(raw_bytes)
                .map_err(|_| ApiError::Invalid("文本数据文件必须为 UTF-8 编码"))?;
            let rows: Vec<Value> = text.lines().map(|line| json!({ "value": line })).collect();
            vec![ParsedTable {
                sheets: None,
                active_sheet: None,
                table_name: None,
                columns: vec!["value".to_owned()],
                rows,
            }]
        }
    };

    let primary = select_primary_table(&tables, sheet_name)?;
    Ok(DataParseResponse {
        sheets: primary.sheets,
        active_sheet: primary.active_sheet,
        table_name: primary.table_name,
        columns: primary.columns,
        rows: primary.rows,
        tables,
    })
}

#[cfg(test)]
fn decode_dtdf_parse_request(bytes: &[u8]) -> Result<DataParseRequest, ApiError> {
    if !is_dtdf_envelope_bytes(bytes) {
        return Err(ApiError::Invalid("解析请求必须使用 DTDF FlatBuffers 格式"));
    }
    let env = df_wire::root_as_data_feed_envelope_with_opts(&scene::dtdf_verifier_options(), bytes)
        .map_err(|err| ApiError::InvalidDetail(format!("DTDF 解析请求无效: {err}")))?;
    if env.kind() != df_wire::DataFeedKind::ParseRequest {
        return Err(ApiError::Invalid("DTDF 消息类型必须为 ParseRequest"));
    }
    let req = env
        .parse_request()
        .ok_or(ApiError::Invalid("DTDF 请求缺少 parse_request"))?;
    let format = decode_parse_format(req.format());
    let raw_bytes = req
        .content_bytes()
        .map(|v| v.bytes())
        .ok_or(ApiError::Invalid("解析请求缺少文件字节内容"))?;
    if raw_bytes.len() > MAX_PARSE_INPUT_BYTES {
        return Err(ApiError::Invalid("解析文件大小超过 10 MB 限制"));
    }
    let (content_text, content_base64) = match format {
        ParseFormat::Xlsx | ParseFormat::Xls => (None, Some(BASE64_STANDARD.encode(raw_bytes))),
        ParseFormat::Csv => (
            Some(
                String::from_utf8(raw_bytes.to_vec())
                    .map_err(|_| ApiError::Invalid("CSV 文件必须为 UTF-8 编码"))?,
            ),
            None,
        ),
        _ => (
            Some(
                String::from_utf8(raw_bytes.to_vec())
                    .map_err(|_| ApiError::Invalid("文本数据文件必须为 UTF-8 编码"))?,
            ),
            None,
        ),
    };

    Ok(DataParseRequest {
        format,
        filename: req.filename().map(str::to_owned),
        content_text,
        content_base64,
        delimiter: req.delimiter().map(str::to_owned),
        sheet_name: req.sheet_name().map(str::to_owned),
        header_row: Some(req.header_row()),
    })
}

pub(crate) fn encode_dtdf_value<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    val: &Value,
) -> WIPOffset<df_wire::DataValue<'a>> {
    match val {
        Value::Null => df_wire::DataValue::create(
            fbb,
            &df_wire::DataValueArgs {
                kind: df_wire::DataValueKind::Null,
                ..Default::default()
            },
        ),
        Value::Bool(b) => df_wire::DataValue::create(
            fbb,
            &df_wire::DataValueArgs {
                kind: df_wire::DataValueKind::Boolean,
                bool_val: *b,
                ..Default::default()
            },
        ),
        Value::Number(num) => {
            if let Some(i) = num.as_i64() {
                df_wire::DataValue::create(
                    fbb,
                    &df_wire::DataValueArgs {
                        kind: df_wire::DataValueKind::Int,
                        int_val: i,
                        ..Default::default()
                    },
                )
            } else {
                df_wire::DataValue::create(
                    fbb,
                    &df_wire::DataValueArgs {
                        kind: df_wire::DataValueKind::Float,
                        float_val: num.as_f64().unwrap_or(0.0),
                        ..Default::default()
                    },
                )
            }
        }
        Value::String(s) => {
            let text_val = Some(fbb.create_string(s));
            df_wire::DataValue::create(
                fbb,
                &df_wire::DataValueArgs {
                    kind: df_wire::DataValueKind::Text,
                    text_val,
                    ..Default::default()
                },
            )
        }
        Value::Array(arr) => {
            let items: Vec<_> = arr.iter().map(|v| encode_dtdf_value(fbb, v)).collect();
            let list_val = Some(fbb.create_vector(&items));
            df_wire::DataValue::create(
                fbb,
                &df_wire::DataValueArgs {
                    kind: df_wire::DataValueKind::List,
                    list_val,
                    ..Default::default()
                },
            )
        }
        Value::Object(map) => {
            let entries: Vec<_> = map
                .iter()
                .map(|(k, v)| {
                    let key = fbb.create_string(k);
                    let value = encode_dtdf_value(fbb, v);
                    df_wire::DataKvEntry::create(
                        fbb,
                        &df_wire::DataKvEntryArgs {
                            key: Some(key),
                            value: Some(value),
                        },
                    )
                })
                .collect();
            let map_val = Some(fbb.create_vector(&entries));
            df_wire::DataValue::create(
                fbb,
                &df_wire::DataValueArgs {
                    kind: df_wire::DataValueKind::Map,
                    map_val,
                    ..Default::default()
                },
            )
        }
    }
}

pub(crate) fn encode_dtdf_table<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    sheets: Option<&[String]>,
    active_sheet: Option<&str>,
    table_name: Option<&str>,
    columns: &[String],
    rows: &[Value],
) -> WIPOffset<df_wire::DataParsedTable<'a>> {
    let sheets_off = sheets.map(|list| {
        let offs: Vec<_> = list.iter().map(|s| fbb.create_string(s)).collect();
        fbb.create_vector(&offs)
    });
    let active_off = active_sheet.map(|s| fbb.create_string(s));
    let table_name_off = table_name.map(|s| fbb.create_string(s));
    let cols_off = {
        let offs: Vec<_> = columns.iter().map(|c| fbb.create_string(c)).collect();
        Some(fbb.create_vector(&offs))
    };
    let rows_off = {
        let row_offs: Vec<_> = rows
            .iter()
            .map(|row| {
                let cells: Vec<_> = match row {
                    Value::Object(map) => columns
                        .iter()
                        .map(|col| encode_dtdf_value(fbb, map.get(col).unwrap_or(&Value::Null)))
                        .collect(),
                    other => vec![encode_dtdf_value(fbb, other)],
                };
                let cells_vec = fbb.create_vector(&cells);
                df_wire::DataRow::create(
                    fbb,
                    &df_wire::DataRowArgs {
                        cells: Some(cells_vec),
                    },
                )
            })
            .collect();
        Some(fbb.create_vector(&row_offs))
    };

    df_wire::DataParsedTable::create(
        fbb,
        &df_wire::DataParsedTableArgs {
            sheets: sheets_off,
            active_sheet: active_off,
            columns: cols_off,
            rows: rows_off,
            table_name: table_name_off,
        },
    )
}

pub(crate) fn encode_dtdf_parsed_table<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    table: &ParsedTable,
) -> WIPOffset<df_wire::DataParsedTable<'a>> {
    encode_dtdf_table(
        fbb,
        table.sheets.as_deref(),
        table.active_sheet.as_deref(),
        table.table_name.as_deref(),
        &table.columns,
        &table.rows,
    )
}

fn encode_dtdf_proxy_response(resp: &DataProxyResponse) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let headers_off = if resp.headers.is_empty() {
        None
    } else {
        let offs: Vec<_> = resp
            .headers
            .iter()
            .map(|(name, value)| {
                let n = fbb.create_string(name);
                let v = fbb.create_string(value);
                df_wire::DataHeader::create(
                    &mut fbb,
                    &df_wire::DataHeaderArgs {
                        name: Some(n),
                        value: Some(v),
                    },
                )
            })
            .collect();
        Some(fbb.create_vector(&offs))
    };
    let body_bytes = if resp.body_bytes.is_empty() {
        None
    } else {
        Some(fbb.create_vector(&resp.body_bytes))
    };
    let body_text = resp.body_text.as_deref().map(|t| fbb.create_string(t));
    let body_value = resp
        .body_json
        .as_ref()
        .map(|val| encode_dtdf_value(&mut fbb, val));
    let parsed_table = resp
        .parsed_table
        .as_ref()
        .map(|tbl| encode_dtdf_parsed_table(&mut fbb, tbl));
    let parsed_tables = if resp.parsed_tables.is_empty() {
        None
    } else {
        let offs: Vec<_> = resp
            .parsed_tables
            .iter()
            .map(|tbl| encode_dtdf_parsed_table(&mut fbb, tbl))
            .collect();
        Some(fbb.create_vector(&offs))
    };

    let msg = df_wire::DataProxyResponseMsg::create(
        &mut fbb,
        &df_wire::DataProxyResponseMsgArgs {
            status: resp.status,
            headers: headers_off,
            body_bytes,
            body_text,
            parsed_table,
            elapsed_ms: resp.elapsed_ms,
            body_value,
            parsed_tables,
        },
    );
    let env = df_wire::DataFeedEnvelope::create(
        &mut fbb,
        &df_wire::DataFeedEnvelopeArgs {
            kind: df_wire::DataFeedKind::ProxyResponse,
            proxy_response: Some(msg),
            ..Default::default()
        },
    );
    df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

fn encode_dtdf_parse_response(resp: &DataParseResponse) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let table = encode_dtdf_table(
        &mut fbb,
        resp.sheets.as_deref(),
        resp.active_sheet.as_deref(),
        resp.table_name.as_deref(),
        &resp.columns,
        &resp.rows,
    );
    let tables_off = if resp.tables.is_empty() {
        None
    } else {
        let offs: Vec<_> = resp
            .tables
            .iter()
            .map(|tbl| encode_dtdf_parsed_table(&mut fbb, tbl))
            .collect();
        Some(fbb.create_vector(&offs))
    };
    let msg = df_wire::DataParseResponseMsg::create(
        &mut fbb,
        &df_wire::DataParseResponseMsgArgs {
            table: Some(table),
            tables: tables_off,
        },
    );
    let env = df_wire::DataFeedEnvelope::create(
        &mut fbb,
        &df_wire::DataFeedEnvelopeArgs {
            kind: df_wire::DataFeedKind::ParseResponse,
            parse_response: Some(msg),
            ..Default::default()
        },
    );
    df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

pub(crate) async fn execute_proxy(
    config: &DataProxyConfig,
    input: DataProxyRequest,
) -> Result<DataProxyResponse, ApiError> {
    execute_proxy_with_redirects(config, input, true).await
}

pub(crate) async fn execute_proxy_with_redirects(
    config: &DataProxyConfig,
    input: DataProxyRequest,
    follow_redirects: bool,
) -> Result<DataProxyResponse, ApiError> {
    let started = Instant::now();
    let mut method = parse_method(&input.method)?;
    let mut url =
        Url::parse(input.url.trim()).map_err(|_| ApiError::Invalid("目标 URL 格式无效"))?;

    if !input.query.is_empty() {
        let mut pairs: Vec<(&str, &str)> = input
            .query
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        pairs.sort_by(|left, right| left.0.cmp(right.0));
        url.query_pairs_mut().extend_pairs(pairs);
    }

    let timeout = Duration::from_millis(
        input
            .timeout_ms
            .unwrap_or(DEFAULT_TIMEOUT_MS)
            .clamp(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS),
    );

    let mut headers = sanitize_client_headers(&input.headers)?;
    let mut custom_auth_header: Option<HeaderName> = None;
    if let Some(auth) = input.auth {
        custom_auth_header = apply_auth(&mut headers, auth)?;
    }
    let mut body_bytes = encode_request_body(input.body, &headers)?;

    let _permit = tokio::time::timeout(
        timeout,
        Arc::clone(proxy_upstream_semaphore()).acquire_owned(),
    )
    .await
    .map_err(|_| ApiError::GatewayTimeout("代理请求并发队列等待超时"))?
    .map_err(|_| ApiError::BadGateway("代理并发控制不可用".to_owned()))?;

    let raw_response = tokio::time::timeout(timeout, async {
        let mut current_url = url;
        let mut redirects = 0usize;

        loop {
            let target = validate_and_resolve(&current_url, config).await?;
            let (status, resp_headers, resp_body) =
                send_single_request(&current_url, &target, &method, &headers, body_bytes.clone())
                    .await?;

            if matches!(status, 301 | 302 | 303 | 307 | 308) {
                if !follow_redirects {
                    return Ok((status, resp_headers, resp_body));
                }
                if redirects >= MAX_REDIRECTS {
                    return Err(ApiError::BadGateway("代理请求重定向次数过多".to_owned()));
                }
                let Some(location) = resp_headers.get("location") else {
                    return Ok((status, resp_headers, resp_body));
                };
                let next_url = current_url
                    .join(location)
                    .map_err(|_| ApiError::BadGateway("重定向目标地址无效".to_owned()))?;
                let _ = validate_and_resolve(&next_url, config).await?;

                if next_url.origin() != current_url.origin() {
                    headers.remove(http::header::AUTHORIZATION);
                    headers.remove(http::header::COOKIE);
                    headers.remove(http::header::PROXY_AUTHORIZATION);
                    if let Some(ref header_name) = custom_auth_header {
                        headers.remove(header_name);
                    }
                }
                if status == 303 || ((status == 301 || status == 302) && method == Method::POST) {
                    method = Method::GET;
                    body_bytes = Bytes::new();
                }

                current_url = next_url;
                redirects += 1;
                continue;
            }

            return Ok((status, resp_headers, resp_body));
        }
    })
    .await
    .map_err(|_| ApiError::GatewayTimeout("代理请求超时"))??;

    let (status, resp_headers, resp_bytes) = raw_response;
    let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    let parse_format = input.parse_format;
    let should_offload = matches!(parse_format, Some(ParseFormat::Xlsx | ParseFormat::Xls))
        || resp_bytes.len() >= BLOCKING_PARSE_THRESHOLD_BYTES;

    if should_offload {
        tokio::task::spawn_blocking(move || {
            build_proxy_response_from_upstream(
                status,
                resp_headers,
                resp_bytes,
                parse_format,
                elapsed_ms,
            )
        })
        .await
        .map_err(|err| {
            tracing::error!(error = %err, "data_proxy upstream parse blocking task failed");
            ApiError::ServiceUnavailable("数据代理解析服务暂时不可用")
        })?
    } else {
        build_proxy_response_from_upstream(
            status,
            resp_headers,
            resp_bytes,
            parse_format,
            elapsed_ms,
        )
    }
}

fn build_proxy_response_from_upstream(
    status: u16,
    resp_headers: HashMap<String, String>,
    resp_bytes: Vec<u8>,
    parse_format: Option<ParseFormat>,
    elapsed_ms: u64,
) -> Result<DataProxyResponse, ApiError> {
    if let Some(dtdf_resp) =
        try_decode_upstream_dtdf(status, resp_headers.clone(), &resp_bytes, elapsed_ms)?
    {
        return Ok(dtdf_resp);
    }

    let content_type = resp_headers
        .get("content-type")
        .map(String::as_str)
        .unwrap_or("");
    let is_binary_fb =
        content_type.contains("flatbuffers") || content_type.contains("octet-stream");

    let is_upstream_error = status >= 400;
    let is_binary_excel = matches!(parse_format, Some(ParseFormat::Xlsx | ParseFormat::Xls));
    let body_text = if is_binary_fb || (!is_upstream_error && is_binary_excel) {
        None
    } else if !is_upstream_error && parse_format == Some(ParseFormat::Csv) {
        let valid = std::str::from_utf8(&resp_bytes)
            .map_err(|_| ApiError::Invalid("CSV 文件必须为 UTF-8 编码"))?;
        Some(valid.to_owned())
    } else {
        Some(String::from_utf8_lossy(&resp_bytes).into_owned())
    };

    let body_json = if matches!(parse_format, Some(ParseFormat::Json | ParseFormat::GeoJson))
        || (parse_format.is_none()
            && (content_type.contains("json")
                || body_text.as_deref().is_some_and(|t| {
                    t.trim_start().starts_with('{') || t.trim_start().starts_with('[')
                }))) {
        serde_json::from_slice::<Value>(&resp_bytes).ok()
    } else {
        None
    };

    let (parsed_table, parsed_tables) = if is_upstream_error {
        (None, Vec::new())
    } else {
        match parse_format {
            Some(fmt @ (ParseFormat::Json | ParseFormat::GeoJson)) if !is_binary_fb => {
                let text = body_text.as_deref().unwrap_or("");
                let tbl = parse_json_to_table(text, fmt)?;
                (Some(tbl.clone()), vec![tbl])
            }
            Some(ParseFormat::Csv) => {
                let text = std::str::from_utf8(&resp_bytes)
                    .map_err(|_| ApiError::Invalid("CSV 文件必须为 UTF-8 编码"))?;
                let tbl = parse_csv_to_table(text, ',', true)?;
                (Some(tbl.clone()), vec![tbl])
            }
            Some(ParseFormat::Xlsx | ParseFormat::Xls) => {
                let is_ole2_xls = resp_bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]);
                let tables = if is_ole2_xls {
                    parse_xls_to_tables(&resp_bytes, None, true)?
                } else if parse_format == Some(ParseFormat::Xls) {
                    parse_xls_to_tables(&resp_bytes, None, true)
                        .or_else(|_| parse_excel_to_tables(&resp_bytes, None, true))?
                } else {
                    parse_excel_to_tables(&resp_bytes, None, true)?
                };
                let first = tables
                    .first()
                    .cloned()
                    .ok_or(ApiError::Invalid("Excel 文件不包含工作表"))?;
                (Some(first), tables)
            }
            Some(ParseFormat::Json | ParseFormat::GeoJson | ParseFormat::Text) | None => {
                (None, Vec::new())
            }
        }
    };

    Ok(DataProxyResponse {
        status,
        headers: resp_headers,
        body_bytes: resp_bytes,
        body_json,
        body_text,
        parsed_table,
        parsed_tables,
        elapsed_ms,
    })
}

pub(crate) fn decode_dtdf_value(
    val: df_wire::DataValue<'_>,
    depth: usize,
) -> Result<Value, ApiError> {
    if depth > 32 {
        return Err(ApiError::BadGateway(
            "上游 DTDF DataValue 嵌套深度超过限制".to_owned(),
        ));
    }
    match val.kind() {
        df_wire::DataValueKind::Null => Ok(Value::Null),
        df_wire::DataValueKind::Boolean => Ok(Value::Bool(val.bool_val())),
        df_wire::DataValueKind::Int => Ok(Value::Number(Number::from(val.int_val()))),
        df_wire::DataValueKind::Float => {
            let f = val.float_val();
            Ok(Number::from_f64(f).map_or(Value::Null, Value::Number))
        }
        df_wire::DataValueKind::Text => {
            Ok(Value::String(val.text_val().unwrap_or_default().to_owned()))
        }
        df_wire::DataValueKind::Bytes => {
            let arr = val
                .bytes_val()
                .map(|b| b.bytes().iter().copied().map(Value::from).collect())
                .unwrap_or_default();
            Ok(Value::Array(arr))
        }
        df_wire::DataValueKind::List => {
            let mut items = Vec::new();
            if let Some(list) = val.list_val() {
                items.reserve(list.len());
                for item in list {
                    items.push(decode_dtdf_value(item, depth + 1)?);
                }
            }
            Ok(Value::Array(items))
        }
        df_wire::DataValueKind::Map => {
            let mut map = Map::new();
            if let Some(entries) = val.map_val() {
                for entry in entries {
                    map.insert(
                        entry.key().to_owned(),
                        decode_dtdf_value(entry.value(), depth + 1)?,
                    );
                }
            }
            Ok(Value::Object(map))
        }
        _ => Ok(Value::Null),
    }
}

pub(crate) fn decode_dtdf_table(
    raw: df_wire::DataParsedTable<'_>,
) -> Result<ParsedTable, ApiError> {
    let sheets = raw
        .sheets()
        .map(|list| list.iter().map(str::to_owned).collect::<Vec<_>>());
    let active_sheet = raw.active_sheet().map(str::to_owned);
    let table_name = raw.table_name().map(str::to_owned);
    let columns: Vec<String> = raw
        .columns()
        .map(|list| list.iter().map(str::to_owned).collect())
        .unwrap_or_default();
    let mut rows = Vec::new();
    if let Some(raw_rows) = raw.rows() {
        rows.reserve(raw_rows.len());
        for row in raw_rows {
            let mut obj = Map::new();
            if let Some(cells) = row.cells() {
                for (idx, col) in columns.iter().enumerate() {
                    if idx < cells.len() {
                        obj.insert(col.clone(), decode_dtdf_value(cells.get(idx), 0)?);
                    } else {
                        obj.insert(col.clone(), Value::Null);
                    }
                }
            }
            rows.push(Value::Object(obj));
        }
    }
    Ok(ParsedTable {
        sheets,
        active_sheet,
        table_name,
        columns,
        rows,
    })
}

fn try_decode_upstream_dtdf(
    http_status: u16,
    mut resp_headers: HashMap<String, String>,
    resp_bytes: &[u8],
    elapsed_ms: u64,
) -> Result<Option<DataProxyResponse>, ApiError> {
    if !is_dtdf_envelope_bytes(resp_bytes) {
        return Ok(None);
    }
    let env =
        df_wire::root_as_data_feed_envelope_with_opts(&scene::dtdf_verifier_options(), resp_bytes)
            .map_err(|err| ApiError::BadGateway(format!("上游 DTDF 响应无效: {err}")))?;

    match env.kind() {
        df_wire::DataFeedKind::ProxyResponse => {
            let msg = env.proxy_response().ok_or_else(|| {
                ApiError::BadGateway("上游 DTDF ProxyResponse 缺少消息体".to_owned())
            })?;
            if let Some(hdrs) = msg.headers() {
                for h in hdrs {
                    let key = h.name().to_ascii_lowercase();
                    resp_headers
                        .entry(key)
                        .or_insert_with(|| h.value().to_owned());
                }
            }
            let status = if http_status != 200 || msg.status() == 0 {
                http_status
            } else {
                msg.status()
            };
            let body_bytes = msg
                .body_bytes()
                .map(|b| b.bytes().to_vec())
                .filter(|b| !b.is_empty())
                .unwrap_or_else(|| resp_bytes.to_vec());
            let body_text = msg.body_text().map(str::to_owned);
            let body_json = msg
                .body_value()
                .map(|v| decode_dtdf_value(v, 0))
                .transpose()?;
            let parsed_table = msg.parsed_table().map(decode_dtdf_table).transpose()?;
            let mut parsed_tables = Vec::new();
            if let Some(raw_tables) = msg.parsed_tables() {
                parsed_tables.reserve(raw_tables.len());
                for tbl in raw_tables {
                    parsed_tables.push(decode_dtdf_table(tbl)?);
                }
            } else if let Some(ref first) = parsed_table {
                parsed_tables.push(first.clone());
            }
            Ok(Some(DataProxyResponse {
                status,
                headers: resp_headers,
                body_bytes,
                body_json,
                body_text,
                parsed_table,
                parsed_tables,
                elapsed_ms,
            }))
        }
        df_wire::DataFeedKind::StreamFrame => {
            let frame = env.stream_frame().ok_or_else(|| {
                ApiError::BadGateway("上游 DTDF StreamFrame 缺少消息体".to_owned())
            })?;
            let body_json = frame
                .payload()
                .map(|v| decode_dtdf_value(v, 0))
                .transpose()?;
            let parsed_table = frame.table().map(decode_dtdf_table).transpose()?;
            let parsed_tables = parsed_table.iter().cloned().collect();
            Ok(Some(DataProxyResponse {
                status: http_status,
                headers: resp_headers,
                body_bytes: resp_bytes.to_vec(),
                body_json,
                body_text: None,
                parsed_table,
                parsed_tables,
                elapsed_ms,
            }))
        }
        df_wire::DataFeedKind::ParseResponse => {
            let pr = env.parse_response().ok_or_else(|| {
                ApiError::BadGateway("上游 DTDF ParseResponse 缺少消息体".to_owned())
            })?;
            let parsed_table = Some(decode_dtdf_table(pr.table())?);
            let mut parsed_tables = Vec::new();
            if let Some(raw_tables) = pr.tables() {
                parsed_tables.reserve(raw_tables.len());
                for tbl in raw_tables {
                    parsed_tables.push(decode_dtdf_table(tbl)?);
                }
            } else if let Some(ref first) = parsed_table {
                parsed_tables.push(first.clone());
            }
            Ok(Some(DataProxyResponse {
                status: http_status,
                headers: resp_headers,
                body_bytes: resp_bytes.to_vec(),
                body_json: None,
                body_text: None,
                parsed_table,
                parsed_tables,
                elapsed_ms,
            }))
        }
        df_wire::DataFeedKind::Error => {
            let err_msg = env.error_message().map(str::to_owned);
            let body_json = err_msg.as_deref().map(|m| json!({ "error": m }));
            Ok(Some(DataProxyResponse {
                status: if http_status >= 400 { http_status } else { 502 },
                headers: resp_headers,
                body_bytes: resp_bytes.to_vec(),
                body_json,
                body_text: err_msg,
                parsed_table: None,
                parsed_tables: Vec::new(),
                elapsed_ms,
            }))
        }
        _ => Ok(Some(DataProxyResponse {
            status: http_status,
            headers: resp_headers,
            body_bytes: resp_bytes.to_vec(),
            body_json: None,
            body_text: None,
            parsed_table: None,
            parsed_tables: Vec::new(),
            elapsed_ms,
        })),
    }
}

fn parse_method(raw: &str) -> Result<Method, ApiError> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "GET" => Ok(Method::GET),
        "POST" => Ok(Method::POST),
        "PUT" => Ok(Method::PUT),
        "PATCH" => Ok(Method::PATCH),
        "DELETE" => Ok(Method::DELETE),
        "HEAD" => Ok(Method::HEAD),
        _ => Err(ApiError::Invalid("不支持的 HTTP 请求方法")),
    }
}

fn is_hop_by_hop_or_forbidden_header(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "host"
            | "connection"
            | "content-length"
            | "transfer-encoding"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "proxy-connection"
            | "te"
            | "trailer"
            | "upgrade"
    ) || lower.starts_with("proxy-")
}

fn sanitize_client_headers(raw: &HashMap<String, String>) -> Result<HeaderMap, ApiError> {
    let mut map = HeaderMap::new();
    for (name, value) in raw {
        if is_hop_by_hop_or_forbidden_header(name) {
            continue;
        }
        let header_name = HeaderName::from_str(name.trim())
            .map_err(|_| ApiError::InvalidDetail(format!("无效请求头名称: {name}")))?;
        let header_value = HeaderValue::from_str(value)
            .map_err(|_| ApiError::InvalidDetail(format!("无效请求头值: {name}")))?;
        map.insert(header_name, header_value);
    }
    Ok(map)
}

fn apply_auth(headers: &mut HeaderMap, auth: ProxyAuth) -> Result<Option<HeaderName>, ApiError> {
    match auth {
        ProxyAuth::None => Ok(None),
        ProxyAuth::Basic { username, password } => {
            let token = BASE64_STANDARD.encode(format!("{username}:{password}"));
            let value = HeaderValue::from_str(&format!("Basic {token}"))
                .map_err(|_| ApiError::Invalid("Basic 认证参数包含非法字符"))?;
            headers.insert(http::header::AUTHORIZATION, value);
            Ok(Some(http::header::AUTHORIZATION))
        }
        ProxyAuth::Bearer { token } => {
            let value = HeaderValue::from_str(&format!("Bearer {token}"))
                .map_err(|_| ApiError::Invalid("Bearer 令牌包含非法字符"))?;
            headers.insert(http::header::AUTHORIZATION, value);
            Ok(Some(http::header::AUTHORIZATION))
        }
        ProxyAuth::ApiKey { header, value } => {
            if is_hop_by_hop_or_forbidden_header(&header) {
                return Err(ApiError::Invalid("不允许覆盖受保护的 HTTP 请求头"));
            }
            let header_name = HeaderName::from_str(header.trim())
                .map_err(|_| ApiError::Invalid("ApiKey 请求头名称无效"))?;
            let header_value = HeaderValue::from_str(&value)
                .map_err(|_| ApiError::Invalid("ApiKey 请求头值包含非法字符"))?;
            headers.insert(header_name.clone(), header_value);
            Ok(Some(header_name))
        }
    }
}

fn encode_request_body(body: Option<Value>, headers: &HeaderMap) -> Result<Bytes, ApiError> {
    let Some(body) = body else {
        return Ok(Bytes::new());
    };
    let is_form = headers
        .get(http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| {
            v.to_ascii_lowercase()
                .contains("application/x-www-form-urlencoded")
        });

    match body {
        Value::Null => Ok(Bytes::new()),
        Value::String(text) => Ok(Bytes::from(text)),
        Value::Object(map) if is_form => {
            let mut ser = url::form_urlencoded::Serializer::new(String::new());
            for (k, v) in map {
                match v {
                    Value::Null => {}
                    Value::String(s) => {
                        ser.append_pair(&k, &s);
                    }
                    Value::Array(items) => {
                        for item in items {
                            let s = match item {
                                Value::Null => String::new(),
                                Value::String(s) => s,
                                other => other.to_string(),
                            };
                            ser.append_pair(&k, &s);
                        }
                    }
                    other => {
                        ser.append_pair(&k, &other.to_string());
                    }
                }
            }
            Ok(Bytes::from(ser.finish()))
        }
        Value::Array(items) if is_form => {
            let mut ser = url::form_urlencoded::Serializer::new(String::new());
            for item in items {
                if let Some(obj) = item.as_object()
                    && let Some(k) = obj
                        .get("key")
                        .or_else(|| obj.get("name"))
                        .and_then(Value::as_str)
                    && !k.trim().is_empty()
                {
                    let val = match obj.get("value") {
                        None | Some(Value::Null) => String::new(),
                        Some(Value::String(s)) => s.clone(),
                        Some(other) => other.to_string(),
                    };
                    ser.append_pair(k.trim(), &val);
                }
            }
            Ok(Bytes::from(ser.finish()))
        }
        other => Ok(Bytes::from(serde_json::to_vec(&other)?)),
    }
}

#[derive(Clone, Debug)]
struct ValidatedTarget {
    addrs: Vec<SocketAddr>,
    host_header: String,
    sni_name: String,
    is_https: bool,
}

async fn validate_and_resolve(
    url: &Url,
    config: &DataProxyConfig,
) -> Result<ValidatedTarget, ApiError> {
    let is_https = match url.scheme() {
        "http" => false,
        "https" => true,
        _ => return Err(ApiError::Forbidden("仅允许 http 或 https 协议")),
    };

    if !url.username().is_empty() || url.password().is_some() {
        return Err(ApiError::Forbidden("禁止在 URL 中内嵌用户名或密码"));
    }

    let port = url
        .port_or_known_default()
        .ok_or(ApiError::Invalid("目标 URL 缺少有效端口"))?;
    let host = url.host().ok_or(ApiError::Invalid("目标 URL 缺少主机名"))?;
    let host_str = url
        .host_str()
        .ok_or(ApiError::Invalid("目标 URL 缺少主机名"))?;
    let host_lower = host_str.trim_end_matches('.').to_ascii_lowercase();

    if (host_lower == "localhost"
        || host_lower.ends_with(".localhost")
        || host_lower.ends_with(".local")
        || host_lower.ends_with(".internal"))
        && !config.is_host_allowed(&host_lower, port)
    {
        return Err(ApiError::Forbidden("禁止访问本地或内网保留域名"));
    }

    let resolved: Vec<SocketAddr> = match host {
        Host::Ipv4(v4) => vec![SocketAddr::new(IpAddr::V4(v4), port)],
        Host::Ipv6(v6) => vec![SocketAddr::new(IpAddr::V6(v6), port)],
        Host::Domain(domain) => {
            let lookup = tokio::time::timeout(
                Duration::from_secs(5),
                tokio::net::lookup_host((domain, port)),
            )
            .await
            .map_err(|_| ApiError::GatewayTimeout("目标域名解析超时"))?
            .map_err(|err| ApiError::BadGateway(format!("目标域名解析失败: {err}")))?;
            let addrs: Vec<SocketAddr> = lookup.collect();
            if addrs.is_empty() {
                return Err(ApiError::BadGateway(
                    "目标域名未返回任何 IP 地址".to_owned(),
                ));
            }
            addrs
        }
    };

    for addr in &resolved {
        let ip = addr.ip();
        let explicitly_allowed =
            config.is_ip_allowed(ip, addr.port()) || config.is_host_allowed(&host_lower, port);
        if explicitly_allowed {
            continue;
        }
        if is_always_blocked_proxy_ip(ip) {
            return Err(ApiError::Forbidden(
                "禁止访问元数据、链路本地或未指定 IP 地址",
            ));
        }
        if !config.allow_private && is_forbidden_ip(ip) {
            return Err(ApiError::Forbidden(
                "禁止访问私网、回环或元数据 IP 地址（如需访问内网接口，请配置 DATA_PROXY_ALLOWLIST 或 DATA_PROXY_ALLOW_PRIVATE=true）",
            ));
        }
    }

    let default_port = if is_https { 443 } else { 80 };
    let host_header = if port == default_port {
        host_str.to_owned()
    } else {
        format!("{host_str}:{port}")
    };

    Ok(ValidatedTarget {
        addrs: resolved,
        host_header,
        sni_name: host_str.trim_matches(|c| c == '[' || c == ']').to_owned(),
        is_https,
    })
}

/// SSRF-validates and DNS-resolves an upstream `ws://` or `wss://` URL using the exact same
/// allowlist, private-IP, and metadata-blocking rules as HTTP data proxy requests.
pub(crate) async fn validate_and_resolve_ws(
    url: &Url,
    config: &DataProxyConfig,
) -> Result<(Vec<SocketAddr>, String, String, bool), ApiError> {
    let mut mapped = url.clone();
    let is_tls = match url.scheme() {
        "ws" => {
            mapped
                .set_scheme("http")
                .map_err(|()| ApiError::Invalid("无效的 ws URL"))?;
            false
        }
        "wss" => {
            mapped
                .set_scheme("https")
                .map_err(|()| ApiError::Invalid("无效的 wss URL"))?;
            true
        }
        _ => return Err(ApiError::Forbidden("仅允许 ws 或 wss 协议")),
    };
    let validated = validate_and_resolve(&mapped, config).await?;
    Ok((
        validated.addrs,
        validated.host_header,
        validated.sni_name,
        is_tls,
    ))
}

pub(crate) fn is_always_blocked_proxy_ip(ip: IpAddr) -> bool {
    // Share the complete IPv4 + IPv6 (SIIT / Teredo / NAT64 / 6to4 / IPv4-compat / IMDSv2)
    // blocklist with `data_db.rs` so proxy and DB SSRF rules cannot drift (DEF-DATA-09).
    crate::data_db::is_always_blocked_db_ip(ip)
}

pub(crate) fn is_forbidden_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_forbidden_ipv4(v4),
        IpAddr::V6(v6) => is_forbidden_ipv6(v6),
    }
}

fn is_forbidden_ipv4(v4: Ipv4Addr) -> bool {
    let octets = v4.octets();
    // 0.0.0.0/8 ("this network")
    if octets[0] == 0 {
        return true;
    }
    // 10.0.0.0/8 (RFC 1918)
    if octets[0] == 10 {
        return true;
    }
    // 100.64.0.0/10 (RFC 6598 CGNAT)
    if octets[0] == 100 && (64..=127).contains(&octets[1]) {
        return true;
    }
    // 127.0.0.0/8 (loopback)
    if octets[0] == 127 {
        return true;
    }
    // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
    if octets[0] == 169 && octets[1] == 254 {
        return true;
    }
    // 172.16.0.0/12 (RFC 1918)
    if octets[0] == 172 && (16..=31).contains(&octets[1]) {
        return true;
    }
    // 192.0.0.0/24 (IETF protocol assignments)
    if octets[0] == 192 && octets[1] == 0 && octets[2] == 0 {
        return true;
    }
    // 192.0.2.0/24 (TEST-NET-1)
    if octets[0] == 192 && octets[1] == 0 && octets[2] == 2 {
        return true;
    }
    // 192.88.99.0/24 (6to4 relay anycast)
    if octets[0] == 192 && octets[1] == 88 && octets[2] == 99 {
        return true;
    }
    // 192.168.0.0/16 (RFC 1918)
    if octets[0] == 192 && octets[1] == 168 {
        return true;
    }
    // 198.18.0.0/15 (benchmarking)
    if octets[0] == 198 && (octets[1] == 18 || octets[1] == 19) {
        return true;
    }
    // 198.51.100.0/24 (TEST-NET-2)
    if octets[0] == 198 && octets[1] == 51 && octets[2] == 100 {
        return true;
    }
    // 203.0.113.0/24 (TEST-NET-3)
    if octets[0] == 203 && octets[1] == 0 && octets[2] == 113 {
        return true;
    }
    // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved / broadcast)
    if octets[0] >= 224 {
        return true;
    }
    false
}

fn is_forbidden_ipv6(v6: Ipv6Addr) -> bool {
    if v6.is_unspecified() || v6.is_loopback() {
        return true;
    }
    if let Some(mapped) = v6.to_ipv4_mapped() {
        return is_forbidden_ipv4(mapped);
    }
    let segments = v6.segments();
    // IPv4-compatible IPv6 (::a.b.c.d)
    if segments[..6] == [0, 0, 0, 0, 0, 0] {
        let compat = Ipv4Addr::new(
            (segments[6] >> 8) as u8,
            segments[6] as u8,
            (segments[7] >> 8) as u8,
            segments[7] as u8,
        );
        return is_forbidden_ipv4(compat);
    }
    // SIIT IPv4-translated (::ffff:0:0:0/96)
    if segments[..6] == [0, 0, 0, 0, 0xffff, 0] {
        return true;
    }
    // Teredo (2001::/32)
    if segments[0] == 0x2001 && segments[1] == 0x0000 {
        return true;
    }
    // fc00::/7 (ULA)
    if (segments[0] & 0xfe00) == 0xfc00 {
        return true;
    }
    // fe80::/10 (link-local)
    if (segments[0] & 0xffc0) == 0xfe80 {
        return true;
    }
    // fec0::/10 (deprecated site-local)
    if (segments[0] & 0xffc0) == 0xfec0 {
        return true;
    }
    // ff00::/8 (multicast)
    if (segments[0] & 0xff00) == 0xff00 {
        return true;
    }
    // 2001:db8::/32 (documentation)
    if segments[0] == 0x2001 && segments[1] == 0x0db8 {
        return true;
    }
    // 64:ff9b::/96 & 64:ff9b:1::/48 (NAT64)
    if segments[0] == 0x0064
        && segments[1] == 0xff9b
        && ((segments[2..6] == [0, 0, 0, 0]) || segments[2] == 0x0001)
    {
        return true;
    }
    // 100::/64 (discard-only)
    if segments[0] == 0x0100 && segments[1] == 0 && segments[2] == 0 && segments[3] == 0 {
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
        return is_forbidden_ipv4(embedded);
    }
    false
}

pub(crate) fn tls_connector_for_config(
    #[allow(unused_variables)] config: &DataProxyConfig,
) -> Result<TlsConnector, ApiError> {
    let mut root_store = RootCertStore::empty();
    root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    #[cfg(test)]
    for der in &config.extra_tls_roots {
        root_store
            .add(rustls::pki_types::CertificateDer::from(der.clone()))
            .map_err(|_| ApiError::BadGateway("测试 TLS 证书无效".to_owned()))?;
    }
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let tls_cfg = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|_| ApiError::BadGateway("TLS 协议初始化失败".to_owned()))?
        .with_root_certificates(root_store)
        .with_no_client_auth();
    Ok(TlsConnector::from(Arc::new(tls_cfg)))
}

pub(crate) fn tls_connector() -> Result<TlsConnector, ApiError> {
    tls_connector_for_config(&DataProxyConfig::default())
}

pub(crate) async fn connect_pinned_tcp(addrs: &[SocketAddr]) -> Result<TcpStream, ApiError> {
    let mut last_err = None;
    for addr in addrs {
        match TcpStream::connect(addr).await {
            Ok(stream) => return Ok(stream),
            Err(err) => last_err = Some(err),
        }
    }
    Err(ApiError::BadGateway(format!(
        "无法连接目标服务器: {}",
        last_err.map_or_else(|| "unknown error".to_owned(), |e| e.to_string())
    )))
}

async fn send_single_request(
    url: &Url,
    target: &ValidatedTarget,
    method: &Method,
    headers: &HeaderMap,
    body: Bytes,
) -> Result<(u16, HashMap<String, String>, Vec<u8>), ApiError> {
    let path_and_query = match url.query() {
        Some(q) => format!("{}?{q}", url.path()),
        None => url.path().to_owned(),
    };
    let uri =
        Uri::from_str(&path_and_query).map_err(|_| ApiError::Invalid("目标请求路径格式无效"))?;

    let mut req_builder = Request::builder().method(method.clone()).uri(uri);
    req_builder = req_builder.header(http::header::HOST, &target.host_header);
    req_builder = req_builder.header(http::header::CONNECTION, "close");

    for (name, value) in headers {
        req_builder = req_builder.header(name, value);
    }
    if !body.is_empty() && !headers.contains_key(http::header::CONTENT_TYPE) {
        req_builder = req_builder.header(http::header::CONTENT_TYPE, "application/json");
    }

    let request = req_builder
        .body(Full::new(body))
        .map_err(|_| ApiError::Invalid("构造代理请求失败"))?;

    let tcp = connect_pinned_tcp(&target.addrs).await?;
    let response = if target.is_https {
        let connector = tls_connector()?;
        let server_name = ServerName::try_from(target.sni_name.clone())
            .map_err(|_| ApiError::Invalid("目标 TLS 服务器名称无效"))?;
        let tls_stream = connector
            .connect(server_name, tcp)
            .await
            .map_err(|err| ApiError::BadGateway(format!("TLS 握手失败: {err}")))?;
        send_http1(tls_stream, request).await?
    } else {
        send_http1(tcp, request).await?
    };

    let status = response.status().as_u16();
    let mut response_headers = HashMap::new();
    for (name, value) in response.headers() {
        if let Ok(text) = value.to_str() {
            response_headers.insert(name.as_str().to_ascii_lowercase(), text.to_owned());
        }
    }

    let mut body_stream = response.into_body();
    let mut collected = Vec::new();
    while let Some(frame_result) = body_stream.frame().await {
        let frame =
            frame_result.map_err(|err| ApiError::BadGateway(format!("读取上游响应失败: {err}")))?;
        if let Some(chunk) = frame.data_ref() {
            if chunk.len() > MAX_RESPONSE_BYTES - collected.len() {
                return Err(ApiError::BadGateway("上游响应体超过 10 MB 限制".to_owned()));
            }
            collected.extend_from_slice(chunk);
        }
    }

    Ok((status, response_headers, collected))
}

pub(crate) async fn send_http1<S>(
    stream: S,
    request: Request<Full<Bytes>>,
) -> Result<hyper::Response<hyper::body::Incoming>, ApiError>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let io = TokioIo::new(stream);
    let (mut sender, conn) = hyper::client::conn::http1::handshake(io)
        .await
        .map_err(|err| ApiError::BadGateway(format!("HTTP 握手失败: {err}")))?;
    tokio::spawn(async move {
        if let Err(err) = conn.await {
            tracing::debug!(%err, "proxy upstream connection closed");
        }
    });
    sender
        .send_request(request)
        .await
        .map_err(|err| ApiError::BadGateway(format!("发送上游请求失败: {err}")))
}

#[cfg(test)]
pub(crate) fn parse_payload(input: DataParseRequest) -> Result<DataParseResponse, ApiError> {
    parse_payload_with_encoding(input, None)
}

#[cfg(test)]
pub(crate) fn decode_csv_bytes_with_encoding(
    raw_bytes: &[u8],
    encoding: Option<&str>,
) -> Result<String, ApiError> {
    let norm = encoding.unwrap_or("").trim().to_ascii_lowercase();
    if matches!(norm.as_str(), "gbk" | "gb18030" | "gb2312" | "cp936") {
        let (cow, _, had_errors) = encoding_rs::GB18030.decode(raw_bytes);
        if had_errors {
            return Err(ApiError::Invalid("CSV 文件无法按 GBK/GB18030 编码解码"));
        }
        return Ok(cow.into_owned());
    }
    std::str::from_utf8(raw_bytes)
        .map(str::to_owned)
        .map_err(|_| ApiError::Invalid("CSV 文件必须为 UTF-8 编码"))
}

#[cfg(test)]
pub(crate) fn parse_payload_with_encoding(
    input: DataParseRequest,
    encoding: Option<&str>,
) -> Result<DataParseResponse, ApiError> {
    let raw_bytes = if let Some(b64) = input.content_base64 {
        let decoded = BASE64_STANDARD
            .decode(b64.trim().as_bytes())
            .map_err(|_| ApiError::Invalid("文件 base64 内容格式无效"))?;
        if decoded.len() > MAX_PARSE_INPUT_BYTES {
            return Err(ApiError::Invalid("解析文件大小超过 10 MB 限制"));
        }
        decoded
    } else if let Some(text) = input.content_text {
        if text.len() > MAX_PARSE_INPUT_BYTES {
            return Err(ApiError::Invalid("解析文本大小超过 10 MB 限制"));
        }
        text.into_bytes()
    } else {
        return Err(ApiError::Invalid("请提供要解析的文本或 Base64 文件内容"));
    };

    let has_header = input.header_row.unwrap_or(true);
    let _filename = input.filename.as_deref();

    let tables = match input.format {
        fmt @ (ParseFormat::Json | ParseFormat::GeoJson) => {
            let text = std::str::from_utf8(&raw_bytes)
                .map_err(|_| ApiError::Invalid("JSON 文件必须为 UTF-8 编码"))?;
            parse_json_to_tables(text, fmt)?
        }
        ParseFormat::Csv => {
            let text = decode_csv_bytes_with_encoding(&raw_bytes, encoding)?;
            let delimiter = parse_delimiter(input.delimiter.as_deref())?;
            vec![parse_csv_to_table(&text, delimiter, has_header)?]
        }
        ParseFormat::Xlsx => {
            parse_excel_to_tables(&raw_bytes, input.sheet_name.as_deref(), has_header)?
        }
        ParseFormat::Xls => {
            parse_xls_to_tables(&raw_bytes, input.sheet_name.as_deref(), has_header)?
        }
        ParseFormat::Text => {
            let text = String::from_utf8_lossy(&raw_bytes).into_owned();
            let rows: Vec<Value> = text.lines().map(|line| json!({ "value": line })).collect();
            vec![ParsedTable {
                sheets: None,
                active_sheet: None,
                table_name: None,
                columns: vec!["value".to_owned()],
                rows,
            }]
        }
    };

    let primary = select_primary_table(&tables, input.sheet_name.as_deref())?;

    Ok(DataParseResponse {
        sheets: primary.sheets,
        active_sheet: primary.active_sheet,
        table_name: primary.table_name,
        columns: primary.columns,
        rows: primary.rows,
        tables,
    })
}

fn select_primary_table(
    tables: &[ParsedTable],
    requested_sheet: Option<&str>,
) -> Result<ParsedTable, ApiError> {
    if let Some(req_name) = requested_sheet {
        tables
            .iter()
            .find(|t| {
                t.active_sheet.as_deref() == Some(req_name)
                    || t.table_name.as_deref() == Some(req_name)
            })
            .cloned()
            .ok_or(ApiError::Invalid("指定的工作表名称不存在"))
    } else {
        tables
            .first()
            .cloned()
            .ok_or(ApiError::Invalid("解析结果不包含任何数据表"))
    }
}

fn parse_delimiter(raw: Option<&str>) -> Result<char, ApiError> {
    let Some(delim) = raw else {
        return Ok(',');
    };
    if delim == "\\t" {
        return Ok('\t');
    }
    let mut chars = delim.chars();
    match (chars.next(), chars.next()) {
        (Some(ch), None) => Ok(ch),
        _ => Err(ApiError::Invalid("CSV 分隔符须为单个字符")),
    }
}

fn json_items_to_table(
    items: Vec<Value>,
    table_name: Option<String>,
    sheets: Option<Vec<String>>,
) -> ParsedTable {
    json_items_to_table_with_columns(items, table_name, sheets, None)
}

fn next_free_col_name(
    start_idx: usize,
    seen_cols: &HashSet<String>,
    resolved_array_cols: &[String],
    explicit_columns: Option<&[String]>,
) -> String {
    let mut n = start_idx + 1;
    loop {
        let candidate = format!("col{n}");
        if !seen_cols.contains(&candidate)
            && !resolved_array_cols.contains(&candidate)
            && explicit_columns.is_none_or(|cols| !cols.contains(&candidate))
        {
            return candidate;
        }
        n += 1;
    }
}

fn json_items_to_table_with_columns(
    items: Vec<Value>,
    table_name: Option<String>,
    sheets: Option<Vec<String>>,
    explicit_columns: Option<&[String]>,
) -> ParsedTable {
    let mut columns = Vec::new();
    let mut seen_cols = HashSet::new();
    let mut rows = Vec::with_capacity(items.len());
    let normalized_explicit = explicit_columns.map(normalize_headers);

    if let Some(cols) = normalized_explicit.as_deref()
        && (items.is_empty() || items.iter().all(Value::is_array))
    {
        for col in cols {
            if seen_cols.insert(col.clone()) {
                columns.push(col.clone());
            }
        }
    }

    let mut resolved_array_cols: Vec<String> = normalized_explicit.clone().unwrap_or_default();

    for item in items {
        match item {
            Value::Object(map) => {
                for key in map.keys() {
                    if seen_cols.insert(key.clone()) {
                        columns.push(key.clone());
                    }
                }
                rows.push(Value::Object(map));
            }
            Value::Array(arr) => {
                let mut map = Map::new();
                for (idx, val) in arr.into_iter().enumerate() {
                    let key = if let Some(existing) = resolved_array_cols.get(idx) {
                        existing.clone()
                    } else {
                        while resolved_array_cols.len() < idx {
                            let fill_idx = resolved_array_cols.len();
                            let candidate = next_free_col_name(
                                fill_idx,
                                &seen_cols,
                                &resolved_array_cols,
                                normalized_explicit.as_deref(),
                            );
                            if seen_cols.insert(candidate.clone()) {
                                columns.push(candidate.clone());
                            }
                            resolved_array_cols.push(candidate);
                        }
                        let candidate = next_free_col_name(
                            idx,
                            &seen_cols,
                            &resolved_array_cols,
                            normalized_explicit.as_deref(),
                        );
                        resolved_array_cols.push(candidate.clone());
                        candidate
                    };
                    if seen_cols.insert(key.clone()) {
                        columns.push(key.clone());
                    }
                    map.insert(key, val);
                }
                rows.push(Value::Object(map));
            }
            scalar => {
                let key = "value".to_owned();
                if seen_cols.insert(key.clone()) {
                    columns.push(key.clone());
                }
                let mut map = Map::new();
                map.insert(key, scalar);
                rows.push(Value::Object(map));
            }
        }
    }

    ParsedTable {
        sheets,
        active_sheet: table_name.clone(),
        table_name,
        columns,
        rows,
    }
}

fn is_geojson_object(obj: &Map<String, Value>) -> bool {
    let Some(geo_type) = obj.get("type").and_then(Value::as_str) else {
        return false;
    };
    match geo_type {
        "FeatureCollection" => obj.get("features").is_some_and(Value::is_array),
        "Feature" => obj.contains_key("geometry") || obj.contains_key("properties"),
        "GeometryCollection" => obj.get("geometries").is_some_and(Value::is_array),
        "Point" | "MultiPoint" | "LineString" | "MultiLineString" | "Polygon" | "MultiPolygon" => {
            obj.get("coordinates").is_some_and(Value::is_array)
        }
        _ => false,
    }
}

fn is_envelope_status_key(key: &str) -> bool {
    matches!(
        key,
        "code" | "status" | "msg" | "message" | "ok" | "success" | "error"
    )
}

fn is_envelope_metadata_array_key(key: &str) -> bool {
    matches!(
        key,
        "columns" | "errors" | "warnings" | "messages" | "fields" | "headers"
    )
}

fn is_envelope_scalar_key(key: &str) -> bool {
    is_envelope_status_key(key)
        || matches!(
            key,
            "total" | "count" | "page" | "pageSize" | "requestId" | "timestamp"
        )
}

fn is_envelope_key(key: &str) -> bool {
    matches!(key, "data" | "rows" | "meta" | "pagination")
        || is_envelope_metadata_array_key(key)
        || is_envelope_scalar_key(key)
}

fn extract_string_columns(obj: &Map<String, Value>) -> Option<Vec<String>> {
    let cols = obj.get("columns")?.as_array()?;
    if cols.is_empty() {
        return None;
    }
    let mut out = Vec::with_capacity(cols.len());
    for item in cols {
        let s = item.as_str()?.trim();
        if s.is_empty() {
            return None;
        }
        out.push(s.to_owned());
    }
    Some(out)
}

fn has_non_envelope_scalar_fields(obj: &Map<String, Value>) -> bool {
    obj.iter().any(|(k, v)| {
        !matches!(v, Value::Array(_) | Value::Object(_))
            && !(is_envelope_scalar_key(k.as_str()) || (v.is_null() && is_envelope_key(k.as_str())))
    })
}

fn has_nested_table_array(val: Option<&Value>) -> bool {
    let Some(Value::Object(inner)) = val else {
        return false;
    };
    let non_meta_array_count = inner
        .iter()
        .filter(|(k, v)| v.is_array() && !is_envelope_metadata_array_key(k.as_str()))
        .count();
    if non_meta_array_count != 1
        || inner.values().any(Value::is_object)
        || has_non_envelope_scalar_fields(inner)
    {
        return false;
    }
    ["list", "rows", "items", "records", "data"]
        .iter()
        .any(|k| inner.get(*k).is_some_and(Value::is_array))
}

fn take_nested_table_array(obj: &mut Map<String, Value>, wrapper_key: &str) -> Option<Vec<Value>> {
    let mut inner = match obj.remove(wrapper_key) {
        Some(Value::Object(map)) => map,
        _ => return None,
    };
    for key in ["list", "rows", "items", "records", "data"] {
        if let Some(Value::Array(arr)) = inner.remove(key) {
            return Some(arr);
        }
    }
    None
}

pub(crate) fn parse_json_to_tables(
    text: &str,
    format: ParseFormat,
) -> Result<Vec<ParsedTable>, ApiError> {
    let trimmed = text.trim().trim_start_matches('\u{feff}');
    let parsed: Value = serde_json::from_str(trimmed)
        .map_err(|err| ApiError::InvalidDetail(format!("JSON 解析失败: {err}")))?;

    match parsed {
        Value::Array(arr) => Ok(vec![json_items_to_table(arr, None, None)]),
        Value::Object(mut obj) => {
            if format == ParseFormat::GeoJson || is_geojson_object(&obj) {
                return Ok(vec![json_items_to_table(
                    vec![Value::Object(obj)],
                    None,
                    None,
                )]);
            }

            let data_array_keys: Vec<String> = obj
                .iter()
                .filter(|&(k, v)| v.is_array() && !is_envelope_metadata_array_key(k.as_str()))
                .map(|(k, _)| k.clone())
                .collect();

            let all_array_keys: Vec<String> = obj
                .iter()
                .filter(|&(_, v)| v.is_array())
                .map(|(k, _)| k.clone())
                .collect();

            let container_keys: Vec<String> = obj
                .iter()
                .filter(|&(_, v)| matches!(v, Value::Array(_) | Value::Object(_)))
                .map(|(k, _)| k.clone())
                .collect();

            let has_envelope_status_key = obj.keys().any(|k| is_envelope_status_key(k.as_str()));
            let has_only_envelope_keys = obj.keys().all(|k| is_envelope_key(k.as_str()));
            let has_non_envelope_scalar = has_non_envelope_scalar_fields(&obj);
            let has_non_envelope_container =
                container_keys.iter().any(|k| !is_envelope_key(k.as_str()));

            let is_direct_single_table_envelope = data_array_keys.len() < 2
                && !has_non_envelope_scalar
                && !has_non_envelope_container
                && (obj.get("data").is_some_and(Value::is_array)
                    || obj.get("rows").is_some_and(Value::is_array))
                && (has_envelope_status_key || has_only_envelope_keys);

            if is_direct_single_table_envelope {
                let explicit_cols = extract_string_columns(&obj);
                if obj.get("data").is_some_and(Value::is_array)
                    && let Some(Value::Array(arr)) = obj.remove("data")
                {
                    return Ok(vec![json_items_to_table_with_columns(
                        arr,
                        None,
                        None,
                        explicit_cols.as_deref(),
                    )]);
                }
                if obj.get("rows").is_some_and(Value::is_array)
                    && let Some(Value::Array(arr)) = obj.remove("rows")
                {
                    return Ok(vec![json_items_to_table_with_columns(
                        arr,
                        None,
                        None,
                        explicit_cols.as_deref(),
                    )]);
                }
            }

            let is_nested_single_table_envelope = data_array_keys.is_empty()
                && !has_non_envelope_scalar
                && !has_non_envelope_container
                && (has_envelope_status_key || has_only_envelope_keys)
                && (has_nested_table_array(obj.get("data"))
                    || has_nested_table_array(obj.get("rows")));

            if is_nested_single_table_envelope {
                let outer_cols = extract_string_columns(&obj);
                let wrapper_key = if has_nested_table_array(obj.get("data")) {
                    Some("data")
                } else if has_nested_table_array(obj.get("rows")) {
                    Some("rows")
                } else {
                    None
                };
                if let Some(key) = wrapper_key {
                    let inner_cols = obj
                        .get(key)
                        .and_then(Value::as_object)
                        .and_then(extract_string_columns);
                    let explicit_cols = outer_cols.or(inner_cols);
                    if let Some(arr) = take_nested_table_array(&mut obj, key) {
                        return Ok(vec![json_items_to_table_with_columns(
                            arr,
                            None,
                            None,
                            explicit_cols.as_deref(),
                        )]);
                    }
                }
            }

            let explicit_cols = extract_string_columns(&obj);
            let has_primary_data_table = obj.get("data").is_some_and(Value::is_array)
                || obj.get("rows").is_some_and(Value::is_array)
                || has_nested_table_array(obj.get("data"))
                || has_nested_table_array(obj.get("rows"));
            let split_container_keys: Vec<String> = container_keys
                .iter()
                .filter(|k| {
                    !(explicit_cols.is_some() && has_primary_data_table && k.as_str() == "columns")
                })
                .cloned()
                .collect();

            if !has_non_envelope_scalar && split_container_keys.len() >= 2 {
                let sheets = Some(split_container_keys.clone());
                let mut tables = Vec::with_capacity(split_container_keys.len());
                for key in split_container_keys {
                    let table_cols = if matches!(key.as_str(), "data" | "rows") {
                        explicit_cols.as_deref()
                    } else {
                        None
                    };
                    match obj.remove(&key) {
                        Some(Value::Array(arr)) => {
                            tables.push(json_items_to_table_with_columns(
                                arr,
                                Some(key),
                                sheets.clone(),
                                table_cols,
                            ));
                        }
                        Some(Value::Object(map)) => {
                            tables.push(json_items_to_table(
                                vec![Value::Object(map)],
                                Some(key),
                                sheets.clone(),
                            ));
                        }
                        _ => {}
                    }
                }
                return Ok(tables);
            }

            if !has_non_envelope_scalar && container_keys.len() <= 1 {
                let explicit_cols = extract_string_columns(&obj);
                if obj.get("data").is_some_and(Value::is_array)
                    && let Some(Value::Array(arr)) = obj.remove("data")
                {
                    return Ok(vec![json_items_to_table_with_columns(
                        arr,
                        None,
                        None,
                        explicit_cols.as_deref(),
                    )]);
                }
                if obj.get("rows").is_some_and(Value::is_array)
                    && let Some(Value::Array(arr)) = obj.remove("rows")
                {
                    return Ok(vec![json_items_to_table_with_columns(
                        arr,
                        None,
                        None,
                        explicit_cols.as_deref(),
                    )]);
                }
            }

            if all_array_keys.len() == 1 && obj.len() == 1 {
                let key = all_array_keys[0].clone();
                if let Some(Value::Array(arr)) = obj.remove(&key) {
                    let sheets = Some(vec![key.clone()]);
                    return Ok(vec![json_items_to_table(arr, Some(key), sheets)]);
                }
            }

            Ok(vec![json_items_to_table(
                vec![Value::Object(obj)],
                None,
                None,
            )])
        }
        other => Ok(vec![json_items_to_table(vec![other], None, None)]),
    }
}

fn parse_json_to_table(text: &str, format: ParseFormat) -> Result<ParsedTable, ApiError> {
    let mut tables = parse_json_to_tables(text, format)?;
    Ok(tables.swap_remove(0))
}

fn parse_csv_records(text: &str, delimiter: char) -> Result<Vec<Vec<String>>, ApiError> {
    let clean = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut records = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut at_field_start = true;
    let mut chars = clean.chars().peekable();

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(ch);
            }
            continue;
        }

        if at_field_start && ch == '"' {
            in_quotes = true;
            at_field_start = false;
            continue;
        }

        if ch == delimiter {
            row.push(std::mem::take(&mut field));
            at_field_start = true;
        } else if ch == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            row.push(std::mem::take(&mut field));
            records.push(std::mem::take(&mut row));
            at_field_start = true;
        } else if ch == '\n' {
            row.push(std::mem::take(&mut field));
            records.push(std::mem::take(&mut row));
            at_field_start = true;
        } else {
            field.push(ch);
            at_field_start = false;
        }
    }

    if in_quotes {
        return Err(ApiError::Invalid("CSV 引号未闭合"));
    }

    if !field.is_empty() || !row.is_empty() || !at_field_start {
        row.push(field);
        records.push(row);
    }

    // Drop trailing completely empty line if present
    while records
        .last()
        .is_some_and(|r| r.len() == 1 && r[0].is_empty())
    {
        records.pop();
    }

    Ok(records)
}

fn coerce_cell_value(raw: &str) -> Value {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Value::String(String::new());
    }
    if trimmed.eq_ignore_ascii_case("true") {
        return Value::Bool(true);
    }
    if trimmed.eq_ignore_ascii_case("false") {
        return Value::Bool(false);
    }
    if let Ok(int_val) = trimmed.parse::<i64>() {
        return Value::Number(Number::from(int_val));
    }
    if let Ok(float_val) = trimmed.parse::<f64>()
        && float_val.is_finite()
        && let Some(num) = Number::from_f64(float_val)
    {
        return Value::Number(num);
    }
    Value::String(raw.to_owned())
}

pub(crate) fn normalize_headers(raw_headers: &[String]) -> Vec<String> {
    let mut columns = Vec::with_capacity(raw_headers.len());
    let mut used = HashSet::with_capacity(raw_headers.len());
    for (idx, cell) in raw_headers.iter().enumerate() {
        let base = cell.trim();
        let mut candidate = if base.is_empty() {
            format!("列{}", idx + 1)
        } else {
            base.to_owned()
        };
        if !used.insert(candidate.clone()) {
            let mut suffix = 2usize;
            loop {
                let next = format!("{candidate}_{suffix}");
                if used.insert(next.clone()) {
                    candidate = next;
                    break;
                }
                suffix += 1;
            }
        }
        columns.push(candidate);
    }
    columns
}

fn ensure_xlsx_matrix_bounds(row_count: usize, col_count: usize) -> Result<(), ApiError> {
    let cells = row_count
        .checked_mul(col_count)
        .ok_or(ApiError::Invalid("XLSX 单元格矩阵规模超出最大限制"))?;
    if cells > MAX_XLSX_CELLS {
        return Err(ApiError::Invalid("XLSX 单元格矩阵规模超出最大限制"));
    }
    Ok(())
}

pub(crate) fn rows_from_matrix(
    matrix: Vec<Vec<String>>,
    has_header: bool,
) -> Result<(Vec<String>, Vec<Value>), ApiError> {
    if matrix.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    let max_cols = matrix.iter().map(Vec::len).max().unwrap_or(0);
    if max_cols == 0 {
        return Ok((Vec::new(), Vec::new()));
    }
    ensure_xlsx_matrix_bounds(matrix.len(), max_cols)?;

    let (columns, data_start) = if has_header {
        let mut header_row = matrix[0].clone();
        header_row.resize(max_cols, String::new());
        (normalize_headers(&header_row), 1usize)
    } else {
        let cols = (0..max_cols).map(|i| format!("列{}", i + 1)).collect();
        (cols, 0usize)
    };

    let mut rows = Vec::with_capacity(matrix.len().saturating_sub(data_start));
    for record in matrix.into_iter().skip(data_start) {
        let mut obj = Map::with_capacity(columns.len());
        for (idx, col) in columns.iter().enumerate() {
            let cell = record.get(idx).map(String::as_str).unwrap_or("");
            obj.insert(col.clone(), coerce_cell_value(cell));
        }
        rows.push(Value::Object(obj));
    }

    Ok((columns, rows))
}

fn parse_csv_to_table(
    text: &str,
    delimiter: char,
    has_header: bool,
) -> Result<ParsedTable, ApiError> {
    let records = parse_csv_records(text, delimiter)?;
    let (columns, rows) = rows_from_matrix(records, has_header)?;
    Ok(ParsedTable {
        sheets: None,
        active_sheet: None,
        table_name: None,
        columns,
        rows,
    })
}

fn read_zip_entry_text(
    archive: &mut ZipArchive<Cursor<&[u8]>>,
    path: &str,
) -> Result<Option<String>, ApiError> {
    let normalized = path.trim_start_matches('/');
    let file = match archive.by_name(normalized) {
        Ok(file) => file,
        Err(zip::result::ZipError::FileNotFound) => return Ok(None),
        Err(err) => return Err(ApiError::InvalidDetail(format!("XLSX 读取失败: {err}"))),
    };
    let limit = u64::try_from(MAX_XLSX_XML_BYTES)
        .unwrap_or(u64::MAX)
        .saturating_add(1);
    let mut bytes = Vec::new();
    file.take(limit)
        .read_to_end(&mut bytes)
        .map_err(|err| ApiError::InvalidDetail(format!("XLSX 内容读取失败: {err}")))?;
    if bytes.len() > MAX_XLSX_XML_BYTES {
        return Err(ApiError::Invalid("XLSX 内部 XML 解压后大小超过 16 MB 限制"));
    }
    let content = String::from_utf8(bytes)
        .map_err(|_| ApiError::Invalid("XLSX XML 文件必须为 UTF-8 编码"))?;
    Ok(Some(content))
}

fn push_xml_general_ref(out: &mut String, reference: &BytesRef<'_>) -> Result<(), ApiError> {
    if let Some(ch) = reference
        .resolve_char_ref()
        .map_err(|err| ApiError::InvalidDetail(format!("XLSX XML 字符引用无效: {err}")))?
    {
        out.push(ch);
        return Ok(());
    }
    let name = reference
        .xml10_content()
        .map_err(|err| ApiError::InvalidDetail(format!("XLSX XML 实体引用无效: {err}")))?;
    match name.as_ref() {
        "amp" => out.push('&'),
        "lt" => out.push('<'),
        "gt" => out.push('>'),
        "quot" => out.push('"'),
        "apos" => out.push('\''),
        other => {
            out.push('&');
            out.push_str(other);
            out.push(';');
        }
    }
    Ok(())
}

fn parse_shared_strings(xml: &str) -> Result<Vec<String>, ApiError> {
    let mut reader = XmlReader::from_str(xml);
    let mut buf = Vec::new();
    let mut strings = Vec::new();
    let mut in_si = false;
    let mut in_t = false;
    let mut current = String::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(XmlEvent::Start(e)) => match e.local_name().as_ref() {
                b"si" => {
                    in_si = true;
                    current.clear();
                }
                b"t" if in_si => {
                    in_t = true;
                }
                _ => {}
            },
            Ok(XmlEvent::End(e)) => match e.local_name().as_ref() {
                b"t" => in_t = false,
                b"si" => {
                    in_si = false;
                    strings.push(std::mem::take(&mut current));
                }
                _ => {}
            },
            Ok(XmlEvent::Text(t)) if in_si && in_t => {
                let decoded = t.xml10_content().map_err(|err| {
                    ApiError::InvalidDetail(format!("XLSX 共享字符串解析失败: {err}"))
                })?;
                current.push_str(&decoded);
            }
            Ok(XmlEvent::CData(cdata)) if in_si && in_t => {
                let decoded = cdata.xml10_content().map_err(|err| {
                    ApiError::InvalidDetail(format!("XLSX 共享字符串解析失败: {err}"))
                })?;
                current.push_str(&decoded);
            }
            Ok(XmlEvent::GeneralRef(reference)) if in_si && in_t => {
                push_xml_general_ref(&mut current, &reference)?;
            }
            Ok(XmlEvent::Eof) => break,
            Err(err) => {
                return Err(ApiError::InvalidDetail(format!(
                    "XLSX sharedStrings.xml 解析失败: {err}"
                )));
            }
            _ => {}
        }
        buf.clear();
    }

    Ok(strings)
}

fn parse_workbook_rels(xml: &str) -> Result<HashMap<String, String>, ApiError> {
    let mut reader = XmlReader::from_str(xml);
    let mut buf = Vec::new();
    let mut rels = HashMap::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(XmlEvent::Empty(e)) | Ok(XmlEvent::Start(e))
                if e.local_name().as_ref() == b"Relationship" =>
            {
                let mut id = None;
                let mut target = None;
                for attr in e.attributes().flatten() {
                    match attr.key.local_name().as_ref() {
                        b"Id" => {
                            id = attr
                                .normalized_value(XmlVersion::Implicit1_0)
                                .ok()
                                .map(|v| v.into_owned());
                        }
                        b"Target" => {
                            target = attr
                                .normalized_value(XmlVersion::Implicit1_0)
                                .ok()
                                .map(|v| v.into_owned());
                        }
                        _ => {}
                    }
                }
                if let (Some(id), Some(target)) = (id, target) {
                    let trimmed = target.trim();
                    let normalized = if let Some(abs) = trimmed.strip_prefix('/') {
                        let mut clean = abs.trim_start_matches('/');
                        while let Some(rest) = clean.strip_prefix("./") {
                            clean = rest;
                        }
                        clean.to_owned()
                    } else {
                        let mut rel = trimmed;
                        while let Some(rest) = rel.strip_prefix("./") {
                            rel = rest;
                        }
                        if rel.starts_with("xl/") {
                            rel.to_owned()
                        } else {
                            format!("xl/{rel}")
                        }
                    };
                    rels.insert(id, normalized);
                }
            }
            Ok(XmlEvent::Eof) => break,
            Err(err) => {
                return Err(ApiError::InvalidDetail(format!(
                    "XLSX workbook.xml.rels 解析失败: {err}"
                )));
            }
            _ => {}
        }
        buf.clear();
    }

    Ok(rels)
}

fn parse_workbook_sheets(xml: &str) -> Result<Vec<(String, String)>, ApiError> {
    let mut reader = XmlReader::from_str(xml);
    let mut buf = Vec::new();
    let mut sheets = Vec::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(XmlEvent::Empty(e)) | Ok(XmlEvent::Start(e))
                if e.local_name().as_ref() == b"sheet" =>
            {
                let mut name = None;
                let mut rid = None;
                for attr in e.attributes().flatten() {
                    let local = attr.key.local_name();
                    if local.as_ref() == b"name" {
                        name = attr
                            .normalized_value(XmlVersion::Implicit1_0)
                            .ok()
                            .map(|v| v.into_owned());
                    } else if local.as_ref() == b"id" {
                        rid = attr
                            .normalized_value(XmlVersion::Implicit1_0)
                            .ok()
                            .map(|v| v.into_owned());
                    }
                }
                if let (Some(name), Some(rid)) = (name, rid) {
                    sheets.push((name, rid));
                }
            }
            Ok(XmlEvent::Eof) => break,
            Err(err) => {
                return Err(ApiError::InvalidDetail(format!(
                    "XLSX workbook.xml 解析失败: {err}"
                )));
            }
            _ => {}
        }
        buf.clear();
    }

    Ok(sheets)
}

fn cell_col_index(reference: &str) -> Result<Option<usize>, ApiError> {
    let mut col = 0usize;
    let mut found = false;
    for byte in reference.bytes() {
        if byte.is_ascii_alphabetic() {
            found = true;
            let upper = byte.to_ascii_uppercase();
            let digit = usize::from(upper - b'A' + 1);
            col = col
                .checked_mul(26)
                .and_then(|v| v.checked_add(digit))
                .ok_or(ApiError::Invalid("XLSX 单元格列索引超出范围"))?;
            if col > MAX_XLSX_COLS {
                return Err(ApiError::Invalid("XLSX 单元格列索引超出最大限制"));
            }
        } else {
            break;
        }
    }
    Ok(found.then(|| col - 1))
}

fn parse_worksheet(xml: &str, shared_strings: &[String]) -> Result<Vec<Vec<String>>, ApiError> {
    let mut reader = XmlReader::from_str(xml);
    let mut buf = Vec::new();
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut current_row: Vec<String> = Vec::new();
    let mut in_row = false;
    let mut in_cell = false;
    let mut cell_type = String::new();
    let mut cell_col: Option<usize> = None;
    let mut in_v = false;
    let mut in_t = false;
    let mut cell_text = String::new();
    let mut total_cells = 0usize;
    let mut max_cols = 0usize;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(XmlEvent::Start(e)) => match e.local_name().as_ref() {
                b"row" => {
                    let next_rows = rows
                        .len()
                        .checked_add(1)
                        .ok_or(ApiError::Invalid("XLSX 工作表行数超出最大限制"))?;
                    if next_rows > MAX_XLSX_ROWS {
                        return Err(ApiError::Invalid("XLSX 工作表行数超出最大限制"));
                    }
                    ensure_xlsx_matrix_bounds(next_rows, max_cols)?;
                    in_row = true;
                    current_row.clear();
                }
                b"c" if in_row => {
                    in_cell = true;
                    cell_type.clear();
                    cell_text.clear();
                    cell_col = None;
                    for attr in e.attributes().flatten() {
                        match attr.key.local_name().as_ref() {
                            b"r" => {
                                let r = attr.normalized_value(XmlVersion::Implicit1_0).map_err(
                                    |err| {
                                        ApiError::InvalidDetail(format!(
                                            "XLSX 单元格坐标解析失败: {err}"
                                        ))
                                    },
                                )?;
                                cell_col = cell_col_index(&r)?;
                            }
                            b"t" => {
                                if let Ok(t) = attr.normalized_value(XmlVersion::Implicit1_0) {
                                    cell_type = t.into_owned();
                                }
                            }
                            _ => {}
                        }
                    }
                }
                b"v" if in_cell => in_v = true,
                b"t" if in_cell => in_t = true,
                _ => {}
            },
            Ok(XmlEvent::Empty(e)) if in_row && e.local_name().as_ref() == b"c" => {
                let mut empty_col: Option<usize> = None;
                for attr in e.attributes().flatten() {
                    if attr.key.local_name().as_ref() == b"r" {
                        let r = attr
                            .normalized_value(XmlVersion::Implicit1_0)
                            .map_err(|err| {
                                ApiError::InvalidDetail(format!("XLSX 单元格坐标解析失败: {err}"))
                            })?;
                        empty_col = cell_col_index(&r)?;
                    }
                }
                total_cells = total_cells
                    .checked_add(1)
                    .ok_or(ApiError::Invalid("XLSX 单元格数量超出最大限制"))?;
                if total_cells > MAX_XLSX_CELLS {
                    return Err(ApiError::Invalid("XLSX 单元格数量超出最大限制"));
                }
                let idx = empty_col.unwrap_or(current_row.len());
                if idx >= MAX_XLSX_COLS {
                    return Err(ApiError::Invalid("XLSX 单元格列索引超出最大限制"));
                }
                let row_cols = idx
                    .checked_add(1)
                    .ok_or(ApiError::Invalid("XLSX 单元格列索引超出最大限制"))?;
                let next_max_cols = max_cols.max(row_cols);
                let active_rows = rows
                    .len()
                    .checked_add(1)
                    .ok_or(ApiError::Invalid("XLSX 工作表行数超出最大限制"))?;
                ensure_xlsx_matrix_bounds(active_rows, next_max_cols)?;
                max_cols = next_max_cols;
                if current_row.len() <= idx {
                    current_row.resize(row_cols, String::new());
                }
                current_row[idx] = String::new();
            }
            Ok(XmlEvent::End(e)) => match e.local_name().as_ref() {
                b"v" => in_v = false,
                b"t" => in_t = false,
                b"c" if in_cell => {
                    in_cell = false;
                    total_cells = total_cells
                        .checked_add(1)
                        .ok_or(ApiError::Invalid("XLSX 单元格数量超出最大限制"))?;
                    if total_cells > MAX_XLSX_CELLS {
                        return Err(ApiError::Invalid("XLSX 单元格数量超出最大限制"));
                    }
                    let resolved = match cell_type.as_str() {
                        "s" => cell_text
                            .trim()
                            .parse::<usize>()
                            .ok()
                            .and_then(|idx| shared_strings.get(idx))
                            .cloned()
                            .unwrap_or_default(),
                        "b" => match cell_text.trim() {
                            "1" => "true".to_owned(),
                            "0" => "false".to_owned(),
                            other => other.to_owned(),
                        },
                        _ => std::mem::take(&mut cell_text),
                    };
                    let idx = cell_col.unwrap_or(current_row.len());
                    if idx >= MAX_XLSX_COLS {
                        return Err(ApiError::Invalid("XLSX 单元格列索引超出最大限制"));
                    }
                    let row_cols = idx
                        .checked_add(1)
                        .ok_or(ApiError::Invalid("XLSX 单元格列索引超出最大限制"))?;
                    let next_max_cols = max_cols.max(row_cols);
                    let active_rows = rows
                        .len()
                        .checked_add(1)
                        .ok_or(ApiError::Invalid("XLSX 工作表行数超出最大限制"))?;
                    ensure_xlsx_matrix_bounds(active_rows, next_max_cols)?;
                    max_cols = next_max_cols;
                    if current_row.len() <= idx {
                        current_row.resize(row_cols, String::new());
                    }
                    current_row[idx] = resolved;
                }
                b"row" if in_row => {
                    in_row = false;
                    if !current_row.is_empty() {
                        rows.push(std::mem::take(&mut current_row));
                    }
                }
                _ => {}
            },
            Ok(XmlEvent::Text(t)) if in_cell && (in_v || in_t) => {
                let decoded = t.xml10_content().map_err(|err| {
                    ApiError::InvalidDetail(format!("XLSX 单元格文本解析失败: {err}"))
                })?;
                cell_text.push_str(&decoded);
            }
            Ok(XmlEvent::CData(cdata)) if in_cell && (in_v || in_t) => {
                let decoded = cdata.xml10_content().map_err(|err| {
                    ApiError::InvalidDetail(format!("XLSX 单元格文本解析失败: {err}"))
                })?;
                cell_text.push_str(&decoded);
            }
            Ok(XmlEvent::GeneralRef(reference)) if in_cell && (in_v || in_t) => {
                push_xml_general_ref(&mut cell_text, &reference)?;
            }
            Ok(XmlEvent::Eof) => break,
            Err(err) => {
                return Err(ApiError::InvalidDetail(format!(
                    "XLSX 工作表解析失败: {err}"
                )));
            }
            _ => {}
        }
        buf.clear();
    }

    Ok(rows)
}

fn parse_excel_to_tables(
    bytes: &[u8],
    requested_sheet: Option<&str>,
    has_header: bool,
) -> Result<Vec<ParsedTable>, ApiError> {
    if bytes.starts_with(OLE2_MAGIC) {
        parse_xls_to_tables(bytes, requested_sheet, has_header)
    } else {
        parse_xlsx_to_tables(bytes, requested_sheet, has_header)
    }
}

fn calamine_cell_to_header_string(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) | Data::DateTimeIso(s) | Data::DurationIso(s) => s.clone(),
        Data::Int(i) => i.to_string(),
        Data::Float(f) => f.to_string(),
        Data::Bool(b) => b.to_string(),
        Data::DateTime(dt) => dt.as_datetime().map_or_else(
            || dt.to_string(),
            |d| d.format("%Y-%m-%d %H:%M:%S").to_string(),
        ),
        Data::Error(e) => format!("#{e:?}"),
    }
}

fn calamine_cell_to_json(cell: &Data) -> Value {
    match cell {
        Data::Empty => Value::String(String::new()),
        Data::String(s) | Data::DateTimeIso(s) | Data::DurationIso(s) => Value::String(s.clone()),
        Data::Int(i) => Value::Number(Number::from(*i)),
        Data::Float(f) => Number::from_f64(*f).map_or(Value::Null, Value::Number),
        Data::Bool(b) => Value::Bool(*b),
        Data::DateTime(dt) => Value::String(dt.as_datetime().map_or_else(
            || dt.to_string(),
            |d| d.format("%Y-%m-%d %H:%M:%S").to_string(),
        )),
        Data::Error(e) => Value::String(format!("#{e:?}")),
    }
}

fn parse_xls_to_tables(
    bytes: &[u8],
    requested_sheet: Option<&str>,
    has_header: bool,
) -> Result<Vec<ParsedTable>, ApiError> {
    let mut workbook = Xls::new(Cursor::new(bytes))
        .map_err(|err| ApiError::InvalidDetail(format!("无效的 XLS 文件: {err}")))?;
    let sheet_names = workbook.sheet_names();
    if sheet_names.is_empty() {
        return Err(ApiError::Invalid("XLS 文件不包含工作表"));
    }
    if let Some(req_name) = requested_sheet
        && !sheet_names.iter().any(|name| name == req_name)
    {
        return Err(ApiError::Invalid("指定的工作表名称不存在"));
    }

    let mut total_cells = 0usize;
    let mut tables = Vec::with_capacity(sheet_names.len());
    for sheet_name in &sheet_names {
        let range = workbook.worksheet_range(sheet_name).map_err(|err| {
            ApiError::InvalidDetail(format!("XLS 工作表 {sheet_name} 读取失败: {err}"))
        })?;
        let (row_count, col_count) = range.get_size();
        if row_count > MAX_XLSX_ROWS {
            return Err(ApiError::Invalid("XLS 工作表行数超出最大限制"));
        }
        if col_count > MAX_XLSX_COLS {
            return Err(ApiError::Invalid("XLS 单元格列索引超出最大限制"));
        }
        let sheet_cells = row_count
            .checked_mul(col_count)
            .ok_or(ApiError::Invalid("XLS 单元格矩阵规模超出最大限制"))?;
        total_cells = total_cells
            .checked_add(sheet_cells)
            .ok_or(ApiError::Invalid("XLS 单元格矩阵规模超出最大限制"))?;
        if total_cells > MAX_XLSX_CELLS {
            return Err(ApiError::Invalid("XLS 单元格矩阵规模超出最大限制"));
        }

        let raw_rows: Vec<&[Data]> = range.rows().collect();
        let (columns, rows) = if raw_rows.is_empty() || col_count == 0 {
            (Vec::new(), Vec::new())
        } else {
            let (columns, data_start) = if has_header {
                let mut hdr: Vec<String> = raw_rows[0]
                    .iter()
                    .map(calamine_cell_to_header_string)
                    .collect();
                hdr.resize(col_count, String::new());
                (normalize_headers(&hdr), 1usize)
            } else {
                let cols = (0..col_count).map(|i| format!("列{}", i + 1)).collect();
                (cols, 0usize)
            };
            let mut out_rows = Vec::with_capacity(raw_rows.len().saturating_sub(data_start));
            for raw_row in raw_rows.into_iter().skip(data_start) {
                let mut obj = Map::with_capacity(columns.len());
                for (idx, col) in columns.iter().enumerate() {
                    let val = raw_row
                        .get(idx)
                        .map_or_else(|| Value::String(String::new()), calamine_cell_to_json);
                    obj.insert(col.clone(), val);
                }
                out_rows.push(Value::Object(obj));
            }
            (columns, out_rows)
        };

        tables.push(ParsedTable {
            sheets: Some(sheet_names.clone()),
            active_sheet: Some(sheet_name.clone()),
            table_name: Some(sheet_name.clone()),
            columns,
            rows,
        });
    }

    Ok(tables)
}

fn parse_xlsx_to_tables(
    bytes: &[u8],
    requested_sheet: Option<&str>,
    has_header: bool,
) -> Result<Vec<ParsedTable>, ApiError> {
    let cursor = Cursor::new(bytes);
    let mut archive = ZipArchive::new(cursor)
        .map_err(|err| ApiError::InvalidDetail(format!("无效的 XLSX 压缩包: {err}")))?;

    let shared_strings = match read_zip_entry_text(&mut archive, "xl/sharedStrings.xml")? {
        Some(xml) => parse_shared_strings(&xml)?,
        None => Vec::new(),
    };

    let workbook_xml = read_zip_entry_text(&mut archive, "xl/workbook.xml")?
        .ok_or(ApiError::Invalid("XLSX 缺少 xl/workbook.xml"))?;
    let rels_xml = read_zip_entry_text(&mut archive, "xl/_rels/workbook.xml.rels")?;
    let rels = match rels_xml {
        Some(xml) => parse_workbook_rels(&xml)?,
        None => HashMap::new(),
    };

    let sheets = parse_workbook_sheets(&workbook_xml)?;
    if sheets.is_empty() {
        return Err(ApiError::Invalid("XLSX 文件不包含工作表"));
    }

    let sheet_names: Vec<String> = sheets.iter().map(|(name, _)| name.clone()).collect();
    if let Some(req_name) = requested_sheet
        && !sheet_names.iter().any(|name| name == req_name)
    {
        return Err(ApiError::Invalid("指定的工作表名称不存在"));
    }

    let mut total_cells = 0usize;
    let mut tables = Vec::with_capacity(sheets.len());
    for (idx, (sheet_name, target_rid)) in sheets.iter().enumerate() {
        let sheet_path = rels
            .get(target_rid)
            .cloned()
            .unwrap_or_else(|| format!("xl/worksheets/sheet{}.xml", idx + 1));
        let sheet_xml = read_zip_entry_text(&mut archive, &sheet_path)?
            .ok_or(ApiError::Invalid("XLSX 缺少目标工作表 XML"))?;

        let matrix = parse_worksheet(&sheet_xml, &shared_strings)?;
        let max_cols = matrix.iter().map(Vec::len).max().unwrap_or(0);
        let sheet_cells = matrix
            .len()
            .checked_mul(max_cols)
            .ok_or(ApiError::Invalid("XLSX 单元格矩阵规模超出最大限制"))?;
        total_cells = total_cells
            .checked_add(sheet_cells)
            .ok_or(ApiError::Invalid("XLSX 单元格矩阵规模超出最大限制"))?;
        if total_cells > MAX_XLSX_CELLS {
            return Err(ApiError::Invalid("XLSX 单元格矩阵规模超出最大限制"));
        }
        let (columns, rows) = rows_from_matrix(matrix, has_header)?;

        tables.push(ParsedTable {
            sheets: Some(sheet_names.clone()),
            active_sheet: Some(sheet_name.clone()),
            table_name: Some(sheet_name.clone()),
            columns,
            rows,
        });
    }

    Ok(tables)
}

#[derive(serde::Deserialize)]
pub(crate) struct AssetProxyQuery {
    pub(crate) url: String,
}

/// Binary pass-through asset proxy (`GET /api/asset-proxy?url=...`) guarded by the same
/// SSRF IP validation and allowlist policy as `POST /api/data-proxy`.
pub(crate) async fn asset_proxy(
    State(state): State<AppState>,
    axum::extract::Query(query): axum::extract::Query<AssetProxyQuery>,
) -> Result<Response, ApiError> {
    let (status, content_type, body) = execute_asset_proxy(&state.data_proxy, &query.url).await?;
    let mut builder = Response::builder()
        .status(http::StatusCode::from_u16(status).unwrap_or(http::StatusCode::BAD_GATEWAY))
        .header(http::header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(http::header::CACHE_CONTROL, "public, max-age=300");
    if let Some(ct) = content_type
        && let Ok(hv) = HeaderValue::from_str(&ct)
    {
        builder = builder.header(http::header::CONTENT_TYPE, hv);
    }
    builder
        .body(axum::body::Body::from(body))
        .map_err(|_| ApiError::BadGateway("构造资源代理响应失败".to_owned()))
}

pub(crate) async fn execute_asset_proxy(
    config: &DataProxyConfig,
    raw_url: &str,
) -> Result<(u16, Option<String>, Vec<u8>), ApiError> {
    let mut current_url =
        Url::parse(raw_url.trim()).map_err(|_| ApiError::Invalid("资源 URL 格式无效"))?;
    let deadline = tokio::time::Instant::now() + Duration::from_millis(MAX_TIMEOUT_MS);
    let mut hops = 0usize;
    loop {
        let target = validate_and_resolve(&current_url, config).await?;
        let path_and_query = match current_url.query() {
            Some(q) => format!("{}?{q}", current_url.path()),
            None => current_url.path().to_owned(),
        };
        let uri = Uri::from_str(&path_and_query)
            .map_err(|_| ApiError::Invalid("目标资源路径格式无效"))?;
        let request = Request::builder()
            .method(Method::GET)
            .uri(uri)
            .header(http::header::HOST, &target.host_header)
            .header(http::header::CONNECTION, "close")
            .body(Full::new(Bytes::new()))
            .map_err(|_| ApiError::Invalid("构造资源代理请求失败"))?;

        let response = tokio::time::timeout_at(deadline, async {
            let tcp = connect_pinned_tcp(&target.addrs).await?;
            if target.is_https {
                let connector = tls_connector_for_config(config)?;
                let server_name = ServerName::try_from(target.sni_name.clone())
                    .map_err(|_| ApiError::Invalid("目标 TLS 服务器名称无效"))?;
                let tls = connector
                    .connect(server_name, tcp)
                    .await
                    .map_err(|err| ApiError::BadGateway(format!("TLS 握手失败: {err}")))?;
                send_http1(tls, request).await
            } else {
                send_http1(tcp, request).await
            }
        })
        .await
        .map_err(|_| ApiError::BadGateway("资源代理请求超时".to_owned()))??;

        let status = response.status().as_u16();
        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            if hops >= MAX_REDIRECTS {
                return Err(ApiError::BadGateway("资源代理重定向次数过多".to_owned()));
            }
            let loc = response
                .headers()
                .get(http::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| ApiError::BadGateway("重定向响应缺少 Location".to_owned()))?;
            current_url = current_url
                .join(loc)
                .map_err(|_| ApiError::BadGateway("重定向 Location 无效".to_owned()))?;
            hops += 1;
            continue;
        }
        let content_type = response
            .headers()
            .get(http::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let mut body_stream = response.into_body();
        let mut collected = Vec::new();
        while let Some(frame_result) = tokio::time::timeout_at(deadline, body_stream.frame())
            .await
            .map_err(|_| ApiError::BadGateway("读取资源响应超时".to_owned()))?
        {
            let frame = frame_result
                .map_err(|err| ApiError::BadGateway(format!("读取资源响应失败: {err}")))?;
            if let Some(chunk) = frame.data_ref() {
                if chunk.len() > MAX_ASSET_PROXY_BYTES - collected.len() {
                    return Err(ApiError::BadGateway("上游资源超过 64 MiB 限制".to_owned()));
                }
                collected.extend_from_slice(chunk);
            }
        }
        return Ok((status, content_type, collected));
    }
}

#[cfg(test)]
mod tests {
    use std::{
        io::{Cursor, Write},
        net::IpAddr,
        sync::Arc,
    };

    use axum::{
        Json, Router,
        extract::State,
        http::{HeaderMap, StatusCode},
        response::{IntoResponse, Redirect},
        routing::get,
    };
    use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STANDARD};
    use serde_json::json;
    use tokio::net::TcpListener;
    use zip::{ZipWriter, write::SimpleFileOptions};

    use super::{
        DataParseRequest, DataProxyConfig, DataProxyRequest, ParseFormat, ProxyAuth,
        execute_asset_proxy, execute_proxy, is_forbidden_ip, parse_json_to_table, parse_payload,
    };
    use crate::error::ApiError;

    #[test]
    fn blocks_all_required_ssrf_ip_ranges() {
        let blocked = [
            "127.0.0.1",
            "127.255.255.254",
            "10.0.0.1",
            "172.16.0.1",
            "172.31.255.254",
            "192.168.1.1",
            "169.254.169.254",
            "0.0.0.0",
            "100.64.0.1",
            "192.0.2.1",
            "198.18.0.1",
            "224.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "fc00::1",
            "fd12:3456:789a::1",
            "fe80::1",
            "ff02::1",
            "fec0::1",
            "2001:db8::1",
            "64:ff9b::10.0.0.1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
            "::127.0.0.1",
            "::ffff:0:127.0.0.1",
            "::ffff:0:169.254.169.254",
            "2001:0000:4136:e378:8000:63bf:3fff:fdd2",
        ];
        for raw in blocked {
            let ip: IpAddr = raw.parse().expect("valid ip literal");
            assert!(is_forbidden_ip(ip), "expected {raw} to be blocked");
        }

        let allowed = [
            "8.8.8.8",
            "1.1.1.1",
            "93.184.216.34",
            "2606:4700:4700::1111",
        ];
        for raw in allowed {
            let ip: IpAddr = raw.parse().expect("valid public ip");
            assert!(!is_forbidden_ip(ip), "expected {raw} to be allowed");
        }
    }

    #[tokio::test]
    async fn rejects_ssrf_urls_schemes_userinfo_localhost_and_redirects() {
        let empty_cfg = DataProxyConfig::default();

        for target in [
            "file:///etc/passwd",
            "ftp://example.com/file",
            "http://user:pass@example.com/",
            "http://localhost/admin",
            "http://api.internal/secret",
            "http://127.0.0.1:8080/health",
            "http://10.0.0.1/",
            "http://172.16.0.1/",
            "http://192.168.1.1/",
            "http://169.254.169.254/latest/meta-data/",
            "http://0.0.0.0:8080/",
            "http://[::1]:8080/",
            "http://[fc00::1]/",
            "http://[fe80::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://[::ffff:169.254.169.254]/",
            "http://[::ffff:0:127.0.0.1]/",
            "http://[::ffff:0:169.254.169.254]/",
            "http://[2001:0000:4136:e378:8000:63bf:3fff:fdd2]/",
        ] {
            let res = execute_proxy(
                &empty_cfg,
                DataProxyRequest {
                    url: target.to_owned(),
                    method: "GET".into(),
                    headers: Default::default(),
                    query: Default::default(),
                    body: None,
                    auth: None,
                    timeout_ms: Some(2000),
                    parse_format: None,
                },
            )
            .await;
            assert!(
                matches!(res, Err(ApiError::Forbidden(_))),
                "expected Forbidden for {target}, got {res:?}"
            );
        }

        // Redirect test: allowlisted local mock server redirects to 169.254.169.254
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let router = Router::new().route(
            "/redir",
            get(|| async { Redirect::temporary("http://169.254.169.254/latest/meta-data/") }),
        );
        let server = tokio::spawn(async move {
            axum::serve(listener, router).await.ok();
        });

        let allow_cfg = DataProxyConfig::parse(&format!("127.0.0.1:{}", addr.port()));
        let redir_res = execute_proxy(
            &allow_cfg,
            DataProxyRequest {
                url: format!("http://127.0.0.1:{}/redir", addr.port()),
                method: "GET".into(),
                headers: Default::default(),
                query: Default::default(),
                body: None,
                auth: None,
                timeout_ms: Some(2000),
                parse_format: None,
            },
        )
        .await;
        server.abort();
        assert!(matches!(redir_res, Err(ApiError::Forbidden(_))));
    }

    #[tokio::test]
    async fn allowlisted_local_mock_http_server_returns_json_headers_and_status() {
        async fn handler(
            State(expected_auth): State<Arc<str>>,
            headers: HeaderMap,
        ) -> impl IntoResponse {
            let auth_ok = headers.get("authorization").and_then(|v| v.to_str().ok())
                == Some(expected_auth.as_ref());
            let custom = headers
                .get("x-custom")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            (
                StatusCode::OK,
                [("x-upstream", "ok")],
                Json(json!({ "authOk": auth_ok, "custom": custom })),
            )
        }

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let app = Router::new()
            .route("/data", get(handler))
            .with_state(Arc::<str>::from("Bearer secret-token"));
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.ok();
        });

        let cfg = DataProxyConfig::parse(&format!("127.0.0.1:{}", addr.port()));
        let res = execute_proxy(
            &cfg,
            DataProxyRequest {
                url: format!("http://127.0.0.1:{}/data", addr.port()),
                method: "GET".into(),
                headers: [("X-Custom".to_owned(), "hello".to_owned())]
                    .into_iter()
                    .collect(),
                query: [("page".to_owned(), "1".to_owned())].into_iter().collect(),
                body: None,
                auth: Some(ProxyAuth::Bearer {
                    token: "secret-token".into(),
                }),
                timeout_ms: Some(3000),
                parse_format: Some(ParseFormat::Json),
            },
        )
        .await
        .expect("allowlisted mock fetch succeeds");
        server.abort();

        assert_eq!(res.status, 200);
        assert_eq!(
            res.headers.get("x-upstream").map(String::as_str),
            Some("ok")
        );
        assert_eq!(
            res.body_json.as_ref().and_then(|v| v.get("authOk")),
            Some(&json!(true))
        );
        assert_eq!(
            res.body_json.as_ref().and_then(|v| v.get("custom")),
            Some(&json!("hello"))
        );
    }

    #[test]
    fn parses_csv_json_and_xlsx_payloads() {
        let csv_res = parse_payload(DataParseRequest {
            format: ParseFormat::Csv,
            filename: Some("sales.csv".into()),
            content_text: Some(
                "\u{feff}name,value,active\n\"华东,一区\",42,true\n\"华南\"\"二区\",18.5,false\n"
                    .into(),
            ),
            content_base64: None,
            delimiter: None,
            sheet_name: None,
            header_row: Some(true),
        })
        .expect("csv parse");
        assert_eq!(csv_res.columns, vec!["name", "value", "active"]);
        assert_eq!(csv_res.rows.len(), 2);
        assert_eq!(csv_res.rows[0]["name"], "华东,一区");
        assert_eq!(csv_res.rows[0]["value"], 42);
        assert_eq!(csv_res.rows[0]["active"], true);
        assert_eq!(csv_res.rows[1]["name"], "华南\"二区");
        assert_eq!(csv_res.rows[1]["value"], 18.5);

        let json_res = parse_payload(DataParseRequest {
            format: ParseFormat::Json,
            filename: None,
            content_text: Some(
                r#"{"data":[{"city":"上海","count":10},{"city":"北京","count":20}]}"#.into(),
            ),
            content_base64: None,
            delimiter: None,
            sheet_name: None,
            header_row: None,
        })
        .expect("json parse");
        assert_eq!(json_res.columns, vec!["city", "count"]);
        assert_eq!(json_res.rows.len(), 2);

        // Minimal genuine XLSX archive
        let mut buf = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut buf);
            let opts = SimpleFileOptions::default();
            zip.start_file("xl/workbook.xml", opts)
                .expect("start workbook");
            zip.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Summary" sheetId="1" r:id="rId1"/></sheets>
</workbook>"#,
            )
            .expect("write workbook");

            zip.start_file("xl/_rels/workbook.xml.rels", opts)
                .expect("start rels");
            zip.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
</Relationships>"#,
            )
            .expect("write rels");

            zip.start_file("xl/sharedStrings.xml", opts)
                .expect("start sst");
            zip.write_all(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>地区</t></si>
  <si><t>产量</t></si>
  <si><t>华东</t></si>
</sst>"#
                    .as_bytes(),
            )
            .expect("write sst");

            zip.start_file("xl/worksheets/sheet1.xml", opts)
                .expect("start sheet1");
            zip.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
    <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>99</v></c></row>
  </sheetData>
</worksheet>"#,
            )
            .expect("write sheet1");
            zip.finish().expect("finish zip");
        }
        let xlsx_b64 = BASE64_STANDARD.encode(buf.into_inner());
        let xlsx_res = parse_payload(DataParseRequest {
            format: ParseFormat::Xlsx,
            filename: Some("report.xlsx".into()),
            content_text: None,
            content_base64: Some(xlsx_b64),
            delimiter: None,
            sheet_name: None,
            header_row: Some(true),
        })
        .expect("xlsx parse");

        assert_eq!(xlsx_res.sheets, Some(vec!["Summary".to_owned()]));
        assert_eq!(xlsx_res.active_sheet.as_deref(), Some("Summary"));
        assert_eq!(xlsx_res.columns, vec!["地区", "产量"]);
        assert_eq!(xlsx_res.rows.len(), 1);
        assert_eq!(xlsx_res.rows[0]["地区"], "华东");
        assert_eq!(xlsx_res.rows[0]["产量"], 99);
    }

    fn build_xlsx_bytes(
        workbook_xml: &[u8],
        rels_xml: &[u8],
        shared_strings_xml: Option<&[u8]>,
        sheet_path: &str,
        sheet_xml: &[u8],
    ) -> Vec<u8> {
        let mut buf = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut buf);
            let opts = SimpleFileOptions::default();
            zip.start_file("xl/workbook.xml", opts)
                .expect("start workbook");
            zip.write_all(workbook_xml).expect("write workbook");

            zip.start_file("xl/_rels/workbook.xml.rels", opts)
                .expect("start rels");
            zip.write_all(rels_xml).expect("write rels");

            if let Some(sst) = shared_strings_xml {
                zip.start_file("xl/sharedStrings.xml", opts)
                    .expect("start sst");
                zip.write_all(sst).expect("write sst");
            }

            zip.start_file(sheet_path, opts).expect("start sheet");
            zip.write_all(sheet_xml).expect("write sheet");
            zip.finish().expect("finish zip");
        }
        buf.into_inner()
    }

    #[test]
    fn decodes_xlsx_entities_cdata_and_dot_slash_target_paths() {
        let workbook = br#"<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Main" sheetId="1" r:id="rId1"/></sheets>
</workbook>"#;
        let rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Target="./worksheets/sheet1.xml"/>
</Relationships>"#;
        let sst = br#"<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>Dept</t></si>
  <si><t>Note</t></si>
  <si><t>R&amp;D &lt;Team&gt; &#38; &#x27;Core&#x27;</t></si>
</sst>"#;
        let sheet = br#"<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
    <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="inlineStr"><is><t>A &amp; B &lt;tag&gt; &#38; <![CDATA[raw<1>]]></t></is></c></row>
  </sheetData>
</worksheet>"#;

        let bytes = build_xlsx_bytes(workbook, rels, Some(sst), "xl/worksheets/sheet1.xml", sheet);
        let parsed = parse_payload(DataParseRequest {
            format: ParseFormat::Xlsx,
            filename: Some("entities.xlsx".into()),
            content_text: None,
            content_base64: Some(BASE64_STANDARD.encode(bytes)),
            delimiter: None,
            sheet_name: None,
            header_row: Some(true),
        })
        .expect("xlsx entity parse");

        assert_eq!(parsed.columns, vec!["Dept", "Note"]);
        assert_eq!(parsed.rows.len(), 1);
        assert_eq!(parsed.rows[0]["Dept"], "R&D <Team> & 'Core'");
        assert_eq!(parsed.rows[0]["Note"], "A & B <tag> & raw<1>");
    }

    #[test]
    fn rejects_crafted_xlsx_cell_coordinates_and_zip_bombs() {
        let workbook = br#"<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Main" sheetId="1" r:id="rId1"/></sheets>
</workbook>"#;
        let rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
</Relationships>"#;

        for bad_ref in ["AAAAAAAAAAAAAA1", "AAAAAAA1", "XFE1"] {
            let sheet = format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData><row r="1"><c r="{bad_ref}"><v>1</v></c></row></sheetData>
</worksheet>"#
            );
            let bytes = build_xlsx_bytes(
                workbook,
                rels,
                None,
                "xl/worksheets/sheet1.xml",
                sheet.as_bytes(),
            );
            let err = parse_payload(DataParseRequest {
                format: ParseFormat::Xlsx,
                filename: Some("crafted.xlsx".into()),
                content_text: None,
                content_base64: Some(BASE64_STANDARD.encode(bytes)),
                delimiter: None,
                sheet_name: None,
                header_row: Some(false),
            });
            assert!(
                matches!(err, Err(ApiError::Invalid(_))),
                "expected Invalid for cell ref {bad_ref}, got {err:?}"
            );
        }

        // Oversized XML entry (> 16 MiB uncompressed, < 10 MiB compressed)
        let prefix = b"<?xml version=\"1.0\" encoding=\"UTF-8\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData><row r=\"1\"><c r=\"A1\" t=\"inlineStr\"><is><t>";
        let suffix = b"</t></is></c></row></sheetData></worksheet>";
        let mut huge_xml = Vec::with_capacity(super::MAX_XLSX_XML_BYTES + 2048);
        huge_xml.extend_from_slice(prefix);
        huge_xml.resize(super::MAX_XLSX_XML_BYTES + 1024, b'A');
        huge_xml.extend_from_slice(suffix);

        let bomb_bytes =
            build_xlsx_bytes(workbook, rels, None, "xl/worksheets/sheet1.xml", &huge_xml);
        assert!(bomb_bytes.len() < super::MAX_PARSE_INPUT_BYTES);
        let bomb_err = parse_payload(DataParseRequest {
            format: ParseFormat::Xlsx,
            filename: Some("bomb.xlsx".into()),
            content_text: None,
            content_base64: Some(BASE64_STANDARD.encode(bomb_bytes)),
            delimiter: None,
            sheet_name: None,
            header_row: Some(false),
        });
        assert!(
            matches!(bomb_err, Err(ApiError::Invalid(_))),
            "expected Invalid for oversized XLSX XML, got {bomb_err:?}"
        );
    }

    #[test]
    fn rejects_sparse_multi_row_xfd_xlsx_matrix_amplification() {
        let workbook = br#"<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Main" sheetId="1" r:id="rId1"/></sheets>
</workbook>"#;
        let rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
</Relationships>"#;

        // Single-row XFD1 (1 * 16_384 <= MAX_XLSX_CELLS) continues to succeed.
        let single_row_sheet = br#"<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData><row r="1"><c r="XFD1"><v>42</v></c></row></sheetData>
</worksheet>"#;
        let single_bytes = build_xlsx_bytes(
            workbook,
            rels,
            None,
            "xl/worksheets/sheet1.xml",
            single_row_sheet,
        );
        let single_ok = parse_payload(DataParseRequest {
            format: ParseFormat::Xlsx,
            filename: Some("single_xfd.xlsx".into()),
            content_text: None,
            content_base64: Some(BASE64_STANDARD.encode(single_bytes)),
            delimiter: None,
            sheet_name: None,
            header_row: Some(false),
        })
        .expect("single-row XFD1 should succeed within MAX_XLSX_CELLS");
        assert_eq!(single_ok.columns.len(), super::MAX_XLSX_COLS);
        assert_eq!(single_ok.rows.len(), 1);
        assert_eq!(single_ok.rows[0]["列16384"], 42);

        // 100 rows each referencing XFD (100 * 16_384 = 1_638_400 > MAX_XLSX_CELLS) -> Invalid.
        let mut xfd_rows = String::from(
            r#"<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>"#,
        );
        for row_idx in 1..=100 {
            xfd_rows.push_str(&format!(
                r#"<row r="{row_idx}"><c r="XFD{row_idx}"><v>1</v></c></row>"#
            ));
        }
        xfd_rows.push_str("</sheetData></worksheet>");
        let xfd_bytes = build_xlsx_bytes(
            workbook,
            rels,
            None,
            "xl/worksheets/sheet1.xml",
            xfd_rows.as_bytes(),
        );
        let xfd_err = parse_payload(DataParseRequest {
            format: ParseFormat::Xlsx,
            filename: Some("sparse_xfd.xlsx".into()),
            content_text: None,
            content_base64: Some(BASE64_STANDARD.encode(xfd_bytes)),
            delimiter: None,
            sheet_name: None,
            header_row: Some(false),
        });
        assert!(
            matches!(xfd_err, Err(ApiError::Invalid(_))),
            "expected Invalid for 100-row sparse XFD worksheet, got {xfd_err:?}"
        );

        // 99 narrow rows followed by a 100th row with self-closing <c r="XFD100"/> -> Invalid before resize.
        let mut late_wide_rows = String::from(
            r#"<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>"#,
        );
        for row_idx in 1..=99 {
            late_wide_rows.push_str(&format!(
                r#"<row r="{row_idx}"><c r="A{row_idx}"><v>1</v></c></row>"#
            ));
        }
        late_wide_rows.push_str(r#"<row r="100"><c r="XFD100"/></row></sheetData></worksheet>"#);
        let late_wide_bytes = build_xlsx_bytes(
            workbook,
            rels,
            None,
            "xl/worksheets/sheet1.xml",
            late_wide_rows.as_bytes(),
        );
        let late_wide_err = parse_payload(DataParseRequest {
            format: ParseFormat::Xlsx,
            filename: Some("late_wide_xfd.xlsx".into()),
            content_text: None,
            content_base64: Some(BASE64_STANDARD.encode(late_wide_bytes)),
            delimiter: None,
            sheet_name: None,
            header_row: Some(false),
        });
        assert!(
            matches!(late_wide_err, Err(ApiError::Invalid(_))),
            "expected Invalid for late-wide sparse XFD worksheet, got {late_wide_err:?}"
        );

        // Direct rows_from_matrix check also enforces matrix.len() * max_cols <= MAX_XLSX_CELLS.
        let mut sparse_matrix = vec![vec![String::new(); super::MAX_XLSX_COLS]];
        sparse_matrix.extend((0..99).map(|_| vec!["1".to_owned()]));
        let matrix_err = super::rows_from_matrix(sparse_matrix, false);
        assert!(
            matches!(matrix_err, Err(ApiError::Invalid(_))),
            "expected Invalid from rows_from_matrix for oversized sparse matrix, got {matrix_err:?}"
        );
    }

    #[test]
    fn dtdf_wire_codecs_roundtrip_proxy_and_parse_messages() {
        use digitaltwin_protocol::data_feed_generated as df_wire;
        use flatbuffers::FlatBufferBuilder;

        let mut fbb = FlatBufferBuilder::new();
        let csv_bytes = fbb.create_vector(b"name,value\nalpha,42\nbeta,99\n");
        let fname = fbb.create_string("metrics.csv");
        let parse_req = df_wire::DataParseRequestMsg::create(
            &mut fbb,
            &df_wire::DataParseRequestMsgArgs {
                format: df_wire::DataParseFormat::Csv,
                filename: Some(fname),
                content_bytes: Some(csv_bytes),
                delimiter: None,
                sheet_name: None,
                header_row: true,
            },
        );
        let env = df_wire::DataFeedEnvelope::create(
            &mut fbb,
            &df_wire::DataFeedEnvelopeArgs {
                kind: df_wire::DataFeedKind::ParseRequest,
                parse_request: Some(parse_req),
                ..Default::default()
            },
        );
        df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);

        let decoded_req = super::decode_dtdf_parse_request(fbb.finished_data())
            .expect("valid DTDF parse request");
        let parsed = parse_payload(decoded_req).expect("parse csv");
        let encoded_resp = super::encode_dtdf_parse_response(&parsed);
        assert!(df_wire::data_feed_envelope_buffer_has_identifier(
            &encoded_resp
        ));
        let resp_env = df_wire::root_as_data_feed_envelope_with_opts(
            &crate::scene::dtdf_verifier_options(),
            &encoded_resp,
        )
        .expect("valid DTDF parse response");
        assert_eq!(resp_env.kind(), df_wire::DataFeedKind::ParseResponse);
        let tbl = resp_env.parse_response().expect("parse_response").table();
        let cols: Vec<_> = tbl.columns().expect("cols").iter().collect();
        assert_eq!(cols, vec!["name", "value"]);
        let rows = tbl.rows().expect("rows");
        assert_eq!(rows.len(), 2);
        assert_eq!(
            rows.get(0).cells().expect("cells").get(1).kind(),
            df_wire::DataValueKind::Int
        );
        assert_eq!(rows.get(0).cells().expect("cells").get(1).int_val(), 42);
    }

    #[tokio::test]
    async fn execute_proxy_unwraps_upstream_dtdf_proxy_response_and_stream_frame_losslessly() {
        use axum::http::header;
        use digitaltwin_protocol::data_feed_generated as df_wire;
        use flatbuffers::FlatBufferBuilder;

        async fn dtdf_proxy_handler() -> impl IntoResponse {
            let mut fbb = FlatBufferBuilder::new();
            let table = super::encode_dtdf_table(
                &mut fbb,
                None,
                None,
                None,
                &["category".to_owned(), "val1".to_owned()],
                &[json!({ "category": "X", "val1": 150 })],
            );
            let body_val = super::encode_dtdf_value(
                &mut fbb,
                &json!({ "rows": [{ "category": "X", "val1": 150 }] }),
            );
            let msg = df_wire::DataProxyResponseMsg::create(
                &mut fbb,
                &df_wire::DataProxyResponseMsgArgs {
                    status: 200,
                    headers: None,
                    body_bytes: None,
                    body_text: None,
                    parsed_table: Some(table),
                    elapsed_ms: 2,
                    body_value: Some(body_val),
                    parsed_tables: None,
                },
            );
            let env = df_wire::DataFeedEnvelope::create(
                &mut fbb,
                &df_wire::DataFeedEnvelopeArgs {
                    kind: df_wire::DataFeedKind::ProxyResponse,
                    proxy_response: Some(msg),
                    ..Default::default()
                },
            );
            df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);
            (
                StatusCode::OK,
                [(header::CONTENT_TYPE, "application/x-flatbuffers")],
                fbb.finished_data().to_vec(),
            )
        }

        async fn dtdf_stream_handler() -> impl IntoResponse {
            let mut fbb = FlatBufferBuilder::new();
            let sid = fbb.create_string("twin-telemetry");
            let table = super::encode_dtdf_table(
                &mut fbb,
                None,
                None,
                None,
                &["id".to_owned(), "value".to_owned()],
                &[json!({ "id": "mk-01", "value": 86 })],
            );
            let payload = super::encode_dtdf_value(
                &mut fbb,
                &json!({ "markers": [{ "id": "mk-01", "value": 86 }] }),
            );
            let frame = df_wire::DataStreamFrame::create(
                &mut fbb,
                &df_wire::DataStreamFrameArgs {
                    source_id: Some(sid),
                    sequence: 1,
                    timestamp_ms: 1000,
                    mode: df_wire::DataStreamMode::Replace,
                    table: Some(table),
                    payload: Some(payload),
                },
            );
            let env = df_wire::DataFeedEnvelope::create(
                &mut fbb,
                &df_wire::DataFeedEnvelopeArgs {
                    kind: df_wire::DataFeedKind::StreamFrame,
                    stream_frame: Some(frame),
                    ..Default::default()
                },
            );
            df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);
            (
                StatusCode::OK,
                [(header::CONTENT_TYPE, "application/x-flatbuffers")],
                fbb.finished_data().to_vec(),
            )
        }

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let app = Router::new()
            .route("/mock/data.dt", get(dtdf_proxy_handler))
            .route("/mock/twin-telemetry", get(dtdf_stream_handler));
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.ok();
        });

        let cfg = DataProxyConfig::parse(&format!("127.0.0.1:{}", addr.port()));
        let proxy_res = execute_proxy(
            &cfg,
            DataProxyRequest {
                url: format!("http://127.0.0.1:{}/mock/data.dt", addr.port()),
                method: "GET".into(),
                headers: Default::default(),
                query: Default::default(),
                body: None,
                auth: None,
                timeout_ms: Some(3000),
                parse_format: Some(ParseFormat::Json),
            },
        )
        .await
        .expect("upstream DTDF ProxyResponse succeeds");
        assert_eq!(proxy_res.status, 200);
        assert!(proxy_res.body_text.is_none());
        assert_eq!(
            proxy_res
                .body_json
                .as_ref()
                .and_then(|v| v.get("rows"))
                .and_then(|v| v.get(0))
                .and_then(|v| v.get("val1")),
            Some(&json!(150))
        );
        assert_eq!(
            proxy_res.parsed_table.as_ref().map(|t| t.columns.clone()),
            Some(vec!["category".to_owned(), "val1".to_owned()])
        );

        let stream_res = execute_proxy(
            &cfg,
            DataProxyRequest {
                url: format!("http://127.0.0.1:{}/mock/twin-telemetry", addr.port()),
                method: "GET".into(),
                headers: Default::default(),
                query: Default::default(),
                body: None,
                auth: None,
                timeout_ms: Some(3000),
                parse_format: Some(ParseFormat::Json),
            },
        )
        .await
        .expect("upstream DTDF StreamFrame succeeds");
        server.abort();
        assert_eq!(stream_res.status, 200);
        assert!(stream_res.body_text.is_none());
        assert_eq!(
            stream_res
                .body_json
                .as_ref()
                .and_then(|v| v.get("markers"))
                .and_then(|v| v.get(0))
                .and_then(|v| v.get("id")),
            Some(&json!("mk-01"))
        );
        assert_eq!(
            stream_res.parsed_table.as_ref().map(|t| t.rows.len()),
            Some(1)
        );
    }

    #[tokio::test]
    async fn execute_proxy_unwraps_upstream_dtdf_parse_response_losslessly() {
        use axum::http::header;

        async fn dtdf_parse_handler() -> impl IntoResponse {
            let resp = super::DataParseResponse {
                sheets: Some(vec!["Sheet1".to_owned()]),
                active_sheet: Some("Sheet1".to_owned()),
                table_name: Some("markers".to_owned()),
                columns: vec!["id".to_owned(), "lon".to_owned(), "lat".to_owned()],
                rows: vec![json!({ "id": "mk-parse-1", "lon": 120.15, "lat": 30.28 })],
                tables: Vec::new(),
            };
            (
                StatusCode::OK,
                [(header::CONTENT_TYPE, "application/x-flatbuffers")],
                super::encode_dtdf_parse_response(&resp),
            )
        }

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let app = Router::new().route("/mock/parse.dt", get(dtdf_parse_handler));
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.ok();
        });

        let cfg = DataProxyConfig::parse(&format!("127.0.0.1:{}", addr.port()));
        let parse_res = execute_proxy(
            &cfg,
            DataProxyRequest {
                url: format!("http://127.0.0.1:{}/mock/parse.dt", addr.port()),
                method: "GET".into(),
                headers: Default::default(),
                query: Default::default(),
                body: None,
                auth: None,
                timeout_ms: Some(3000),
                parse_format: Some(ParseFormat::Json),
            },
        )
        .await
        .expect("upstream DTDF ParseResponse succeeds");
        server.abort();

        assert_eq!(parse_res.status, 200);
        assert!(parse_res.body_text.is_none());
        assert!(parse_res.body_json.is_none());
        let tbl = parse_res
            .parsed_table
            .as_ref()
            .expect("ParseResponse populates parsed_table");
        assert_eq!(
            tbl.columns,
            vec!["id".to_owned(), "lon".to_owned(), "lat".to_owned()]
        );
        assert_eq!(tbl.rows.len(), 1);
        assert_eq!(tbl.rows[0].get("id"), Some(&json!("mk-parse-1")));
        assert_eq!(tbl.table_name.as_deref(), Some("markers"));
    }

    fn biff8_record(typ: u16, data: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(4 + data.len());
        out.extend_from_slice(&typ.to_le_bytes());
        out.extend_from_slice(&(u16::try_from(data.len()).expect("len")).to_le_bytes());
        out.extend_from_slice(data);
        out
    }

    fn biff8_bof(substream: u16) -> Vec<u8> {
        let mut d = Vec::with_capacity(16);
        d.extend_from_slice(&0x0600u16.to_le_bytes()); // BIFF8
        d.extend_from_slice(&substream.to_le_bytes());
        d.extend_from_slice(&0u16.to_le_bytes()); // rupBuild
        d.extend_from_slice(&1996u16.to_le_bytes()); // rupYear
        d.extend_from_slice(&0u32.to_le_bytes()); // bfh
        d.extend_from_slice(&0x0600u32.to_le_bytes()); // sfo
        biff8_record(0x0809, &d)
    }

    fn wrap_in_ole2_cfb(workbook_stream: &[u8]) -> Vec<u8> {
        const SECTOR_SIZE: usize = 512;
        const FREESECT: u32 = 0xFFFF_FFFF;
        const ENDOFCHAIN: u32 = 0xFFFF_FFFE;
        const FATSECT: u32 = 0xFFFF_FFFD;

        // Sector 0: FAT
        // Sector 1: Directory
        // Sector 2..2+stream_sectors: Workbook stream (pad to >= 4096 bytes so it uses regular FAT, not MiniFAT)
        let mut padded_stream = workbook_stream.to_vec();
        if padded_stream.len() < 4096 {
            padded_stream.resize(4096, 0);
        }
        let padded_stream_len = padded_stream.len().div_ceil(SECTOR_SIZE) * SECTOR_SIZE;
        let stream_sectors = padded_stream_len / SECTOR_SIZE;
        let total_sectors = 2 + stream_sectors;
        let mut out = vec![0u8; (1 + total_sectors) * SECTOR_SIZE];

        // Header (512 bytes at offset 0)
        out[0..8].copy_from_slice(super::OLE2_MAGIC);
        out[24..26].copy_from_slice(&0x003Eu16.to_le_bytes()); // minor version
        out[26..28].copy_from_slice(&0x0003u16.to_le_bytes()); // major version 3 (512-byte sectors)
        out[28..30].copy_from_slice(&0xFFFEu16.to_le_bytes()); // little-endian BOM
        out[30..32].copy_from_slice(&9u16.to_le_bytes()); // sector shift = 9 (512)
        out[32..34].copy_from_slice(&6u16.to_le_bytes()); // mini sector shift = 6
        out[44..48].copy_from_slice(&1u32.to_le_bytes()); // 1 FAT sector
        out[48..52].copy_from_slice(&1u32.to_le_bytes()); // first directory sector = 1
        out[56..60].copy_from_slice(&4096u32.to_le_bytes()); // mini stream cutoff = 4096
        out[60..64].copy_from_slice(&ENDOFCHAIN.to_le_bytes()); // no mini FAT
        out[68..72].copy_from_slice(&ENDOFCHAIN.to_le_bytes()); // no DIFAT
        out[76..80].copy_from_slice(&0u32.to_le_bytes()); // DIFAT[0] = FAT sector 0
        for idx in 1..109 {
            let off = 76 + idx * 4;
            out[off..off + 4].copy_from_slice(&FREESECT.to_le_bytes());
        }

        // FAT sector (sector 0 -> file offset 512)
        let fat_off = SECTOR_SIZE;
        for i in 0..128 {
            let val = if i == 0 {
                FATSECT
            } else if i == 1 {
                ENDOFCHAIN
            } else if i >= 2 && i < 2 + stream_sectors {
                if i + 1 < 2 + stream_sectors {
                    u32::try_from(i + 1).expect("sec")
                } else {
                    ENDOFCHAIN
                }
            } else {
                FREESECT
            };
            let off = fat_off + i * 4;
            out[off..off + 4].copy_from_slice(&val.to_le_bytes());
        }

        // Directory sector (sector 1 -> file offset 1024)
        let dir_off = 2 * SECTOR_SIZE;
        // Entry 0: Root Entry
        let root_name: Vec<u16> = "Root Entry\0".encode_utf16().collect();
        for (idx, ch) in root_name.iter().enumerate() {
            out[dir_off + idx * 2..dir_off + idx * 2 + 2].copy_from_slice(&ch.to_le_bytes());
        }
        out[dir_off + 64..dir_off + 66].copy_from_slice(
            &u16::try_from(root_name.len() * 2)
                .expect("len")
                .to_le_bytes(),
        );
        out[dir_off + 66] = 5; // Root Storage
        out[dir_off + 67] = 1; // black
        for off in [68, 72] {
            out[dir_off + off..dir_off + off + 4].copy_from_slice(&FREESECT.to_le_bytes());
        }
        out[dir_off + 76..dir_off + 80].copy_from_slice(&1u32.to_le_bytes()); // child = entry 1
        out[dir_off + 116..dir_off + 120].copy_from_slice(&ENDOFCHAIN.to_le_bytes());

        // Entry 1: Workbook
        let wb_off = dir_off + 128;
        let wb_name: Vec<u16> = "Workbook\0".encode_utf16().collect();
        for (idx, ch) in wb_name.iter().enumerate() {
            out[wb_off + idx * 2..wb_off + idx * 2 + 2].copy_from_slice(&ch.to_le_bytes());
        }
        out[wb_off + 64..wb_off + 66]
            .copy_from_slice(&u16::try_from(wb_name.len() * 2).expect("len").to_le_bytes());
        out[wb_off + 66] = 2; // Stream
        out[wb_off + 67] = 1; // black
        for off in [68, 72, 76] {
            out[wb_off + off..wb_off + off + 4].copy_from_slice(&FREESECT.to_le_bytes());
        }
        out[wb_off + 116..wb_off + 120].copy_from_slice(&2u32.to_le_bytes()); // start sector = 2
        out[wb_off + 120..wb_off + 124].copy_from_slice(
            &u32::try_from(padded_stream.len())
                .expect("len")
                .to_le_bytes(),
        );

        // Workbook stream data (sector 2+ -> file offset 1536)
        out[3 * SECTOR_SIZE..3 * SECTOR_SIZE + padded_stream.len()].copy_from_slice(&padded_stream);
        out
    }

    fn build_two_sheet_biff8_xls() -> Vec<u8> {
        let mut globals = Vec::new();
        globals.extend_from_slice(&biff8_bof(0x0005));
        globals.extend_from_slice(&biff8_record(0x0042, &1200u16.to_le_bytes())); // UTF-16LE

        // SST with 5 ASCII strings: "city", "temp", "Hangzhou", "metric", "ok"
        let sst_strings = ["city", "temp", "Hangzhou", "metric", "ok"];
        let mut sst = Vec::new();
        sst.extend_from_slice(&u32::try_from(sst_strings.len()).expect("n").to_le_bytes());
        sst.extend_from_slice(&u32::try_from(sst_strings.len()).expect("n").to_le_bytes());
        for s in sst_strings {
            sst.extend_from_slice(&u16::try_from(s.len()).expect("len").to_le_bytes());
            sst.push(0x00); // compressed 8-bit
            sst.extend_from_slice(s.as_bytes());
        }
        globals.extend_from_slice(&biff8_record(0x00FC, &sst));

        // Build Sheet 1 & Sheet 2 payloads first so we know their exact offsets
        let label_sst = |row: u16, col: u16, idx: u32| -> Vec<u8> {
            let mut d = Vec::with_capacity(10);
            d.extend_from_slice(&row.to_le_bytes());
            d.extend_from_slice(&col.to_le_bytes());
            d.extend_from_slice(&0u16.to_le_bytes());
            d.extend_from_slice(&idx.to_le_bytes());
            biff8_record(0x00FD, &d)
        };
        let number_cell = |row: u16, col: u16, val: f64| -> Vec<u8> {
            let mut d = Vec::with_capacity(14);
            d.extend_from_slice(&row.to_le_bytes());
            d.extend_from_slice(&col.to_le_bytes());
            d.extend_from_slice(&0u16.to_le_bytes());
            d.extend_from_slice(&val.to_le_bytes());
            biff8_record(0x0203, &d)
        };

        let mut sheet1 = Vec::new();
        sheet1.extend_from_slice(&biff8_bof(0x0010));
        sheet1.extend_from_slice(&label_sst(0, 0, 0)); // "city"
        sheet1.extend_from_slice(&label_sst(0, 1, 1)); // "temp"
        sheet1.extend_from_slice(&label_sst(1, 0, 2)); // "Hangzhou"
        sheet1.extend_from_slice(&number_cell(1, 1, 26.5));
        sheet1.extend_from_slice(&biff8_record(0x000A, &[]));

        let mut sheet2 = Vec::new();
        sheet2.extend_from_slice(&biff8_bof(0x0010));
        sheet2.extend_from_slice(&label_sst(0, 0, 3)); // "metric"
        sheet2.extend_from_slice(&label_sst(0, 1, 1)); // "temp"
        sheet2.extend_from_slice(&label_sst(1, 0, 4)); // "ok"
        sheet2.extend_from_slice(&number_cell(1, 1, 42.0));
        sheet2.extend_from_slice(&biff8_record(0x000A, &[]));

        let boundsheet_size = |name: &str| 4 + 4 + 2 + 1 + 1 + name.len();
        let sheet1_off = globals.len() + boundsheet_size("Sensors") + boundsheet_size("Status") + 4; // EOF record
        let sheet2_off = sheet1_off + sheet1.len();

        let make_boundsheet = |pos: usize, name: &str| -> Vec<u8> {
            let mut d = Vec::new();
            d.extend_from_slice(&u32::try_from(pos).expect("pos").to_le_bytes());
            d.push(0); // visible
            d.push(0); // worksheet
            d.push(u8::try_from(name.len()).expect("len"));
            d.push(0x00); // compressed ASCII
            d.extend_from_slice(name.as_bytes());
            biff8_record(0x0085, &d)
        };

        globals.extend_from_slice(&make_boundsheet(sheet1_off, "Sensors"));
        globals.extend_from_slice(&make_boundsheet(sheet2_off, "Status"));
        globals.extend_from_slice(&biff8_record(0x000A, &[]));

        let mut stream = globals;
        stream.extend_from_slice(&sheet1);
        stream.extend_from_slice(&sheet2);
        wrap_in_ole2_cfb(&stream)
    }

    #[test]
    fn parses_multi_sheet_biff8_xls_and_multi_sheet_xlsx_and_multi_table_json() {
        use digitaltwin_protocol::data_feed_generated as df_wire;

        // 1. Multi-sheet BIFF8 .xls via ParseFormat::Xls and OLE2 auto-detection under Xlsx
        let xls_bytes = build_two_sheet_biff8_xls();
        let xls_res = parse_payload(DataParseRequest {
            format: ParseFormat::Xls,
            filename: Some("multi.xls".into()),
            content_text: None,
            content_base64: Some(BASE64_STANDARD.encode(&xls_bytes)),
            delimiter: None,
            sheet_name: None,
            header_row: Some(true),
        })
        .expect("xls parse");
        assert_eq!(
            xls_res.sheets,
            Some(vec!["Sensors".to_owned(), "Status".to_owned()])
        );
        assert_eq!(xls_res.tables.len(), 2);
        assert_eq!(xls_res.tables[0].table_name.as_deref(), Some("Sensors"));
        assert_eq!(xls_res.tables[0].rows[0]["city"], "Hangzhou");
        assert_eq!(xls_res.tables[0].rows[0]["temp"], 26.5);
        assert_eq!(xls_res.tables[1].table_name.as_deref(), Some("Status"));
        assert_eq!(xls_res.tables[1].rows[0]["metric"], "ok");
        assert_eq!(xls_res.tables[1].rows[0]["temp"], 42.0);

        // Also via DTDF wire with DataParseFormat::Xlsx (OLE2 magic auto-detection)
        let mut fbb = flatbuffers::FlatBufferBuilder::new();
        let bytes_off = fbb.create_vector(&xls_bytes);
        let sheet_off = fbb.create_string("Status");
        let req_msg = df_wire::DataParseRequestMsg::create(
            &mut fbb,
            &df_wire::DataParseRequestMsgArgs {
                format: df_wire::DataParseFormat::Xlsx,
                filename: None,
                content_bytes: Some(bytes_off),
                delimiter: None,
                sheet_name: Some(sheet_off),
                header_row: true,
            },
        );
        let env = df_wire::DataFeedEnvelope::create(
            &mut fbb,
            &df_wire::DataFeedEnvelopeArgs {
                kind: df_wire::DataFeedKind::ParseRequest,
                parse_request: Some(req_msg),
                ..Default::default()
            },
        );
        df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);
        let decoded_req = super::decode_dtdf_parse_request(fbb.finished_data()).expect("decode");
        let parsed_status = parse_payload(decoded_req).expect("ole2 autodetect");
        assert_eq!(parsed_status.active_sheet.as_deref(), Some("Status"));
        assert_eq!(parsed_status.rows[0]["metric"], "ok");

        // 2. Multi-sheet XLSX preserved in DataParseResponseMsg.tables
        let mut buf = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut buf);
            let opts = SimpleFileOptions::default();
            zip.start_file("xl/workbook.xml", opts).expect("wb");
            zip.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Alpha" sheetId="1" r:id="rId1"/>
    <sheet name="Beta" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>"#,
            )
            .expect("write wb");
            zip.start_file("xl/_rels/workbook.xml.rels", opts)
                .expect("rels");
            zip.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Target="worksheets/sheet2.xml"/>
</Relationships>"#,
            )
            .expect("write rels");
            zip.start_file("xl/worksheets/sheet1.xml", opts)
                .expect("s1");
            zip.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>k</t></is></c></row>
    <row r="2"><c r="A2"><v>10</v></c></row>
  </sheetData>
</worksheet>"#,
            )
            .expect("write s1");
            zip.start_file("xl/worksheets/sheet2.xml", opts)
                .expect("s2");
            zip.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>label</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>hello</t></is></c></row>
  </sheetData>
</worksheet>"#,
            )
            .expect("write s2");
            zip.finish().expect("finish");
        }
        let xlsx_multi = parse_payload(DataParseRequest {
            format: ParseFormat::Xlsx,
            filename: Some("multi.xlsx".into()),
            content_text: None,
            content_base64: Some(BASE64_STANDARD.encode(buf.into_inner())),
            delimiter: None,
            sheet_name: None,
            header_row: Some(true),
        })
        .expect("multi xlsx");
        assert_eq!(xlsx_multi.tables.len(), 2);
        let resp_bytes = super::encode_dtdf_parse_response(&xlsx_multi);
        let resp_env = df_wire::root_as_data_feed_envelope_with_opts(
            &crate::scene::dtdf_verifier_options(),
            &resp_bytes,
        )
        .expect("valid resp");
        let resp_tables = resp_env
            .parse_response()
            .expect("pr")
            .tables()
            .expect("tables vec");
        assert_eq!(resp_tables.len(), 2);
        assert_eq!(resp_tables.get(0).table_name(), Some("Alpha"));
        assert_eq!(resp_tables.get(1).table_name(), Some("Beta"));

        // 3. Multi-table JSON (arrays)
        let multi_json = parse_payload(DataParseRequest {
            format: ParseFormat::Json,
            filename: Some("multi.json".into()),
            content_text: Some(
                r#"{"users":[{"id":1,"name":"Alice"}],"orders":[{"orderId":"O1","total":99.5}]}"#
                    .into(),
            ),
            content_base64: None,
            delimiter: None,
            sheet_name: None,
            header_row: None,
        })
        .expect("multi json");
        assert_eq!(multi_json.tables.len(), 2);
        assert_eq!(multi_json.tables[0].table_name.as_deref(), Some("orders"));
        assert_eq!(multi_json.tables[0].rows[0]["total"], 99.5);
        assert_eq!(multi_json.tables[1].table_name.as_deref(), Some("users"));
        assert_eq!(multi_json.tables[1].rows[0]["name"], "Alice");

        // 4. Multi-table mixed JSON ({ orders: [...], summary: {...} }) vs standard API envelope
        let mixed_json = parse_payload(DataParseRequest {
            format: ParseFormat::Json,
            filename: Some("multi_tables.json".into()),
            content_text: Some(
                r#"{"orders":[{"orderId":"ORD-1","total":500},{"orderId":"ORD-2","total":750}],"summary":{"count":2,"totalAmount":1250}}"#
                    .into(),
            ),
            content_base64: None,
            delimiter: None,
            sheet_name: None,
            header_row: None,
        })
        .expect("mixed multi json");
        assert_eq!(mixed_json.tables.len(), 2);
        assert_eq!(mixed_json.tables[0].table_name.as_deref(), Some("orders"));
        assert_eq!(mixed_json.tables[0].rows.len(), 2);
        assert_eq!(mixed_json.tables[0].rows[0]["orderId"], "ORD-1");
        assert_eq!(mixed_json.tables[1].table_name.as_deref(), Some("summary"));
        assert_eq!(mixed_json.tables[1].rows.len(), 1);
        assert_eq!(mixed_json.tables[1].rows[0]["totalAmount"], 1250);

        let envelope_json = parse_payload(DataParseRequest {
            format: ParseFormat::Json,
            filename: Some("envelope.json".into()),
            content_text: Some(
                r#"{"code":0,"msg":"ok","data":[{"id":1,"region":"华东"}],"meta":{"page":1}}"#
                    .into(),
            ),
            content_base64: None,
            delimiter: None,
            sheet_name: None,
            header_row: None,
        })
        .expect("envelope json");
        assert_eq!(envelope_json.tables.len(), 1);
        assert_eq!(envelope_json.tables[0].rows[0]["region"], "华东");
    }

    #[tokio::test]
    async fn enforces_strict_utf8_csv_on_data_parse_and_data_proxy() {
        use digitaltwin_protocol::data_feed_generated as df_wire;

        let invalid_gbk_csv: Vec<u8> = vec![0xD6, 0xD0, 0xCE, 0xC4, b',', b'1', b'\n'];

        // 1. /api/data-parse rejects invalid UTF-8 CSV
        let mut fbb = flatbuffers::FlatBufferBuilder::new();
        let bytes_off = fbb.create_vector(&invalid_gbk_csv);
        let fname_off = fbb.create_string("gbk.csv");
        let req_msg = df_wire::DataParseRequestMsg::create(
            &mut fbb,
            &df_wire::DataParseRequestMsgArgs {
                format: df_wire::DataParseFormat::Csv,
                filename: Some(fname_off),
                content_bytes: Some(bytes_off),
                delimiter: None,
                sheet_name: None,
                header_row: true,
            },
        );
        let env = df_wire::DataFeedEnvelope::create(
            &mut fbb,
            &df_wire::DataFeedEnvelopeArgs {
                kind: df_wire::DataFeedKind::ParseRequest,
                parse_request: Some(req_msg),
                ..Default::default()
            },
        );
        df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);
        let parse_err = super::decode_dtdf_parse_request(fbb.finished_data());
        assert!(
            matches!(
                parse_err,
                Err(ApiError::Invalid("CSV 文件必须为 UTF-8 编码"))
            ),
            "expected strict UTF-8 CSV error in decode_dtdf_parse_request, got {parse_err:?}"
        );

        let payload_err = parse_payload(DataParseRequest {
            format: ParseFormat::Csv,
            filename: Some("gbk.csv".into()),
            content_text: None,
            content_base64: Some(BASE64_STANDARD.encode(&invalid_gbk_csv)),
            delimiter: None,
            sheet_name: None,
            header_row: Some(true),
        });
        assert!(matches!(
            payload_err,
            Err(ApiError::Invalid("CSV 文件必须为 UTF-8 编码"))
        ));

        // 2. /api/data-proxy rejects invalid UTF-8 remote CSV
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let bad_bytes = invalid_gbk_csv.clone();
        let app = Router::new().route(
            "/bad.csv",
            get(move || {
                let bytes = bad_bytes.clone();
                async move { (StatusCode::OK, [("content-type", "text/csv")], bytes) }
            }),
        );
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.ok();
        });

        let cfg = DataProxyConfig::parse(&format!("127.0.0.1:{}", addr.port()));
        let proxy_err = execute_proxy(
            &cfg,
            DataProxyRequest {
                url: format!("http://127.0.0.1:{}/bad.csv", addr.port()),
                method: "GET".into(),
                headers: Default::default(),
                query: Default::default(),
                body: None,
                auth: None,
                timeout_ms: Some(3000),
                parse_format: Some(ParseFormat::Csv),
            },
        )
        .await;
        server.abort();
        assert!(
            matches!(
                proxy_err,
                Err(ApiError::Invalid("CSV 文件必须为 UTF-8 编码"))
            ),
            "expected strict UTF-8 CSV error in execute_proxy, got {proxy_err:?}"
        );
    }

    #[tokio::test]
    async fn short_dtdf_payloads_return_http_400_without_panicking() {
        use std::{path::PathBuf, time::Duration};

        use axum::{
            body::Body,
            http::{Method, Request, header},
            routing::post,
        };
        use redis::aio::{ConnectionManager, ConnectionManagerConfig};
        use sqlx::mysql::MySqlPoolOptions;
        use tower::ServiceExt;

        use super::{is_dtdf_envelope_bytes, parse_data, proxy};
        use crate::{AppState, data_db::DataDbConfig, object_store::ObjectStore, scene};

        for len in 0..8 {
            let short = vec![0x01u8; len];
            assert!(!is_dtdf_envelope_bytes(&short));
        }

        let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "mysql://digitaltwin:digitaltwin-local@127.0.0.1:3307/digitaltwin?ssl-mode=DISABLED"
                .to_owned()
        });
        let mysql = MySqlPoolOptions::new()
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
            ObjectStore::from_env(std::env::temp_dir().join("dt_proxy_short_store")).expect("s3");
        let multipart =
            crate::project_files::MultipartUploadStore::new(storage.local_fallback_root());
        let state = AppState {
            mysql,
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
            .route("/api/data-proxy", post(proxy))
            .route("/api/data-parse", post(parse_data))
            .with_state(state);

        for endpoint in ["/api/data-proxy", "/api/data-parse"] {
            for payload in [
                Vec::new(),
                vec![0x01, 0x02, 0x03, 0x04],
                vec![0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07],
            ] {
                let resp = app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method(Method::POST)
                            .uri(endpoint)
                            .header(header::CONTENT_TYPE, scene::FLATBUFFERS_CONTENT_TYPE)
                            .body(Body::from(payload))
                            .expect("req"),
                    )
                    .await
                    .expect("resp");
                assert_eq!(
                    resp.status(),
                    StatusCode::BAD_REQUEST,
                    "expected HTTP 400 on {endpoint} for short DTDF body"
                );
            }
        }
    }

    #[test]
    fn parses_json_envelopes_geojson_records_and_multi_table_objects() {
        let parse_json = |text: &str| {
            parse_payload(DataParseRequest {
                format: ParseFormat::Json,
                filename: Some("test.json".into()),
                content_text: Some(text.to_owned()),
                content_base64: None,
                delimiter: None,
                sheet_name: None,
                header_row: None,
            })
            .expect("json parse_payload")
        };

        // 1. Multi-table JSON splits preserved
        let orders_summary = parse_json(r#"{"orders":[{"id":1}],"summary":{"total":1}}"#);
        assert_eq!(orders_summary.tables.len(), 2);
        assert_eq!(
            orders_summary.tables[0].table_name.as_deref(),
            Some("orders")
        );
        assert_eq!(
            orders_summary.tables[1].table_name.as_deref(),
            Some("summary")
        );

        let data_extra = parse_json(r#"{"data":[{"id":1}],"extra":[{"x":2}]}"#);
        assert_eq!(data_extra.tables.len(), 2);
        assert_eq!(data_extra.tables[0].table_name.as_deref(), Some("data"));
        assert_eq!(data_extra.tables[1].table_name.as_deref(), Some("extra"));

        let user_stats = parse_json(r#"{"user":{"name":"a"},"stats":{"score":10}}"#);
        assert_eq!(user_stats.tables.len(), 2);
        assert_eq!(user_stats.tables[0].table_name.as_deref(), Some("stats"));
        assert_eq!(user_stats.tables[1].table_name.as_deref(), Some("user"));

        let orders_page = parse_json(r#"{"orders":[{"id":1}],"pageInfo":{"page":1}}"#);
        assert_eq!(orders_page.tables.len(), 2);
        assert_eq!(orders_page.tables[0].table_name.as_deref(), Some("orders"));
        assert_eq!(
            orders_page.tables[1].table_name.as_deref(),
            Some("pageInfo")
        );

        let wrapped_multi =
            parse_json(r#"{"code":0,"msg":"ok","orders":[{"id":1}],"summary":{"total":1}}"#);
        assert_eq!(wrapped_multi.tables.len(), 2);
        assert_eq!(
            wrapped_multi.tables[0].table_name.as_deref(),
            Some("orders")
        );
        assert_eq!(
            wrapped_multi.tables[1].table_name.as_deref(),
            Some("summary")
        );

        let errors_warnings = parse_json(r#"{"errors":[{"msg":"e"}],"warnings":[{"msg":"w"}]}"#);
        assert_eq!(errors_warnings.tables.len(), 2);
        assert_eq!(
            errors_warnings.tables[0].table_name.as_deref(),
            Some("errors")
        );
        assert_eq!(
            errors_warnings.tables[1].table_name.as_deref(),
            Some("warnings")
        );

        // 2. Standard single-table API envelopes NOT split
        let cols_envelope_raw =
            r#"{"code":0,"data":[{"id":1,"name":"a"}],"columns":["id","name"],"meta":{"page":1}}"#;
        let cols_envelope = parse_json(cols_envelope_raw);
        assert_eq!(cols_envelope.tables.len(), 1);
        assert_eq!(cols_envelope.tables[0].table_name, None);
        assert_eq!(
            cols_envelope.tables[0].rows,
            vec![json!({"id":1,"name":"a"})]
        );
        let cols_proxy_table =
            parse_json_to_table(cols_envelope_raw, ParseFormat::Json).expect("cols proxy table");
        assert_eq!(cols_proxy_table.table_name, None);
        assert_eq!(cols_proxy_table.rows, vec![json!({"id":1,"name":"a"})]);

        let errs_envelope_raw =
            r#"{"code":0,"data":[{"id":1}],"errors":[],"warnings":[],"pagination":{"total":1}}"#;
        let errs_envelope = parse_json(errs_envelope_raw);
        assert_eq!(errs_envelope.tables.len(), 1);
        assert_eq!(errs_envelope.tables[0].table_name, None);
        assert_eq!(errs_envelope.tables[0].rows, vec![json!({"id":1})]);
        assert_eq!(
            parse_json_to_table(errs_envelope_raw, ParseFormat::Json)
                .expect("errs proxy table")
                .rows,
            vec![json!({"id":1})]
        );

        let data_errors_raw = r#"{"data":[{"id":1}],"errors":[]}"#;
        let data_errors = parse_json(data_errors_raw);
        assert_eq!(data_errors.tables.len(), 1);
        assert_eq!(data_errors.tables[0].table_name, None);
        assert_eq!(data_errors.tables[0].rows, vec![json!({"id":1})]);
        assert_eq!(
            parse_json_to_table(data_errors_raw, ParseFormat::Json)
                .expect("data_errors proxy")
                .rows,
            vec![json!({"id":1})]
        );

        let matrix_raw = r#"{"columns":["id","name"],"rows":[[1,"alice"],[2,"bob"]]}"#;
        let matrix = parse_json(matrix_raw);
        assert_eq!(matrix.tables.len(), 1);
        assert_eq!(matrix.tables[0].table_name, None);
        assert_eq!(matrix.tables[0].columns, vec!["id", "name"]);
        assert_eq!(matrix.tables[0].rows[0], json!({"id":1,"name":"alice"}));
        assert_eq!(matrix.tables[0].rows[1], json!({"id":2,"name":"bob"}));
        let matrix_proxy =
            parse_json_to_table(matrix_raw, ParseFormat::Json).expect("matrix proxy");
        assert_eq!(matrix_proxy.columns, vec!["id", "name"]);
        assert_eq!(matrix_proxy.rows[0], json!({"id":1,"name":"alice"}));

        let nested_raw = r#"{"code":0,"msg":"ok","data":{"rows":[{"id":1}]},"meta":{"page":1}}"#;
        let nested = parse_json(nested_raw);
        assert_eq!(nested.tables.len(), 1);
        assert_eq!(nested.tables[0].table_name, None);
        assert_eq!(nested.tables[0].rows, vec![json!({"id":1})]);
        assert_eq!(
            parse_json_to_table(nested_raw, ParseFormat::Json)
                .expect("nested proxy")
                .rows,
            vec![json!({"id":1})]
        );

        let status_items_raw = r#"{"status":"ok","items":[{"id":1}]}"#;
        let status_items = parse_json(status_items_raw);
        assert_eq!(status_items.tables.len(), 1);
        assert_eq!(status_items.tables[0].table_name, None);
        assert_eq!(
            status_items.tables[0].rows,
            vec![json!({"status":"ok","items":[{"id":1}]})]
        );
        assert_eq!(
            parse_json_to_table(status_items_raw, ParseFormat::Json)
                .expect("status items proxy")
                .rows,
            vec![json!({"status":"ok","items":[{"id":1}]})]
        );

        // 3. GeoJSON payloads NEVER split (under both ParseFormat::GeoJson and ParseFormat::Json)
        let fc_raw = r#"{"type":"FeatureCollection","crs":{"type":"name"},"bbox":[0,0,10,10],"features":[{"type":"Feature","properties":{"name":"A"}}]}"#;
        let feature_raw = r#"{"type":"Feature","geometry":{"type":"Point","coordinates":[120,30]},"properties":{"name":"A"}}"#;
        let geom_coll_raw = r#"{"type":"GeometryCollection","bbox":[0,0,10,10],"geometries":[{"type":"Point","coordinates":[1,2]}]}"#;
        let point_raw = r#"{"type":"Point","bbox":[120,30,120,30],"coordinates":[120,30]}"#;

        for (raw, expected_type) in [
            (fc_raw, "FeatureCollection"),
            (feature_raw, "Feature"),
            (geom_coll_raw, "GeometryCollection"),
            (point_raw, "Point"),
        ] {
            for fmt in [ParseFormat::GeoJson, ParseFormat::Json] {
                let parsed = parse_payload(DataParseRequest {
                    format: fmt,
                    filename: Some("geo.geojson".into()),
                    content_text: Some(raw.to_owned()),
                    content_base64: None,
                    delimiter: None,
                    sheet_name: None,
                    header_row: None,
                })
                .expect("geojson parse_payload");
                assert_eq!(parsed.tables.len(), 1);
                assert_eq!(parsed.tables[0].table_name, None);
                assert_eq!(parsed.tables[0].rows.len(), 1);
                assert_eq!(parsed.tables[0].rows[0]["type"], expected_type);

                let proxy_tbl = parse_json_to_table(raw, fmt).expect("geojson parse_json_to_table");
                assert_eq!(proxy_tbl.table_name, None);
                assert_eq!(proxy_tbl.rows.len(), 1);
                assert_eq!(proxy_tbl.rows[0]["type"], expected_type);
            }
        }
        assert_eq!(parse_json(fc_raw).tables[0].rows[0]["crs"]["type"], "name");
        assert!(parse_json(fc_raw).tables[0].rows[0]["features"].is_array());
        assert_eq!(
            parse_json(feature_raw).tables[0].rows[0]["geometry"]["type"],
            "Point"
        );
        assert_eq!(
            parse_json(feature_raw).tables[0].rows[0]["properties"]["name"],
            "A"
        );

        // 4. Single-record objects with non-envelope scalars + >= 2 containers do NOT drop scalars
        let widget_raw = r#"{"id":1,"name":"widget","user":{"name":"alice"},"stats":{"score":99}}"#;
        let widget = parse_json(widget_raw);
        assert_eq!(widget.tables.len(), 1);
        assert_eq!(widget.tables[0].rows.len(), 1);
        assert_eq!(widget.tables[0].rows[0]["id"], 1);
        assert_eq!(widget.tables[0].rows[0]["name"], "widget");
        assert_eq!(widget.tables[0].rows[0]["user"]["name"], "alice");
        assert_eq!(widget.tables[0].rows[0]["stats"]["score"], 99);
        assert_eq!(
            parse_json_to_table(widget_raw, ParseFormat::Json)
                .expect("widget proxy")
                .rows[0]["id"],
            1
        );

        let post_raw = r#"{"id":1,"title":"Post","data":[{"x":1}],"stats":{"views":10}}"#;
        let post = parse_json(post_raw);
        assert_eq!(post.tables.len(), 1);
        assert_eq!(post.tables[0].rows.len(), 1);
        assert_eq!(post.tables[0].rows[0]["id"], 1);
        assert_eq!(post.tables[0].rows[0]["title"], "Post");
        assert_eq!(post.tables[0].rows[0]["data"][0]["x"], 1);
        assert_eq!(post.tables[0].rows[0]["stats"]["views"], 10);
        assert_eq!(
            parse_json_to_table(post_raw, ParseFormat::Json)
                .expect("post proxy")
                .rows[0]["title"],
            "Post"
        );

        let scalar_data_raw = r#"{"data":"scalar","user":{"name":"alice"},"stats":{"score":99}}"#;
        let scalar_data = parse_json(scalar_data_raw);
        assert_eq!(scalar_data.tables.len(), 1);
        assert_eq!(scalar_data.tables[0].rows.len(), 1);
        assert_eq!(scalar_data.tables[0].rows[0]["data"], "scalar");
        assert_eq!(scalar_data.tables[0].rows[0]["user"]["name"], "alice");
        assert_eq!(scalar_data.tables[0].rows[0]["stats"]["score"], 99);
        assert_eq!(
            parse_json_to_table(scalar_data_raw, ParseFormat::Json)
                .expect("scalar_data proxy")
                .rows[0]["data"],
            "scalar"
        );
    }

    #[test]
    fn preserves_non_array_data_rows_domain_scalars_and_matrix_columns() {
        let parse_json = |text: &str| {
            parse_payload(DataParseRequest {
                format: ParseFormat::Json,
                filename: Some("test.json".into()),
                content_text: Some(text.to_owned()),
                content_base64: None,
                delimiter: None,
                sheet_name: None,
                header_row: None,
            })
            .expect("json parse_payload")
        };

        // 1. Non-array "data" / "rows" values are NEVER deleted
        let nested_obj_data = r#"{"code":0,"data":{"rows":[{"id":1}],"nestedObj":{"a":1}}}"#;
        let res_nested_obj_data = parse_json(nested_obj_data);
        assert_eq!(res_nested_obj_data.tables.len(), 1);
        assert_eq!(
            res_nested_obj_data.tables[0].rows[0],
            json!({"code": 0, "data": {"rows": [{"id": 1}], "nestedObj": {"a": 1}}})
        );
        assert_eq!(
            parse_json_to_table(nested_obj_data, ParseFormat::Json)
                .expect("nested_obj_data proxy")
                .rows[0]["data"]["nestedObj"]["a"],
            1
        );

        let nested_obj_rows = r#"{"code":0,"rows":{"items":[1],"nestedObj":{"a":1}}}"#;
        let res_nested_obj_rows = parse_json(nested_obj_rows);
        assert_eq!(res_nested_obj_rows.tables.len(), 1);
        assert_eq!(
            res_nested_obj_rows.tables[0].rows[0],
            json!({"code": 0, "rows": {"items": [1], "nestedObj": {"a": 1}}})
        );

        for raw in [
            r#"{"data":{"a":1}}"#,
            r#"{"id":1,"data":{"name":"alice"}}"#,
            r#"{"data":"scalar"}"#,
            r#"{"id":1,"data":"scalar"}"#,
            r#"{"id":1,"rows":42}"#,
        ] {
            let expected: serde_json::Value = serde_json::from_str(raw).expect("valid raw json");
            let parsed = parse_json(raw);
            assert_eq!(parsed.tables.len(), 1, "raw={raw}");
            assert_eq!(parsed.tables[0].rows, vec![expected.clone()], "raw={raw}");
            let proxy_tbl = parse_json_to_table(raw, ParseFormat::Json).expect("proxy");
            assert_eq!(proxy_tbl.rows, vec![expected], "raw={raw}");
        }

        // 2. Non-envelope scalars & containers alongside "data"/"rows" arrays are preserved
        let widget_arr = r#"{"id":1,"name":"widget","data":[{"x":1}]}"#;
        let res_widget_arr = parse_json(widget_arr);
        assert_eq!(res_widget_arr.tables.len(), 1);
        assert_eq!(
            res_widget_arr.tables[0].rows,
            vec![json!({"id": 1, "name": "widget", "data": [{"x": 1}]})]
        );
        assert_eq!(
            parse_json_to_table(widget_arr, ParseFormat::Json)
                .expect("widget_arr proxy")
                .rows[0]["name"],
            "widget"
        );

        let status_widget = r#"{"id":1,"status":"active","data":[{"x":1}],"stats":{"views":10}}"#;
        let res_status_widget = parse_json(status_widget);
        assert_eq!(res_status_widget.tables.len(), 1);
        assert_eq!(
            res_status_widget.tables[0].rows,
            vec![json!({"id": 1, "status": "active", "data": [{"x": 1}], "stats": {"views": 10}})]
        );
        assert_eq!(
            parse_json_to_table(status_widget, ParseFormat::Json)
                .expect("status_widget proxy")
                .rows[0]["stats"]["views"],
            10
        );

        // Nested object with non-envelope scalars inside `data` is not unwrapped/dropped
        let inner_scalar_nested = r#"{"code":0,"data":{"id":1,"name":"widget","rows":[{"x":1}]}}"#;
        let res_inner_scalar = parse_json(inner_scalar_nested);
        assert_eq!(res_inner_scalar.tables.len(), 1);
        assert_eq!(res_inner_scalar.tables[0].rows[0]["data"]["name"], "widget");

        // Nested envelope + non-envelope sibling container splits instead of dropping sibling
        let nested_with_stats = r#"{"code":0,"data":{"rows":[{"id":1}]},"stats":{"views":10}}"#;
        let res_nested_stats = parse_json(nested_with_stats);
        assert_eq!(res_nested_stats.tables.len(), 2);
        assert_eq!(
            res_nested_stats.tables[0].table_name.as_deref(),
            Some("data")
        );
        assert_eq!(
            res_nested_stats.tables[1].table_name.as_deref(),
            Some("stats")
        );

        // 3. Matrix columns + rows edge cases
        let col_collision_raw = r#"{"columns":["id","col3"],"rows":[[1,"alice",true]]}"#;
        let res_col_collision = parse_json(col_collision_raw);
        assert_eq!(res_col_collision.tables.len(), 1);
        assert_eq!(
            res_col_collision.tables[0].columns,
            vec!["id", "col3", "col4"]
        );
        assert_eq!(
            res_col_collision.tables[0].rows,
            vec![json!({"id": 1, "col3": "alice", "col4": true})]
        );

        let multi_row_collision =
            r#"{"columns":["id","col3"],"rows":[[1,"alice",true],[2,"bob",false,"extra"]]}"#;
        let res_multi_row = parse_json(multi_row_collision);
        assert_eq!(
            res_multi_row.tables[0].columns,
            vec!["id", "col3", "col4", "col5"]
        );
        assert_eq!(
            res_multi_row.tables[0].rows,
            vec![
                json!({"id": 1, "col3": "alice", "col4": true}),
                json!({"id": 2, "col3": "bob", "col4": false, "col5": "extra"}),
            ]
        );

        let short_row_raw = r#"{"columns":["id","name","email"],"rows":[[1,"alice"]]}"#;
        let res_short_row = parse_json(short_row_raw);
        assert_eq!(res_short_row.tables.len(), 1);
        assert_eq!(res_short_row.tables[0].columns, vec!["id", "name", "email"]);
        assert_eq!(
            res_short_row.tables[0].rows,
            vec![json!({"id": 1, "name": "alice"})]
        );

        let nested_matrix_raw =
            r#"{"code":0,"data":{"columns":["id","name"],"rows":[[1,"alice"]]}}"#;
        let res_nested_matrix = parse_json(nested_matrix_raw);
        assert_eq!(res_nested_matrix.tables.len(), 1);
        assert_eq!(res_nested_matrix.tables[0].columns, vec!["id", "name"]);
        assert_eq!(
            res_nested_matrix.tables[0].rows,
            vec![json!({"id": 1, "name": "alice"})]
        );
        let proxy_nested_matrix =
            parse_json_to_table(nested_matrix_raw, ParseFormat::Json).expect("nested matrix proxy");
        assert_eq!(proxy_nested_matrix.columns, vec!["id", "name"]);
        assert_eq!(
            proxy_nested_matrix.rows,
            vec![json!({"id": 1, "name": "alice"})]
        );

        let nested_empty_matrix = r#"{"code":0,"data":{"columns":["id","name"],"rows":[]}}"#;
        let res_nested_empty = parse_json(nested_empty_matrix);
        assert_eq!(res_nested_empty.tables.len(), 1);
        assert_eq!(res_nested_empty.tables[0].columns, vec!["id", "name"]);
        assert!(res_nested_empty.tables[0].rows.is_empty());

        let nested_rows_matrix =
            r#"{"code":0,"rows":{"columns":["id","name"],"list":[[1,"alice"]]}}"#;
        let res_nested_rows = parse_json(nested_rows_matrix);
        assert_eq!(res_nested_rows.tables.len(), 1);
        assert_eq!(res_nested_rows.tables[0].columns, vec!["id", "name"]);
        assert_eq!(
            res_nested_rows.tables[0].rows,
            vec![json!({"id": 1, "name": "alice"})]
        );
    }

    #[test]
    fn suffixes_duplicate_json_columns_and_excludes_columns_from_multi_container_split() {
        let parse_json = |text: &str| {
            parse_payload(DataParseRequest {
                format: ParseFormat::Json,
                filename: Some("test.json".into()),
                content_text: Some(text.to_owned()),
                content_base64: None,
                delimiter: None,
                sheet_name: None,
                header_row: None,
            })
            .expect("json parse_payload")
        };

        // 1. Duplicate JSON "columns" headers suffix consistently (id, id_2, id_3) without losing cells
        let dup_raw = r#"{"code":200,"columns":["id","id","id_2","id"],"data":[[1,2,3,4]]}"#;
        let dup_parsed = parse_json(dup_raw);
        assert_eq!(dup_parsed.tables.len(), 1);
        assert_eq!(
            dup_parsed.tables[0].columns,
            vec!["id", "id_2", "id_2_2", "id_3"]
        );
        assert_eq!(
            dup_parsed.tables[0].rows,
            vec![json!({"id": 1, "id_2": 2, "id_2_2": 3, "id_3": 4})]
        );

        let dup_simple = r#"{"code":200,"columns":["id","id"],"data":[[1,2]]}"#;
        let dup_proxy =
            parse_json_to_table(dup_simple, ParseFormat::Json).expect("dup proxy table");
        assert_eq!(dup_proxy.columns, vec!["id", "id_2"]);
        assert_eq!(dup_proxy.rows, vec![json!({"id": 1, "id_2": 2})]);

        // 2. Mixed "columns" + "data" + non-envelope sibling ("summary") excludes "columns" from split tables
        let mixed_raw = r#"{"columns":["id","name"],"data":[[1,"alice"]],"summary":[{"total":1}]}"#;
        let mixed_parsed = parse_json(mixed_raw);
        assert_eq!(mixed_parsed.tables.len(), 2);
        assert_eq!(mixed_parsed.tables[0].table_name.as_deref(), Some("data"));
        assert_eq!(mixed_parsed.tables[0].columns, vec!["id", "name"]);
        assert_eq!(
            mixed_parsed.tables[0].rows,
            vec![json!({"id": 1, "name": "alice"})]
        );
        assert_eq!(
            mixed_parsed.tables[1].table_name.as_deref(),
            Some("summary")
        );
        assert_eq!(mixed_parsed.tables[1].columns, vec!["total"]);
        assert_eq!(mixed_parsed.tables[1].rows, vec![json!({"total": 1})]);
    }

    #[tokio::test]
    async fn execute_proxy_preserves_upstream_http_error_status_with_parse_format() {
        use axum::{Router, http::StatusCode, routing::get};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind error mock");
        let addr = listener.local_addr().expect("addr");
        let app = Router::new()
            .route(
                "/err500",
                get(|| async {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "<html>500 Internal Error</html>",
                    )
                }),
            )
            .route(
                "/err401",
                get(|| async { (StatusCode::UNAUTHORIZED, "Unauthorized") }),
            );
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.ok();
        });

        let cfg = DataProxyConfig::parse(&format!("127.0.0.1:{}", addr.port()));
        for (path, expected_status, fmt, expected_text) in [
            (
                "/err500",
                500,
                Some(ParseFormat::Json),
                "<html>500 Internal Error</html>",
            ),
            ("/err401", 401, Some(ParseFormat::Csv), "Unauthorized"),
        ] {
            let res = execute_proxy(
                &cfg,
                DataProxyRequest {
                    url: format!("http://127.0.0.1:{}{path}", addr.port()),
                    method: "GET".into(),
                    headers: Default::default(),
                    query: Default::default(),
                    body: None,
                    auth: None,
                    timeout_ms: Some(3000),
                    parse_format: fmt,
                },
            )
            .await
            .expect("upstream HTTP error must not be masked as parse 400");
            assert_eq!(res.status, expected_status);
            assert_eq!(res.body_text.as_deref(), Some(expected_text));
            assert!(res.parsed_table.is_none());
        }
        server.abort();
    }

    #[tokio::test]
    async fn execute_asset_proxy_blocks_ssrf_and_streams_allowed_binary() {
        use axum::{Router, http::header, routing::get};
        use tokio::net::TcpListener;

        let blocked =
            execute_asset_proxy(&DataProxyConfig::default(), "http://127.0.0.1:9/model.glb").await;
        assert!(
            blocked.is_err(),
            "loopback asset fetch must be blocked without allowlist"
        );

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind asset mock");
        let addr = listener.local_addr().expect("addr");
        let payload = b"glTF\x02\x00\x00\x00\x0c\x00\x00\x00".to_vec();
        let expected = payload.clone();
        let app = Router::new().route(
            "/demo.glb",
            get(move || {
                let bytes = payload.clone();
                async move { ([(header::CONTENT_TYPE, "model/gltf-binary")], bytes) }
            }),
        );
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.ok();
        });

        let cfg = DataProxyConfig::parse(&format!("127.0.0.1:{}", addr.port()));
        let (status, ct, body) =
            execute_asset_proxy(&cfg, &format!("http://127.0.0.1:{}/demo.glb", addr.port()))
                .await
                .expect("allowlisted asset proxy must succeed");
        assert_eq!(status, 200);
        assert_eq!(ct.as_deref(), Some("model/gltf-binary"));
        assert_eq!(body, expected);
        server.abort();
    }

    #[test]
    fn def_data_09_13_proxy_ipv6_ssrf_form_arrays_and_gbk_csv() {
        // DEF-DATA-09: proxy blocks SIIT / Teredo / NAT64 / 6to4 / IPv4-compat IPv6 metadata ranges
        for blocked_ip in [
            "64:ff9b::169.254.169.254",
            "2001:0::1",
            "::ffff:0:169.254.169.254",
            "2002:a9fe:a9fe::1",
            "::169.254.169.254",
            "fd00:ec2::254",
        ] {
            let ip: IpAddr = blocked_ip.parse().expect("valid ipv6");
            assert!(
                super::is_always_blocked_proxy_ip(ip),
                "proxy must always block transition/metadata IPv6 {blocked_ip}"
            );
        }

        // DEF-DATA-09: x-www-form-urlencoded array values & kv-pair arrays serialize cleanly
        let mut form_headers = http::HeaderMap::new();
        form_headers.insert(
            http::header::CONTENT_TYPE,
            http::HeaderValue::from_static("application/x-www-form-urlencoded"),
        );
        let obj_bytes = super::encode_request_body(
            Some(json!({ "region": "east", "tags": ["a", "b"] })),
            &form_headers,
        )
        .expect("encode form obj with array");
        let obj_str = std::str::from_utf8(&obj_bytes).expect("utf8");
        assert!(obj_str.contains("region=east"));
        assert!(obj_str.contains("tags=a") && obj_str.contains("tags=b"));

        let arr_bytes = super::encode_request_body(
            Some(json!([{ "key": "k1", "value": "v1" }, { "key": "k2", "value": "v2" }])),
            &form_headers,
        )
        .expect("encode form kv array");
        assert_eq!(
            std::str::from_utf8(&arr_bytes).expect("utf8"),
            "k1=v1&k2=v2"
        );

        // DEF-DATA-13: GBK CSV decoding succeeds when encoding="gbk" while default stays strict UTF-8
        let (gbk_bytes, _, _) = encoding_rs::GB18030.encode("地区,数值\n华南,290\n");
        let parsed = super::parse_payload_with_encoding(
            DataParseRequest {
                format: ParseFormat::Csv,
                filename: Some("sales_gbk.csv".to_owned()),
                content_text: None,
                content_base64: Some(BASE64_STANDARD.encode(gbk_bytes.as_ref())),
                delimiter: None,
                sheet_name: None,
                header_row: Some(true),
            },
            Some("gbk"),
        )
        .expect("gbk csv should decode when encoding=gbk");
        assert_eq!(parsed.columns, vec!["地区", "数值"]);
        assert_eq!(parsed.rows.len(), 1);
        assert_eq!(parsed.rows[0]["地区"], "华南");
    }

    #[tokio::test]
    async fn def_twin_05_remote_multi_sheet_excel_proxy_returns_all_sheets_and_dtdf_roundtrip() {
        use axum::{Router, http::header, routing::get};
        use digitaltwin_protocol::data_feed_generated as df_wire;
        use tokio::net::TcpListener;

        // Build a 3-sheet .xlsx workbook served remotely over HTTP.
        let mut buf = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut buf);
            let opts = SimpleFileOptions::default();
            zip.start_file("xl/workbook.xml", opts).expect("wb");
            zip.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Overview" sheetId="1" r:id="rId1"/>
    <sheet name="Power" sheetId="2" r:id="rId2"/>
    <sheet name="Alerts" sheetId="3" r:id="rId3"/>
  </sheets>
</workbook>"#,
            )
            .expect("write wb");
            zip.start_file("xl/_rels/workbook.xml.rels", opts)
                .expect("rels");
            zip.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Target="worksheets/sheet3.xml"/>
</Relationships>"#,
            )
            .expect("write rels");
            for (idx, col, val) in [
                (1, "site", "PlantA"),
                (2, "mw", "128"),
                (3, "level", "warn"),
            ] {
                zip.start_file(format!("xl/worksheets/sheet{idx}.xml"), opts)
                    .expect("sheet");
                let xml = format!(
                    r#"<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>{col}</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>{val}</t></is></c></row>
  </sheetData>
</worksheet>"#
                );
                zip.write_all(xml.as_bytes()).expect("write sheet");
            }
            zip.finish().expect("finish");
        }
        let xlsx_bytes = buf.into_inner();
        let xls_bytes = build_two_sheet_biff8_xls();

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind excel mock");
        let addr = listener.local_addr().expect("addr");
        let xlsx_clone = xlsx_bytes.clone();
        let xls_clone = xls_bytes.clone();
        let app = Router::new()
            .route(
                "/report.xlsx",
                get(move || {
                    let b = xlsx_clone.clone();
                    async move {
                        (
                            [(
                                header::CONTENT_TYPE,
                                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                            )],
                            b,
                        )
                    }
                }),
            )
            .route(
                "/legacy.xls",
                get(move || {
                    let b = xls_clone.clone();
                    async move { ([(header::CONTENT_TYPE, "application/vnd.ms-excel")], b) }
                }),
            );
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.ok();
        });

        let cfg = DataProxyConfig::parse(&format!("127.0.0.1:{}", addr.port()));

        // 1. Remote 3-sheet .xlsx via execute_proxy returns all 3 sheets in parsed_tables + DTDF
        let xlsx_res = execute_proxy(
            &cfg,
            DataProxyRequest {
                url: format!("http://127.0.0.1:{}/report.xlsx", addr.port()),
                method: "GET".into(),
                headers: Default::default(),
                query: Default::default(),
                body: None,
                auth: None,
                timeout_ms: Some(3000),
                parse_format: Some(ParseFormat::Xlsx),
            },
        )
        .await
        .expect("remote xlsx proxy must succeed");
        assert_eq!(xlsx_res.status, 200);
        assert_eq!(xlsx_res.parsed_tables.len(), 3);
        assert_eq!(
            xlsx_res.parsed_tables[0].table_name.as_deref(),
            Some("Overview")
        );
        assert_eq!(
            xlsx_res.parsed_tables[1].table_name.as_deref(),
            Some("Power")
        );
        assert_eq!(
            xlsx_res.parsed_tables[2].table_name.as_deref(),
            Some("Alerts")
        );
        assert_eq!(
            xlsx_res.parsed_table.as_ref().expect("sheet 0 compat").rows[0]["site"],
            "PlantA"
        );

        let dtdf = super::encode_dtdf_proxy_response(&xlsx_res);
        let env = df_wire::root_as_data_feed_envelope_with_opts(
            &crate::scene::dtdf_verifier_options(),
            &dtdf,
        )
        .expect("valid DTDF proxy envelope");
        let wire_resp = env.proxy_response().expect("proxy_response");
        let wire_tables = wire_resp.parsed_tables().expect("parsed_tables vector");
        assert_eq!(wire_tables.len(), 3);
        assert_eq!(wire_tables.get(0).table_name(), Some("Overview"));
        assert_eq!(wire_tables.get(1).table_name(), Some("Power"));
        assert_eq!(wire_tables.get(2).table_name(), Some("Alerts"));

        // 2. Remote 2-sheet BIFF8 .xls via ParseFormat::Xlsx auto-detects OLE2 and returns both sheets
        let xls_res = execute_proxy(
            &cfg,
            DataProxyRequest {
                url: format!("http://127.0.0.1:{}/legacy.xls", addr.port()),
                method: "GET".into(),
                headers: Default::default(),
                query: Default::default(),
                body: None,
                auth: None,
                timeout_ms: Some(3000),
                parse_format: Some(ParseFormat::Xlsx),
            },
        )
        .await
        .expect("remote xls proxy must auto-detect OLE2");
        assert_eq!(xls_res.parsed_tables.len(), 2);
        assert_eq!(
            xls_res.parsed_tables[0].table_name.as_deref(),
            Some("Sensors")
        );
        assert_eq!(
            xls_res.parsed_tables[1].table_name.as_deref(),
            Some("Status")
        );

        server.abort();
    }

    #[tokio::test]
    async fn async_parse_data_handler_offloads_xlsx_and_rejects_empty_or_corrupt_dtdf() {
        use axum::body::to_bytes;
        use digitaltwin_protocol::data_feed_generated as df_wire;
        use flatbuffers::FlatBufferBuilder;
        use hyper::body::Bytes;

        assert!(matches!(
            super::parse_data(Bytes::new()).await,
            Err(ApiError::Invalid(_))
        ));
        assert!(matches!(
            super::parse_data(Bytes::from_static(b"not-a-dtdf-buffer")).await,
            Err(ApiError::Invalid(_))
        ));

        let mut zip_buf = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut zip_buf);
            let opts = SimpleFileOptions::default();
            zip.start_file("xl/workbook.xml", opts).expect("wb");
            zip.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="AsyncSheet" sheetId="1" r:id="rId1"/></sheets>
</workbook>"#,
            )
            .expect("write wb");
            zip.start_file("xl/worksheets/sheet1.xml", opts)
                .expect("sheet1");
            zip.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>metric</t></is></c><c r="B1" t="inlineStr"><is><t>val</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>rpm</t></is></c><c r="B2"><v>1500</v></c></row>
  </sheetData>
</worksheet>"#,
            )
            .expect("write sheet1");
            zip.finish().expect("finish zip");
        }
        let xlsx_bytes = zip_buf.into_inner();

        let mut fbb = FlatBufferBuilder::new();
        let fname = fbb.create_string("rpm.xlsx");
        let content_vec = fbb.create_vector(&xlsx_bytes);
        let req = df_wire::DataParseRequestMsg::create(
            &mut fbb,
            &df_wire::DataParseRequestMsgArgs {
                format: df_wire::DataParseFormat::Xlsx,
                filename: Some(fname),
                content_bytes: Some(content_vec),
                delimiter: None,
                sheet_name: None,
                header_row: true,
            },
        );
        let env = df_wire::DataFeedEnvelope::create(
            &mut fbb,
            &df_wire::DataFeedEnvelopeArgs {
                kind: df_wire::DataFeedKind::ParseRequest,
                parse_request: Some(req),
                ..Default::default()
            },
        );
        df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);

        let resp = super::parse_data(Bytes::from(fbb.finished_data().to_vec()))
            .await
            .expect("async parse_data xlsx");
        assert_eq!(resp.status(), StatusCode::OK);
        let body = to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .expect("resp body");
        let decoded_env = df_wire::root_as_data_feed_envelope_with_opts(
            &crate::scene::dtdf_verifier_options(),
            &body,
        )
        .expect("dtdf parse response");
        let tbl = decoded_env.parse_response().expect("pr").table();
        assert_eq!(tbl.active_sheet(), Some("AsyncSheet"));
        let cols = tbl.columns().expect("cols");
        assert_eq!(cols.len(), 2);
        assert_eq!(cols.get(0), "metric");
        assert_eq!(cols.get(1), "val");
        let rows = tbl.rows().expect("rows");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows.get(0).cells().expect("cells").get(1).int_val(), 1500);
    }
}
