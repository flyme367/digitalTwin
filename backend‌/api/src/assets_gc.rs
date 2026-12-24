//! Orphan `/api/project-assets/*` object storage garbage collector (HTTP + CLI).
//!
//! Scans both active AND soft-deleted `projects` and `asset_templates` rows so
//! restorable items in Trash never lose their referenced binary objects.

use std::{
    collections::{HashMap, HashSet},
    env,
    path::PathBuf,
    time::Duration,
};

use anyhow::Context;
use axum::{body::Bytes, extract::State, response::Response};
use chrono::{DateTime, Utc};
use flatbuffers::FlatBufferBuilder;
use sqlx::{FromRow, MySqlPool, mysql::MySqlPoolOptions};

use crate::{
    AppState,
    error::ApiError,
    object_store::{self, ObjectStore, StoredObjectEntry},
    project_catalog_generated::{
        AssetGcRespMsg, AssetGcRespMsgArgs, CatalogMessageKind, ProjectCatalogEnvelope,
        ProjectCatalogEnvelopeArgs, finish_project_catalog_envelope_buffer,
        root_as_project_catalog_envelope_with_opts,
    },
    scene,
};

const ASSET_URL_NEEDLE: &[u8] = b"/api/project-assets/";
const HASH_HEX_LEN: usize = 64;
const DEFAULT_MIN_AGE_SECONDS: u64 = 3600;
const MAX_SAMPLE_ORPHAN_KEYS: usize = 50;
const GC_REQ_MAX_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct AssetGcSummary {
    pub(crate) dry_run: bool,
    pub(crate) scanned_objects: u64,
    pub(crate) referenced_objects: u64,
    pub(crate) orphan_objects: u64,
    pub(crate) deleted_objects: u64,
    pub(crate) skipped_recent_objects: u64,
    pub(crate) reclaimed_bytes: u64,
    pub(crate) sample_orphan_keys: Vec<String>,
}

#[derive(FromRow)]
struct ProjectRefRow {
    scene: Option<String>,
    published_scene: Option<String>,
    draft_snapshot: Option<String>,
    published_snapshot: Option<String>,
    published_vault_snapshot: Option<String>,
    cover_url: Option<String>,
}

#[derive(FromRow)]
struct TemplateRefRow {
    thumbnail_url: Option<String>,
    payload: String,
    payload_fb: Option<Vec<u8>>,
}

#[derive(FromRow)]
struct TemplateVersionRefRow {
    thumbnail_url: Option<String>,
    payload_fb: Option<Vec<u8>>,
}

#[derive(FromRow)]
struct ProjectHistoryRefRow {
    dtpj_snapshot: String,
    snapshot_url: Option<String>,
}

#[derive(FromRow)]
struct ProjectRefLookupRow {
    id: String,
    name: String,
    deleted_at: Option<DateTime<Utc>>,
    scene: Option<String>,
    published_scene: Option<String>,
    draft_snapshot: Option<String>,
    published_snapshot: Option<String>,
    published_vault_snapshot: Option<String>,
    cover_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AssetProjectReference {
    pub(crate) project_id: String,
    pub(crate) project_name: String,
    pub(crate) in_trash: bool,
    pub(crate) in_draft: bool,
    pub(crate) in_published: bool,
    pub(crate) matched_hashes: Vec<String>,
}

/// Extracts all lowercase 64-hex SHA-256 asset hashes referenced via `/api/project-assets/<hash>`
/// inside raw UTF-8 text or FlatBuffers binary buffers.
pub(crate) fn extract_asset_hashes_from_bytes(bytes: &[u8], out: &mut HashSet<String>) {
    if bytes.len() < ASSET_URL_NEEDLE.len() + HASH_HEX_LEN {
        return;
    }
    let mut start = 0;
    while let Some(rel) = bytes[start..]
        .windows(ASSET_URL_NEEDLE.len())
        .position(|w| w == ASSET_URL_NEEDLE)
    {
        let hash_start = start + rel + ASSET_URL_NEEDLE.len();
        let Some(hash_end) = hash_start.checked_add(HASH_HEX_LEN) else {
            break;
        };
        if hash_end > bytes.len() {
            break;
        }
        let candidate = &bytes[hash_start..hash_end];
        if candidate.iter().all(u8::is_ascii_hexdigit)
            && let Ok(hash_str) = std::str::from_utf8(candidate)
        {
            out.insert(hash_str.to_ascii_lowercase());
            start = hash_end;
            continue;
        }
        start = hash_start;
    }
}

fn should_skip_for_grace_period(
    last_modified: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
    min_age_seconds: u64,
) -> bool {
    if min_age_seconds == 0 {
        return false;
    }
    let Some(lm) = last_modified else {
        // Without a timestamp, conservatively skip deletion to avoid racing an in-flight save.
        return true;
    };
    let age_secs = now.signed_duration_since(lm).num_seconds();
    age_secs < i64::try_from(min_age_seconds).unwrap_or(i64::MAX)
}

pub(crate) async fn evaluate_and_gc_entries(
    entries: &[StoredObjectEntry],
    referenced: &HashSet<String>,
    storage: &ObjectStore,
    dry_run: bool,
    min_age_seconds: u64,
    now: DateTime<Utc>,
) -> Result<AssetGcSummary, ApiError> {
    let mut summary = AssetGcSummary {
        dry_run,
        scanned_objects: u64::try_from(entries.len()).unwrap_or(u64::MAX),
        ..AssetGcSummary::default()
    };

    for entry in entries {
        if referenced.contains(&entry.hash) {
            summary.referenced_objects = summary.referenced_objects.saturating_add(1);
            continue;
        }
        summary.orphan_objects = summary.orphan_objects.saturating_add(1);
        if should_skip_for_grace_period(entry.last_modified, now, min_age_seconds) {
            summary.skipped_recent_objects = summary.skipped_recent_objects.saturating_add(1);
            continue;
        }
        if summary.sample_orphan_keys.len() < MAX_SAMPLE_ORPHAN_KEYS {
            summary.sample_orphan_keys.push(entry.key.clone());
        }
        summary.reclaimed_bytes = summary.reclaimed_bytes.saturating_add(entry.byte_len);
        if !dry_run && storage.delete_immutable("assets", "", &entry.hash).await? {
            summary.deleted_objects = summary.deleted_objects.saturating_add(1);
        }
    }

    Ok(summary)
}

pub(crate) async fn collect_referenced_asset_hashes(
    mysql: &MySqlPool,
    storage: &ObjectStore,
) -> Result<HashSet<String>, ApiError> {
    let mut referenced = HashSet::new();
    let mut scanned_snapshots = HashSet::<(String, String)>::new();

    let project_rows = sqlx::query_as::<_, ProjectRefRow>(
        "SELECT scene, published_scene, draft_snapshot, published_snapshot, published_vault_snapshot, cover_url FROM projects",
    )
    .fetch_all(mysql)
    .await?;

    for row in project_rows {
        if let Some(ref s) = row.scene {
            extract_asset_hashes_from_bytes(s.as_bytes(), &mut referenced);
        }
        if let Some(ref s) = row.published_scene {
            extract_asset_hashes_from_bytes(s.as_bytes(), &mut referenced);
        }
        if let Some(ref url) = row.cover_url {
            extract_asset_hashes_from_bytes(url.as_bytes(), &mut referenced);
        }
        for (namespace, maybe_hash) in [
            ("drafts", row.draft_snapshot),
            ("publications", row.published_snapshot),
            ("publications_vault", row.published_vault_snapshot),
        ] {
            let Some(hash) = maybe_hash.filter(|h| object_store::is_valid_hash(h)) else {
                continue;
            };
            if !scanned_snapshots.insert((namespace.to_owned(), hash.clone())) {
                continue;
            }
            if let Some(bytes) = storage.get_immutable(namespace, "dtpj", &hash).await? {
                extract_asset_hashes_from_bytes(&bytes, &mut referenced);
            }
        }
    }

    let template_rows = sqlx::query_as::<_, TemplateRefRow>(
        "SELECT thumbnail_url, payload, payload_fb FROM asset_templates",
    )
    .fetch_all(mysql)
    .await?;

    for row in template_rows {
        if let Some(ref url) = row.thumbnail_url {
            extract_asset_hashes_from_bytes(url.as_bytes(), &mut referenced);
        }
        if !row.payload.is_empty() {
            extract_asset_hashes_from_bytes(row.payload.as_bytes(), &mut referenced);
        }
        if let Some(ref fb) = row.payload_fb {
            extract_asset_hashes_from_bytes(fb, &mut referenced);
        }
    }

    let version_rows = sqlx::query_as::<_, TemplateVersionRefRow>(
        "SELECT thumbnail_url, payload_fb FROM asset_template_versions",
    )
    .fetch_all(mysql)
    .await?;

    for row in version_rows {
        if let Some(ref url) = row.thumbnail_url {
            extract_asset_hashes_from_bytes(url.as_bytes(), &mut referenced);
        }
        if let Some(ref fb) = row.payload_fb {
            extract_asset_hashes_from_bytes(fb, &mut referenced);
        }
    }

    let history_rows = sqlx::query_as::<_, ProjectHistoryRefRow>(
        "SELECT dtpj_snapshot, snapshot_url FROM project_history_versions",
    )
    .fetch_all(mysql)
    .await?;

    for row in history_rows {
        if let Some(ref url) = row.snapshot_url {
            extract_asset_hashes_from_bytes(url.as_bytes(), &mut referenced);
        }
        if object_store::is_valid_hash(&row.dtpj_snapshot)
            && scanned_snapshots.insert(("drafts".to_owned(), row.dtpj_snapshot.clone()))
            && let Some(bytes) = storage
                .get_immutable("drafts", "dtpj", &row.dtpj_snapshot)
                .await?
        {
            extract_asset_hashes_from_bytes(&bytes, &mut referenced);
        }
    }

    Ok(referenced)
}

fn match_project_ref_hashes(
    project_id: String,
    project_name: String,
    in_trash: bool,
    draft_hashes: &HashSet<String>,
    published_hashes: &HashSet<String>,
    target_hashes: &HashSet<String>,
) -> Option<AssetProjectReference> {
    let mut matched = HashSet::new();
    let mut in_draft = false;
    let mut in_published = false;
    for h in target_hashes {
        if draft_hashes.contains(h) {
            in_draft = true;
            matched.insert(h.clone());
        }
        if published_hashes.contains(h) {
            in_published = true;
            matched.insert(h.clone());
        }
    }
    if matched.is_empty() {
        return None;
    }
    let mut matched_hashes: Vec<String> = matched.into_iter().collect();
    matched_hashes.sort();
    Some(AssetProjectReference {
        project_id,
        project_name,
        in_trash,
        in_draft,
        in_published,
        matched_hashes,
    })
}

pub(crate) async fn find_projects_referencing_hashes(
    mysql: &MySqlPool,
    storage: &ObjectStore,
    target_hashes: &HashSet<String>,
) -> Result<Vec<AssetProjectReference>, ApiError> {
    if target_hashes.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query_as::<_, ProjectRefLookupRow>(
        "SELECT id, name, deleted_at, scene, published_scene, draft_snapshot, published_snapshot, published_vault_snapshot, cover_url
         FROM projects WHERE kind = 'project' ORDER BY updated_at DESC, id",
    )
    .fetch_all(mysql)
    .await?;

    let mut snapshot_hashes_cache = HashMap::<(String, String), HashSet<String>>::new();
    let mut refs = Vec::new();

    for row in rows {
        let mut draft_hashes = HashSet::new();
        if let Some(ref s) = row.scene {
            extract_asset_hashes_from_bytes(s.as_bytes(), &mut draft_hashes);
        }
        if let Some(ref url) = row.cover_url {
            extract_asset_hashes_from_bytes(url.as_bytes(), &mut draft_hashes);
        }
        if let Some(hash) = row
            .draft_snapshot
            .filter(|h| object_store::is_valid_hash(h))
        {
            let key = ("drafts".to_owned(), hash.clone());
            let entry = if let Some(cached) = snapshot_hashes_cache.get(&key) {
                cached.clone()
            } else {
                let mut parsed = HashSet::new();
                if let Some(bytes) = storage.get_immutable("drafts", "dtpj", &hash).await? {
                    extract_asset_hashes_from_bytes(&bytes, &mut parsed);
                }
                snapshot_hashes_cache.insert(key, parsed.clone());
                parsed
            };
            draft_hashes.extend(entry);
        }

        let mut published_hashes = HashSet::new();
        if let Some(ref s) = row.published_scene {
            extract_asset_hashes_from_bytes(s.as_bytes(), &mut published_hashes);
        }
        for (namespace, maybe_hash) in [
            ("publications", row.published_snapshot),
            ("publications_vault", row.published_vault_snapshot),
        ] {
            let Some(hash) = maybe_hash.filter(|h| object_store::is_valid_hash(h)) else {
                continue;
            };
            let key = (namespace.to_owned(), hash.clone());
            let entry = if let Some(cached) = snapshot_hashes_cache.get(&key) {
                cached.clone()
            } else {
                let mut parsed = HashSet::new();
                if let Some(bytes) = storage.get_immutable(namespace, "dtpj", &hash).await? {
                    extract_asset_hashes_from_bytes(&bytes, &mut parsed);
                }
                snapshot_hashes_cache.insert(key, parsed.clone());
                parsed
            };
            published_hashes.extend(entry);
        }

        if let Some(found) = match_project_ref_hashes(
            row.id,
            row.name,
            row.deleted_at.is_some(),
            &draft_hashes,
            &published_hashes,
            target_hashes,
        ) {
            refs.push(found);
        }
    }

    Ok(refs)
}

pub(crate) async fn run_asset_gc(
    mysql: &MySqlPool,
    storage: &ObjectStore,
    dry_run: bool,
    min_age_seconds: u64,
) -> Result<AssetGcSummary, ApiError> {
    let referenced = collect_referenced_asset_hashes(mysql, storage).await?;
    let entries = storage.list_namespace_objects("assets").await?;
    evaluate_and_gc_entries(
        &entries,
        &referenced,
        storage,
        dry_run,
        min_age_seconds,
        Utc::now(),
    )
    .await
}

fn encode_gc_resp_dtpc(summary: &AssetGcSummary) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let sample_offs: Vec<_> = summary
        .sample_orphan_keys
        .iter()
        .map(|k| fbb.create_string(k))
        .collect();
    let samples_vec = fbb.create_vector(&sample_offs);
    let resp = AssetGcRespMsg::create(
        &mut fbb,
        &AssetGcRespMsgArgs {
            dry_run: summary.dry_run,
            scanned_objects: summary.scanned_objects,
            referenced_objects: summary.referenced_objects,
            orphan_objects: summary.orphan_objects,
            deleted_objects: summary.deleted_objects,
            skipped_recent_objects: summary.skipped_recent_objects,
            reclaimed_bytes: summary.reclaimed_bytes,
            sample_orphan_keys: Some(samples_vec),
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::AssetGcResp,
            asset_gc_resp: Some(resp),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

pub(crate) async fn run_gc_http(
    State(state): State<AppState>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let (dry_run, min_age_seconds) = if body.is_empty() {
        (true, DEFAULT_MIN_AGE_SECONDS)
    } else {
        if body.len() > GC_REQ_MAX_BYTES || !scene::is_dtpc_buffer(&body) {
            return Err(ApiError::Invalid("GC 请求体不是有效的 DTPC FlatBuffers"));
        }
        let env =
            root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), &body)
                .map_err(|_| ApiError::Invalid("DTPC FlatBuffers 校验失败"))?;
        if env.kind() != CatalogMessageKind::AssetGcReq {
            return Err(ApiError::Invalid("DTPC 消息类型不是 AssetGcReq"));
        }
        let req = env
            .asset_gc_req()
            .ok_or(ApiError::Invalid("缺少 AssetGcReq 载荷"))?;
        (req.dry_run(), req.min_age_seconds())
    };

    let summary = run_asset_gc(&state.mysql, &state.storage, dry_run, min_age_seconds).await?;
    Ok(scene::fb_response(encode_gc_resp_dtpc(&summary)))
}

pub(crate) async fn run_cli(args: &[String]) -> anyhow::Result<()> {
    let mut dry_run = true;
    let mut min_age_seconds = DEFAULT_MIN_AGE_SECONDS;
    let mut idx = 0;
    while idx < args.len() {
        match args[idx].as_str() {
            "--apply" => dry_run = false,
            "--dry-run" => dry_run = true,
            "--min-age-seconds" => {
                let raw = args
                    .get(idx + 1)
                    .context("missing value for --min-age-seconds")?;
                min_age_seconds = raw
                    .parse::<u64>()
                    .context("parse --min-age-seconds as integer")?;
                idx += 1;
            }
            other => {
                anyhow::bail!(
                    "unknown argument '{other}' (supported: --apply, --dry-run, --min-age-seconds <N>)"
                );
            }
        }
        idx += 1;
    }

    let database_url = env::var("DATABASE_URL").unwrap_or_else(|_| {
        "mysql://digitaltwin:digitaltwin-local@127.0.0.1:3307/digitaltwin?ssl-mode=DISABLED"
            .to_owned()
    });
    let mysql = MySqlPoolOptions::new()
        .max_connections(4)
        .acquire_timeout(Duration::from_secs(5))
        .connect(&database_url)
        .await
        .context("connect to MySQL")?;
    let workspace = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
    let project_data =
        env::var_os("PROJECT_DATA_DIR").map_or_else(|| workspace.join("api/data"), PathBuf::from);
    let storage = ObjectStore::from_env(project_data).context("configure S3 object store")?;
    storage
        .ensure_bucket()
        .await
        .context("ensure S3 object store bucket")?;

    let summary = run_asset_gc(&mysql, &storage, dry_run, min_age_seconds)
        .await
        .map_err(|err| anyhow::anyhow!("asset GC failed: {err}"))?;
    println!(
        "asset-gc dry_run={} scanned={} referenced={} orphan={} skipped_recent={} deleted={} reclaimed_bytes={}",
        summary.dry_run,
        summary.scanned_objects,
        summary.referenced_objects,
        summary.orphan_objects,
        summary.skipped_recent_objects,
        summary.deleted_objects,
        summary.reclaimed_bytes
    );
    for key in &summary.sample_orphan_keys {
        println!("  orphan: {key}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;
    use std::path::PathBuf;

    use chrono::{Duration as ChronoDuration, Utc};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::{
        collect_referenced_asset_hashes, encode_gc_resp_dtpc, evaluate_and_gc_entries,
        extract_asset_hashes_from_bytes, match_project_ref_hashes,
    };
    use crate::{
        object_store::{ObjectStore, StoredObjectEntry},
        project_catalog_generated::{
            CatalogMessageKind, root_as_project_catalog_envelope_with_opts,
        },
        scene::dtpc_verifier_options,
    };

    #[test]
    fn extracts_lowercase_asset_hashes_from_text_and_binary_buffers() {
        let h1 = "A".repeat(64);
        let h2 = "b".repeat(64);
        let mut buf = Vec::new();
        buf.extend_from_slice(&[0_u8, 1, 255, 16]);
        buf.extend_from_slice(format!("/api/project-assets/{h1}/model/gltf-binary").as_bytes());
        buf.extend_from_slice(&[0_u8, 0, 42]);
        buf.extend_from_slice(format!("url=/api/project-assets/{h2}/image/png").as_bytes());
        buf.extend_from_slice(b"/api/project-assets/short/image/png");
        let mut out = HashSet::new();
        extract_asset_hashes_from_bytes(&buf, &mut out);
        assert_eq!(out.len(), 2);
        assert!(out.contains(&"a".repeat(64)));
        assert!(out.contains(&h2));
    }

    #[tokio::test]
    async fn dry_run_apply_and_grace_period_work() {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock s3");
        let addr = listener.local_addr().expect("local addr");
        tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = [0_u8; 1024];
                let _ = stream.read(&mut buf).await;
                let _ = stream
                    .write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
                    .await;
            }
        });

        let storage =
            ObjectStore::for_test(&format!("http://{addr}"), PathBuf::from(".")).expect("storage");
        let now = Utc::now();
        let ref_hash = "1".repeat(64);
        let old_orphan = "2".repeat(64);
        let new_orphan = "3".repeat(64);
        let entries = vec![
            StoredObjectEntry {
                key: format!("assets/{ref_hash}"),
                hash: ref_hash.clone(),
                byte_len: 100,
                last_modified: Some(now - ChronoDuration::days(2)),
                from_local_fallback: false,
            },
            StoredObjectEntry {
                key: format!("assets/{old_orphan}"),
                hash: old_orphan.clone(),
                byte_len: 2048,
                last_modified: Some(now - ChronoDuration::hours(5)),
                from_local_fallback: false,
            },
            StoredObjectEntry {
                key: format!("assets/{new_orphan}"),
                hash: new_orphan.clone(),
                byte_len: 512,
                last_modified: Some(now - ChronoDuration::seconds(30)),
                from_local_fallback: false,
            },
        ];
        let referenced = HashSet::from([ref_hash]);

        let dry = evaluate_and_gc_entries(&entries, &referenced, &storage, true, 3600, now)
            .await
            .expect("dry run");
        assert!(dry.dry_run);
        assert_eq!(dry.scanned_objects, 3);
        assert_eq!(dry.referenced_objects, 1);
        assert_eq!(dry.orphan_objects, 2);
        assert_eq!(dry.skipped_recent_objects, 1);
        assert_eq!(dry.deleted_objects, 0);
        assert_eq!(dry.reclaimed_bytes, 2048);

        let applied = evaluate_and_gc_entries(&entries, &referenced, &storage, false, 3600, now)
            .await
            .expect("apply run");
        assert!(!applied.dry_run);
        assert_eq!(applied.deleted_objects, 1);
        assert_eq!(applied.reclaimed_bytes, 2048);

        let encoded = encode_gc_resp_dtpc(&applied);
        let env = root_as_project_catalog_envelope_with_opts(&dtpc_verifier_options(), &encoded)
            .expect("valid DTPC");
        assert_eq!(env.kind(), CatalogMessageKind::AssetGcResp);
        assert_eq!(env.asset_gc_resp().expect("resp").deleted_objects(), 1);
    }

    #[test]
    fn classifies_project_references_across_draft_published_and_trash() {
        let h1 = "1".repeat(64);
        let h2 = "2".repeat(64);
        let h3 = "3".repeat(64);
        let targets = HashSet::from([h1.clone(), h2.clone()]);
        let draft = HashSet::from([h1.clone()]);
        let published = HashSet::from([h2.clone()]);
        let matched = match_project_ref_hashes(
            "p-1".to_owned(),
            "工厂孪生".to_owned(),
            true,
            &draft,
            &published,
            &targets,
        )
        .expect("should match");
        assert!(matched.in_trash);
        assert!(matched.in_draft);
        assert!(matched.in_published);
        assert_eq!(matched.matched_hashes, vec![h1, h2]);

        let none = match_project_ref_hashes(
            "p-2".to_owned(),
            "无关项目".to_owned(),
            false,
            &HashSet::from([h3]),
            &HashSet::new(),
            &targets,
        );
        assert!(none.is_none());
    }

    #[tokio::test]
    async fn collects_asset_hashes_from_project_history_versions() {
        let database_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "mysql://digitaltwin:digitaltwin-local@127.0.0.1:3307/digitaltwin?ssl-mode=DISABLED"
                .to_owned()
        });
        let pool = match sqlx::mysql::MySqlPoolOptions::new()
            .max_connections(2)
            .acquire_timeout(std::time::Duration::from_secs(3))
            .connect(&database_url)
            .await
        {
            Ok(p) => p,
            Err(_) => return,
        };
        sqlx::migrate!().run(&pool).await.expect("run migrations");

        let tmp = std::env::temp_dir().join(format!("dt-hist-gc-{}", uuid::Uuid::new_v4()));
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock s3");
        let addr = listener.local_addr().expect("local addr");
        let server_task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = [0_u8; 4096];
                let _ = stream.read(&mut buf).await;
                let _ = stream
                    .write_all(
                        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    )
                    .await;
            }
        });
        let storage =
            ObjectStore::for_test(&format!("http://{addr}"), tmp.clone()).expect("storage");
        let asset_hash = "d".repeat(64);
        let snap_hash = "e".repeat(64);
        let snap_url = format!("/api/project-assets/{asset_hash}/image/webp");
        let payload = format!("dtpj-ref:/api/project-assets/{snap_hash}/image/png");
        let dtpj_hash = "f".repeat(64);
        let drafts_dir = tmp.join("drafts");
        std::fs::create_dir_all(&drafts_dir).expect("create drafts fallback dir");
        std::fs::write(drafts_dir.join(&dtpj_hash), payload.as_bytes()).expect("write fake dtpj");

        let hist_id = uuid::Uuid::new_v4().to_string();
        let proj_id = uuid::Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO project_history_versions
             (id, project_id, revision, dtpj_snapshot, snapshot_url, action)
             VALUES (?, ?, 'rev-gc', ?, ?, 'save')",
        )
        .bind(&hist_id)
        .bind(&proj_id)
        .bind(&dtpj_hash)
        .bind(&snap_url)
        .execute(&pool)
        .await
        .expect("insert history row");

        let referenced = collect_referenced_asset_hashes(&pool, &storage)
            .await
            .expect("collect refs");
        assert!(referenced.contains(&asset_hash));
        assert!(referenced.contains(&snap_hash));

        server_task.abort();
        sqlx::query("DELETE FROM project_history_versions WHERE id = ?")
            .bind(&hist_id)
            .execute(&pool)
            .await
            .expect("cleanup history row");
        let _ = std::fs::remove_dir_all(tmp);
    }

    #[tokio::test]
    async fn collects_asset_hashes_from_project_cover_url() {
        let database_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "mysql://digitaltwin:digitaltwin-local@127.0.0.1:3307/digitaltwin?ssl-mode=DISABLED"
                .to_owned()
        });
        let pool = match sqlx::mysql::MySqlPoolOptions::new()
            .max_connections(2)
            .acquire_timeout(std::time::Duration::from_secs(3))
            .connect(&database_url)
            .await
        {
            Ok(p) => p,
            Err(_) => return,
        };
        sqlx::migrate!().run(&pool).await.expect("run migrations");

        let tmp = std::env::temp_dir().join(format!("dt-cover-gc-{}", uuid::Uuid::new_v4()));
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock s3");
        let addr = listener.local_addr().expect("local addr");
        let server_task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = [0_u8; 4096];
                let _ = stream.read(&mut buf).await;
                let _ = stream
                    .write_all(
                        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    )
                    .await;
            }
        });
        let storage =
            ObjectStore::for_test(&format!("http://{addr}"), tmp.clone()).expect("storage");
        let cover_hash = "9".repeat(64);
        let cover_url = format!("/api/project-assets/{cover_hash}/image/webp");
        let proj_id = uuid::Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO projects (id, name, kind, tags, cover_url)
             VALUES (?, 'cover-gc-test', 'project', '[]', ?)",
        )
        .bind(&proj_id)
        .bind(&cover_url)
        .execute(&pool)
        .await
        .expect("insert project with cover");

        let referenced = collect_referenced_asset_hashes(&pool, &storage)
            .await
            .expect("collect refs");
        assert!(referenced.contains(&cover_hash));

        let refs = super::find_projects_referencing_hashes(
            &pool,
            &storage,
            &HashSet::from([cover_hash.clone()]),
        )
        .await
        .expect("find project refs");
        assert!(refs.iter().any(|r| r.project_id == proj_id && r.in_draft));

        server_task.abort();
        sqlx::query("DELETE FROM projects WHERE id = ?")
            .bind(&proj_id)
            .execute(&pool)
            .await
            .expect("cleanup cover project");
        let _ = std::fs::remove_dir_all(tmp);
    }
}
