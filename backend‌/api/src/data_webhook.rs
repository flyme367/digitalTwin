use std::{
    collections::{HashMap, HashSet},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::Response,
};
use digitaltwin_protocol::data_feed_generated as df_wire;
use flatbuffers::FlatBufferBuilder;
use hyper::body::Bytes;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use uuid::Uuid;

use crate::{
    AppState,
    data_proxy::{ParsedTable, encode_dtdf_parsed_table, encode_dtdf_value},
    error::ApiError,
    scene,
};

const MAX_WEBHOOK_BUFFER: usize = 1000;
const DEFAULT_POLL_ROWS: usize = 100;
const WEBHOOK_TTL_SECS: i64 = 86_400;

#[derive(Debug, Deserialize)]
pub(crate) struct WebhookReadQuery {
    #[serde(default)]
    clear: Option<bool>,
    #[serde(default)]
    max_rows: Option<u32>,
}

pub(crate) fn validate_project_id(raw: &str) -> Result<String, ApiError> {
    let trimmed = raw.trim();
    let parsed = Uuid::parse_str(trimmed).map_err(|_| ApiError::Invalid("无效的项目 ID"))?;
    Ok(parsed.to_string())
}

pub(crate) fn validate_channel(raw: &str) -> Result<String, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(ApiError::Invalid(
            "Webhook 通道名称仅支持 1-64 位字母、数字、下划线或连字符",
        ));
    }
    Ok(trimmed.to_owned())
}

fn redis_keys(project_id: &str, channel: &str) -> (String, String) {
    let list_key = format!("digitaltwin:webhook:{project_id}:{channel}");
    let count_key = format!("{list_key}:count");
    (list_key, count_key)
}

fn parse_webhook_payload(headers: &HeaderMap, body: &[u8]) -> Result<Value, ApiError> {
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();

    if content_type == "application/x-www-form-urlencoded" {
        let pairs: Vec<(String, String)> = serde_urlencoded::from_bytes(body)
            .map_err(|err| ApiError::InvalidDetail(format!("Webhook 表单解析失败: {err}")))?;
        let mut map = Map::new();
        for (key, value) in pairs {
            match map.get_mut(&key) {
                Some(Value::Array(arr)) => arr.push(Value::String(value)),
                Some(existing) => {
                    let prev = std::mem::replace(existing, Value::Null);
                    *existing = Value::Array(vec![prev, Value::String(value)]);
                }
                None => {
                    map.insert(key, Value::String(value));
                }
            }
        }
        return Ok(Value::Object(map));
    }

    if !content_type.is_empty()
        && content_type != "application/json"
        && !content_type.ends_with("+json")
    {
        return Err(ApiError::Invalid(
            "Webhook 仅支持 application/json 或 application/x-www-form-urlencoded",
        ));
    }

    serde_json::from_slice::<Value>(body)
        .map_err(|err| ApiError::InvalidDetail(format!("Webhook JSON 解析失败: {err}")))
}

const WEBHOOK_INGEST_LUA: &str = r#"
local list_key, count_key, stream_key = KEYS[1], KEYS[2], KEYS[3]
local serialized, trim_start, ttl_secs, max_buf, now_ms = ARGV[1], ARGV[2], ARGV[3], ARGV[4], ARGV[5]
redis.call('RPUSH', list_key, serialized)
redis.call('LTRIM', list_key, trim_start, -1)
redis.call('EXPIRE', list_key, ttl_secs)
local seq = redis.call('INCR', count_key)
redis.call('EXPIRE', count_key, ttl_secs)
redis.call('XADD', stream_key, 'MAXLEN', '~', max_buf, '*', 'seq', seq, 'ts', now_ms, 'payload', serialized)
redis.call('EXPIRE', stream_key, ttl_secs)
local len = redis.call('LLEN', list_key)
return { seq, len }
"#;

pub(crate) async fn ingest(
    State(state): State<AppState>,
    Path((project_id, channel)): Path<(String, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let project_id = validate_project_id(&project_id)?;
    let channel = validate_channel(&channel)?;
    // DEF-DATA-10: enforce token/HMAC auth when channel secret is configured + rate-limit ingest
    let channel_cfg = crate::realtime::verify_json_webhook_auth_and_config(
        &state,
        &headers,
        &project_id,
        &channel,
        &body,
    )
    .await?;
    if !state
        .realtime
        .check_ingest_rate_limit(&project_id, Some(&channel))
        .await
    {
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "ok": false, "error": "Webhook 写入频率超限" })),
        ));
    }
    let payload = parse_webhook_payload(&headers, &body)?;

    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX));
    let envelope = json!({
        "receivedAtMs": now_ms,
        "payload": payload,
    });
    let serialized = serde_json::to_string(&envelope)?;
    let (list_key, count_key) = redis_keys(&project_id, &channel);
    let stream_key = format!("dt:stream:wh:{project_id}:{channel}");

    let mut conn = state.redis.clone();
    let trim_start = -isize::try_from(MAX_WEBHOOK_BUFFER).unwrap_or(1000);
    let (seq, list_len): (u64, u64) = redis::cmd("EVAL")
        .arg(WEBHOOK_INGEST_LUA)
        .arg(3_usize)
        .arg(&list_key)
        .arg(&count_key)
        .arg(&stream_key)
        .arg(&serialized)
        .arg(trim_start)
        .arg(WEBHOOK_TTL_SECS)
        .arg(MAX_WEBHOOK_BUFFER)
        .arg(now_ms)
        .query_async(&mut conn)
        .await
        .map_err(|err| ApiError::BadGateway(format!("Redis 写入 Webhook 数据失败: {err}")))?;

    // Fan out directly to all realtime subscribers honoring vault `streamMode` & `maxRows`.
    state
        .realtime
        .publish_webhook_event_with_config(&project_id, &channel, payload, seq, now_ms, channel_cfg)
        .await;

    Ok((
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "channel": channel,
            "stored": list_len,
        })),
    ))
}

/// `POST /api/webhooks/{project_id}/{channel}/dtdf`
///
/// Accepts authenticated, rate-limited raw DTDF v2 `ColumnarTableFrame` or `TwinTelemetryFrame`
/// payloads directly from IoT gateways / PLC collectors, bypassing JSON parsing.
pub(crate) async fn ingest_dtdf(
    State(state): State<AppState>,
    Path((project_id, channel)): Path<(String, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    use axum::response::IntoResponse;
    let project_id = validate_project_id(&project_id)?;
    let channel = validate_channel(&channel)?;
    crate::realtime::verify_ingest_auth(&state, &headers, &project_id, Some(&channel), &body)
        .await?;
    if !state
        .realtime
        .check_ingest_rate_limit(&project_id, Some(&channel))
        .await
    {
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            [(
                header::RETRY_AFTER,
                axum::http::HeaderValue::from_static("1"),
            )],
            Json(json!({ "ok": false, "error": "遥测写入频率超限" })),
        )
            .into_response());
    }
    let (lane, payload_source, seq) = crate::realtime::classify_ingested_dtdf(&body)?;
    if payload_source != channel {
        return Err(ApiError::InvalidDetail(format!(
            "DTDF source_id '{payload_source}' 与路径频道 '{channel}' 不匹配"
        )));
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

pub(crate) async fn poll(
    State(state): State<AppState>,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    if !crate::data_proxy::is_dtdf_envelope_bytes(&bytes) {
        return Err(ApiError::Invalid(
            "Webhook 轮询请求必须使用 DTDF FlatBuffers 格式",
        ));
    }
    let env =
        df_wire::root_as_data_feed_envelope_with_opts(&scene::dtdf_verifier_options(), &bytes)
            .map_err(|err| ApiError::InvalidDetail(format!("DTDF Webhook 轮询请求无效: {err}")))?;
    if env.kind() != df_wire::DataFeedKind::WebhookPollRequest {
        return Err(ApiError::Invalid("DTDF 消息类型必须为 WebhookPollRequest"));
    }
    let req = env
        .webhook_poll_request()
        .ok_or(ApiError::Invalid("DTDF 请求缺少 webhook_poll_request"))?;

    let project_id = validate_project_id(req.project_id())?;
    let channel = validate_channel(req.channel())?;
    let max_rows = req.max_rows();
    let clear = req.clear();

    let encoded = poll_buffer_to_dtdf(&state, &project_id, &channel, clear, max_rows).await?;
    Ok(scene::fb_response(encoded))
}

pub(crate) async fn read_data(
    State(state): State<AppState>,
    Path((project_id, channel)): Path<(String, String)>,
    Query(query): Query<WebhookReadQuery>,
) -> Result<Response, ApiError> {
    let project_id = validate_project_id(&project_id)?;
    let channel = validate_channel(&channel)?;
    let max_rows = query.max_rows.unwrap_or(100);
    let clear = query.clear.unwrap_or(false);

    let encoded = poll_buffer_to_dtdf(&state, &project_id, &channel, clear, max_rows).await?;
    Ok(scene::fb_response(encoded))
}

fn should_retry_poll_error(clear: bool, err: &redis::RedisError) -> bool {
    !clear && (err.is_timeout() || err.is_io_error())
}

async fn poll_buffer_to_dtdf(
    state: &AppState,
    project_id: &str,
    channel: &str,
    clear: bool,
    max_rows: u32,
) -> Result<Vec<u8>, ApiError> {
    let limit = usize::try_from(max_rows)
        .unwrap_or(DEFAULT_POLL_ROWS)
        .clamp(1, MAX_WEBHOOK_BUFFER);
    let range_start = -isize::try_from(limit).unwrap_or(100);
    let (list_key, count_key) = redis_keys(project_id, channel);

    let mut conn = state.redis.clone();
    let mut pipe = redis::pipe();
    pipe.atomic()
        .cmd("LRANGE")
        .arg(&list_key)
        .arg(range_start)
        .arg(-1_isize)
        .cmd("GET")
        .arg(&count_key);
    if clear {
        pipe.cmd("DEL").arg(&list_key).ignore();
    }

    let (raw_items, total_opt): (Vec<String>, Option<u64>) = match pipe.query_async(&mut conn).await
    {
        Ok(result) => result,
        Err(err) if should_retry_poll_error(clear, &err) => {
            tracing::warn!(
                project_id,
                channel,
                error = %err,
                "transient Redis webhook poll failure; retrying once"
            );
            tokio::time::sleep(Duration::from_millis(25)).await;
            pipe.query_async(&mut conn).await.map_err(|retry_err| {
                ApiError::BadGateway(format!("Redis 读取 Webhook 数据失败: {retry_err}"))
            })?
        }
        Err(err) => {
            return Err(ApiError::BadGateway(format!(
                "Redis 读取 Webhook 数据失败: {err}"
            )));
        }
    };

    let mut events = Vec::with_capacity(raw_items.len());
    for raw in raw_items {
        if let Ok(mut parsed) = serde_json::from_str::<Value>(&raw) {
            if let Some(payload) = parsed.as_object_mut().and_then(|obj| obj.remove("payload")) {
                events.push(payload);
            } else {
                events.push(parsed);
            }
        }
    }

    let total_received = total_opt.unwrap_or(u64::try_from(events.len()).unwrap_or(u64::MAX));
    let tables = build_tables_from_webhook_events(&events, limit);

    Ok(encode_webhook_poll_response(
        &events,
        &tables,
        total_received,
    ))
}

fn push_row_into_table(
    table_map: &mut HashMap<String, Vec<Value>>,
    table_order: &mut Vec<String>,
    table_name: &str,
    item: Value,
) {
    let entry = table_map.entry(table_name.to_owned()).or_insert_with(|| {
        table_order.push(table_name.to_owned());
        Vec::new()
    });
    match item {
        Value::Object(map) => entry.push(Value::Object(map)),
        other => {
            let mut map = Map::new();
            map.insert("value".to_owned(), other);
            entry.push(Value::Object(map));
        }
    }
}

pub(crate) fn build_tables_from_webhook_events(
    events: &[Value],
    max_rows: usize,
) -> Vec<ParsedTable> {
    if events.is_empty() {
        return Vec::new();
    }

    let mut table_map: HashMap<String, Vec<Value>> = HashMap::new();
    let mut table_order: Vec<String> = Vec::new();

    for event in events {
        match event {
            Value::Object(obj) => {
                let array_keys: Vec<&String> = obj
                    .iter()
                    .filter_map(|(k, v)| matches!(v, Value::Array(_)).then_some(k))
                    .collect();
                if !array_keys.is_empty()
                    && array_keys.iter().all(|k| {
                        obj.get(*k).is_some_and(|v| {
                            v.as_array()
                                .is_some_and(|arr| arr.iter().all(Value::is_object))
                        })
                    })
                    && (array_keys.len() == obj.len()
                        || array_keys.iter().any(|k| {
                            obj.get(*k)
                                .and_then(Value::as_array)
                                .is_some_and(|arr| !arr.is_empty())
                        }))
                {
                    for key in array_keys {
                        if let Some(Value::Array(items)) = obj.get(key) {
                            table_map.entry((*key).clone()).or_insert_with(|| {
                                table_order.push((*key).clone());
                                Vec::new()
                            });
                            for item in items {
                                push_row_into_table(
                                    &mut table_map,
                                    &mut table_order,
                                    key,
                                    item.clone(),
                                );
                            }
                        }
                    }
                } else {
                    push_row_into_table(
                        &mut table_map,
                        &mut table_order,
                        "table",
                        Value::Object(obj.clone()),
                    );
                }
            }
            Value::Array(items) => {
                for item in items {
                    push_row_into_table(&mut table_map, &mut table_order, "table", item.clone());
                }
            }
            other => {
                push_row_into_table(&mut table_map, &mut table_order, "table", other.clone());
            }
        }
    }

    let all_names = table_order.clone();
    let mut tables = Vec::with_capacity(table_order.len());
    for name in table_order {
        let mut rows = table_map.remove(&name).unwrap_or_default();
        if rows.len() > max_rows {
            let drain_count = rows.len() - max_rows;
            rows.drain(..drain_count);
        }
        let mut columns = Vec::new();
        let mut seen = HashSet::new();
        for row in &rows {
            if let Some(obj) = row.as_object() {
                for key in obj.keys() {
                    if seen.insert(key.clone()) {
                        columns.push(key.clone());
                    }
                }
            }
        }
        tables.push(ParsedTable {
            sheets: Some(all_names.clone()),
            active_sheet: Some(name.clone()),
            table_name: Some(name),
            columns,
            rows,
        });
    }
    tables
}

pub(crate) fn encode_webhook_poll_response(
    events: &[Value],
    tables: &[ParsedTable],
    total_received: u64,
) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let event_offs: Vec<_> = events
        .iter()
        .map(|v| encode_dtdf_value(&mut fbb, v))
        .collect();
    let events_vec = fbb.create_vector(&event_offs);

    let table_offs: Vec<_> = tables
        .iter()
        .map(|t| encode_dtdf_parsed_table(&mut fbb, t))
        .collect();
    let tables_vec = fbb.create_vector(&table_offs);

    let resp = df_wire::WebhookPollResponse::create(
        &mut fbb,
        &df_wire::WebhookPollResponseArgs {
            events: Some(events_vec),
            tables: Some(tables_vec),
            total_received,
        },
    );
    let env = df_wire::DataFeedEnvelope::create(
        &mut fbb,
        &df_wire::DataFeedEnvelopeArgs {
            kind: df_wire::DataFeedKind::WebhookPollResponse,
            webhook_poll_response: Some(resp),
            ..Default::default()
        },
    );
    df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

#[cfg(test)]
mod tests {
    use std::{path::PathBuf, sync::Arc, time::Duration};

    use axum::{
        Router,
        body::{Body, to_bytes},
        http::{Method, Request, StatusCode, header},
        routing::{get, post},
    };
    use digitaltwin_protocol::data_feed_generated as df_wire;
    use flatbuffers::FlatBufferBuilder;
    use redis::aio::{ConnectionManager, ConnectionManagerConfig};
    use serde_json::{Value, json};
    use sqlx::mysql::MySqlPoolOptions;
    use tower::ServiceExt;
    use uuid::Uuid;

    use super::{
        build_tables_from_webhook_events, ingest, poll, read_data, should_retry_poll_error,
        validate_channel, validate_project_id,
    };
    use crate::{
        AppState, data_db::DataDbConfig, data_proxy::DataProxyConfig, object_store::ObjectStore,
        scene,
    };

    #[test]
    fn validates_project_id_and_channel_and_builds_tables() {
        assert!(validate_project_id("11111111-1111-4111-8111-111111111111").is_ok());
        assert!(validate_project_id("not-a-uuid").is_err());

        assert!(validate_channel("sensor_feed-01").is_ok());
        assert!(validate_channel("").is_err());
        assert!(validate_channel("bad:channel").is_err());
        assert!(validate_channel("bad/channel").is_err());
        assert!(validate_channel(&"a".repeat(65)).is_err());

        let named_events = vec![
            json!({ "temps": [{ "id": "t1", "c": 24.5 }] }),
            json!({ "temps": [{ "id": "t2", "c": 25.0 }] }),
        ];
        let named_tables = build_tables_from_webhook_events(&named_events, 10);
        assert_eq!(named_tables.len(), 1);
        assert_eq!(named_tables[0].table_name.as_deref(), Some("temps"));
        assert_eq!(named_tables[0].rows.len(), 2);

        let flat_events = vec![
            json!({ "device": "a", "val": 1 }),
            json!({ "device": "b", "val": 2 }),
        ];
        let flat_tables = build_tables_from_webhook_events(&flat_events, 10);
        assert_eq!(flat_tables.len(), 1);
        assert_eq!(flat_tables[0].table_name.as_deref(), Some("table"));
        assert_eq!(flat_tables[0].rows.len(), 2);

        let empty_arr_events = vec![json!({ "temps": [] })];
        let empty_arr_tables = build_tables_from_webhook_events(&empty_arr_events, 10);
        assert_eq!(empty_arr_tables.len(), 1);
        assert_eq!(empty_arr_tables[0].table_name.as_deref(), Some("temps"));
        assert_eq!(empty_arr_tables[0].sheets, Some(vec!["temps".to_owned()]));
        assert!(empty_arr_tables[0].columns.is_empty());
        assert!(empty_arr_tables[0].rows.is_empty());

        let mixed_empty_then_full = vec![
            json!({ "temps": [] }),
            json!({ "temps": [{ "id": "t1", "c": 24.5 }] }),
        ];
        let mixed_tables = build_tables_from_webhook_events(&mixed_empty_then_full, 10);
        assert_eq!(mixed_tables.len(), 1);
        assert_eq!(mixed_tables[0].table_name.as_deref(), Some("temps"));
        assert_eq!(mixed_tables[0].columns, vec!["c", "id"]);
        assert_eq!(mixed_tables[0].rows.len(), 1);

        let flat_with_empty_tag = vec![json!({ "device": "a", "tags": [] })];
        let flat_tag_tables = build_tables_from_webhook_events(&flat_with_empty_tag, 10);
        assert_eq!(flat_tag_tables.len(), 1);
        assert_eq!(flat_tag_tables[0].table_name.as_deref(), Some("table"));
        assert_eq!(flat_tag_tables[0].rows.len(), 1);
        assert_eq!(flat_tag_tables[0].rows[0]["device"], "a");
    }

    #[tokio::test]
    async fn real_redis_webhook_ingest_poll_clear_and_validation() {
        let redis_url =
            std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6380/".to_owned());
        let client = redis::Client::open(redis_url).expect("redis client");
        let mut redis = ConnectionManager::new_with_config(
            client,
            ConnectionManagerConfig::new()
                .set_connection_timeout(Duration::from_secs(2))
                .set_response_timeout(Duration::from_millis(400)),
        )
        .await
        .expect("connect to real Redis on 127.0.0.1:6380");

        let project_id = Uuid::new_v4().to_string();
        let channel = "m1_webhook_test";
        let (list_key, count_key) = super::redis_keys(&project_id, channel);
        let _: () = redis::cmd("DEL")
            .arg(&list_key)
            .arg(&count_key)
            .query_async(&mut redis)
            .await
            .expect("cleanup before");

        let mysql = MySqlPoolOptions::new()
            .connect_lazy("mysql://digitaltwin:digitaltwin-local@127.0.0.1:3307/digitaltwin")
            .expect("lazy mysql");
        let storage =
            ObjectStore::from_env(std::env::temp_dir().join("dt_webhook_test_store")).expect("s3");
        let multipart =
            crate::project_files::MultipartUploadStore::new(storage.local_fallback_root());
        let state = AppState {
            mysql,
            redis: redis.clone(),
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
            .route("/api/webhooks/{project_id}/{channel}", post(ingest))
            .route("/api/webhooks/{project_id}/{channel}/data", get(read_data))
            .route("/api/data-webhook/poll", post(poll))
            .with_state(state);

        // 1. Invalid UUID / channel rejected with 400
        let bad_uuid_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/webhooks/not-uuid/hook1")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"x":1}"#))
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(bad_uuid_resp.status(), StatusCode::BAD_REQUEST);

        let bad_chan_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/webhooks/{project_id}/bad:chan"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"x":1}"#))
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(bad_chan_resp.status(), StatusCode::BAD_REQUEST);

        // 2. JSON POST
        let json_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/webhooks/{project_id}/{channel}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"sensor":"A1","value":42}"#))
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(json_resp.status(), StatusCode::OK);
        let json_body: Value = serde_json::from_slice(
            &to_bytes(json_resp.into_body(), 65_536)
                .await
                .expect("bytes"),
        )
        .expect("json");
        assert_eq!(
            json_body,
            json!({ "ok": true, "channel": channel, "stored": 1 })
        );

        // 3. form-urlencoded POST
        let form_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/webhooks/{project_id}/{channel}"))
                    .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                    .body(Body::from("sensor=B2&value=99"))
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(form_resp.status(), StatusCode::OK);
        let form_body: Value = serde_json::from_slice(
            &to_bytes(form_resp.into_body(), 65_536)
                .await
                .expect("bytes"),
        )
        .expect("json");
        assert_eq!(form_body["stored"], 2);

        // 4. Poll with clear=false (accumulative)
        let mut fbb = FlatBufferBuilder::new();
        let pid_off = fbb.create_string(&project_id);
        let ch_off = fbb.create_string(channel);
        let poll_req = df_wire::WebhookPollRequest::create(
            &mut fbb,
            &df_wire::WebhookPollRequestArgs {
                project_id: Some(pid_off),
                channel: Some(ch_off),
                clear: false,
                max_rows: 100,
            },
        );
        let env = df_wire::DataFeedEnvelope::create(
            &mut fbb,
            &df_wire::DataFeedEnvelopeArgs {
                kind: df_wire::DataFeedKind::WebhookPollRequest,
                webhook_poll_request: Some(poll_req),
                ..Default::default()
            },
        );
        df_wire::finish_data_feed_envelope_buffer(&mut fbb, env);

        let poll_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/data-webhook/poll")
                    .header(header::CONTENT_TYPE, scene::FLATBUFFERS_CONTENT_TYPE)
                    .body(Body::from(fbb.finished_data().to_vec()))
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(poll_resp.status(), StatusCode::OK);
        let poll_bytes = to_bytes(poll_resp.into_body(), 1024 * 1024)
            .await
            .expect("bytes");
        let poll_env = df_wire::root_as_data_feed_envelope_with_opts(
            &scene::dtdf_verifier_options(),
            &poll_bytes,
        )
        .expect("valid DTDF");
        assert_eq!(poll_env.kind(), df_wire::DataFeedKind::WebhookPollResponse);
        let pr = poll_env.webhook_poll_response().expect("payload");
        assert_eq!(pr.total_received(), 2);
        assert_eq!(pr.events().expect("events").len(), 2);
        assert_eq!(
            pr.tables()
                .expect("tables")
                .get(0)
                .rows()
                .expect("rows")
                .len(),
            2
        );

        // 5. GET /data?max_rows=1 caps returned events to 1
        let get_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!(
                        "/api/webhooks/{project_id}/{channel}/data?max_rows=1&clear=false"
                    ))
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(get_resp.status(), StatusCode::OK);
        let get_bytes = to_bytes(get_resp.into_body(), 1024 * 1024)
            .await
            .expect("bytes");
        let get_env = df_wire::root_as_data_feed_envelope_with_opts(
            &scene::dtdf_verifier_options(),
            &get_bytes,
        )
        .expect("valid DTDF");
        assert_eq!(
            get_env
                .webhook_poll_response()
                .expect("pr")
                .events()
                .expect("ev")
                .len(),
            1
        );

        // 6. Poll with clear=true empties Redis list
        let mut fbb_clear = FlatBufferBuilder::new();
        let pid_off2 = fbb_clear.create_string(&project_id);
        let ch_off2 = fbb_clear.create_string(channel);
        let clear_req = df_wire::WebhookPollRequest::create(
            &mut fbb_clear,
            &df_wire::WebhookPollRequestArgs {
                project_id: Some(pid_off2),
                channel: Some(ch_off2),
                clear: true,
                max_rows: 100,
            },
        );
        let clear_env = df_wire::DataFeedEnvelope::create(
            &mut fbb_clear,
            &df_wire::DataFeedEnvelopeArgs {
                kind: df_wire::DataFeedKind::WebhookPollRequest,
                webhook_poll_request: Some(clear_req),
                ..Default::default()
            },
        );
        df_wire::finish_data_feed_envelope_buffer(&mut fbb_clear, clear_env);

        let clear_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/data-webhook/poll")
                    .header(header::CONTENT_TYPE, scene::FLATBUFFERS_CONTENT_TYPE)
                    .body(Body::from(fbb_clear.finished_data().to_vec()))
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(clear_resp.status(), StatusCode::OK);

        // 7. Short malformed DTDF payloads (0, 4, 7 bytes) must return HTTP 400 without panicking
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
                        .uri("/api/data-webhook/poll")
                        .header(header::CONTENT_TYPE, scene::FLATBUFFERS_CONTENT_TYPE)
                        .body(Body::from(short_body))
                        .expect("req"),
                )
                .await
                .expect("resp");
            assert_eq!(short_resp.status(), StatusCode::BAD_REQUEST);
        }

        let remaining: usize = redis::cmd("LLEN")
            .arg(&list_key)
            .query_async(&mut redis)
            .await
            .expect("llen");
        assert_eq!(remaining, 0);

        let _: () = redis::cmd("DEL")
            .arg(&list_key)
            .arg(&count_key)
            .query_async(&mut redis)
            .await
            .expect("cleanup after");
    }

    #[test]
    fn should_retry_poll_error_only_retries_transient_errors_when_not_clearing() {
        let timeout_err =
            redis::RedisError::from(std::io::Error::from(std::io::ErrorKind::TimedOut));
        assert!(should_retry_poll_error(false, &timeout_err));
        assert!(!should_retry_poll_error(true, &timeout_err));

        let would_block_err =
            redis::RedisError::from(std::io::Error::from(std::io::ErrorKind::WouldBlock));
        assert!(should_retry_poll_error(false, &would_block_err));
        assert!(!should_retry_poll_error(true, &would_block_err));

        let io_err =
            redis::RedisError::from(std::io::Error::from(std::io::ErrorKind::ConnectionReset));
        assert!(should_retry_poll_error(false, &io_err));
        assert!(!should_retry_poll_error(true, &io_err));

        let response_err = redis::RedisError::from((
            redis::ErrorKind::ResponseError,
            "WRONGTYPE",
            "Operation against a key holding the wrong kind of value".to_owned(),
        ));
        assert!(!should_retry_poll_error(false, &response_err));
        assert!(!should_retry_poll_error(true, &response_err));
    }

    #[tokio::test]
    async fn real_redis_poll_retries_once_on_transient_timeout_only_when_not_clearing() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let redis_url =
            std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6380/".to_owned());
        let direct_client = redis::Client::open(redis_url.as_str()).expect("direct redis client");
        let mut direct_redis = ConnectionManager::new_with_config(
            direct_client,
            ConnectionManagerConfig::new()
                .set_connection_timeout(Duration::from_secs(2))
                .set_response_timeout(Duration::from_secs(2)),
        )
        .await
        .expect("connect to real Redis on 127.0.0.1:6380");

        let upstream_target = redis_url
            .strip_prefix("redis://")
            .unwrap_or("127.0.0.1:6380/")
            .split('/')
            .next()
            .unwrap_or("127.0.0.1:6380")
            .to_owned();

        let project_id = Uuid::new_v4().to_string();
        let channel = "retry_timeout_test";
        let (list_key, count_key) = super::redis_keys(&project_id, channel);
        let _: () = redis::cmd("DEL")
            .arg(&list_key)
            .arg(&count_key)
            .query_async(&mut direct_redis)
            .await
            .expect("cleanup before");

        let seed_payload = r#"{"receivedAtMs":1,"payload":{"sensor":"T1","value":77}}"#;
        let _: () = redis::pipe()
            .atomic()
            .cmd("RPUSH")
            .arg(&list_key)
            .arg(seed_payload)
            .ignore()
            .cmd("INCR")
            .arg(&count_key)
            .ignore()
            .query_async(&mut direct_redis)
            .await
            .expect("seed real redis webhook event");

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind local tcp proxy");
        let proxy_addr = listener.local_addr().expect("proxy local addr");

        let lrange_attempts = Arc::new(AtomicUsize::new(0));
        let attempts_bg = Arc::clone(&lrange_attempts);

        let proxy_task = tokio::spawn(async move {
            while let Ok((client_stream, _)) = listener.accept().await {
                let upstream_addr = upstream_target.clone();
                let attempts = Arc::clone(&attempts_bg);
                tokio::spawn(async move {
                    let Ok(upstream_stream) = tokio::net::TcpStream::connect(&upstream_addr).await
                    else {
                        return;
                    };
                    let (mut cr, mut cw) = client_stream.into_split();
                    let (mut ur, mut uw) = upstream_stream.into_split();

                    let s2c = tokio::spawn(async move {
                        let _ = tokio::io::copy(&mut ur, &mut cw).await;
                    });
                    let c2s = tokio::spawn(async move {
                        let mut buf = [0_u8; 4096];
                        while let Ok(n) = cr.read(&mut buf).await {
                            if n == 0 {
                                break;
                            }
                            let chunk = &buf[..n];
                            if chunk.windows(6).any(|w| w == b"LRANGE") {
                                let attempt = attempts.fetch_add(1, Ordering::SeqCst) + 1;
                                if attempt == 1 {
                                    tokio::time::sleep(Duration::from_millis(320)).await;
                                }
                            }
                            if uw.write_all(chunk).await.is_err() {
                                break;
                            }
                        }
                    });
                    let _ = tokio::join!(s2c, c2s);
                });
            }
        });

        let proxy_client =
            redis::Client::open(format!("redis://{proxy_addr}/")).expect("proxy redis client");
        let proxy_redis = ConnectionManager::new_with_config(
            proxy_client,
            ConnectionManagerConfig::new()
                .set_connection_timeout(Duration::from_secs(2))
                .set_response_timeout(Duration::from_millis(250)),
        )
        .await
        .expect("connect to proxy redis");

        let mysql = MySqlPoolOptions::new()
            .connect_lazy("mysql://digitaltwin:digitaltwin-local@127.0.0.1:3307/digitaltwin")
            .expect("lazy mysql");
        let storage = ObjectStore::from_env(PathBuf::from(".")).expect("s3");
        let multipart =
            crate::project_files::MultipartUploadStore::new(storage.local_fallback_root());
        let state = AppState {
            mysql,
            redis: proxy_redis,
            storage,
            multipart,
            auth: crate::auth::AuthConfig::for_test(),
            templates: Arc::from(Vec::new()),
            data_proxy: DataProxyConfig::default(),
            data_db: DataDbConfig::default(),
            publish_dir: PathBuf::from("."),
            realtime: crate::realtime::RealtimeHub::for_test(),
        };

        // 1. clear=false hits timeout on attempt 1 (180ms > 120ms), retries once, and succeeds
        let dtdf_bytes = super::poll_buffer_to_dtdf(&state, &project_id, channel, false, 100)
            .await
            .expect("read-only poll should recover on retry");
        assert_eq!(lrange_attempts.load(Ordering::SeqCst), 2);
        let env = df_wire::root_as_data_feed_envelope_with_opts(
            &scene::dtdf_verifier_options(),
            &dtdf_bytes,
        )
        .expect("valid DTDF");
        let pr = env.webhook_poll_response().expect("poll response");
        assert_eq!(pr.total_received(), 1);
        assert_eq!(pr.events().expect("events").len(), 1);

        // 2. clear=true hits timeout on attempt 1 and MUST NOT retry
        lrange_attempts.store(0, Ordering::SeqCst);
        let clear_err = super::poll_buffer_to_dtdf(&state, &project_id, channel, true, 100)
            .await
            .expect_err("clear=true must not blind-retry on timeout");
        assert!(matches!(clear_err, crate::error::ApiError::BadGateway(_)));
        assert_eq!(lrange_attempts.load(Ordering::SeqCst), 1);

        drop(state);
        proxy_task.abort();
        let _: () = redis::cmd("DEL")
            .arg(&list_key)
            .arg(&count_key)
            .query_async(&mut direct_redis)
            .await
            .expect("cleanup after");
    }
}
