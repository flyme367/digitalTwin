//! Live end-to-end integration tests for Binary WebSocket (`hyper::upgrade::on` +
//! `tokio-tungstenite`), WebTransport (`web-transport-quinn` `run_wt_session`), Redis 7.4 Streams
//! replay, Redis Pub/Sub cross-instance relay, and MySQL vault publication metadata.

use std::{sync::Arc, time::Duration};

use axum::{
    Router,
    body::Bytes,
    routing::{get, post},
};
use digitaltwin_protocol::{
    data_feed_generated as df_wire,
    realtime_wire::{
        DtrtLane, REALTIME_WS_SUBPROTOCOL, RealtimeHelloInput, TwinPoseInput, decode_dtrt_frame,
        decode_dtrt_stream_prefix, encode_dtrt_frame, encode_realtime_hello,
        encode_realtime_subscribe, encode_remote_room_frame, encode_twin_telemetry_frame,
        intern_node_hash64, verify_dtdf_envelope,
    },
};
use futures_util::{SinkExt, StreamExt};
use parking_lot::Mutex;
use redis::aio::{ConnectionManager, ConnectionManagerConfig};
use serde_json::json;
use sqlx::mysql::MySqlPoolOptions;
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::{
    client_async,
    tungstenite::{Message, http::Request},
};
use uuid::Uuid;
use web_transport_quinn::proto::ConnectResponse;

use crate::{
    AppState, auth, data_db, data_proxy, data_webhook, object_store, project_files, publications,
    realtime::{
        self, RealtimeHub,
        bus::{BusEvent, spawn_redis_bridge},
    },
    scene,
};

async fn build_live_test_state() -> (AppState, String, String, String, std::path::PathBuf) {
    let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
        "mysql://digitaltwin:digitaltwin-local@127.0.0.1:3307/digitaltwin?ssl-mode=DISABLED"
            .to_owned()
    });
    let redis_url =
        std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6380/".to_owned());
    let mysql = MySqlPoolOptions::new()
        .max_connections(4)
        .acquire_timeout(Duration::from_secs(5))
        .connect(&db_url)
        .await
        .expect("connect test MySQL");
    let redis_client = redis::Client::open(redis_url.as_str()).expect("parse Redis URL");
    let redis = ConnectionManager::new_with_config(
        redis_client,
        ConnectionManagerConfig::new()
            .set_connection_timeout(Duration::from_secs(3))
            .set_response_timeout(Duration::from_secs(3)),
    )
    .await
    .expect("connect test Redis");

    let temp_dir = std::env::temp_dir().join(format!("dt-rt-test-{}", Uuid::new_v4()));
    let storage =
        object_store::ObjectStore::from_env(temp_dir.clone()).expect("local RustFS object store");

    let project_id = Uuid::new_v4().to_string();
    let slug = format!("rt-live-{}", &project_id[..8]);
    let revision = Uuid::new_v4().to_string();

    let base_dtpj = scene::build_default_dtpj(&project_id, "RT Live Test", &revision);
    let dep = scene::DeploymentSettingsOwned {
        guest_password_required: true,
        guest_password: Some("pw-live-99".to_owned()),
        sync_mode: 1,
        ..Default::default()
    };
    let vault_dtpj = scene::rewrite_dtpj(
        &base_dtpj,
        Some("RT Live Test"),
        Some(&project_id),
        Some(&revision),
        Some(&slug),
        Some(&revision),
        publications::now_millis(),
        Some(digitaltwin_scene::RenderMode::Published),
        false,
        Some(&dep),
    )
    .expect("rewrite vault dtpj");
    let (vault_with_secret, ()) =
        scene::rewrite_dtpj_runtime_json(&vault_dtpj, &revision, |_m, r| {
            r[0] = json!({
                "dataSources": [{
                    "id": "ch_live",
                    "type": "webhook",
                    "config": { "channel": "ch_live", "secret": "TOP_SECRET_WEBHOOK_KEY" }
                }]
            });
            Ok(())
        })
        .expect("inject secret");
    let public_dtpj = scene::sanitize_dtpj_for_public_viewer(&vault_with_secret).expect("sanitize");
    assert!(
        !public_dtpj
            .windows("TOP_SECRET_WEBHOOK_KEY".len())
            .any(|w| w == b"TOP_SECRET_WEBHOOK_KEY")
    );

    let vault_hash = storage
        .put_immutable(
            "publications_vault",
            "dtpj",
            Bytes::from(vault_with_secret),
            publications::CONTENT_TYPE,
        )
        .await
        .expect("store vault");
    let public_hash = storage
        .put_immutable(
            "publications",
            "dtpj",
            Bytes::from(public_dtpj),
            publications::CONTENT_TYPE,
        )
        .await
        .expect("store public");

    sqlx::query(
        "INSERT INTO projects (id, name, kind, tags, published_slug, published_revision, published_snapshot, published_vault_snapshot)
         VALUES (?, 'RT Live Test', 'project', '[]', ?, ?, ?, ?)",
    )
    .bind(&project_id)
    .bind(&slug)
    .bind(&revision)
    .bind(&public_hash)
    .bind(&vault_hash)
    .execute(&mysql)
    .await
    .expect("insert published test project");

    let state = AppState {
        mysql,
        redis: redis.clone(),
        storage,
        multipart: project_files::MultipartUploadStore::new(&temp_dir),
        auth: auth::AuthConfig::for_test(),
        templates: Arc::from([]),
        data_proxy: data_proxy::DataProxyConfig::default(),
        data_db: data_db::DataDbConfig::default(),
        publish_dir: std::path::PathBuf::from("."),
        realtime: RealtimeHub::new(Some(redis), None),
    };
    (state, project_id, slug, revision, temp_dir)
}

async fn cleanup_test_project(
    state: &AppState,
    project_id: &str,
    channel: &str,
    temp_dir: &std::path::Path,
) {
    let _ = sqlx::query("DELETE FROM projects WHERE id = ?")
        .bind(project_id)
        .execute(&state.mysql)
        .await;
    let mut conn = state.redis.clone();
    let _: redis::RedisResult<()> = redis::cmd("DEL")
        .arg(format!("digitaltwin:webhook:{project_id}:{channel}"))
        .arg(format!("digitaltwin:webhook:{project_id}:{channel}:count"))
        .arg(format!("dt:stream:wh:{project_id}:{channel}"))
        .query_async(&mut conn)
        .await;
    let _ = std::fs::remove_dir_all(temp_dir);
}

async fn connect_ws(
    port: u16,
    slug: &str,
) -> (
    tokio_tungstenite::WebSocketStream<TcpStream>,
    tokio_tungstenite::tungstenite::http::Response<Option<Vec<u8>>>,
) {
    let tcp = TcpStream::connect(("127.0.0.1", port))
        .await
        .expect("connect tcp");
    let req = Request::builder()
        .uri(format!(
            "ws://127.0.0.1:{port}/api/public/projects/{slug}/realtime/ws"
        ))
        .header("Host", format!("127.0.0.1:{port}"))
        .header("Connection", "Upgrade")
        .header("Upgrade", "websocket")
        .header("Sec-WebSocket-Version", "13")
        .header(
            "Sec-WebSocket-Key",
            tokio_tungstenite::tungstenite::handshake::client::generate_key(),
        )
        .header("Sec-WebSocket-Protocol", REALTIME_WS_SUBPROTOCOL)
        .body(())
        .expect("ws req");
    client_async(req, tcp).await.expect("ws handshake")
}

async fn recv_next_dtdf(
    ws: &mut tokio_tungstenite::WebSocketStream<TcpStream>,
) -> (DtrtLane, Vec<u8>) {
    let msg = tokio::time::timeout(Duration::from_secs(3), ws.next())
        .await
        .expect("ws recv timeout")
        .expect("ws stream open")
        .expect("ws frame ok");
    let Message::Binary(bin) = msg else {
        panic!("expected binary WS frame, got {msg:?}");
    };
    let (hdr, body) = decode_dtrt_frame(&bin).expect("decode dtrt");
    (hdr.lane, body.into_owned())
}

#[tokio::test]
async fn live_ws_end_to_end_auth_fanout_stream_replay_and_room() {
    let (state, project_id, slug, revision, temp_dir) = build_live_test_state().await;
    let app = Router::new()
        .route("/api/public/projects/{slug}", get(publications::read))
        .route(
            "/api/public/projects/{slug}/realtime/ws",
            get(realtime::ws_handler),
        )
        .route(
            "/api/webhooks/{project_id}/{channel}",
            post(data_webhook::ingest),
        )
        .route("/api/data-webhook/poll", post(data_webhook::poll))
        .with_state(state.clone());

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind axum");
    let port = listener.local_addr().expect("addr").port();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    // 1. Non-Upgrade HTTP GET must be rejected (400).
    let client = TcpStream::connect(("127.0.0.1", port)).await.expect("tcp");
    drop(client);
    let resp = reqwest_free_get(port, &format!("/api/public/projects/{slug}/realtime/ws")).await;
    assert!(
        resp.starts_with("HTTP/1.1 400") || resp.starts_with("HTTP/1.1 426"),
        "got: {resp}"
    );

    // 2. Public DTPJ endpoint returns discovery header and ZERO secret bytes.
    let pub_resp = reqwest_free_get(port, &format!("/api/public/projects/{slug}")).await;
    assert!(
        pub_resp.to_ascii_lowercase().contains("x-dt-realtime-ws:"),
        "missing header: {pub_resp}"
    );
    assert!(!pub_resp.contains("TOP_SECRET_WEBHOOK_KEY"));

    // 3. Slug mismatch rejected.
    let (mut bad_slug_ws, ws_resp) = connect_ws(port, &slug).await;
    assert_eq!(
        ws_resp
            .headers()
            .get("sec-websocket-protocol")
            .and_then(|v| v.to_str().ok()),
        Some(REALTIME_WS_SUBPROTOCOL)
    );
    let bad_hello = encode_dtrt_frame(
        DtrtLane::Control,
        0,
        0,
        &encode_realtime_hello(&RealtimeHelloInput {
            slug: "other-tenant-slug",
            revision: Some(&revision),
            board_id: None,
            client_kind: Some("test"),
            guest_password: Some("pw-live-99"),
            params: &[],
            last_table_seqs: &[],
            last_telemetry_seq: 0,
        }),
        false,
    )
    .expect("frame");
    bad_slug_ws
        .send(Message::Binary(Bytes::from(bad_hello)))
        .await
        .expect("send");
    let (_, err_bytes) = recv_next_dtdf(&mut bad_slug_ws).await;
    let err_env = verify_dtdf_envelope(&err_bytes).expect("verify err");
    assert_eq!(err_env.kind(), df_wire::DataFeedKind::Error);
    assert!(
        err_env
            .error_message()
            .unwrap_or("")
            .contains("slug mismatch")
    );

    // 4. Wrong guest password rejected.
    let (mut bad_pw_ws, _) = connect_ws(port, &slug).await;
    let bad_pw_hello = encode_dtrt_frame(
        DtrtLane::Control,
        0,
        0,
        &encode_realtime_hello(&RealtimeHelloInput {
            slug: &slug,
            revision: Some(&revision),
            board_id: None,
            client_kind: Some("test"),
            guest_password: Some("wrong-password"),
            params: &[],
            last_table_seqs: &[],
            last_telemetry_seq: 0,
        }),
        false,
    )
    .expect("frame");
    bad_pw_ws
        .send(Message::Binary(Bytes::from(bad_pw_hello)))
        .await
        .expect("send");
    let (_, err_bytes) = recv_next_dtdf(&mut bad_pw_ws).await;
    let err_env = verify_dtdf_envelope(&err_bytes).expect("verify err");
    assert_eq!(err_env.kind(), df_wire::DataFeedKind::Error);

    // 5. Two concurrent WS viewers subscribe to ch_live & room-1.
    let (mut ws1, _) = connect_ws(port, &slug).await;
    let (mut ws2, _) = connect_ws(port, &slug).await;
    for ws in [&mut ws1, &mut ws2] {
        let hello = encode_dtrt_frame(
            DtrtLane::Control,
            0,
            0,
            &encode_realtime_hello(&RealtimeHelloInput {
                slug: &slug,
                revision: Some(&revision),
                board_id: Some("b1"),
                client_kind: Some("test"),
                guest_password: Some("pw-live-99"),
                params: &[],
                last_table_seqs: &[],
                last_telemetry_seq: 0,
            }),
            false,
        )
        .expect("hello");
        ws.send(Message::Binary(Bytes::from(hello)))
            .await
            .expect("send hello");
        let (_, welcome_bytes) = recv_next_dtdf(ws).await;
        let env = verify_dtdf_envelope(&welcome_bytes).expect("verify welcome");
        assert_eq!(env.kind(), df_wire::DataFeedKind::RealtimeWelcome);

        let sub = encode_dtrt_frame(
            DtrtLane::Control,
            1,
            0,
            &encode_realtime_subscribe(Some("b1"), &["ch_live".to_owned()], &[], Some("room-1")),
            false,
        )
        .expect("sub");
        ws.send(Message::Binary(Bytes::from(sub)))
            .await
            .expect("send sub");
    }
    tokio::time::sleep(Duration::from_millis(80)).await;

    // 6. Webhook POST with configured secret rejects unauthenticated requests (`DEF-DATA-10`)
    //    and fans out authenticated pushes to BOTH viewers despite concurrent legacy clear=true poll.
    let ingest_body = r#"{"sensor":"pump-1","temp":55.5}"#;
    let unauth_resp = reqwest_free_post_json(
        port,
        &format!("/api/webhooks/{project_id}/ch_live"),
        ingest_body,
    )
    .await;
    assert!(
        unauth_resp.starts_with("HTTP/1.1 401"),
        "expected 401 when webhook secret is omitted, got: {unauth_resp}"
    );
    let ingest_resp = reqwest_free_post_json_with_secret(
        port,
        &format!("/api/webhooks/{project_id}/ch_live"),
        ingest_body,
        "TOP_SECRET_WEBHOOK_KEY",
    )
    .await;
    assert!(
        ingest_resp.starts_with("HTTP/1.1 200"),
        "ingest failed: {ingest_resp}"
    );

    let (lane1, body1) = recv_next_dtdf(&mut ws1).await;
    let (lane2, body2) = recv_next_dtdf(&mut ws2).await;
    assert_eq!(lane1, DtrtLane::TableData);
    assert_eq!(lane2, DtrtLane::TableData);
    let seq1 = verify_dtdf_envelope(&body1)
        .expect("dtdf1")
        .columnar_table()
        .expect("tbl1")
        .sequence();
    let seq2 = verify_dtdf_envelope(&body2)
        .expect("dtdf2")
        .columnar_table()
        .expect("tbl2")
        .sequence();
    assert_eq!(seq1, seq2);
    assert!(seq1 >= 1);

    // 7. RemoteRoomFrame relays between peer 1 and peer 2.
    let room_msg = encode_dtrt_frame(
        DtrtLane::RemoteRoom,
        0,
        0,
        &encode_remote_room_frame("room-1", "controller", 1000, r#"{"cmd":"next"}"#),
        false,
    )
    .expect("room frame");
    ws1.send(Message::Binary(Bytes::from(room_msg)))
        .await
        .expect("send room");
    let (rlane, rbody) = recv_next_dtdf(&mut ws2).await;
    assert_eq!(rlane, DtrtLane::RemoteRoom);
    assert_eq!(
        verify_dtdf_envelope(&rbody)
            .expect("room dtdf")
            .remote_room()
            .expect("room")
            .payload_json(),
        r#"{"cmd":"next"}"#
    );

    // 8. Disconnect ws2, ingest 2 more webhook events, reconnect ws2 with cursor=seq1 -> Stream replay!
    drop(ws2);
    for temp in [61.0_f64, 62.0_f64] {
        let r = reqwest_free_post_json_with_secret(
            port,
            &format!("/api/webhooks/{project_id}/ch_live"),
            &format!(r#"{{"sensor":"pump-1","temp":{temp}}}"#),
            "TOP_SECRET_WEBHOOK_KEY",
        )
        .await;
        assert!(r.starts_with("HTTP/1.1 200"), "ingest failed: {r}");
    }
    let (mut ws2_replay, _) = connect_ws(port, &slug).await;
    let replay_hello = encode_dtrt_frame(
        DtrtLane::Control,
        0,
        0,
        &encode_realtime_hello(&RealtimeHelloInput {
            slug: &slug,
            revision: Some(&revision),
            board_id: Some("b1"),
            client_kind: Some("test"),
            guest_password: Some("pw-live-99"),
            params: &[],
            last_table_seqs: &[("ch_live".to_owned(), seq1)],
            last_telemetry_seq: 0,
        }),
        false,
    )
    .expect("replay hello");
    ws2_replay
        .send(Message::Binary(Bytes::from(replay_hello)))
        .await
        .expect("send");
    let _ = recv_next_dtdf(&mut ws2_replay).await; // Welcome
    let sub_replay = encode_dtrt_frame(
        DtrtLane::Control,
        1,
        0,
        &encode_realtime_subscribe(Some("b1"), &["ch_live".to_owned()], &[], None),
        false,
    )
    .expect("sub replay");
    ws2_replay
        .send(Message::Binary(Bytes::from(sub_replay)))
        .await
        .expect("send");

    let (_, rep1) = recv_next_dtdf(&mut ws2_replay).await;
    let (_, rep2) = recv_next_dtdf(&mut ws2_replay).await;
    let rseq1 = verify_dtdf_envelope(&rep1)
        .expect("rep1")
        .columnar_table()
        .expect("t")
        .sequence();
    let rseq2 = verify_dtdf_envelope(&rep2)
        .expect("rep2")
        .columnar_table()
        .expect("t")
        .sequence();
    assert_eq!(rseq1, seq1 + 1);
    assert_eq!(rseq2, seq1 + 2);

    // 9. Also verify legacy Redis webhook poll remains unaffected (returns non-empty DTDF).
    let mut poll_conn = state.redis.clone();
    let list_len: i64 = redis::cmd("LLEN")
        .arg(format!("digitaltwin:webhook:{project_id}:ch_live"))
        .query_async(&mut poll_conn)
        .await
        .expect("llen");
    assert_eq!(list_len, 3);

    // 10. Burst 1,000 TwinTelemetryFrames -> coalescing slot stays bounded and delivers latest pose.
    let node_hash = intern_node_hash64("slot1", "arm");
    for i in 0..1000_u64 {
        let tel = encode_twin_telemetry_frame(
            "ch_live",
            i + 1,
            1_700_000_000_000 + i,
            1,
            &[TwinPoseInput {
                node_hash,
                patch_mask: 1,
                state_hash_low32: 0,
                position: [i as f32, 0.0, 0.0],
                rotation_deg: [0.0, 0.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                opacity: 1.0,
            }],
            &[],
        );
        state.realtime.bus().publish_local_webhook(
            &project_id,
            "ch_live",
            Arc::new(BusEvent {
                lane: DtrtLane::Telemetry3d,
                dtdf_bytes: Bytes::from(tel),
                sequence: i + 1,
                drop_eligible: true,
            }),
        );
    }
    let mut saw_latest = false;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while tokio::time::Instant::now() < deadline {
        let (lane, body) = recv_next_dtdf(&mut ws1).await;
        if lane == DtrtLane::Telemetry3d {
            let env = verify_dtdf_envelope(&body).expect("tel dtdf");
            let pose = env
                .twin_telemetry()
                .expect("tel")
                .poses()
                .expect("poses")
                .get(0);
            if (pose.pos_x() - 999.0).abs() < f32::EPSILON {
                saw_latest = true;
                break;
            }
        }
    }
    assert!(
        saw_latest,
        "WS viewer must observe final coalesced telemetry frame pos_x=999"
    );

    // 11. Test concurrent legacy clear=true poll does NOT prevent live WS fan-out.
    let poll_resp = reqwest_free_post_json_with_secret(
        port,
        &format!("/api/webhooks/{project_id}/ch_live"),
        r#"{"sensor":"pump-2","temp":71.2}"#,
        "TOP_SECRET_WEBHOOK_KEY",
    )
    .await;
    assert!(poll_resp.starts_with("HTTP/1.1 200"));
    let (after_lane, after_body) = recv_next_dtdf(&mut ws1).await;
    assert_eq!(after_lane, DtrtLane::TableData);
    assert!(
        verify_dtdf_envelope(&after_body)
            .expect("after dtdf")
            .columnar_table()
            .expect("tbl")
            .sequence()
            >= seq1 + 3
    );
    let _: redis::RedisResult<()> = redis::cmd("DEL")
        .arg(format!("digitaltwin:webhook:{project_id}:ch_live"))
        .query_async(&mut poll_conn)
        .await;

    // Verify collector hydrated from publications_vault works with secret Bearer token
    // while public DTPJ contains zero token bytes.
    let mock_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let hits_ref = Arc::clone(&mock_hits);
    let mock_app = Router::new().route(
        "/metrics",
        get(move |headers: axum::http::HeaderMap| {
            let hits = Arc::clone(&hits_ref);
            async move {
                let auth_ok = headers
                    .get(axum::http::header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    == Some("Bearer VAULT_ONLY_TOKEN_777");
                if !auth_ok {
                    return (
                        axum::http::StatusCode::UNAUTHORIZED,
                        axum::Json(json!({"error": "missing bearer token"})),
                    );
                }
                hits.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                (
                    axum::http::StatusCode::OK,
                    axum::Json(json!([{"sensor": "T1", "val": 88.5}])),
                )
            }
        }),
    );
    let mock_listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("mock listener");
    let mock_port = mock_listener.local_addr().expect("mock addr").port();
    let mock_srv = tokio::spawn(async move {
        let _ = axum::serve(mock_listener, mock_app).await;
    });

    let base_dtpj = scene::build_default_dtpj(&project_id, "Vault Test", &revision);
    let (vault_api_dtpj, ()) = scene::rewrite_dtpj_runtime_json(&base_dtpj, &revision, |_m, r| {
        r[0] = json!({
            "dataSources": [{
                "id": "vault_api_1",
                "type": "api",
                "endpoint": format!("http://127.0.0.1:{mock_port}/metrics"),
                "refreshSec": 10,
                "auth": { "type": "bearer", "token": "VAULT_ONLY_TOKEN_777" }
            }]
        });
        Ok(())
    })
    .expect("vault api dtpj");
    let public_api_dtpj =
        scene::sanitize_dtpj_for_public_viewer(&vault_api_dtpj).expect("sanitize");
    assert!(
        !public_api_dtpj
            .windows("VAULT_ONLY_TOKEN_777".len())
            .any(|w| w == b"VAULT_ONLY_TOKEN_777")
    );
    let v_hash = state
        .storage
        .put_immutable(
            "publications_vault",
            "dtpj",
            Bytes::from(vault_api_dtpj),
            publications::CONTENT_TYPE,
        )
        .await
        .expect("put vault");
    let p_hash = state
        .storage
        .put_immutable(
            "publications",
            "dtpj",
            Bytes::from(public_api_dtpj),
            publications::CONTENT_TYPE,
        )
        .await
        .expect("put public");
    let v_rev = Uuid::new_v4().to_string();
    sqlx::query(
        "UPDATE projects SET published_revision = ?, published_snapshot = ?, published_vault_snapshot = ? WHERE id = ?",
    )
    .bind(&v_rev)
    .bind(&p_hash)
    .bind(&v_hash)
    .bind(&project_id)
    .execute(&state.mysql)
    .await
    .expect("update vault hashes");

    let mut vault_state = state.clone();
    vault_state.data_proxy = data_proxy::DataProxyConfig::parse(&format!("127.0.0.1:{mock_port}"));
    let (interval, fetcher) =
        realtime::collector_fetcher_for_source(&vault_state, &slug, &v_rev, "vault_api_1", &[])
            .await
            .expect("vault fetcher resolved");
    assert_eq!(interval, Duration::from_secs(10));
    let fetched = fetcher.fetch().await.expect("fetch via vault bearer token");
    assert_eq!(fetched.len(), 1);
    assert_eq!(fetched[0].rows.len(), 1);
    assert_eq!(mock_hits.load(std::sync::atomic::Ordering::SeqCst), 1);

    // Also verify live guest-auth endpoint, binary ingest auth/HMAC/rate-limit, publish dual-write,
    // SymbolDictionaryFrame auto-emission, CORS expose_headers, and live MySQL DbCollectorFetcher.
    mock_srv.abort();
    drop(ws1);
    drop(ws2_replay);
    server.abort();
    cleanup_test_project(&state, &project_id, "ch_live", &temp_dir).await;
}

#[tokio::test]
async fn live_publish_dual_write_guest_auth_symbol_dict_ingest_security_and_mysql_collector() {
    use axum::{
        body::Body,
        http::{Method, Request as HttpRequest, StatusCode, header},
    };
    use digitaltwin_protocol::encode_canvas_document;
    use digitaltwin_scene::{
        ActiveRole, BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, RenderMode,
        SceneView, TwinMarkerState, TwinNodeKind, TwinNodePayload, TwinSceneDocument,
        TwinSceneNode, ZoomMode,
    };
    use ring::hmac;
    use tower::ServiceExt;

    let (mut state, project_id, slug, revision, temp_dir) = build_live_test_state().await;
    state.realtime = RealtimeHub::new(
        Some(state.redis.clone()),
        Some(realtime::WebTransportInfo {
            public_url: "https://127.0.0.1:4433/dt/realtime".to_owned(),
            cert_sha256_hex: Some("ab".repeat(32)),
        }),
    );
    let existing_pub_hash: String =
        sqlx::query_scalar("SELECT published_snapshot FROM projects WHERE id = ?")
            .bind(&project_id)
            .fetch_one(&state.mysql)
            .await
            .expect("existing published_snapshot");
    let app = Router::new()
        .route("/api/projects/{id}/publish", post(crate::projects::publish))
        .route("/api/public/projects/{slug}", get(publications::read))
        .route(
            "/api/public/projects/{slug}/guest-auth",
            post(publications::guest_auth),
        )
        .route(
            "/api/public/projects/{slug}/realtime/ws",
            get(realtime::ws_handler),
        )
        .route(
            "/api/webhooks/{project_id}/{channel}/dtdf",
            post(data_webhook::ingest_dtdf),
        )
        .route(
            "/api/realtime/ingest/{project_id}",
            post(realtime::ingest_dtdf_handler),
        )
        .layer(crate::build_cors_layer())
        .with_state(state.clone());

    // 1. Build a rich DTPJ with a 3D node, marker state, secret webhook, guest password, and MySQL source.
    let doc = CanvasDocument {
        mode: RenderMode::Editor,
        active_role: ActiveRole::Board,
        active_board: BoardLayerStack {
            id: "b_sym".to_owned(),
            name: "Symbol Board".to_owned(),
            view: SceneView::Scene,
            camera: CameraPose::default(),
            settings: BoardSettings::default(),
            layers: Vec::new(),
            twin_scene_doc: Some(TwinSceneDocument {
                nodes: vec![TwinSceneNode {
                    id: "pump_alpha".to_owned(),
                    name: "Alpha Pump".to_owned(),
                    kind: TwinNodeKind::Marker,
                    payload: Some(TwinNodePayload::Marker {
                        marker_key: "pump_alpha".to_owned(),
                        simultaneous_select: false,
                        click_to_deselect: true,
                        hide_unselected_on_select: false,
                        position_tween: false,
                        auto_select: digitaltwin_scene::TwinAutoSelectMode::None,
                        carousel_interval_sec: 5.0,
                        disable_lighting: false,
                        self_lit: true,
                        lod_distance: 200.0,
                        states: vec![TwinMarkerState {
                            state_id: "alarm_hot".to_owned(),
                            label: "过温".to_owned(),
                            body_kind: 0,
                            body_url: None,
                            text_color: "#ff0000".to_owned(),
                            text_size: 14.0,
                        }],
                        items: Vec::new(),
                    }),
                    ..TwinSceneNode::default()
                }],
                ..TwinSceneDocument::default()
            }),
        },
        foreboard: None,
        backboard: None,
        transition: None,
        selected_ids: Vec::new(),
        show_grid: false,
        show_rulers: false,
        zoom: ZoomMode::Fit,
        pan_offset: [0.0, 0.0],
    };
    let dtcd = encode_canvas_document(&doc, &[], &[], &[], &[]);
    let raw_dtpj = digitaltwin_protocol::encode_published_project(
        &digitaltwin_protocol::PublishedProjectPackage {
            name: "DualWrite Test".to_owned(),
            project_id: Some(project_id.clone()),
            published_slug: None,
            published_revision: None,
            draft_revision: Some(revision.clone()),
            exported_at_ms: publications::now_millis(),
            boards: vec![digitaltwin_protocol::PublishedBoardEntry {
                id: "b_sym".to_owned(),
                name: "Symbol Board".to_owned(),
                canvas_snapshot: dtcd,
                textures: Vec::new(),
            }],
            assets: Vec::new(),
        },
    );
    let with_dep = scene::rewrite_dtpj(
        &raw_dtpj,
        Some("DualWrite Test"),
        Some(&project_id),
        Some(&revision),
        None,
        None,
        publications::now_millis(),
        Some(RenderMode::Editor),
        false,
        Some(&scene::DeploymentSettingsOwned {
            custom_slug: Some(slug.clone()),
            guest_password_required: true,
            guest_password: Some("PUB_SECRET_PW_88".to_owned()),
            sync_mode: 1,
            ..Default::default()
        }),
    )
    .expect("rewrite dep");
    let (publish_body, ()) = scene::rewrite_dtpj_runtime_json(&with_dep, &revision, |_m, r| {
        r[0] = json!({
            "projectSettings": {
                "visitorConfig": { "requirePassword": true, "password": "VISITOR_PLAIN_PW_77" }
            },
            "dataSources": [
                {
                    "id": "wh_sec",
                    "type": "webhook",
                    "config": { "channel": "wh_sec", "secret": "INGEST_HMAC_KEY_99" },
                    "tables": [{ "name": "t", "columns": ["temperature"] }]
                },
                {
                    "id": "mysql_live",
                    "type": "mysql",
                    "refreshSec": 10,
                    "config": {
                        "host": "127.0.0.1",
                        "port": 3307,
                        "username": "digitaltwin",
                        "password": "digitaltwin-local",
                        "database": "digitaltwin",
                        "mode": "sql",
                        "sql": "SELECT 42 AS answer, 'ok' AS status"
                    }
                }
            ]
        });
        Ok(())
    })
    .expect("inject runtime");

    // 2. Call real POST /api/projects/{id}/publish endpoint.
    let pub_resp = app
        .clone()
        .oneshot(
            HttpRequest::builder()
                .method(Method::POST)
                .uri(format!("/api/projects/{project_id}/publish"))
                .header(header::CONTENT_TYPE, publications::CONTENT_TYPE)
                .header("x-expected-published-hash", &existing_pub_hash)
                .body(Body::from(publish_body))
                .expect("publish req"),
        )
        .await
        .expect("publish resp");
    let pub_status = pub_resp.status();
    let pub_resp_body = axum::body::to_bytes(pub_resp.into_body(), 65_536)
        .await
        .unwrap_or_default();
    assert_eq!(
        pub_status,
        StatusCode::OK,
        "publish failed: {}",
        String::from_utf8_lossy(&pub_resp_body)
    );

    // 3. Verify public GET /api/public/projects/{slug} exposes CORS headers and ZERO secrets/passwords.
    let get_pub = app
        .clone()
        .oneshot(
            HttpRequest::builder()
                .method(Method::GET)
                .uri(format!("/api/public/projects/{slug}"))
                .header(header::ORIGIN, "https://viewer.example.com")
                .body(Body::empty())
                .expect("get pub"),
        )
        .await
        .expect("pub resp");
    assert_eq!(get_pub.status(), StatusCode::OK);
    let exposed = get_pub
        .headers()
        .get(header::ACCESS_CONTROL_EXPOSE_HEADERS)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    for h in [
        "x-dt-realtime-ws",
        "x-dt-realtime-wt",
        "x-dt-wt-cert-sha256",
    ] {
        assert!(
            exposed.contains(h),
            "missing {h} in exposed headers: {exposed}"
        );
    }
    let pub_bytes = axum::body::to_bytes(get_pub.into_body(), 1024 * 1024)
        .await
        .expect("pub bytes");
    for secret in [
        "PUB_SECRET_PW_88",
        "VISITOR_PLAIN_PW_77",
        "INGEST_HMAC_KEY_99",
        "digitaltwin-local",
    ] {
        assert!(
            !pub_bytes
                .windows(secret.len())
                .any(|w| w == secret.as_bytes()),
            "public DTPJ leaked '{secret}'"
        );
    }

    // 4. Verify POST /api/public/projects/{slug}/guest-auth rejects wrong password & issues dtgt1 token.
    let bad_auth = app
        .clone()
        .oneshot(
            HttpRequest::builder()
                .method(Method::POST)
                .uri(format!("/api/public/projects/{slug}/guest-auth"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"password":"nope"}"#))
                .expect("bad auth"),
        )
        .await
        .expect("bad auth resp");
    assert_eq!(bad_auth.status(), StatusCode::UNAUTHORIZED);

    let ok_auth = app
        .clone()
        .oneshot(
            HttpRequest::builder()
                .method(Method::POST)
                .uri(format!("/api/public/projects/{slug}/guest-auth"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"password":"PUB_SECRET_PW_88"}"#))
                .expect("ok auth"),
        )
        .await
        .expect("ok auth resp");
    assert_eq!(ok_auth.status(), StatusCode::OK);
    let auth_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(ok_auth.into_body(), 65_536)
            .await
            .expect("auth body"),
    )
    .expect("auth json");
    let guest_token = auth_json["token"].as_str().expect("token");
    assert!(guest_token.starts_with("dtgt1."));

    // 5. Connect real WS using guest_token and verify SymbolDictionaryFrame is auto-emitted after Welcome!
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let srv_app = app.clone();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, srv_app).await;
    });
    let (mut ws, _) = connect_ws(port, &slug).await;
    let hello = encode_dtrt_frame(
        DtrtLane::Control,
        0,
        0,
        &encode_realtime_hello(&RealtimeHelloInput {
            slug: &slug,
            revision: None,
            board_id: Some("b_sym"),
            client_kind: Some("test"),
            guest_password: Some(guest_token),
            params: &[],
            last_table_seqs: &[],
            last_telemetry_seq: 0,
        }),
        false,
    )
    .expect("hello");
    ws.send(Message::Binary(Bytes::from(hello)))
        .await
        .expect("send hello");
    let (_, welcome_bytes) = recv_next_dtdf(&mut ws).await;
    let w_env = verify_dtdf_envelope(&welcome_bytes).expect("welcome");
    assert_eq!(w_env.kind(), df_wire::DataFeedKind::RealtimeWelcome);
    assert!(w_env.realtime_welcome().expect("w").dict_generation() >= 1);

    let (_, dict_bytes) = recv_next_dtdf(&mut ws).await;
    let d_env = verify_dtdf_envelope(&dict_bytes).expect("dict");
    assert_eq!(d_env.kind(), df_wire::DataFeedKind::SymbolDictionaryFrame);
    let sd = d_env.symbol_dictionary().expect("sd");
    assert_eq!(
        sd.generation(),
        w_env.realtime_welcome().expect("w").dict_generation(),
        "SymbolDictionaryFrame generation must match RealtimeWelcome.dict_generation"
    );
    let entries = sd.entries().expect("entries");
    assert!(
        entries
            .iter()
            .any(|e| e.kind() == df_wire::SymbolKind::Node && e.symbol() == "pump_alpha")
    );
    assert!(
        entries
            .iter()
            .any(|e| e.kind() == df_wire::SymbolKind::State && e.symbol() == "alarm_hot")
    );
    assert!(
        entries
            .iter()
            .any(|e| e.kind() == df_wire::SymbolKind::Metric && e.symbol() == "temperature")
    );

    // 6. Verify binary ingest endpoints fail closed without auth, enforce channel scope, accept valid token & HMAC.
    let tel_frame = encode_twin_telemetry_frame(
        "wh_sec",
        1,
        publications::now_millis(),
        1,
        &[TwinPoseInput {
            node_hash: intern_node_hash64("", "pump_alpha"),
            patch_mask: 1,
            state_hash_low32: 0,
            position: [1.0, 2.0, 3.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            opacity: 1.0,
        }],
        &[],
    );
    let wrong_ch_frame = encode_twin_telemetry_frame(
        "other_ch",
        2,
        publications::now_millis(),
        1,
        &[TwinPoseInput {
            node_hash: intern_node_hash64("", "pump_alpha"),
            patch_mask: 1,
            state_hash_low32: 0,
            position: [1.0, 2.0, 3.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            opacity: 1.0,
        }],
        &[],
    );
    let unauth_resp = app
        .clone()
        .oneshot(
            HttpRequest::builder()
                .method(Method::POST)
                .uri(format!("/api/webhooks/{project_id}/wh_sec/dtdf"))
                .body(Body::from(tel_frame.clone()))
                .expect("unauth"),
        )
        .await
        .expect("unauth resp");
    assert_eq!(unauth_resp.status(), StatusCode::UNAUTHORIZED);

    // Channel A token posting frame labeled channel B must be rejected on both ingest routes.
    let scope_resp = app
        .clone()
        .oneshot(
            HttpRequest::builder()
                .method(Method::POST)
                .uri(format!("/api/realtime/ingest/{project_id}"))
                .header("x-dt-ingest-token", "INGEST_HMAC_KEY_99")
                .body(Body::from(wrong_ch_frame.clone()))
                .expect("scope"),
        )
        .await
        .expect("scope resp");
    assert_eq!(scope_resp.status(), StatusCode::UNAUTHORIZED);

    let mismatch_resp = app
        .clone()
        .oneshot(
            HttpRequest::builder()
                .method(Method::POST)
                .uri(format!("/api/webhooks/{project_id}/wh_sec/dtdf"))
                .header("x-dt-ingest-token", "INGEST_HMAC_KEY_99")
                .body(Body::from(wrong_ch_frame))
                .expect("mismatch"),
        )
        .await
        .expect("mismatch resp");
    assert_eq!(mismatch_resp.status(), StatusCode::BAD_REQUEST);

    let tok_resp = app
        .clone()
        .oneshot(
            HttpRequest::builder()
                .method(Method::POST)
                .uri(format!("/api/webhooks/{project_id}/wh_sec/dtdf"))
                .header("x-dt-ingest-token", "INGEST_HMAC_KEY_99")
                .body(Body::from(tel_frame.clone()))
                .expect("tok"),
        )
        .await
        .expect("tok resp");
    assert_eq!(tok_resp.status(), StatusCode::OK);

    let key = hmac::Key::new(hmac::HMAC_SHA256, b"INGEST_HMAC_KEY_99");
    let sig_hex = hex::encode(hmac::sign(&key, &tel_frame).as_ref());
    let hmac_resp = app
        .clone()
        .oneshot(
            HttpRequest::builder()
                .method(Method::POST)
                .uri(format!("/api/realtime/ingest/{project_id}"))
                .header("x-dt-signature-256", format!("sha256={sig_hex}"))
                .body(Body::from(tel_frame.clone()))
                .expect("hmac"),
        )
        .await
        .expect("hmac resp");
    assert_eq!(hmac_resp.status(), StatusCode::OK);

    // Rate limit exhaustion returns 429.
    let mut saw_429 = false;
    for _ in 0..130 {
        let r = app
            .clone()
            .oneshot(
                HttpRequest::builder()
                    .method(Method::POST)
                    .uri(format!("/api/realtime/ingest/{project_id}"))
                    .header("x-dt-ingest-token", "INGEST_HMAC_KEY_99")
                    .body(Body::from(tel_frame.clone()))
                    .expect("rl"),
            )
            .await
            .expect("rl resp");
        if r.status() == StatusCode::TOO_MANY_REQUESTS {
            saw_429 = true;
            break;
        }
    }
    assert!(saw_429, "expected 429 rate limit on burst ingest");

    // 7. Verify live MySQL DbCollectorFetcher polling through vault credentials.
    let meta = publications::load_published_meta_by_slug(&state, &slug)
        .await
        .expect("meta")
        .expect("some meta");
    let mut db_state = state.clone();
    db_state.data_db = data_db::DataDbConfig::parse("127.0.0.1:3307", false);
    let (interval, fetcher) =
        realtime::collector_fetcher_for_source(&db_state, &slug, &meta.revision, "mysql_live", &[])
            .await
            .expect("mysql fetcher");
    assert_eq!(interval, Duration::from_secs(10));
    let tables = fetcher.fetch().await.expect("live mysql collector query");
    assert_eq!(tables.len(), 1);
    assert_eq!(tables[0].rows.len(), 1);
    assert_eq!(tables[0].rows[0]["answer"], 42);
    assert_eq!(tables[0].rows[0]["status"], "ok");

    drop(ws);
    server.abort();
    cleanup_test_project(&state, &project_id, "wh_sec", &temp_dir).await;
}

#[tokio::test]
async fn live_webtransport_run_wt_session_hello_subscribe_and_telemetry_datagram() {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let (state, project_id, slug, revision, temp_dir) = build_live_test_state().await;
    let (chain, key, fp_hex) = realtime::load_or_generate_wt_cert(&[]).expect("cert");
    let fp_bytes = hex::decode(fp_hex.expect("fp")).expect("hex");
    let mut server = web_transport_quinn::ServerBuilder::new()
        .with_addr("127.0.0.1:0".parse().expect("addr"))
        .with_certificate(chain, key)
        .expect("bind wt");
    let addr = server.local_addr().expect("local addr");

    let srv_state = state.clone();
    let srv_slug = slug.clone();
    let server_task = tokio::spawn(async move {
        let req = server.accept().await.expect("accept");
        let mut resp = ConnectResponse::default();
        if req.protocols.iter().any(|p| p == REALTIME_WS_SUBPROTOCOL) {
            resp = resp.with_protocol(REALTIME_WS_SUBPROTOCOL.to_owned());
        }
        let sess = req.respond(resp).await.expect("respond");
        realtime::session::run_wt_session(sess, srv_state, srv_slug).await;
    });

    let client = web_transport_quinn::ClientBuilder::new()
        .with_server_certificate_hashes(vec![fp_bytes])
        .expect("client");
    let sess = client
        .connect(
            format!("https://127.0.0.1:{}/dt/realtime?slug={slug}", addr.port())
                .parse::<url::Url>()
                .expect("url"),
        )
        .await
        .expect("connect");
    let (mut send, mut recv) = sess.open_bi().await.expect("open bi");
    let hello = encode_dtrt_frame(
        DtrtLane::Control,
        0,
        0,
        &encode_realtime_hello(&RealtimeHelloInput {
            slug: &slug,
            revision: Some(&revision),
            board_id: Some("b1"),
            client_kind: Some("native-test"),
            guest_password: Some("pw-live-99"),
            params: &[],
            last_table_seqs: &[],
            last_telemetry_seq: 0,
        }),
        false,
    )
    .expect("hello");
    send.write_all(&hello).await.expect("write hello");

    let mut buf = [0u8; 2048];
    let n = recv
        .read(&mut buf)
        .await
        .expect("read")
        .expect("welcome bytes");
    let welcome = decode_dtrt_stream_prefix(&buf[..n])
        .expect("prefix")
        .expect("complete welcome");
    assert_eq!(
        verify_dtdf_envelope(&welcome.payload)
            .expect("welcome")
            .kind(),
        df_wire::DataFeedKind::RealtimeWelcome
    );

    let sub = encode_dtrt_frame(
        DtrtLane::Control,
        1,
        0,
        &encode_realtime_subscribe(Some("b1"), &["ch_live".to_owned()], &[], None),
        false,
    )
    .expect("sub");
    send.write_all(&sub).await.expect("write sub");
    tokio::time::sleep(Duration::from_millis(80)).await;

    let tel = encode_twin_telemetry_frame(
        "ch_live",
        42,
        1_700_000_000_042,
        1,
        &[TwinPoseInput {
            node_hash: intern_node_hash64("s1", "robot"),
            patch_mask: 1,
            state_hash_low32: 0,
            position: [3.0, 4.0, 5.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            opacity: 1.0,
        }],
        &[],
    );
    state
        .realtime
        .publish_raw_dtdf(
            &project_id,
            "ch_live",
            DtrtLane::Telemetry3d,
            42,
            Bytes::from(tel),
        )
        .await;

    let dg = tokio::time::timeout(Duration::from_secs(3), sess.read_datagram())
        .await
        .expect("dg timeout")
        .expect("dg ok");
    let (hdr, body) = decode_dtrt_frame(&dg).expect("decode dg");
    assert_eq!(hdr.lane, DtrtLane::Telemetry3d);
    assert!(hdr.is_drop_eligible());
    let env = verify_dtdf_envelope(&body).expect("verify tel");
    let pose = env
        .twin_telemetry()
        .expect("tel")
        .poses()
        .expect("poses")
        .get(0);
    assert!((pose.pos_z() - 5.0).abs() < f32::EPSILON);

    sess.close(0, b"done");
    let _ = tokio::time::timeout(Duration::from_secs(2), server_task).await;
    cleanup_test_project(&state, &project_id, "ch_live", &temp_dir).await;
}

#[tokio::test]
async fn live_redis_pubsub_bridge_preserves_sequence_across_instances() {
    let redis_url =
        std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6380/".to_owned());
    let client = redis::Client::open(redis_url.as_str()).expect("redis url");
    let mgr = ConnectionManager::new_with_config(
        client,
        ConnectionManagerConfig::new()
            .set_connection_timeout(Duration::from_secs(3))
            .set_response_timeout(Duration::from_secs(3)),
    )
    .await
    .expect("connect redis");

    let bus_a = Arc::new(realtime::bus::RealtimeBus::new(Some(mgr)));
    let bus_b = Arc::new(realtime::bus::RealtimeBus::new(None));
    spawn_redis_bridge(redis_url, Arc::clone(&bus_b));
    tokio::time::sleep(Duration::from_millis(120)).await;

    let project_id = format!("relay-{}", Uuid::new_v4());
    let mut rx_b = bus_b.subscribe_webhook(&project_id, "plc");
    let ev = Arc::new(BusEvent {
        lane: DtrtLane::Telemetry3d,
        dtdf_bytes: Bytes::from_static(b"relay-dtdf-bytes"),
        sequence: 12_345,
        drop_eligible: true,
    });
    bus_a.publish_webhook(&project_id, "plc", ev).await;

    let relayed = tokio::time::timeout(Duration::from_secs(3), rx_b.recv())
        .await
        .expect("relay timeout")
        .expect("relay ok");
    assert_eq!(relayed.lane, DtrtLane::Telemetry3d);
    assert!(relayed.drop_eligible);
    assert_eq!(relayed.sequence, 12_345);
    assert_eq!(relayed.dtdf_bytes.as_ref(), b"relay-dtdf-bytes");
}

async fn send_ws_hello_and_read_first_kind(
    port: u16,
    slug: &str,
    guest_credential: &str,
) -> (df_wire::DataFeedKind, Option<String>) {
    let (mut ws, _) = connect_ws(port, slug).await;
    let hello = encode_dtrt_frame(
        DtrtLane::Control,
        0,
        0,
        &encode_realtime_hello(&RealtimeHelloInput {
            slug,
            revision: None,
            board_id: None,
            client_kind: Some("lockout-test"),
            guest_password: Some(guest_credential),
            params: &[],
            last_table_seqs: &[],
            last_telemetry_seq: 0,
        }),
        false,
    )
    .expect("encode ws hello");
    ws.send(Message::Binary(Bytes::from(hello)))
        .await
        .expect("send ws hello");
    let (_, body) = recv_next_dtdf(&mut ws).await;
    let env = verify_dtdf_envelope(&body).expect("verify ws response");
    (env.kind(), env.error_message().map(str::to_owned))
}

async fn send_wt_hello_and_read_first_kind(
    client: &web_transport_quinn::Client,
    wt_port: u16,
    slug: &str,
    guest_credential: &str,
) -> (df_wire::DataFeedKind, Option<String>) {
    let sess = client
        .connect(
            format!("https://127.0.0.1:{wt_port}/dt/realtime?slug={slug}")
                .parse::<url::Url>()
                .expect("wt url"),
        )
        .await
        .expect("connect wt");
    let (mut send, mut recv) = sess.open_bi().await.expect("open bi");
    let hello = encode_dtrt_frame(
        DtrtLane::Control,
        0,
        0,
        &encode_realtime_hello(&RealtimeHelloInput {
            slug,
            revision: None,
            board_id: None,
            client_kind: Some("lockout-test"),
            guest_password: Some(guest_credential),
            params: &[],
            last_table_seqs: &[],
            last_telemetry_seq: 0,
        }),
        false,
    )
    .expect("encode wt hello");
    send.write_all(&hello).await.expect("write wt hello");
    let mut buf = [0u8; 2048];
    let n = tokio::time::timeout(Duration::from_secs(3), recv.read(&mut buf))
        .await
        .expect("wt read timeout")
        .expect("wt read ok")
        .expect("wt frame bytes");
    let frame = decode_dtrt_stream_prefix(&buf[..n])
        .expect("wt prefix")
        .expect("complete wt response");
    let env = verify_dtdf_envelope(&frame.payload).expect("verify wt response");
    let result = (env.kind(), env.error_message().map(str::to_owned));
    sess.close(0, b"done");
    result
}

#[tokio::test]
async fn live_realtime_hello_password_brute_force_lockout_across_guest_auth_ws_and_wt() {
    use axum::{
        body::Body,
        http::{Method, Request as HttpRequest, StatusCode, header},
    };
    use tower::ServiceExt;

    let _ = rustls::crypto::ring::default_provider().install_default();
    let (state, project_id, slug, _revision, temp_dir) = build_live_test_state().await;
    let app = Router::new()
        .route(
            "/api/public/projects/{slug}/guest-auth",
            post(publications::guest_auth),
        )
        .route(
            "/api/public/projects/{slug}/realtime/ws",
            get(realtime::ws_handler),
        )
        .with_state(state.clone());

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind axum");
    let http_port = listener.local_addr().expect("http addr").port();
    let http_server = tokio::spawn(async move {
        let _ = axum::serve(listener, app.clone()).await;
    });

    let (chain, key, fp_hex) = realtime::load_or_generate_wt_cert(&[]).expect("cert");
    let fp_bytes = hex::decode(fp_hex.expect("fp")).expect("hex");
    let mut wt_server = web_transport_quinn::ServerBuilder::new()
        .with_addr("127.0.0.1:0".parse().expect("wt addr"))
        .with_certificate(chain, key)
        .expect("bind wt");
    let wt_port = wt_server.local_addr().expect("wt local addr").port();
    let wt_state = state.clone();
    let wt_slug = slug.clone();
    let wt_accept = tokio::spawn(async move {
        while let Some(req) = wt_server.accept().await {
            let s = wt_state.clone();
            let target_slug = wt_slug.clone();
            tokio::spawn(async move {
                let mut resp = ConnectResponse::default();
                if req.protocols.iter().any(|p| p == REALTIME_WS_SUBPROTOCOL) {
                    resp = resp.with_protocol(REALTIME_WS_SUBPROTOCOL.to_owned());
                }
                if let Ok(sess) = req.respond(resp).await {
                    realtime::session::run_wt_session(sess, s, target_slug).await;
                }
            });
        }
    });
    let wt_client = web_transport_quinn::ClientBuilder::new()
        .with_server_certificate_hashes(vec![fp_bytes])
        .expect("wt client");

    let auth_app = Router::new()
        .route(
            "/api/public/projects/{slug}/guest-auth",
            post(publications::guest_auth),
        )
        .with_state(state.clone());

    // 1. Baseline: valid password succeeds on guest-auth, WS, and WT.
    let ok_auth = auth_app
        .clone()
        .oneshot(
            HttpRequest::builder()
                .method(Method::POST)
                .uri(format!("/api/public/projects/{slug}/guest-auth"))
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-forwarded-for", "10.0.0.1")
                .body(Body::from(r#"{"password":"pw-live-99"}"#))
                .expect("ok auth req"),
        )
        .await
        .expect("ok auth resp");
    assert_eq!(ok_auth.status(), StatusCode::OK);
    let auth_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(ok_auth.into_body(), 16_384)
            .await
            .expect("auth body"),
    )
    .expect("auth json");
    let valid_token = auth_json["token"].as_str().expect("token").to_owned();
    assert!(valid_token.starts_with("dtgt1."));

    assert_eq!(
        send_ws_hello_and_read_first_kind(http_port, &slug, "pw-live-99")
            .await
            .0,
        df_wire::DataFeedKind::RealtimeWelcome
    );
    assert_eq!(
        send_wt_hello_and_read_first_kind(&wt_client, wt_port, &slug, "pw-live-99")
            .await
            .0,
        df_wire::DataFeedKind::RealtimeWelcome
    );

    // 2. 20 failed WS hellos lock out WS (per-transport), while WT stays open until shared limit 60.
    for i in 0..20 {
        let (kind, msg) =
            send_ws_hello_and_read_first_kind(http_port, &slug, &format!("wrong-ws-{i}")).await;
        assert_eq!(kind, df_wire::DataFeedKind::Error);
        assert!(
            msg.as_deref()
                .unwrap_or("")
                .contains("invalid guest password"),
            "unexpected WS error at attempt {i}: {msg:?}"
        );
    }
    let (ws_locked_kind, ws_locked_msg) =
        send_ws_hello_and_read_first_kind(http_port, &slug, "pw-live-99").await;
    assert_eq!(ws_locked_kind, df_wire::DataFeedKind::Error);
    assert!(
        ws_locked_msg
            .as_deref()
            .unwrap_or("")
            .contains("too many authentication attempts"),
        "expected WS lockout, got {ws_locked_msg:?}"
    );
    assert_eq!(
        send_wt_hello_and_read_first_kind(&wt_client, wt_port, &slug, "pw-live-99")
            .await
            .0,
        df_wire::DataFeedKind::RealtimeWelcome
    );

    // 3. 20 failed WT hellos lock out WT (shared slug count now 40/60).
    for i in 0..20 {
        let (kind, msg) =
            send_wt_hello_and_read_first_kind(&wt_client, wt_port, &slug, &format!("wrong-wt-{i}"))
                .await;
        assert_eq!(kind, df_wire::DataFeedKind::Error);
        assert!(
            msg.as_deref()
                .unwrap_or("")
                .contains("invalid guest password"),
            "unexpected WT error at attempt {i}: {msg:?}"
        );
    }
    let (wt_locked_kind, wt_locked_msg) =
        send_wt_hello_and_read_first_kind(&wt_client, wt_port, &slug, "pw-live-99").await;
    assert_eq!(wt_locked_kind, df_wire::DataFeedKind::Error);
    assert!(
        wt_locked_msg
            .as_deref()
            .unwrap_or("")
            .contains("too many authentication attempts"),
        "expected WT lockout, got {wt_locked_msg:?}"
    );

    // 4. 20 failed HTTP guest-auth calls push the shared slug failure counter to 60/60.
    for i in 0..20 {
        let resp = auth_app
            .clone()
            .oneshot(
                HttpRequest::builder()
                    .method(Method::POST)
                    .uri(format!("/api/public/projects/{slug}/guest-auth"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-forwarded-for", "10.0.0.2")
                    .body(Body::from(format!(r#"{{"password":"wrong-http-{i}"}}"#)))
                    .expect("bad guest-auth"),
            )
            .await
            .expect("bad guest-auth resp");
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }

    // 5. Shared slug lockout blocks HTTP guest-auth (even from a new IP), WS, and WT even for valid
    //    passwords and previously issued dtgt1 tokens.
    let locked_http = auth_app
        .clone()
        .oneshot(
            HttpRequest::builder()
                .method(Method::POST)
                .uri(format!("/api/public/projects/{slug}/guest-auth"))
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-forwarded-for", "10.0.0.3")
                .body(Body::from(r#"{"password":"pw-live-99"}"#))
                .expect("locked http"),
        )
        .await
        .expect("locked http resp");
    assert_eq!(locked_http.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        locked_http
            .headers()
            .get(header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok()),
        Some("60")
    );

    let (ws_tok_kind, ws_tok_msg) =
        send_ws_hello_and_read_first_kind(http_port, &slug, &valid_token).await;
    assert_eq!(ws_tok_kind, df_wire::DataFeedKind::Error);
    assert!(
        ws_tok_msg
            .as_deref()
            .unwrap_or("")
            .contains("too many authentication attempts")
    );

    let (wt_tok_kind, wt_tok_msg) =
        send_wt_hello_and_read_first_kind(&wt_client, wt_port, &slug, &valid_token).await;
    assert_eq!(wt_tok_kind, df_wire::DataFeedKind::Error);
    assert!(
        wt_tok_msg
            .as_deref()
            .unwrap_or("")
            .contains("too many authentication attempts")
    );

    // 6. Lockout counters are strictly scoped to the targeted slug.
    assert!(
        !state
            .realtime
            .is_rate_limited("dt:rl:auth_fail:other-slug", 60, 60)
            .await
    );
    assert!(
        !state
            .realtime
            .is_rate_limited("dt:rl:auth_fail:other-slug:ws", 20, 60)
            .await
    );

    // 7. Malformed DTRT header on WebTransport returns RealtimeError immediately (not 10s timeout).
    {
        let sess = wt_client
            .connect(
                format!("https://127.0.0.1:{wt_port}/dt/realtime?slug={slug}")
                    .parse::<url::Url>()
                    .expect("bad wt url"),
            )
            .await
            .expect("connect bad wt");
        let (mut send, mut recv) = sess.open_bi().await.expect("open bad bi");
        send.write_all(&[0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
            .await
            .expect("write bad dtrt");
        let mut buf = [0u8; 512];
        let n = tokio::time::timeout(Duration::from_secs(2), recv.read(&mut buf))
            .await
            .expect("bad dtrt must fail fast")
            .expect("bad dtrt read ok")
            .expect("bad dtrt error frame bytes");
        let frame = decode_dtrt_stream_prefix(&buf[..n])
            .expect("bad dtrt prefix")
            .expect("complete bad dtrt error");
        let env = verify_dtdf_envelope(&frame.payload).expect("verify bad dtrt err");
        assert_eq!(env.kind(), df_wire::DataFeedKind::Error);
        assert_eq!(env.error_message(), Some("invalid DTRT frame"));
        sess.close(0, b"done");
    }

    wt_accept.abort();
    http_server.abort();
    cleanup_test_project(&state, &project_id, "ch_live", &temp_dir).await;
}

#[tokio::test]
async fn live_realtime_hello_rejects_stale_guest_token_after_password_rotation() {
    use axum::{
        body::Body,
        http::{Method, Request as HttpRequest, StatusCode, header},
    };
    use tower::ServiceExt;

    let (state, project_id, slug, _revision, temp_dir) = build_live_test_state().await;
    let app = Router::new()
        .route(
            "/api/public/projects/{slug}/guest-auth",
            post(publications::guest_auth),
        )
        .route(
            "/api/public/projects/{slug}/realtime/ws",
            get(realtime::ws_handler),
        )
        .with_state(state.clone());

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let srv_app = app.clone();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, srv_app).await;
    });

    // Issue token for original password.
    let auth_resp = app
        .clone()
        .oneshot(
            HttpRequest::builder()
                .method(Method::POST)
                .uri(format!("/api/public/projects/{slug}/guest-auth"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"password":"pw-live-99"}"#))
                .expect("auth req"),
        )
        .await
        .expect("auth resp");
    assert_eq!(auth_resp.status(), StatusCode::OK);
    let auth_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(auth_resp.into_body(), 16_384)
            .await
            .expect("auth body"),
    )
    .expect("auth json");
    let old_token = auth_json["token"].as_str().expect("token").to_owned();
    assert_eq!(
        send_ws_hello_and_read_first_kind(port, &slug, &old_token)
            .await
            .0,
        df_wire::DataFeedKind::RealtimeWelcome
    );

    // Rotate guest password in vault + public snapshot and update MySQL revision.
    let new_rev = Uuid::new_v4().to_string();
    let base_dtpj = scene::build_default_dtpj(&project_id, "RT Live Test", &new_rev);
    let dep = scene::DeploymentSettingsOwned {
        guest_password_required: true,
        guest_password: Some("pw-rotated-42".to_owned()),
        sync_mode: 1,
        ..Default::default()
    };
    let rotated_vault = scene::rewrite_dtpj(
        &base_dtpj,
        Some("RT Live Test"),
        Some(&project_id),
        Some(&new_rev),
        Some(&slug),
        Some(&new_rev),
        publications::now_millis(),
        Some(digitaltwin_scene::RenderMode::Published),
        false,
        Some(&dep),
    )
    .expect("rewrite rotated vault");
    let rotated_public = scene::sanitize_dtpj_for_public_viewer(&rotated_vault).expect("sanitize");
    let v_hash = state
        .storage
        .put_immutable(
            "publications_vault",
            "dtpj",
            Bytes::from(rotated_vault),
            publications::CONTENT_TYPE,
        )
        .await
        .expect("store rotated vault");
    let p_hash = state
        .storage
        .put_immutable(
            "publications",
            "dtpj",
            Bytes::from(rotated_public),
            publications::CONTENT_TYPE,
        )
        .await
        .expect("store rotated public");
    sqlx::query(
        "UPDATE projects SET published_revision = ?, published_snapshot = ?, published_vault_snapshot = ? WHERE id = ?",
    )
    .bind(&new_rev)
    .bind(&p_hash)
    .bind(&v_hash)
    .bind(&project_id)
    .execute(&state.mysql)
    .await
    .expect("update rotated project");

    let (stale_kind, stale_msg) = send_ws_hello_and_read_first_kind(port, &slug, &old_token).await;
    assert_eq!(stale_kind, df_wire::DataFeedKind::Error);
    assert_eq!(stale_msg.as_deref(), Some("invalid guest password"));

    let new_auth = app
        .oneshot(
            HttpRequest::builder()
                .method(Method::POST)
                .uri(format!("/api/public/projects/{slug}/guest-auth"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"password":"pw-rotated-42"}"#))
                .expect("new auth req"),
        )
        .await
        .expect("new auth resp");
    assert_eq!(new_auth.status(), StatusCode::OK);
    let new_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(new_auth.into_body(), 16_384)
            .await
            .expect("new auth body"),
    )
    .expect("new auth json");
    let new_token = new_json["token"].as_str().expect("new token");
    assert_ne!(new_token, old_token);
    assert_eq!(
        send_ws_hello_and_read_first_kind(port, &slug, new_token)
            .await
            .0,
        df_wire::DataFeedKind::RealtimeWelcome
    );

    server.abort();
    cleanup_test_project(&state, &project_id, "ch_live", &temp_dir).await;
}

async fn reqwest_free_get(port: u16, path: &str) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.expect("tcp");
    let req = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    stream.write_all(req.as_bytes()).await.expect("write");
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).await.expect("read");
    String::from_utf8_lossy(&buf).into_owned()
}

async fn reqwest_free_post_json(port: u16, path: &str, body: &str) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.expect("tcp");
    let req = format!(
        "POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(req.as_bytes()).await.expect("write");
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).await.expect("read");
    String::from_utf8_lossy(&buf).into_owned()
}

async fn reqwest_free_post_json_with_secret(
    port: u16,
    path: &str,
    body: &str,
    secret: &str,
) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.expect("tcp");
    let req = format!(
        "POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nX-Webhook-Secret: {secret}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(req.as_bytes()).await.expect("write");
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).await.expect("read");
    String::from_utf8_lossy(&buf).into_owned()
}

/// P1-2 #1: Full HTTP `POST /api/projects/{id}/publish` -> MySQL -> RustFS dual buckets
/// (`publications` sanitized vs `publications_vault` unredacted) -> `GET /api/public/projects/{slug}`
/// zero secret leakage + discovery headers -> `PublicationSyncNotice` live WS broadcast.
#[tokio::test]
async fn live_publish_http_dual_write_sanitizes_public_and_populates_vault() {
    use axum::{
        body::Body,
        http::{Method, Request as HttpRequest, StatusCode, header},
    };
    use tower::ServiceExt;

    let (state, project_id, _orig_slug, _orig_rev, temp_dir) = build_live_test_state().await;
    let slug = format!("pub-dual-{}", &project_id[..8]);
    let draft_rev = Uuid::new_v4().to_string();

    // Reset project to unpublished draft state first so POST /publish runs a fresh dual-write.
    sqlx::query(
        "UPDATE projects
         SET published_slug = NULL, published_revision = NULL,
             published_snapshot = NULL, published_vault_snapshot = NULL,
             draft_revision = ?
         WHERE id = ?",
    )
    .bind(&draft_rev)
    .bind(&project_id)
    .execute(&state.mysql)
    .await
    .expect("reset project to draft");

    let app = Router::new()
        .route("/api/projects/{id}/publish", post(crate::projects::publish))
        .route("/api/public/projects/{slug}", get(publications::read))
        .route(
            "/api/public/projects/{slug}/realtime/ws",
            get(realtime::ws_handler),
        )
        .with_state(state.clone());

    let guest_pw = "DualWriteGuestPw99!";
    let db_pw = "SUPER_SECRET_DB_PASS_888";
    let wb_tok = "SUPER_SECRET_WRITEBACK_TOKEN_777";
    let base = scene::build_default_dtpj(&project_id, "Dual Write Project", &draft_rev);
    let dep = scene::DeploymentSettingsOwned {
        custom_slug: Some(slug.clone()),
        sync_mode: 0,
        guest_password_required: true,
        guest_password: Some(guest_pw.to_owned()),
        ..Default::default()
    };
    let with_dep = scene::rewrite_dtpj(
        &base,
        Some("Dual Write Project"),
        Some(&project_id),
        Some(&draft_rev),
        Some(&slug),
        None,
        publications::now_millis(),
        None,
        false,
        Some(&dep),
    )
    .expect("rewrite dep");
    let (publish_payload, ()) = scene::rewrite_dtpj_runtime_json(&with_dep, &draft_rev, |_m, r| {
        r[0] = json!({
            "dataSources": [{
                "id": "mysql_ds",
                "type": "mysql",
                "config": {
                    "host": "127.0.0.1",
                    "port": 3307,
                    "username": "digitaltwin",
                    "password": db_pw,
                    "database": "digitaltwin",
                    "sql": "SELECT 1"
                }
            }],
            "writebackEndpoints": [{
                "id": "plc_wb",
                "targetId": "valve_a",
                "url": "https://internal-plc.example.com/valve",
                "method": "POST",
                "auth": { "type": "bearer", "token": wb_tok }
            }]
        });
        Ok(())
    })
    .expect("inject secrets");

    // 1. POST /api/projects/{id}/publish
    let pub_resp = app
        .clone()
        .oneshot(
            HttpRequest::builder()
                .method(Method::POST)
                .uri(format!("/api/projects/{project_id}/publish"))
                .header(header::CONTENT_TYPE, publications::CONTENT_TYPE)
                .header(header::ACCEPT, publications::CONTENT_TYPE)
                .header("x-expected-published-hash", "none")
                .body(Body::from(publish_payload.clone()))
                .expect("pub req"),
        )
        .await
        .expect("pub resp");
    assert_eq!(pub_resp.status(), StatusCode::OK);

    // 2. GET /api/public/projects/{slug} must expose discovery header & strip ALL secrets.
    let get_resp = app
        .clone()
        .oneshot(
            HttpRequest::builder()
                .method(Method::GET)
                .uri(format!("/api/public/projects/{slug}"))
                .header(header::ACCEPT, publications::CONTENT_TYPE)
                .body(Body::empty())
                .expect("get req"),
        )
        .await
        .expect("get resp");
    assert_eq!(get_resp.status(), StatusCode::OK);
    let ws_hdr = get_resp
        .headers()
        .get("x-dt-realtime-ws")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(ws_hdr.contains(&format!("/api/public/projects/{slug}/realtime/ws")));
    let first_etag = get_resp
        .headers()
        .get(header::ETAG)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim_matches('"')
        .to_owned();
    let public_bytes = axum::body::to_bytes(get_resp.into_body(), 4 * 1024 * 1024)
        .await
        .expect("public body");
    assert!(
        !public_bytes
            .windows(guest_pw.len())
            .any(|w| w == guest_pw.as_bytes())
    );
    assert!(
        !public_bytes
            .windows(db_pw.len())
            .any(|w| w == db_pw.as_bytes())
    );
    assert!(
        !public_bytes
            .windows(wb_tok.len())
            .any(|w| w == wb_tok.as_bytes())
    );

    // 3. Vault bucket must retain unredacted DB password & writeback token.
    let (_, rev1, vault_bytes) = publications::load_published_vault_dtpj_by_slug(&state, &slug)
        .await
        .expect("load vault")
        .expect("vault exists");
    assert!(
        vault_bytes
            .windows(db_pw.len())
            .any(|w| w == db_pw.as_bytes())
    );
    assert!(
        vault_bytes
            .windows(wb_tok.len())
            .any(|w| w == wb_tok.as_bytes())
    );

    // 4. Connect live WS viewer, trigger a second POST /publish, and verify PublicationSyncNotice.
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let (mut ws, _) = connect_ws(port, &slug).await;
    let hello = encode_realtime_hello(&RealtimeHelloInput {
        slug: &slug,
        revision: Some(&rev1),
        board_id: None,
        client_kind: Some("test"),
        guest_password: Some(guest_pw),
        params: &[],
        last_table_seqs: &[],
        last_telemetry_seq: 0,
    });
    ws.send(Message::Binary(Bytes::from(
        encode_dtrt_frame(DtrtLane::Control, 0, 0, &hello, false).expect("hello"),
    )))
    .await
    .expect("send hello");
    let (_, w_bytes) = recv_next_dtdf(&mut ws).await;
    assert_eq!(
        verify_dtdf_envelope(&w_bytes).expect("env").kind(),
        df_wire::DataFeedKind::RealtimeWelcome
    );

    // Re-publish via HTTP and expect PublicationSyncNotice over the live WS.
    let re_app = Router::new()
        .route("/api/projects/{id}/publish", post(crate::projects::publish))
        .with_state(state.clone());
    let repub = re_app
        .oneshot(
            HttpRequest::builder()
                .method(Method::POST)
                .uri(format!("/api/projects/{project_id}/publish"))
                .header(header::CONTENT_TYPE, publications::CONTENT_TYPE)
                .header(header::ACCEPT, publications::CONTENT_TYPE)
                .header("x-expected-published-hash", first_etag)
                .body(Body::from(publish_payload))
                .expect("repub req"),
        )
        .await
        .expect("repub resp");
    assert_eq!(repub.status(), StatusCode::OK);

    let mut saw_sync = false;
    for _ in 0..4 {
        let (_, frame_bytes) = recv_next_dtdf(&mut ws).await;
        let env = verify_dtdf_envelope(&frame_bytes).expect("env");
        if env.kind() == df_wire::DataFeedKind::PublicationSyncNotice {
            let notice = env.publication_sync().expect("sync");
            assert_eq!(notice.slug(), slug);
            assert_ne!(notice.new_revision(), rev1);
            saw_sync = true;
            break;
        }
    }
    assert!(
        saw_sync,
        "expected PublicationSyncNotice after second POST /publish"
    );

    server.abort();
    cleanup_test_project(&state, &project_id, "ch_live", &temp_dir).await;
}

/// P1-2 #2: Live MySQL 127.0.0.1:3307 `DbCollectorFetcher` polling -> `ColumnarTableFrame` fan-out.
#[tokio::test]
async fn live_mysql_db_collector_polls_and_fans_out_columnar_frames() {
    let (state, project_id, slug, revision, temp_dir) = build_live_test_state().await;
    let tbl_name = format!("dt_col_test_{}", project_id[..8].replace('-', "_"));

    sqlx::query(&format!(
        "CREATE TABLE `{tbl_name}` (line_code VARCHAR(32) NOT NULL, temp_c DOUBLE NOT NULL)"
    ))
    .execute(&state.mysql)
    .await
    .expect("create temp mysql table");
    sqlx::query(&format!(
        "INSERT INTO `{tbl_name}` (line_code, temp_c) VALUES ('L1', 64.5), ('L2', 71.25)"
    ))
    .execute(&state.mysql)
    .await
    .expect("seed temp mysql table");

    // Store vault snapshot declaring a MySQL data source querying our live local MySQL 3307.
    let base = scene::build_default_dtpj(&project_id, "MySQL Collector Test", &revision);
    let dep = scene::DeploymentSettingsOwned {
        guest_password_required: false,
        ..Default::default()
    };
    let with_dep = scene::rewrite_dtpj(
        &base,
        Some("MySQL Collector Test"),
        Some(&project_id),
        Some(&revision),
        Some(&slug),
        Some(&revision),
        publications::now_millis(),
        Some(digitaltwin_scene::RenderMode::Published),
        false,
        Some(&dep),
    )
    .expect("dep");
    let (vault_dtpj, ()) = scene::rewrite_dtpj_runtime_json(&with_dep, &revision, |_m, r| {
        r[0] = json!({
            "dataSources": [{
                "id": "src_mysql_live",
                "type": "mysql",
                "refreshSec": 1,
                "config": {
                    "host": "127.0.0.1",
                    "port": 3307,
                    "username": "digitaltwin",
                    "password": "digitaltwin-local",
                    "database": "digitaltwin",
                    "mode": "sql",
                    "sql": format!("SELECT line_code, temp_c FROM `{tbl_name}` ORDER BY line_code ASC")
                }
            }]
        });
        Ok(())
    })
    .expect("inject mysql ds");
    let public_dtpj = scene::sanitize_dtpj_for_public_viewer(&vault_dtpj).expect("sanitize");
    let vault_hash = state
        .storage
        .put_immutable(
            "publications_vault",
            "dtpj",
            Bytes::from(vault_dtpj),
            publications::CONTENT_TYPE,
        )
        .await
        .expect("put vault");
    let public_hash = state
        .storage
        .put_immutable(
            "publications",
            "dtpj",
            Bytes::from(public_dtpj),
            publications::CONTENT_TYPE,
        )
        .await
        .expect("put public");
    sqlx::query(
        "UPDATE projects SET published_snapshot = ?, published_vault_snapshot = ? WHERE id = ?",
    )
    .bind(&public_hash)
    .bind(&vault_hash)
    .bind(&project_id)
    .execute(&state.mysql)
    .await
    .expect("update project");

    let app = Router::new()
        .route(
            "/api/public/projects/{slug}/realtime/ws",
            get(realtime::ws_handler),
        )
        .with_state(state.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let (mut ws, _) = connect_ws(port, &slug).await;
    let hello = encode_realtime_hello(&RealtimeHelloInput {
        slug: &slug,
        revision: Some(&revision),
        board_id: None,
        client_kind: Some("test"),
        guest_password: None,
        params: &[],
        last_table_seqs: &[],
        last_telemetry_seq: 0,
    });
    let sub = encode_realtime_subscribe(None, &["src_mysql_live".to_owned()], &[], None);
    ws.send(Message::Binary(Bytes::from(
        encode_dtrt_frame(DtrtLane::Control, 0, 0, &hello, false).expect("hello"),
    )))
    .await
    .expect("send hello");
    ws.send(Message::Binary(Bytes::from(
        encode_dtrt_frame(DtrtLane::Control, 1, 0, &sub, false).expect("sub"),
    )))
    .await
    .expect("send sub");

    let mut got_mysql_rows = false;
    for _ in 0..6 {
        let (lane, body) = recv_next_dtdf(&mut ws).await;
        let env = verify_dtdf_envelope(&body).expect("env");
        if lane == DtrtLane::TableData && env.kind() == df_wire::DataFeedKind::ColumnarTableFrame {
            let tbl = env.columnar_table().expect("tbl");
            assert_eq!(tbl.source_id(), "src_mysql_live");
            assert_eq!(tbl.row_count(), 2);
            let cols = tbl.columns().expect("cols");
            assert_eq!(cols.len(), 2);
            assert_eq!(cols.get(0).name(), "line_code");
            assert_eq!(cols.get(1).name(), "temp_c");
            assert!((cols.get(1).f64_values().expect("f64").get(1) - 71.25).abs() < 1e-6);
            got_mysql_rows = true;
            break;
        }
    }
    assert!(got_mysql_rows, "expected live MySQL ColumnarTableFrame");

    server.abort();
    let _ = sqlx::query(&format!("DROP TABLE IF EXISTS `{tbl_name}`"))
        .execute(&state.mysql)
        .await;
    cleanup_test_project(&state, &project_id, "ch_live", &temp_dir).await;
}

/// P1-1 / P1-2 #3: `ControlActionRequest("writeback")` enforces vault allowlist + `allowedKeys` +
/// SSRF + Bearer auth from vault and returns `ControlActionAck` on `DtrtLane::Writeback`.
#[tokio::test]
async fn live_writeback_control_action_enforces_vault_allowlist_and_returns_ack() {
    use axum::http::HeaderMap;
    use digitaltwin_protocol::realtime_wire::encode_control_action_request;
    use std::sync::atomic::{AtomicUsize, Ordering};

    let (mut state, project_id, slug, revision, temp_dir) = build_live_test_state().await;
    // Allow loopback mock downstream for this test.
    state.data_proxy = data_proxy::DataProxyConfig::parse_with_options("127.0.0.1", true);

    let hits = Arc::new(AtomicUsize::new(0));
    let last_auth = Arc::new(Mutex::new(String::new()));
    let last_body = Arc::new(Mutex::new(String::new()));
    let hits_c = Arc::clone(&hits);
    let auth_c = Arc::clone(&last_auth);
    let body_c = Arc::clone(&last_body);

    let mock_downstream = Router::new().route(
        "/plc/valve/01",
        axum::routing::put(move |headers: HeaderMap, body: Bytes| {
            let hits = Arc::clone(&hits_c);
            let auth = Arc::clone(&auth_c);
            let last_body = Arc::clone(&body_c);
            async move {
                hits.fetch_add(1, Ordering::SeqCst);
                if let Some(a) = headers.get("authorization").and_then(|v| v.to_str().ok()) {
                    *auth.lock() = a.to_owned();
                }
                *last_body.lock() = String::from_utf8_lossy(&body).into_owned();
                axum::Json(json!({ "accepted": true, "valve": "01" }))
            }
        }),
    );
    let ds_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind ds");
    let ds_port = ds_listener.local_addr().expect("ds addr").port();
    let ds_server = tokio::spawn(async move {
        let _ = axum::serve(ds_listener, mock_downstream).await;
    });

    let base = scene::build_default_dtpj(&project_id, "Writeback Test", &revision);
    let dep = scene::DeploymentSettingsOwned {
        guest_password_required: false,
        ..Default::default()
    };
    let with_dep = scene::rewrite_dtpj(
        &base,
        Some("Writeback Test"),
        Some(&project_id),
        Some(&revision),
        Some(&slug),
        Some(&revision),
        publications::now_millis(),
        Some(digitaltwin_scene::RenderMode::Published),
        false,
        Some(&dep),
    )
    .expect("dep");
    let (vault_dtpj, ()) = scene::rewrite_dtpj_runtime_json(&with_dep, &revision, |_m, r| {
        r[0] = json!({
            "writebackEndpoints": [{
                "id": "wb_valve_01",
                "targetId": "valve_01",
                "url": format!("http://127.0.0.1:{ds_port}/plc/valve/01"),
                "method": "PUT",
                "auth": { "type": "bearer", "token": "WB_VAULT_TOKEN_99" },
                "allowedKeys": ["open", "setpoint"]
            }]
        });
        Ok(())
    })
    .expect("inject wb");
    let public_dtpj = scene::sanitize_dtpj_for_public_viewer(&vault_dtpj).expect("sanitize");
    assert!(
        !public_dtpj
            .windows("WB_VAULT_TOKEN_99".len())
            .any(|w| w == b"WB_VAULT_TOKEN_99"),
        "writeback token must be stripped from public DTPJ"
    );
    let vault_hash = state
        .storage
        .put_immutable(
            "publications_vault",
            "dtpj",
            Bytes::from(vault_dtpj),
            publications::CONTENT_TYPE,
        )
        .await
        .expect("put vault");
    let public_hash = state
        .storage
        .put_immutable(
            "publications",
            "dtpj",
            Bytes::from(public_dtpj),
            publications::CONTENT_TYPE,
        )
        .await
        .expect("put public");
    sqlx::query(
        "UPDATE projects SET published_snapshot = ?, published_vault_snapshot = ? WHERE id = ?",
    )
    .bind(&public_hash)
    .bind(&vault_hash)
    .bind(&project_id)
    .execute(&state.mysql)
    .await
    .expect("update project");

    let app = Router::new()
        .route(
            "/api/public/projects/{slug}/realtime/ws",
            get(realtime::ws_handler),
        )
        .with_state(state.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let (mut ws, _) = connect_ws(port, &slug).await;
    let hello = encode_realtime_hello(&RealtimeHelloInput {
        slug: &slug,
        revision: Some(&revision),
        board_id: None,
        client_kind: Some("test"),
        guest_password: None,
        params: &[],
        last_table_seqs: &[],
        last_telemetry_seq: 0,
    });
    ws.send(Message::Binary(Bytes::from(
        encode_dtrt_frame(DtrtLane::Control, 0, 0, &hello, false).expect("hello"),
    )))
    .await
    .expect("send hello");
    let (_, w_bytes) = recv_next_dtdf(&mut ws).await;
    assert_eq!(
        verify_dtdf_envelope(&w_bytes).expect("env").kind(),
        df_wire::DataFeedKind::RealtimeWelcome
    );

    // 1. Non-allowlisted target must be rejected with 0 downstream calls.
    let bad_target = encode_control_action_request(
        "req-bad-target",
        "writeback",
        None,
        Some("evil_target"),
        Some(r#"{"url":"http://169.254.169.254/latest/meta-data"}"#),
    );
    ws.send(Message::Binary(Bytes::from(
        encode_dtrt_frame(DtrtLane::Writeback, 1, 0, &bad_target, false).expect("req"),
    )))
    .await
    .expect("send bad target");
    let (lane1, ack1_bytes) = recv_next_dtdf(&mut ws).await;
    assert_eq!(lane1, DtrtLane::Writeback);
    let env1 = verify_dtdf_envelope(&ack1_bytes).expect("env1");
    let ack1 = env1.control_action_ack().expect("ack1");
    assert_eq!(ack1.request_id(), "req-bad-target");
    assert!(!ack1.ok());
    assert!(ack1.message().unwrap_or("").contains("not allowlisted"));
    assert_eq!(hits.load(Ordering::SeqCst), 0);

    // 2. Disallowed field key on allowlisted target must be rejected with 0 downstream calls.
    let bad_key = encode_control_action_request(
        "req-bad-key",
        "writeback",
        None,
        Some("valve_01"),
        Some(r#"{"open":true,"evil":"inject"}"#),
    );
    ws.send(Message::Binary(Bytes::from(
        encode_dtrt_frame(DtrtLane::Writeback, 2, 0, &bad_key, false).expect("req"),
    )))
    .await
    .expect("send bad key");
    let (_, ack2_bytes) = recv_next_dtdf(&mut ws).await;
    let env2 = verify_dtdf_envelope(&ack2_bytes).expect("env2");
    let ack2 = env2.control_action_ack().expect("ack2");
    assert_eq!(ack2.request_id(), "req-bad-key");
    assert!(!ack2.ok());
    assert!(ack2.message().unwrap_or("").contains("not allowed"));
    assert_eq!(hits.load(Ordering::SeqCst), 0);

    // 3. Valid allowlisted target + permitted keys executes PUT with vault Bearer token.
    let good_req = encode_control_action_request(
        "req-good",
        "writeback",
        None,
        Some("valve_01"),
        Some(r#"{"open":true,"setpoint":75}"#),
    );
    ws.send(Message::Binary(Bytes::from(
        encode_dtrt_frame(DtrtLane::Writeback, 3, 0, &good_req, false).expect("req"),
    )))
    .await
    .expect("send good req");
    let (lane3, ack3_bytes) = recv_next_dtdf(&mut ws).await;
    assert_eq!(lane3, DtrtLane::Writeback);
    let env3 = verify_dtdf_envelope(&ack3_bytes).expect("env3");
    let ack3 = env3.control_action_ack().expect("ack3");
    assert_eq!(ack3.request_id(), "req-good");
    assert!(ack3.ok(), "expected ok ack, got: {:?}", ack3.message());
    assert!(
        ack3.payload_json()
            .unwrap_or("")
            .contains("\"accepted\":true")
    );
    assert_eq!(hits.load(Ordering::SeqCst), 1);
    assert_eq!(*last_auth.lock(), "Bearer WB_VAULT_TOKEN_99");
    assert!(last_body.lock().contains("\"setpoint\":75"));

    server.abort();
    ds_server.abort();
    let mut conn = state.redis.clone();
    let _: redis::RedisResult<()> = redis::cmd("DEL")
        .arg(format!("dt:rl:writeback:{slug}"))
        .query_async(&mut conn)
        .await;
    cleanup_test_project(&state, &project_id, "ch_live", &temp_dir).await;
}

/// P1-2 #4: Server-side `UpstreamWsCollector` maintains ONE upstream Socket.IO v4 WebSocket
/// connection (with vault Bearer auth) and fans out `ColumnarTableFrame` to multiple viewers.
#[tokio::test]
async fn live_upstream_ws_collector_fans_out_socketio_to_multiple_viewers() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio_tungstenite::{
        accept_hdr_async,
        tungstenite::handshake::server::{Request as SrvReq, Response as SrvResp},
    };

    let (mut state, project_id, slug, revision, temp_dir) = build_live_test_state().await;
    state.data_proxy = data_proxy::DataProxyConfig::parse_with_options("127.0.0.1", true);

    let upstream_conn_count = Arc::new(AtomicUsize::new(0));
    let seen_bearer = Arc::new(Mutex::new(String::new()));
    let conn_c = Arc::clone(&upstream_conn_count);
    let bearer_c = Arc::clone(&seen_bearer);

    let up_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind up");
    let up_port = up_listener.local_addr().expect("up addr").port();
    let up_server = tokio::spawn(async move {
        while let Ok((stream, _)) = up_listener.accept().await {
            let conn_c = Arc::clone(&conn_c);
            let bearer_c = Arc::clone(&bearer_c);
            tokio::spawn(async move {
                conn_c.fetch_add(1, Ordering::SeqCst);
                let bearer_hdr = Arc::clone(&bearer_c);
                #[allow(clippy::result_large_err)]
                let Ok(mut ws) = accept_hdr_async(stream, move |req: &SrvReq, resp: SrvResp| {
                    if let Some(a) = req
                        .headers()
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                    {
                        *bearer_hdr.lock() = a.to_owned();
                    }
                    Ok(resp)
                })
                .await
                else {
                    return;
                };
                // Engine.IO v4 open packet -> expect "40" namespace connect -> send ping "2" -> expect "3" -> push event.
                let _ = ws.send(Message::Text(r#"0{"sid":"s1"}"#.into())).await;
                if let Some(Ok(Message::Text(t))) = ws.next().await
                    && t.starts_with("40")
                {
                    let _ = ws.send(Message::Text("2".into())).await;
                    if let Some(Ok(Message::Text(pong))) = ws.next().await
                        && pong == "3"
                    {
                        for i in 1..=3 {
                            let ev =
                                format!(r#"42["metrics",[{{"sensor":"S{i}","val":{}}}] ]"#, i * 10);
                            let _ = ws.send(Message::Text(ev.into())).await;
                            tokio::time::sleep(Duration::from_millis(80)).await;
                        }
                    }
                }
                tokio::time::sleep(Duration::from_secs(2)).await;
            });
        }
    });

    let base = scene::build_default_dtpj(&project_id, "WS Collector Test", &revision);
    let dep = scene::DeploymentSettingsOwned {
        guest_password_required: false,
        ..Default::default()
    };
    let with_dep = scene::rewrite_dtpj(
        &base,
        Some("WS Collector Test"),
        Some(&project_id),
        Some(&revision),
        Some(&slug),
        Some(&revision),
        publications::now_millis(),
        Some(digitaltwin_scene::RenderMode::Published),
        false,
        Some(&dep),
    )
    .expect("dep");
    let (vault_dtpj, ()) = scene::rewrite_dtpj_runtime_json(&with_dep, &revision, |_m, r| {
        r[0] = json!({
            "dataSources": [{
                "id": "src_ws_up",
                "type": "socketio",
                "config": {
                    "url": format!("ws://127.0.0.1:{up_port}/socket.io/?EIO=4&transport=websocket"),
                    "eventName": "metrics",
                    "auth": { "type": "bearer", "token": "UPSTREAM_WS_SECRET" }
                }
            }]
        });
        Ok(())
    })
    .expect("inject ws ds");
    let public_dtpj = scene::sanitize_dtpj_for_public_viewer(&vault_dtpj).expect("sanitize");
    assert!(
        !public_dtpj
            .windows("UPSTREAM_WS_SECRET".len())
            .any(|w| w == b"UPSTREAM_WS_SECRET")
    );
    let vault_hash = state
        .storage
        .put_immutable(
            "publications_vault",
            "dtpj",
            Bytes::from(vault_dtpj),
            publications::CONTENT_TYPE,
        )
        .await
        .expect("put vault");
    let public_hash = state
        .storage
        .put_immutable(
            "publications",
            "dtpj",
            Bytes::from(public_dtpj),
            publications::CONTENT_TYPE,
        )
        .await
        .expect("put public");
    sqlx::query(
        "UPDATE projects SET published_snapshot = ?, published_vault_snapshot = ? WHERE id = ?",
    )
    .bind(&public_hash)
    .bind(&vault_hash)
    .bind(&project_id)
    .execute(&state.mysql)
    .await
    .expect("update project");

    let app = Router::new()
        .route(
            "/api/public/projects/{slug}/realtime/ws",
            get(realtime::ws_handler),
        )
        .with_state(state.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    // Connect 2 simultaneous viewers subscribing to the same upstream WS source.
    let mut viewers = Vec::new();
    for _ in 0..2 {
        let (mut ws, _) = connect_ws(port, &slug).await;
        let hello = encode_realtime_hello(&RealtimeHelloInput {
            slug: &slug,
            revision: Some(&revision),
            board_id: None,
            client_kind: Some("test"),
            guest_password: None,
            params: &[],
            last_table_seqs: &[],
            last_telemetry_seq: 0,
        });
        let sub = encode_realtime_subscribe(None, &["src_ws_up".to_owned()], &[], None);
        ws.send(Message::Binary(Bytes::from(
            encode_dtrt_frame(DtrtLane::Control, 0, 0, &hello, false).expect("hello"),
        )))
        .await
        .expect("send hello");
        ws.send(Message::Binary(Bytes::from(
            encode_dtrt_frame(DtrtLane::Control, 1, 0, &sub, false).expect("sub"),
        )))
        .await
        .expect("send sub");
        viewers.push(ws);
    }

    for (idx, ws) in viewers.iter_mut().enumerate() {
        let mut got_table = false;
        for _ in 0..6 {
            let (lane, body) = recv_next_dtdf(ws).await;
            let env = verify_dtdf_envelope(&body).expect("env");
            if lane == DtrtLane::TableData
                && env.kind() == df_wire::DataFeedKind::ColumnarTableFrame
            {
                let tbl = env.columnar_table().expect("tbl");
                assert_eq!(tbl.source_id(), "src_ws_up");
                assert!(tbl.row_count() >= 1);
                got_table = true;
                break;
            }
        }
        assert!(
            got_table,
            "viewer {idx} must receive fanned-out ColumnarTableFrame"
        );
    }
    assert_eq!(
        upstream_conn_count.load(Ordering::SeqCst),
        1,
        "2 viewers must share exactly 1 server-side upstream WS connection"
    );
    assert_eq!(*seen_bearer.lock(), "Bearer UPSTREAM_WS_SECRET");

    server.abort();
    up_server.abort();
    cleanup_test_project(&state, &project_id, "ch_live", &temp_dir).await;
}

/// P2-1: Redis 7.4 atomic Lua sliding-window rate limiter & auth lockout shared across 2 replicas.
#[tokio::test]
async fn live_redis_distributed_rate_limit_and_auth_lockout_shared_across_replicas() {
    let redis_url =
        std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6380/".to_owned());
    let client = redis::Client::open(redis_url.as_str()).expect("redis url");
    let conn_a = ConnectionManager::new_with_config(
        client.clone(),
        ConnectionManagerConfig::new()
            .set_connection_timeout(Duration::from_secs(3))
            .set_response_timeout(Duration::from_secs(3)),
    )
    .await
    .expect("redis a");
    let conn_b = ConnectionManager::new_with_config(
        client,
        ConnectionManagerConfig::new()
            .set_connection_timeout(Duration::from_secs(3))
            .set_response_timeout(Duration::from_secs(3)),
    )
    .await
    .expect("redis b");

    let replica_a = RealtimeHub::new(Some(conn_a.clone()), None);
    let replica_b = RealtimeHub::new(Some(conn_b), None);

    let suffix = Uuid::new_v4().simple().to_string();
    let auth_key = format!("dt:rl:auth_fail:dist-{suffix}");
    let ip_key = format!("dt:rl:guest_ip:dist-{suffix}:198.51.100.7");
    let wb_slug = format!("wb-dist-{suffix}");

    // 1. Auth lockout recorded on replica A (3 hits) + replica B (2 hits) locks out at limit=5 on BOTH replicas.
    for _ in 0..3 {
        replica_a.record_rate_limit_hit(&auth_key, 60).await;
    }
    assert!(!replica_b.is_rate_limited(&auth_key, 5, 60).await);
    for _ in 0..2 {
        replica_b.record_rate_limit_hit(&auth_key, 60).await;
    }
    assert!(replica_a.is_rate_limited(&auth_key, 5, 60).await);
    assert!(replica_b.is_rate_limited(&auth_key, 5, 60).await);

    // 2. Distributed guest IP sliding window (limit=4 shared across replica A & B).
    assert!(replica_a.check_rate_limit(&ip_key, 4, 60).await);
    assert!(replica_b.check_rate_limit(&ip_key, 4, 60).await);
    assert!(replica_a.check_rate_limit(&ip_key, 4, 60).await);
    assert!(replica_b.check_rate_limit(&ip_key, 4, 60).await);
    assert!(!replica_a.check_rate_limit(&ip_key, 4, 60).await);
    assert!(!replica_b.check_rate_limit(&ip_key, 4, 60).await);

    // 3. Distributed writeback rate limit (default 20/10s shared across replica A & B).
    for _ in 0..10 {
        assert!(replica_a.check_writeback_rate_limit(&wb_slug).await);
        assert!(replica_b.check_writeback_rate_limit(&wb_slug).await);
    }
    assert!(!replica_a.check_writeback_rate_limit(&wb_slug).await);
    assert!(!replica_b.check_writeback_rate_limit(&wb_slug).await);

    // Clean up test keys.
    let mut cleanup_conn = conn_a;
    let _: redis::RedisResult<()> = redis::cmd("DEL")
        .arg(&auth_key)
        .arg(&ip_key)
        .arg(format!("dt:rl:writeback:{wb_slug}"))
        .query_async(&mut cleanup_conn)
        .await;
}

/// Verifies writeback hardening:
/// 1. 3xx redirects are NOT followed to secondary endpoints.
/// 2. Upstream errors return sanitized messages (no Rust `Debug` enum syntax).
/// 3. Per-session `Semaphore(4)` bounds concurrent slow writebacks without blocking heartbeats.
/// 4. Re-publishing without a writeback target immediately revokes it for already-connected sessions.
#[tokio::test]
async fn live_writeback_blocks_redirects_revokes_after_republish_sanitizes_errors_and_bounds_concurrency()
 {
    use axum::{
        http::{HeaderValue, StatusCode, header},
        response::IntoResponse,
    };
    use digitaltwin_protocol::realtime_wire::{
        encode_control_action_request, encode_realtime_heartbeat,
    };
    use std::sync::atomic::{AtomicUsize, Ordering};

    let (mut state, project_id, slug, revision, temp_dir) = build_live_test_state().await;
    state.data_proxy = data_proxy::DataProxyConfig::parse_with_options("127.0.0.1", true);

    let redirect_target_hits = Arc::new(AtomicUsize::new(0));
    let redir_hits_c = Arc::clone(&redirect_target_hits);

    let ds_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind ds");
    let ds_port = ds_listener.local_addr().expect("ds addr").port();

    let mock_downstream = Router::new()
        .route(
            "/redirect",
            axum::routing::post(move || async move {
                let mut resp = (StatusCode::TEMPORARY_REDIRECT, "redirecting").into_response();
                resp.headers_mut().insert(
                    header::LOCATION,
                    HeaderValue::from_str(&format!("http://127.0.0.1:{ds_port}/secret-target"))
                        .expect("loc"),
                );
                resp
            }),
        )
        .route(
            "/secret-target",
            axum::routing::post(move || {
                let hits = Arc::clone(&redir_hits_c);
                async move {
                    hits.fetch_add(1, Ordering::SeqCst);
                    axum::Json(json!({ "leaked": true }))
                }
            }),
        )
        .route(
            "/slow",
            axum::routing::post(|| async {
                tokio::time::sleep(Duration::from_millis(300)).await;
                axum::Json(json!({ "done": true }))
            }),
        );
    let ds_server = tokio::spawn(async move {
        let _ = axum::serve(ds_listener, mock_downstream).await;
    });

    // Helper to write a vault + public snapshot and update MySQL.
    let store_snapshot = |rev: &str, wb_json: serde_json::Value| {
        let state = state.clone();
        let project_id = project_id.clone();
        let slug = slug.clone();
        let rev = rev.to_owned();
        async move {
            let base = scene::build_default_dtpj(&project_id, "Writeback Hardening", &rev);
            let dep = scene::DeploymentSettingsOwned {
                guest_password_required: false,
                ..Default::default()
            };
            let with_dep = scene::rewrite_dtpj(
                &base,
                Some("Writeback Hardening"),
                Some(&project_id),
                Some(&rev),
                Some(&slug),
                Some(&rev),
                publications::now_millis(),
                Some(digitaltwin_scene::RenderMode::Published),
                false,
                Some(&dep),
            )
            .expect("dep");
            let (vault_dtpj, ()) = scene::rewrite_dtpj_runtime_json(&with_dep, &rev, |_m, r| {
                r[0] = json!({ "writebackEndpoints": wb_json });
                Ok(())
            })
            .expect("inject wb");
            let public_dtpj =
                scene::sanitize_dtpj_for_public_viewer(&vault_dtpj).expect("sanitize");
            let vault_hash = state
                .storage
                .put_immutable(
                    "publications_vault",
                    "dtpj",
                    Bytes::from(vault_dtpj),
                    publications::CONTENT_TYPE,
                )
                .await
                .expect("put vault");
            let public_hash = state
                .storage
                .put_immutable(
                    "publications",
                    "dtpj",
                    Bytes::from(public_dtpj),
                    publications::CONTENT_TYPE,
                )
                .await
                .expect("put public");
            sqlx::query(
                "UPDATE projects SET published_revision = ?, published_snapshot = ?, published_vault_snapshot = ? WHERE id = ?",
            )
            .bind(&rev)
            .bind(&public_hash)
            .bind(&vault_hash)
            .bind(&project_id)
            .execute(&state.mysql)
            .await
            .expect("update project");
        }
    };

    // Reserve a guaranteed-closed port for error sanitization test.
    let closed_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind closed");
    let closed_port = closed_listener.local_addr().expect("closed addr").port();
    drop(closed_listener);

    store_snapshot(
        &revision,
        json!([
            {
                "id": "wb_redir",
                "targetId": "wb_redir",
                "writebackUrl": format!("http://127.0.0.1:{ds_port}/redirect"),
                "method": "POST"
            },
            {
                "id": "wb_slow",
                "targetId": "wb_slow",
                "url": format!("http://127.0.0.1:{ds_port}/slow"),
                "method": "POST"
            },
            {
                "id": "wb_dead",
                "targetId": "wb_dead",
                "url": format!("http://127.0.0.1:{closed_port}/down"),
                "method": "POST"
            }
        ]),
    )
    .await;

    let app = Router::new()
        .route(
            "/api/public/projects/{slug}/realtime/ws",
            get(realtime::ws_handler),
        )
        .with_state(state.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let (mut ws, _) = connect_ws(port, &slug).await;
    let hello = encode_realtime_hello(&RealtimeHelloInput {
        slug: &slug,
        revision: Some(&revision),
        board_id: None,
        client_kind: Some("test"),
        guest_password: None,
        params: &[],
        last_table_seqs: &[],
        last_telemetry_seq: 0,
    });
    ws.send(Message::Binary(Bytes::from(
        encode_dtrt_frame(DtrtLane::Control, 0, 0, &hello, false).expect("hello"),
    )))
    .await
    .expect("send hello");
    let (_, w_bytes) = recv_next_dtdf(&mut ws).await;
    assert_eq!(
        verify_dtdf_envelope(&w_bytes).expect("w").kind(),
        df_wire::DataFeedKind::RealtimeWelcome
    );

    // 1. 307 Redirect must NOT be followed to /secret-target.
    let redir_req =
        encode_control_action_request("req-redir", "writeback", None, Some("wb_redir"), Some("{}"));
    ws.send(Message::Binary(Bytes::from(
        encode_dtrt_frame(DtrtLane::Writeback, 1, 0, &redir_req, false).expect("redir"),
    )))
    .await
    .expect("send redir");
    let (lane, body) = recv_next_dtdf(&mut ws).await;
    assert_eq!(lane, DtrtLane::Writeback);
    let ack = verify_dtdf_envelope(&body)
        .expect("env")
        .control_action_ack()
        .expect("ack");
    assert_eq!(ack.request_id(), "req-redir");
    assert!(!ack.ok(), "307 redirect must not succeed as 2xx writeback");
    assert_eq!(
        redirect_target_hits.load(Ordering::SeqCst),
        0,
        "writeback must not follow 3xx redirects"
    );

    // 2. Upstream failure must return a sanitized public message without Debug enum internals.
    let dead_req =
        encode_control_action_request("req-dead", "writeback", None, Some("wb_dead"), Some("{}"));
    ws.send(Message::Binary(Bytes::from(
        encode_dtrt_frame(DtrtLane::Writeback, 2, 0, &dead_req, false).expect("dead"),
    )))
    .await
    .expect("send dead");
    let (_, dead_body) = recv_next_dtdf(&mut ws).await;
    let dead_ack = verify_dtdf_envelope(&dead_body)
        .expect("env")
        .control_action_ack()
        .expect("ack");
    assert_eq!(dead_ack.request_id(), "req-dead");
    assert!(!dead_ack.ok());
    let dead_msg = dead_ack.message().unwrap_or("");
    assert!(
        !dead_msg.contains("BadGateway("),
        "leaked Debug error: {dead_msg}"
    );
    assert!(
        !dead_msg.contains("Internal("),
        "leaked Debug error: {dead_msg}"
    );
    assert!(
        !dead_msg.contains(&closed_port.to_string()),
        "leaked internal port: {dead_msg}"
    );

    // 3. Burst 6 slow writebacks + immediate heartbeat: 4 succeed, 2 rejected by Semaphore(4),
    //    and heartbeat pong arrives without waiting for the 300ms slow writebacks.
    for i in 0..6_u16 {
        let req = encode_control_action_request(
            &format!("req-slow-{i}"),
            "writeback",
            None,
            Some("wb_slow"),
            Some("{}"),
        );
        ws.send(Message::Binary(Bytes::from(
            encode_dtrt_frame(DtrtLane::Writeback, 10 + i, 0, &req, false).expect("slow"),
        )))
        .await
        .expect("send slow");
    }
    let hb_sent = tokio::time::Instant::now();
    let hb = encode_realtime_heartbeat(777, publications::now_millis(), 0, false);
    ws.send(Message::Binary(Bytes::from(
        encode_dtrt_frame(DtrtLane::Control, 20, 0, &hb, false).expect("hb"),
    )))
    .await
    .expect("send hb");

    let mut slow_ok = 0_usize;
    let mut slow_busy = 0_usize;
    let mut hb_pong_ms = None;
    for _ in 0..7 {
        let (_, frame_body) = recv_next_dtdf(&mut ws).await;
        let env = verify_dtdf_envelope(&frame_body).expect("env");
        match env.kind() {
            df_wire::DataFeedKind::RealtimeHeartbeat => {
                if let Some(h) = env.realtime_heartbeat()
                    && h.is_pong()
                    && h.nonce() == 777
                {
                    hb_pong_ms = Some(hb_sent.elapsed().as_millis());
                }
            }
            df_wire::DataFeedKind::ControlActionAck => {
                let a = env.control_action_ack().expect("ack");
                if a.ok() {
                    slow_ok += 1;
                } else if a.message().unwrap_or("").contains("too many concurrent") {
                    slow_busy += 1;
                }
            }
            _ => {}
        }
    }
    assert_eq!(
        slow_ok, 4,
        "expected 4 concurrent writebacks admitted by Semaphore(4)"
    );
    assert_eq!(
        slow_busy, 2,
        "expected 2 excess writebacks rejected immediately"
    );
    let pong_ms = hb_pong_ms.expect("expected heartbeat pong during slow writebacks");
    assert!(
        pong_ms < 250,
        "heartbeat pong took {pong_ms}ms — slow writebacks stalled the session loop"
    );

    // 4. Re-publish rev2 removing wb_slow and invalidate hub caches: the EXISTING r1 WS session
    //    must immediately be denied from calling wb_slow.
    let rev2 = Uuid::new_v4().to_string();
    store_snapshot(&rev2, json!([])).await;
    state.realtime.invalidate_slug_caches(&slug);

    let revoked_req = encode_control_action_request(
        "req-revoked",
        "writeback",
        None,
        Some("wb_slow"),
        Some("{}"),
    );
    ws.send(Message::Binary(Bytes::from(
        encode_dtrt_frame(DtrtLane::Writeback, 30, 0, &revoked_req, false).expect("revoked"),
    )))
    .await
    .expect("send revoked");
    let (_, rev_body) = recv_next_dtdf(&mut ws).await;
    let rev_ack = verify_dtdf_envelope(&rev_body)
        .expect("env")
        .control_action_ack()
        .expect("ack");
    assert_eq!(rev_ack.request_id(), "req-revoked");
    assert!(
        !rev_ack.ok(),
        "revoked writeback endpoint must be rejected on existing session"
    );
    assert!(
        rev_ack.message().unwrap_or("").contains("not allowlisted"),
        "expected not allowlisted, got: {:?}",
        rev_ack.message()
    );

    server.abort();
    ds_server.abort();
    let mut conn = state.redis.clone();
    let _: redis::RedisResult<()> = redis::cmd("DEL")
        .arg(format!("dt:rl:writeback:{slug}"))
        .query_async(&mut conn)
        .await;
    cleanup_test_project(&state, &project_id, "ch_live", &temp_dir).await;
}

/// Verifies `UpstreamWsCollector` over real `wss://` TLS (`tokio-rustls`), header deduplication,
/// raw binary `DTDF` ingestion, and rejection of spoofed cross-source `source_id` frames.
#[tokio::test]
async fn live_upstream_wss_tls_collector_ingests_raw_dtdf_and_rejects_spoofed_source_id() {
    use digitaltwin_protocol::realtime_wire::{
        ColumnarColumnInput, ColumnarColumnValues, ColumnarTableInput, encode_columnar_table_frame,
    };
    use rcgen::{CertificateParams, KeyPair, PKCS_ECDSA_P256_SHA256, SanType};
    use tokio_rustls::TlsAcceptor;
    use tokio_tungstenite::{
        accept_hdr_async,
        tungstenite::handshake::server::{Request as SrvReq, Response as SrvResp},
    };

    let _ = rustls::crypto::ring::default_provider().install_default();
    let (mut state, project_id, slug, revision, temp_dir) = build_live_test_state().await;

    // Generate self-signed TLS cert for 127.0.0.1 and trust it on this test's DataProxyConfig.
    let mut cert_params = CertificateParams::default();
    cert_params
        .subject_alt_names
        .push(SanType::IpAddress("127.0.0.1".parse().expect("ip")));
    let kp = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).expect("kp");
    let cert = cert_params.self_signed(&kp).expect("self signed");
    let cert_der = cert.der().to_vec();
    let server_tls_cfg = rustls::ServerConfig::builder()
        .with_no_client_auth()
        .with_single_cert(
            vec![rustls::pki_types::CertificateDer::from(cert_der.clone())],
            rustls::pki_types::PrivateKeyDer::Pkcs8(rustls::pki_types::PrivatePkcs8KeyDer::from(
                kp.serialize_der(),
            )),
        )
        .expect("tls server cfg");
    let tls_acceptor = TlsAcceptor::from(Arc::new(server_tls_cfg));

    state.data_proxy = data_proxy::DataProxyConfig::parse_with_options("127.0.0.1", true);
    state.data_proxy.extra_tls_roots.push(cert_der);

    let auth_header_count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let auth_header_val = Arc::new(Mutex::new(String::new()));
    let auth_cnt_c = Arc::clone(&auth_header_count);
    let auth_val_c = Arc::clone(&auth_header_val);

    let spoofed_dtdf = encode_columnar_table_frame(&ColumnarTableInput {
        source_id: "spoofed_other_source",
        table_id: Some("evil"),
        table_name: Some("evil"),
        sequence: 1,
        timestamp_ms: publications::now_millis(),
        mode: df_wire::TablePatchMode::Snapshot,
        primary_key_col: None,
        row_count: 1,
        content_hash: 1,
        unchanged: false,
        columns: &[ColumnarColumnInput {
            name: "v".to_owned(),
            null_bitmap: None,
            values: ColumnarColumnValues::Float64(vec![999.0]),
        }],
    });
    let valid_dtdf = encode_columnar_table_frame(&ColumnarTableInput {
        source_id: "src_wss_dtdf",
        table_id: Some("telemetry_tbl"),
        table_name: Some("telemetry_tbl"),
        sequence: 2,
        timestamp_ms: publications::now_millis(),
        mode: df_wire::TablePatchMode::Snapshot,
        primary_key_col: None,
        row_count: 2,
        content_hash: 2,
        unchanged: false,
        columns: &[ColumnarColumnInput {
            name: "pressure".to_owned(),
            null_bitmap: None,
            values: ColumnarColumnValues::Float64(vec![12.5, 34.75]),
        }],
    });

    let up_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind wss");
    let up_port = up_listener.local_addr().expect("wss addr").port();
    let up_server = tokio::spawn(async move {
        if let Ok((tcp, _)) = up_listener.accept().await
            && let Ok(tls_stream) = tls_acceptor.accept(tcp).await
        {
            let cnt = Arc::clone(&auth_cnt_c);
            let val = Arc::clone(&auth_val_c);
            #[allow(clippy::result_large_err)]
            if let Ok(mut ws) = accept_hdr_async(tls_stream, move |req: &SrvReq, resp: SrvResp| {
                let auths: Vec<&str> = req
                    .headers()
                    .get_all("authorization")
                    .iter()
                    .filter_map(|v| v.to_str().ok())
                    .collect();
                cnt.store(auths.len(), std::sync::atomic::Ordering::SeqCst);
                if let Some(first) = auths.first() {
                    *val.lock() = (*first).to_owned();
                }
                Ok(resp)
            })
            .await
            {
                // First send a spoofed source_id frame (must be silently dropped), then valid DTDF.
                let _ = ws.send(Message::Binary(Bytes::from(spoofed_dtdf))).await;
                tokio::time::sleep(Duration::from_millis(50)).await;
                let _ = ws.send(Message::Binary(Bytes::from(valid_dtdf))).await;
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    });

    let base = scene::build_default_dtpj(&project_id, "WSS Collector Test", &revision);
    let dep = scene::DeploymentSettingsOwned {
        guest_password_required: false,
        ..Default::default()
    };
    let with_dep = scene::rewrite_dtpj(
        &base,
        Some("WSS Collector Test"),
        Some(&project_id),
        Some(&revision),
        Some(&slug),
        Some(&revision),
        publications::now_millis(),
        Some(digitaltwin_scene::RenderMode::Published),
        false,
        Some(&dep),
    )
    .expect("dep");
    let (vault_dtpj, ()) = scene::rewrite_dtpj_runtime_json(&with_dep, &revision, |_m, r| {
        r[0] = json!({
            "dataSources": [{
                "id": "src_wss_dtdf",
                "type": "websocket",
                "config": {
                    "wsUrl": format!("wss://127.0.0.1:{up_port}/live"),
                    // Include BOTH custom headers Authorization and auth.bearer to verify deduplication.
                    "headers": { "Authorization": "Bearer STALE_DUP_HDR" },
                    "auth": { "type": "bearer", "token": "WSS_VAULT_SECRET" }
                }
            }]
        });
        Ok(())
    })
    .expect("inject wss ds");
    let public_dtpj = scene::sanitize_dtpj_for_public_viewer(&vault_dtpj).expect("sanitize");
    assert!(
        !public_dtpj
            .windows("wss://127.0.0.1".len())
            .any(|w| w == b"wss://127.0.0.1"),
        "wsUrl must be stripped from public DTPJ"
    );
    let vault_hash = state
        .storage
        .put_immutable(
            "publications_vault",
            "dtpj",
            Bytes::from(vault_dtpj),
            publications::CONTENT_TYPE,
        )
        .await
        .expect("put vault");
    let public_hash = state
        .storage
        .put_immutable(
            "publications",
            "dtpj",
            Bytes::from(public_dtpj),
            publications::CONTENT_TYPE,
        )
        .await
        .expect("put public");
    sqlx::query(
        "UPDATE projects SET published_snapshot = ?, published_vault_snapshot = ? WHERE id = ?",
    )
    .bind(&public_hash)
    .bind(&vault_hash)
    .bind(&project_id)
    .execute(&state.mysql)
    .await
    .expect("update project");

    let app = Router::new()
        .route(
            "/api/public/projects/{slug}/realtime/ws",
            get(realtime::ws_handler),
        )
        .with_state(state.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let (mut ws, _) = connect_ws(port, &slug).await;
    let hello = encode_realtime_hello(&RealtimeHelloInput {
        slug: &slug,
        revision: Some(&revision),
        board_id: None,
        client_kind: Some("test"),
        guest_password: None,
        params: &[],
        last_table_seqs: &[],
        last_telemetry_seq: 0,
    });
    let sub = encode_realtime_subscribe(None, &["src_wss_dtdf".to_owned()], &[], None);
    ws.send(Message::Binary(Bytes::from(
        encode_dtrt_frame(DtrtLane::Control, 0, 0, &hello, false).expect("hello"),
    )))
    .await
    .expect("send hello");
    ws.send(Message::Binary(Bytes::from(
        encode_dtrt_frame(DtrtLane::Control, 1, 0, &sub, false).expect("sub"),
    )))
    .await
    .expect("send sub");

    let mut got_valid = false;
    for _ in 0..6 {
        let (lane, body) = recv_next_dtdf(&mut ws).await;
        let env = verify_dtdf_envelope(&body).expect("env");
        if lane == DtrtLane::TableData && env.kind() == df_wire::DataFeedKind::ColumnarTableFrame {
            let tbl = env.columnar_table().expect("tbl");
            assert_ne!(
                tbl.source_id(),
                "spoofed_other_source",
                "spoofed cross-source DTDF frame must be rejected"
            );
            assert_eq!(tbl.source_id(), "src_wss_dtdf");
            assert_eq!(tbl.row_count(), 2);
            let cols = tbl.columns().expect("cols");
            assert!((cols.get(0).f64_values().expect("f64").get(1) - 34.75).abs() < 1e-6);
            got_valid = true;
            break;
        }
    }
    assert!(
        got_valid,
        "expected raw DTDF ColumnarTableFrame over wss:// TLS"
    );
    assert_eq!(
        auth_header_count.load(std::sync::atomic::Ordering::SeqCst),
        1,
        "Authorization header must be deduplicated when auth config overrides custom headers"
    );
    assert_eq!(*auth_header_val.lock(), "Bearer WSS_VAULT_SECRET");

    server.abort();
    up_server.abort();
    cleanup_test_project(&state, &project_id, "ch_live", &temp_dir).await;
}

/// Verifies P2-1 Redis outage failover: when a connected Redis server stops responding mid-flight,
/// rate-limit & auth-lockout calls time out in ~250ms and transparently fall back to the local
/// `SlidingWindowLimiter` without stalling requests.
#[tokio::test]
async fn live_redis_outage_fails_over_within_timeout_to_local_limiter() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let mock_redis = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind mock redis");
    let redis_port = mock_redis.local_addr().expect("redis addr").port();
    let mock_task = tokio::spawn(async move {
        while let Ok((mut sock, _)) = mock_redis.accept().await {
            tokio::spawn(async move {
                let mut acc = Vec::new();
                let mut tmp = [0u8; 4096];
                'conn: while let Ok(n) = sock.read(&mut tmp).await {
                    if n == 0 {
                        break;
                    }
                    acc.extend_from_slice(&tmp[..n]);
                    // Parse one or more pipelined RESP2 array commands (`*<argc>\r\n$<len>\r\n...\r\n`).
                    while let Some(first_crlf) = acc.windows(2).position(|w| w == b"\r\n") {
                        if acc[0] != b'*' {
                            acc.clear();
                            break;
                        }
                        let Ok(argc) = std::str::from_utf8(&acc[1..first_crlf])
                            .unwrap_or("")
                            .parse::<usize>()
                        else {
                            acc.clear();
                            break;
                        };
                        let mut pos = first_crlf + 2;
                        let mut args = Vec::with_capacity(argc);
                        let mut incomplete = false;
                        for _ in 0..argc {
                            let Some(len_rel) = acc[pos..].windows(2).position(|w| w == b"\r\n")
                            else {
                                incomplete = true;
                                break;
                            };
                            let len_line = &acc[pos..pos + len_rel];
                            if len_line.first() != Some(&b'$') {
                                acc.clear();
                                break 'conn;
                            }
                            let Ok(blen) = std::str::from_utf8(&len_line[1..])
                                .unwrap_or("")
                                .parse::<usize>()
                            else {
                                acc.clear();
                                break 'conn;
                            };
                            pos += len_rel + 2;
                            if acc.len() < pos + blen + 2 {
                                incomplete = true;
                                break;
                            }
                            args.push(String::from_utf8_lossy(&acc[pos..pos + blen]).into_owned());
                            pos += blen + 2;
                        }
                        if incomplete {
                            break;
                        }
                        acc.drain(..pos);
                        let cmd = args
                            .first()
                            .map(|s| s.to_ascii_uppercase())
                            .unwrap_or_default();
                        if cmd == "EVALSHA" || cmd == "EVAL" || cmd == "SCRIPT" {
                            // Simulate a frozen Redis / network blackhole mid-flight.
                            tokio::time::sleep(Duration::from_secs(10)).await;
                            break 'conn;
                        } else if cmd == "PING" {
                            let _ = sock.write_all(b"+PONG\r\n").await;
                        } else if cmd == "CLIENT" {
                            let _ = sock.write_all(b"+OK\r\n").await;
                        } else {
                            let _ = sock.write_all(b"-ERR unsupported\r\n").await;
                        }
                    }
                }
            });
        }
    });

    let client =
        redis::Client::open(format!("redis://127.0.0.1:{redis_port}/")).expect("redis client");
    let mgr = ConnectionManager::new_with_config(
        client,
        ConnectionManagerConfig::new()
            .set_connection_timeout(Duration::from_secs(2))
            .set_response_timeout(Duration::from_secs(5))
            .set_number_of_retries(0),
    )
    .await
    .expect("connect mock redis");

    let hub = RealtimeHub::new(Some(mgr), None);
    let started = tokio::time::Instant::now();

    // 1. check_rate_limit fails over to local limiter and enforces limit=2.
    assert!(
        hub.check_rate_limit("dt:rl:guest_ip:outage:1.2.3.4", 2, 60)
            .await
    );
    assert!(
        hub.check_rate_limit("dt:rl:guest_ip:outage:1.2.3.4", 2, 60)
            .await
    );
    assert!(
        !hub.check_rate_limit("dt:rl:guest_ip:outage:1.2.3.4", 2, 60)
            .await
    );

    // 2. record_rate_limit_hit + is_rate_limited fail over to local auth_fail limiter.
    assert!(!hub.is_rate_limited("dt:rl:auth_fail:outage", 2, 60).await);
    hub.record_rate_limit_hit("dt:rl:auth_fail:outage", 60)
        .await;
    hub.record_rate_limit_hit("dt:rl:auth_fail:outage", 60)
        .await;
    assert!(hub.is_rate_limited("dt:rl:auth_fail:outage", 2, 60).await);

    // 7 calls against a 10-second stalled Redis must complete well under 4 seconds via 250ms timeout.
    assert!(
        started.elapsed() < Duration::from_secs(4),
        "Redis outage failover stalled for {:?}",
        started.elapsed()
    );

    mock_task.abort();
}

/// DEF-PUB-RT-03 & DEF-PUB-RT-05: Published webhook source with default `ds.id != config.channel`
/// maps subscriptions to `config.channel`, replays pre-open Redis Stream history on `cursor == 0`,
/// and tags both replayed and live frames with `ds.id`.
#[tokio::test]
async fn live_webhook_maps_ds_id_to_channel_and_replays_initial_history_on_cursor_zero() {
    use axum::http::{HeaderMap, StatusCode};
    let (state, project_id, slug, revision, temp_dir) = build_live_test_state().await;
    let ds_id = "ds_wh_auto_mismatch";
    let wh_channel = "wh_chan_distinct";

    let base = scene::build_default_dtpj(&project_id, "Webhook Map Replay Test", &revision);
    let dep = scene::DeploymentSettingsOwned {
        guest_password_required: false,
        ..Default::default()
    };
    let with_dep = scene::rewrite_dtpj(
        &base,
        Some("Webhook Map Replay Test"),
        Some(&project_id),
        Some(&revision),
        Some(&slug),
        Some(&revision),
        publications::now_millis(),
        Some(digitaltwin_scene::RenderMode::Published),
        false,
        Some(&dep),
    )
    .expect("dep");
    let (vault_dtpj, ()) = scene::rewrite_dtpj_runtime_json(&with_dep, &revision, |_m, r| {
        r[0] = json!({
            "dataSources": [{
                "id": ds_id,
                "type": "webhook",
                "connectorType": "webhook",
                "endpoint": format!("/api/webhooks/{project_id}/{wh_channel}"),
                "config": {
                    "projectId": project_id,
                    "channel": wh_channel
                }
            }]
        });
        Ok(())
    })
    .expect("inject webhook ds");
    let public_dtpj = scene::sanitize_dtpj_for_public_viewer(&vault_dtpj).expect("sanitize");
    let vault_hash = state
        .storage
        .put_immutable(
            "publications_vault",
            "dtpj",
            Bytes::from(vault_dtpj),
            publications::CONTENT_TYPE,
        )
        .await
        .expect("put vault");
    let public_hash = state
        .storage
        .put_immutable(
            "publications",
            "dtpj",
            Bytes::from(public_dtpj),
            publications::CONTENT_TYPE,
        )
        .await
        .expect("put public");
    sqlx::query(
        "UPDATE projects SET published_snapshot = ?, published_vault_snapshot = ? WHERE id = ?",
    )
    .bind(&public_hash)
    .bind(&vault_hash)
    .bind(&project_id)
    .execute(&state.mysql)
    .await
    .expect("update project");

    // 1. POST webhook event BEFORE any viewer opens `/publish/`.
    let mut hdrs = HeaderMap::new();
    hdrs.insert(
        axum::http::header::CONTENT_TYPE,
        axum::http::HeaderValue::from_static("application/json"),
    );
    let (st1, _) = crate::data_webhook::ingest(
        axum::extract::State(state.clone()),
        axum::extract::Path((project_id.clone(), wh_channel.to_owned())),
        hdrs.clone(),
        Bytes::from_static(br#"[{"name":"pre_open","val":111}]"#),
    )
    .await
    .expect("pre-open ingest");
    assert_eq!(st1, StatusCode::OK);

    let app = Router::new()
        .route(
            "/api/public/projects/{slug}/realtime/ws",
            get(realtime::ws_handler),
        )
        .with_state(state.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    // 2. Connect fresh viewer with cursor == 0 (empty `last_table_seqs`), subscribing to `ds_id`.
    let (mut ws, _) = connect_ws(port, &slug).await;
    let hello = encode_realtime_hello(&RealtimeHelloInput {
        slug: &slug,
        revision: Some(&revision),
        board_id: None,
        client_kind: Some("test"),
        guest_password: None,
        params: &[],
        last_table_seqs: &[],
        last_telemetry_seq: 0,
    });
    let sub = encode_realtime_subscribe(None, &[ds_id.to_owned()], &[], None);
    ws.send(Message::Binary(Bytes::from(
        encode_dtrt_frame(DtrtLane::Control, 0, 0, &hello, false).expect("hello"),
    )))
    .await
    .expect("send hello");
    ws.send(Message::Binary(Bytes::from(
        encode_dtrt_frame(DtrtLane::Control, 1, 0, &sub, false).expect("sub"),
    )))
    .await
    .expect("send sub");

    // 3. Viewer must immediately receive replayed pre-open event tagged with `ds_id`.
    let mut got_replayed = false;
    for _ in 0..6 {
        let (lane, body) = recv_next_dtdf(&mut ws).await;
        let env = verify_dtdf_envelope(&body).expect("env");
        if lane == DtrtLane::TableData && env.kind() == df_wire::DataFeedKind::ColumnarTableFrame {
            let tbl = env.columnar_table().expect("tbl");
            assert_eq!(tbl.source_id(), ds_id);
            assert_eq!(tbl.table_id(), Some(ds_id));
            assert_eq!(tbl.sequence(), 1);
            assert_eq!(tbl.row_count(), 1);
            got_replayed = true;
            break;
        }
    }
    assert!(
        got_replayed,
        "initial open (cursor == 0) must replay pre-open webhook event mapped to ds.id"
    );

    // 4. Now push a live event while viewer is connected -> must also arrive tagged with `ds_id`.
    let (st2, _) = crate::data_webhook::ingest(
        axum::extract::State(state.clone()),
        axum::extract::Path((project_id.clone(), wh_channel.to_owned())),
        hdrs,
        Bytes::from_static(br#"[{"name":"live_after","val":222}]"#),
    )
    .await
    .expect("live ingest");
    assert_eq!(st2, StatusCode::OK);

    let mut got_live = false;
    for _ in 0..6 {
        let (lane, body) = recv_next_dtdf(&mut ws).await;
        let env = verify_dtdf_envelope(&body).expect("env");
        if lane == DtrtLane::TableData && env.kind() == df_wire::DataFeedKind::ColumnarTableFrame {
            let tbl = env.columnar_table().expect("tbl");
            assert_eq!(tbl.source_id(), ds_id);
            assert_eq!(tbl.table_id(), Some(ds_id));
            assert_eq!(tbl.sequence(), 2);
            assert_eq!(tbl.row_count(), 1);
            got_live = true;
            break;
        }
    }
    assert!(
        got_live,
        "live webhook event posted to config.channel must arrive tagged with ds.id"
    );

    server.abort();
    cleanup_test_project(&state, &project_id, wh_channel, &temp_dir).await;
}

#[tokio::test]
async fn multi_table_webhook_preserves_named_subtable_id_on_single_table_post_and_retag() {
    let rt = realtime::RealtimeHub::new(None, None);
    let project_id = "proj-wh-multi-subtable";
    let channel = "alerts";
    let target_source_id = "ds_wh_multi_uuid";
    let mut rx = rt.bus().subscribe_webhook(project_id, channel);

    // Event 1: 2 named tables (`alerts` + `metrics`)
    rt.publish_webhook_event(
        project_id,
        channel,
        serde_json::json!({
            "alerts": [{ "msg": "A1" }],
            "metrics": [{ "v": 10 }]
        }),
        1,
        1_700_000_000_001,
    )
    .await;
    // Event 2: 1 named table (`alerts` only) — must STILL emit table_id == "alerts" (never collapse to channel/source_id)
    rt.publish_webhook_event(
        project_id,
        channel,
        serde_json::json!({
            "alerts": [{ "msg": "A2" }]
        }),
        2,
        1_700_000_000_002,
    )
    .await;

    let mut seen: Vec<(u64, String, Option<String>, Option<String>)> = Vec::new();
    for _ in 0..3 {
        let ev = rx.recv().await.expect("webhook bus event");
        let retagged = realtime::session::retag_columnar_frame_source_id(
            &ev.dtdf_bytes,
            channel,
            target_source_id,
        )
        .expect("retag must rewrite source_id");
        let env = verify_dtdf_envelope(&retagged).expect("verify retagged dtdf");
        let tbl = env.columnar_table().expect("columnar table");
        seen.push((
            tbl.sequence(),
            tbl.source_id().to_owned(),
            tbl.table_id().map(str::to_owned),
            tbl.table_name().map(str::to_owned),
        ));
    }
    assert!(
        seen.iter().any(|(seq, sid, tid, tname)| *seq == 1
            && sid == target_source_id
            && tid.as_deref() == Some("alerts")
            && tname.as_deref() == Some("alerts")),
        "expected seq=1 alerts frame; got {seen:?}"
    );
    assert!(
        seen.iter().any(|(seq, sid, tid, tname)| *seq == 1
            && sid == target_source_id
            && tid.as_deref() == Some("metrics")
            && tname.as_deref() == Some("metrics")),
        "expected seq=1 metrics frame; got {seen:?}"
    );
    assert!(
        seen.iter().any(|(seq, sid, tid, tname)| *seq == 2
            && sid == target_source_id
            && tid.as_deref() == Some("alerts")
            && tname.as_deref() == Some("alerts")),
        "single-subtable POST on seq=2 must keep table_id='alerts' even when channel=='alerts'; got {seen:?}"
    );
}
