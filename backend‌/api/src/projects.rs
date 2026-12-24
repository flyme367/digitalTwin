//! Pure FlatBuffers (`DTPC` + `DTPJ`) workspace project & folder handlers (zero JSON).

use std::{collections::HashSet, sync::Arc};

use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use digitaltwin_scene::RenderMode;
use flatbuffers::FlatBufferBuilder;
use redis::AsyncCommands;
use serde::Deserialize;
use serde_json::{Map, Value};
use sqlx::{FromRow, MySql, QueryBuilder, Transaction};
use tokio::{sync::Semaphore, task::JoinSet};
use uuid::Uuid;

use crate::{
    AppState,
    error::ApiError,
    object_store,
    project_catalog_generated::{
        CatalogMessageKind, ProjectCatalogEnvelope, ProjectCatalogEnvelopeArgs, ProjectDetailMsg,
        ProjectDetailMsgArgs, ProjectEntryKind, ProjectExportRespMsg, ProjectExportRespMsgArgs,
        ProjectHistoryAction, ProjectHistoryItem, ProjectHistoryItemArgs, ProjectHistoryListMsg,
        ProjectHistoryListMsgArgs, ProjectListMsg, ProjectListMsgArgs, ProjectRecordMeta,
        ProjectRecordMetaArgs, ProjectTrashAction, finish_project_catalog_envelope_buffer,
        root_as_project_catalog_envelope_with_opts,
    },
    publications, scene,
    templates::ProjectTemplate,
};

const NAME_LIMIT: usize = 120;
const TAG_LIMIT: usize = 24;
const LIST_SUMMARY_CONCURRENCY: usize = 8;
const MAX_STATIC_SNAPSHOT_ROWS: usize = 100;
const MAX_PROJECT_HISTORY_VERSIONS: usize = 50;
const MAX_HISTORY_SNAPSHOT_URL_LEN: usize = 255;
const MAX_COVER_URL_LEN: usize = 255;
const PROJECT_HISTORY_COLUMNS: &str = "id, project_id, revision, dtpj_snapshot, snapshot_url,
    action, restore_target_timestamp_ms, created_at";
const PROJECT_COLUMNS: &str = "id, name, CAST(kind AS CHAR) AS kind, folder_id, tags,
    template_id, draft_revision, draft_snapshot, published_slug, published_revision,
    published_snapshot, created_at, updated_at, deleted_at, pinned_at, cover_url";

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum EntryKind {
    Project,
    Folder,
}

impl EntryKind {
    fn from_db(raw: &str) -> Result<Self, ApiError> {
        match raw {
            "project" => Ok(Self::Project),
            "folder" => Ok(Self::Folder),
            _ => Err(ApiError::Invalid("无效的项目条目类型")),
        }
    }

    const fn as_db(self) -> &'static str {
        match self {
            Self::Project => "project",
            Self::Folder => "folder",
        }
    }

    const fn to_wire(self) -> ProjectEntryKind {
        match self {
            Self::Project => ProjectEntryKind::Project,
            Self::Folder => ProjectEntryKind::Folder,
        }
    }

    const fn from_wire(k: ProjectEntryKind) -> Self {
        match k {
            ProjectEntryKind::Folder => Self::Folder,
            _ => Self::Project,
        }
    }
}

#[derive(FromRow)]
struct ProjectRow {
    id: String,
    name: String,
    kind: String,
    folder_id: Option<String>,
    tags: String,
    template_id: Option<String>,
    draft_revision: Option<String>,
    draft_snapshot: Option<String>,
    published_slug: Option<String>,
    published_revision: Option<String>,
    published_snapshot: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
    pinned_at: Option<DateTime<Utc>>,
    cover_url: Option<String>,
}

struct ProjectMeta {
    id: String,
    name: String,
    kind: EntryKind,
    folder_id: Option<String>,
    tags: Vec<String>,
    template_id: Option<String>,
    draft_revision: Option<String>,
    published_slug: Option<String>,
    published_hash: Option<String>,
    created_at_ms: u64,
    updated_at_ms: u64,
    deleted_at_ms: u64,
    pinned_at_ms: u64,
    cover_url: Option<String>,
}

impl TryFrom<ProjectRow> for ProjectMeta {
    type Error = ApiError;

    fn try_from(row: ProjectRow) -> Result<Self, Self::Error> {
        let kind = EntryKind::from_db(&row.kind)?;
        Ok(Self {
            id: row.id,
            name: row.name,
            kind,
            folder_id: row.folder_id,
            tags: decode_tags_db(&row.tags),
            template_id: row.template_id,
            draft_revision: row.draft_revision,
            published_slug: row.published_slug,
            published_hash: row.published_snapshot,
            created_at_ms: dt_to_ms(row.created_at),
            updated_at_ms: dt_to_ms(row.updated_at),
            deleted_at_ms: row.deleted_at.map_or(0, dt_to_ms),
            pinned_at_ms: row.pinned_at.map_or(0, dt_to_ms),
            cover_url: row.cover_url,
        })
    }
}

fn dt_to_ms(dt: DateTime<Utc>) -> u64 {
    u64::try_from(dt.timestamp_millis().max(0)).unwrap_or(0)
}

#[derive(Deserialize)]
pub(crate) struct ListProjects {
    query: Option<String>,
    kind: Option<String>,
}

struct ParsedUpsert {
    name: Option<String>,
    kind: Option<EntryKind>,
    folder_id: Option<Option<String>>,
    tags: Option<Vec<String>>,
    template_id: Option<String>,
    expected_revision: Option<Option<String>>,
    dtpj_snapshot: Option<Bytes>,
    clear_scene: bool,
    history_snapshot_url: Option<String>,
    pinned: Option<bool>,
    cover_url: Option<Option<String>>,
}

#[derive(Clone, FromRow)]
struct ProjectHistoryRow {
    id: String,
    project_id: String,
    revision: String,
    dtpj_snapshot: String,
    snapshot_url: Option<String>,
    action: String,
    restore_target_timestamp_ms: Option<u64>,
    created_at: DateTime<Utc>,
}

fn validate_internal_asset_url(
    raw: &str,
    max_len: usize,
    err_msg: &'static str,
) -> Result<Option<String>, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > max_len
        || !trimmed.starts_with("/api/project-assets/")
        || trimmed
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control())
    {
        return Err(ApiError::Invalid(err_msg));
    }
    Ok(Some(trimmed.to_owned()))
}

fn validate_history_snapshot_url(raw: &str) -> Result<Option<String>, ApiError> {
    validate_internal_asset_url(raw, MAX_HISTORY_SNAPSHOT_URL_LEN, "无效的历史快照地址")
}

fn validate_cover_url(raw: &str) -> Result<Option<String>, ApiError> {
    validate_internal_asset_url(raw, MAX_COVER_URL_LEN, "无效的项目封面地址")
}

pub(crate) fn normalize_folder_id(id: Option<&str>) -> Result<Option<String>, ApiError> {
    id.filter(|v| !v.trim().is_empty())
        .map(|id| {
            Uuid::parse_str(id.trim())
                .map(|value| value.to_string())
                .map_err(|_| ApiError::Invalid("目标文件夹不存在"))
        })
        .transpose()
}

pub(crate) fn validate_label<'a>(
    label: &'a str,
    limit: usize,
    message: &'static str,
) -> Result<&'a str, ApiError> {
    let label = label.trim();
    if label.is_empty() || label.chars().count() > limit || label.chars().any(char::is_control) {
        return Err(ApiError::Invalid(message));
    }
    Ok(label)
}

#[cfg(test)]
fn decode_upsert(bytes: &[u8]) -> Result<ParsedUpsert, ApiError> {
    decode_upsert_bytes(&Bytes::copy_from_slice(bytes))
}

fn decode_upsert_bytes(body: &Bytes) -> Result<ParsedUpsert, ApiError> {
    let bytes = body.as_ref();
    if bytes.is_empty() {
        return Err(ApiError::Invalid("请求体缺少 DTPC FlatBuffers 数据"));
    }
    if bytes.len() > scene::MAX_DTPJ_BYTES {
        return Err(ApiError::Invalid("DTPC 请求体超出大小上限"));
    }
    if !scene::is_dtpc_buffer(bytes) {
        return Err(ApiError::Invalid("请求缺少 DTPC FlatBuffers 文件头标识"));
    }
    let env = root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), bytes)
        .map_err(|err| ApiError::InvalidDetail(format!("DTPC 请求体格式无效: {err}")))?;
    if env.kind() != CatalogMessageKind::ProjectUpsert {
        return Err(ApiError::Invalid("DTPC 消息类型必须为 ProjectUpsert"));
    }
    let msg = env
        .project_upsert()
        .ok_or(ApiError::Invalid("DTPC 消息缺少 project_upsert 字段"))?;

    let folder_id = if msg.clear_folder_id() {
        Some(None)
    } else if let Some(fid) = msg.folder_id() {
        if fid.trim().is_empty() {
            None
        } else {
            Some(normalize_folder_id(Some(fid))?)
        }
    } else {
        None
    };

    let expected_revision = if msg.clear_expected_revision() {
        Some(None)
    } else {
        msg.expected_revision().map(|rev| {
            let trimmed = rev.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_owned())
            }
        })
    };

    let tags = if msg.has_tags() {
        Some(
            msg.tags()
                .map(|list| list.iter().map(str::to_owned).collect())
                .unwrap_or_default(),
        )
    } else {
        None
    };

    let dtpj_snapshot = match msg.dtpj_snapshot() {
        Some(vec) => {
            let raw = vec.bytes();
            crate::boards::validate_dtpj_boards(raw)?;
            Some(if raw.is_empty() {
                Bytes::new()
            } else {
                body.slice_ref(raw)
            })
        }
        None => None,
    };

    let history_snapshot_url = match msg.history_snapshot_url() {
        Some(raw) => validate_history_snapshot_url(raw)?,
        None => None,
    };

    let cover_url = if msg.clear_cover_url() {
        Some(None)
    } else if let Some(raw) = msg.cover_url() {
        Some(validate_cover_url(raw)?)
    } else {
        None
    };

    Ok(ParsedUpsert {
        name: msg.name().map(str::to_owned),
        kind: msg.has_kind().then(|| EntryKind::from_wire(msg.kind())),
        folder_id,
        tags,
        template_id: msg
            .template_id()
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned),
        expected_revision,
        dtpj_snapshot,
        clear_scene: msg.clear_scene(),
        history_snapshot_url,
        pinned: msg.has_pinned().then(|| msg.pinned()),
        cover_url,
    })
}

struct ProjectListEntry {
    meta: ProjectMeta,
    dtpj_summary: Option<Vec<u8>>,
}

fn build_meta_offset<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    meta: &ProjectMeta,
    dtpj_summary: Option<&[u8]>,
) -> flatbuffers::WIPOffset<ProjectRecordMeta<'a>> {
    let id = fbb.create_string(&meta.id);
    let name = fbb.create_string(&meta.name);
    let folder_id = meta.folder_id.as_deref().map(|s| fbb.create_string(s));
    let template_id = meta.template_id.as_deref().map(|s| fbb.create_string(s));
    let draft_revision = meta.draft_revision.as_deref().map(|s| fbb.create_string(s));
    let published_slug = meta.published_slug.as_deref().map(|s| fbb.create_string(s));
    let published_hash = meta.published_hash.as_deref().map(|s| fbb.create_string(s));
    let tags = if meta.tags.is_empty() {
        None
    } else {
        let offs: Vec<_> = meta.tags.iter().map(|t| fbb.create_string(t)).collect();
        Some(fbb.create_vector(&offs))
    };
    let dtpj_summary = dtpj_summary.map(|bytes| fbb.create_vector(bytes));
    let cover_url = meta.cover_url.as_deref().map(|s| fbb.create_string(s));

    ProjectRecordMeta::create(
        fbb,
        &ProjectRecordMetaArgs {
            id: Some(id),
            name: Some(name),
            kind: meta.kind.to_wire(),
            folder_id,
            tags,
            template_id,
            draft_revision,
            published_slug,
            published_hash,
            created_at_ms: meta.created_at_ms,
            updated_at_ms: meta.updated_at_ms,
            dtpj_summary,
            deleted_at_ms: meta.deleted_at_ms,
            pinned_at_ms: meta.pinned_at_ms,
            cover_url,
        },
    )
}

fn encode_project_list_dtpc(items: &[ProjectListEntry]) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let item_offsets: Vec<_> = items
        .iter()
        .map(|item| build_meta_offset(&mut fbb, &item.meta, item.dtpj_summary.as_deref()))
        .collect();
    let items_vec = fbb.create_vector(&item_offsets);
    let list_msg = ProjectListMsg::create(
        &mut fbb,
        &ProjectListMsgArgs {
            items: Some(items_vec),
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::ProjectList,
            project_list: Some(list_msg),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

fn encode_project_history_list_dtpc(items: &[ProjectHistoryRow]) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let item_offsets: Vec<_> = items
        .iter()
        .enumerate()
        .map(|(index, row)| {
            let id = fbb.create_string(&row.id);
            let project_id = fbb.create_string(&row.project_id);
            let revision = fbb.create_string(&row.revision);
            let snapshot_url = row.snapshot_url.as_deref().map(|u| fbb.create_string(u));
            let action = if row.action == "restore" {
                ProjectHistoryAction::Restore
            } else {
                ProjectHistoryAction::Save
            };
            ProjectHistoryItem::create(
                &mut fbb,
                &ProjectHistoryItemArgs {
                    id: Some(id),
                    project_id: Some(project_id),
                    revision: Some(revision),
                    snapshot_url,
                    action,
                    restore_target_timestamp_ms: row.restore_target_timestamp_ms.unwrap_or(0),
                    created_at_ms: dt_to_ms(row.created_at),
                    is_current: index == 0,
                },
            )
        })
        .collect();
    let items_vec = fbb.create_vector(&item_offsets);
    let list_msg = ProjectHistoryListMsg::create(
        &mut fbb,
        &ProjectHistoryListMsgArgs {
            items: Some(items_vec),
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::ProjectHistoryList,
            project_history_list: Some(list_msg),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

async fn insert_project_history_tx(
    tx: &mut Transaction<'_, MySql>,
    project_id: &str,
    revision: &str,
    dtpj_hash: &str,
    snapshot_url: Option<&str>,
    action: &str,
    restore_target_timestamp_ms: Option<u64>,
) -> Result<(), ApiError> {
    let history_id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO project_history_versions
         (id, project_id, revision, dtpj_snapshot, snapshot_url, action, restore_target_timestamp_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&history_id)
    .bind(project_id)
    .bind(revision)
    .bind(dtpj_hash)
    .bind(snapshot_url)
    .bind(action)
    .bind(restore_target_timestamp_ms)
    .execute(&mut **tx)
    .await?;

    let overflow_ids: Vec<(String,)> = sqlx::query_as(
        "SELECT id FROM project_history_versions
         WHERE project_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 18446744073709551615 OFFSET ?",
    )
    .bind(project_id)
    .bind(u64::try_from(MAX_PROJECT_HISTORY_VERSIONS).unwrap_or(50))
    .fetch_all(&mut **tx)
    .await?;

    for chunk in overflow_ids.chunks(128) {
        let mut qb = QueryBuilder::new("DELETE FROM project_history_versions WHERE id IN (");
        let mut sep = qb.separated(", ");
        for (old_id,) in chunk {
            sep.push_bind(old_id);
        }
        sep.push_unseparated(")");
        qb.build().execute(&mut **tx).await?;
    }
    Ok(())
}

pub(crate) async fn list_history(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let id = Uuid::parse_str(&id)
        .map(|value| value.to_string())
        .map_err(|_| ApiError::NotFound)?;
    let row = sqlx::query_as::<_, ProjectRow>(&format!(
        "SELECT {PROJECT_COLUMNS} FROM projects WHERE id = ? AND kind = 'project' AND deleted_at IS NULL"
    ))
    .bind(&id)
    .fetch_optional(&state.mysql)
    .await?
    .ok_or(ApiError::NotFound)?;

    let mut history = sqlx::query_as::<_, ProjectHistoryRow>(&format!(
        "SELECT {PROJECT_HISTORY_COLUMNS}
         FROM project_history_versions
         WHERE project_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT ?",
    ))
    .bind(&id)
    .bind(u64::try_from(MAX_PROJECT_HISTORY_VERSIONS).unwrap_or(50))
    .fetch_all(&state.mysql)
    .await?;

    if history.is_empty()
        && let Some(hash) = row.draft_snapshot.clone()
    {
        let rev = row.draft_revision.clone().unwrap_or_else(|| row.id.clone());
        history.push(ProjectHistoryRow {
            id: rev.clone(),
            project_id: row.id,
            revision: rev,
            dtpj_snapshot: hash,
            snapshot_url: None,
            action: "save".to_owned(),
            restore_target_timestamp_ms: None,
            created_at: row.updated_at,
        });
    }

    Ok(scene::fb_response(encode_project_history_list_dtpc(
        &history,
    )))
}

pub(crate) async fn read_history_version(
    State(state): State<AppState>,
    Path((id, version_id)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let id = Uuid::parse_str(&id)
        .map(|value| value.to_string())
        .map_err(|_| ApiError::NotFound)?;
    let project = sqlx::query_as::<_, ProjectRow>(&format!(
        "SELECT {PROJECT_COLUMNS} FROM projects WHERE id = ? AND kind = 'project' AND deleted_at IS NULL"
    ))
    .bind(&id)
    .fetch_optional(&state.mysql)
    .await?
    .ok_or(ApiError::NotFound)?;

    let target = sqlx::query_as::<_, ProjectHistoryRow>(&format!(
        "SELECT {PROJECT_HISTORY_COLUMNS}
         FROM project_history_versions
         WHERE id = ? AND project_id = ?",
    ))
    .bind(&version_id)
    .bind(&id)
    .fetch_optional(&state.mysql)
    .await?;

    let (revision, hash) = if let Some(row) = target {
        (row.revision, row.dtpj_snapshot)
    } else {
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM project_history_versions WHERE project_id = ?",
        )
        .bind(&id)
        .fetch_one(&state.mysql)
        .await?;
        let fallback_rev = project
            .draft_revision
            .clone()
            .unwrap_or_else(|| project.id.clone());
        if count == 0
            && version_id == fallback_rev
            && let Some(hash) = project.draft_snapshot.clone()
        {
            (fallback_rev, hash)
        } else {
            return Err(ApiError::NotFound);
        }
    };

    let bytes = state
        .storage
        .get_immutable("drafts", "dtpj", &hash)
        .await?
        .ok_or(ApiError::NotFound)?;
    let mut meta = ProjectMeta::try_from(project)?;
    meta.draft_revision = Some(revision);
    Ok(scene::fb_response(encode_project_detail_dtpc(
        &meta,
        Some(&bytes),
    )))
}

pub(crate) async fn restore_history_version(
    State(state): State<AppState>,
    Path((id, version_id)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let id = Uuid::parse_str(&id)
        .map(|value| value.to_string())
        .map_err(|_| ApiError::NotFound)?;

    let mut tx = state.mysql.begin().await?;
    let existing = sqlx::query_as::<_, ProjectRow>(&format!(
        "SELECT {PROJECT_COLUMNS} FROM projects WHERE id = ? AND kind = 'project' AND deleted_at IS NULL FOR UPDATE"
    ))
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;

    let target = sqlx::query_as::<_, ProjectHistoryRow>(&format!(
        "SELECT {PROJECT_HISTORY_COLUMNS}
         FROM project_history_versions
         WHERE id = ? AND project_id = ?",
    ))
    .bind(&version_id)
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;

    let source_bytes = state
        .storage
        .get_immutable("drafts", "dtpj", &target.dtpj_snapshot)
        .await?
        .ok_or(ApiError::NotFound)?;

    let new_rev = Uuid::new_v4().to_string();
    let canonical = scene::rewrite_dtpj(
        &source_bytes,
        Some(&existing.name),
        Some(&id),
        Some(&new_rev),
        existing.published_slug.as_deref(),
        existing.published_revision.as_deref(),
        publications::now_millis(),
        Some(RenderMode::Editor),
        false,
        None,
    )?;
    let canonical = Bytes::from(canonical);
    let new_hash = state
        .storage
        .put_immutable(
            "drafts",
            "dtpj",
            canonical.clone(),
            scene::FLATBUFFERS_CONTENT_TYPE,
        )
        .await?;

    sqlx::query(
        "UPDATE projects
         SET draft_revision = ?, draft_snapshot = ?, scene = NULL, boards = NULL,
             updated_at = CURRENT_TIMESTAMP(6)
         WHERE id = ? AND deleted_at IS NULL",
    )
    .bind(&new_rev)
    .bind(&new_hash)
    .bind(&id)
    .execute(&mut *tx)
    .await?;

    insert_project_history_tx(
        &mut tx,
        &id,
        &new_rev,
        &new_hash,
        target.snapshot_url.as_deref(),
        "restore",
        Some(dt_to_ms(target.created_at)),
    )
    .await?;

    let updated = fetch_row_in_tx(&mut tx, &id).await?;
    tx.commit().await?;

    let meta = ProjectMeta::try_from(updated)?;
    Ok(scene::fb_response(encode_project_detail_dtpc(
        &meta,
        Some(&canonical),
    )))
}

fn encode_project_detail_dtpc(meta: &ProjectMeta, dtpj_snapshot: Option<&[u8]>) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let meta_off = build_meta_offset(&mut fbb, meta, None);
    let snap_off = dtpj_snapshot.map(|bytes| fbb.create_vector(bytes));
    let detail = ProjectDetailMsg::create(
        &mut fbb,
        &ProjectDetailMsgArgs {
            meta: Some(meta_off),
            dtpj_snapshot: snap_off,
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::ProjectDetail,
            project_detail: Some(detail),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

pub(crate) fn fallback_dtpj_for_seed(
    templates: &[ProjectTemplate],
    project_id: &str,
    project_name: &str,
    draft_revision: &str,
) -> Vec<u8> {
    let tpl_id = match project_id {
        "50a17058-5c65-49d5-a832-c3bffb7dcf31" => Some("industrial-park"),
        "a8490fb6-bfd5-441a-b83e-75bc1628d72e" => Some("warehouse"),
        _ => None,
    };
    if let Some(id) = tpl_id
        && let Some(tpl) = templates.iter().find(|t| t.id == id)
        && let Ok(rewritten) = scene::rewrite_dtpj(
            &tpl.dtpj_snapshot,
            Some(project_name),
            Some(project_id),
            Some(draft_revision),
            None,
            None,
            0,
            Some(RenderMode::Editor),
            true,
            None,
        )
    {
        return rewritten;
    }
    scene::build_default_dtpj(project_id, project_name, draft_revision)
}

async fn load_or_hydrate_project_dtpj(
    state: &AppState,
    row: &ProjectRow,
) -> Result<(Option<Bytes>, Option<String>), ApiError> {
    if EntryKind::from_db(&row.kind)? == EntryKind::Folder {
        return Ok((None, row.draft_revision.clone()));
    }

    if let Some(ref hash) = row.draft_snapshot
        && let Some(bytes) = state.storage.get_immutable("drafts", "dtpj", hash).await?
    {
        let _ = scene::validate_dtpj(&bytes)?;
        return Ok((Some(bytes), row.draft_revision.clone()));
    }

    let rev = row
        .draft_revision
        .clone()
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let dtpj = Bytes::from(fallback_dtpj_for_seed(
        &state.templates,
        &row.id,
        &row.name,
        &rev,
    ));
    if row.deleted_at.is_some() {
        return Ok((Some(dtpj), Some(rev)));
    }
    let hash = state
        .storage
        .put_immutable(
            "drafts",
            "dtpj",
            dtpj.clone(),
            scene::FLATBUFFERS_CONTENT_TYPE,
        )
        .await?;
    sqlx::query(
        "UPDATE projects
         SET draft_snapshot = ?, draft_revision = ?, scene = NULL, boards = NULL
         WHERE id = ? AND deleted_at IS NULL",
    )
    .bind(&hash)
    .bind(&rev)
    .bind(&row.id)
    .execute(&state.mysql)
    .await?;

    Ok((Some(dtpj), Some(rev)))
}

async fn build_project_list_response(
    state: &AppState,
    rows: Vec<ProjectRow>,
) -> Result<Response, ApiError> {
    let mut ordered_entries: Vec<Option<ProjectListEntry>> =
        std::iter::repeat_with(|| None).take(rows.len()).collect();
    let semaphore = Arc::new(Semaphore::new(LIST_SUMMARY_CONCURRENCY));
    let mut join_set = JoinSet::new();

    for (idx, row) in rows.into_iter().enumerate() {
        if EntryKind::from_db(&row.kind)? == EntryKind::Folder {
            ordered_entries[idx] = Some(ProjectListEntry {
                meta: ProjectMeta::try_from(row)?,
                dtpj_summary: None,
            });
            continue;
        }
        let state = state.clone();
        let sem = Arc::clone(&semaphore);
        join_set.spawn(async move {
            let _permit = sem
                .acquire()
                .await
                .map_err(|_| ApiError::Storage(std::io::Error::other("项目摘要信号量已关闭")))?;
            let mut row = row;
            let (dtpj, rev) = load_or_hydrate_project_dtpj(&state, &row).await?;
            row.draft_revision = rev;
            let dtpj_summary = dtpj.as_deref().map(scene::build_dtpj_summary).transpose()?;
            let meta = ProjectMeta::try_from(row)?;
            Ok::<_, ApiError>((idx, ProjectListEntry { meta, dtpj_summary }))
        });
    }

    while let Some(joined) = join_set.join_next().await {
        let (idx, entry) = joined.map_err(|err| {
            ApiError::Storage(std::io::Error::other(format!("项目摘要任务失败: {err}")))
        })??;
        ordered_entries[idx] = Some(entry);
    }

    let entries: Vec<ProjectListEntry> = ordered_entries.into_iter().flatten().collect();
    Ok(scene::fb_response(encode_project_list_dtpc(&entries)))
}

fn push_list_filters(
    query: &mut QueryBuilder<'_, MySql>,
    filter: &ListProjects,
) -> Result<(), ApiError> {
    if let Some(raw_kind) = filter
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let kind = EntryKind::from_db(raw_kind)?;
        query.push(" AND kind = ");
        query.push_bind(kind.as_db());
    }

    if let Some(search) = filter
        .query
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let escaped = search
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let pattern = format!("%{escaped}%");
        query.push(" AND (name LIKE ");
        query.push_bind(pattern.clone());
        query.push(" ESCAPE '\\\\' OR tags LIKE ");
        query.push_bind(pattern);
        query.push(" ESCAPE '\\\\')");
    }
    Ok(())
}

pub(crate) async fn list(
    State(state): State<AppState>,
    Query(filter): Query<ListProjects>,
) -> Result<Response, ApiError> {
    let mut query = QueryBuilder::new(format!(
        "SELECT {PROJECT_COLUMNS} FROM projects WHERE deleted_at IS NULL"
    ));
    push_list_filters(&mut query, &filter)?;
    query.push(" ORDER BY (kind = 'folder') DESC, (pinned_at IS NOT NULL) DESC, pinned_at DESC, updated_at DESC");

    let rows: Vec<ProjectRow> = query.build_query_as().fetch_all(&state.mysql).await?;
    build_project_list_response(&state, rows).await
}

pub(crate) async fn list_trash(
    State(state): State<AppState>,
    Query(filter): Query<ListProjects>,
) -> Result<Response, ApiError> {
    let mut query = QueryBuilder::new(format!(
        "SELECT {PROJECT_COLUMNS} FROM projects WHERE deleted_at IS NOT NULL"
    ));
    push_list_filters(&mut query, &filter)?;
    query.push(" ORDER BY (kind = 'folder') DESC, deleted_at DESC");

    let rows: Vec<ProjectRow> = query.build_query_as().fetch_all(&state.mysql).await?;
    build_project_list_response(&state, rows).await
}

pub(crate) async fn read(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let mut row = fetch_row(&state, &id).await?;
    let (dtpj, rev) = load_or_hydrate_project_dtpj(&state, &row).await?;
    row.draft_revision = rev;
    let meta = ProjectMeta::try_from(row)?;
    Ok(scene::fb_response(encode_project_detail_dtpc(
        &meta,
        dtpj.as_deref(),
    )))
}

fn encode_dtpc_ok() -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::Ok,
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

fn encode_project_export_resp_dtpc(dtpj_bytes: &[u8], filename: &str) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let bytes_off = fbb.create_vector(dtpj_bytes);
    let file_off = fbb.create_string(filename);
    let resp = ProjectExportRespMsg::create(
        &mut fbb,
        &ProjectExportRespMsgArgs {
            dtpj_bytes: Some(bytes_off),
            filename: Some(file_off),
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::ProjectExportResp,
            project_export_resp: Some(resp),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

fn decode_export_req_bytes(body: &Bytes) -> Result<(bool, Option<Bytes>), ApiError> {
    let bytes = body.as_ref();
    if bytes.is_empty() {
        return Ok((false, None));
    }
    if bytes.len() > scene::MAX_DTPJ_BYTES {
        return Err(ApiError::Invalid("DTPC 请求体超出大小上限"));
    }
    if !scene::is_dtpc_buffer(bytes) {
        return Err(ApiError::Invalid("请求缺少 DTPC FlatBuffers 文件头标识"));
    }
    let env = root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), bytes)
        .map_err(|err| ApiError::InvalidDetail(format!("DTPC 请求体格式无效: {err}")))?;
    if env.kind() != CatalogMessageKind::ProjectExportReq {
        return Err(ApiError::Invalid("DTPC 消息类型必须为 ProjectExportReq"));
    }
    let msg = env
        .project_export_req()
        .ok_or(ApiError::Invalid("DTPC 消息缺少 project_export_req 字段"))?;
    let snapshot = match msg.dtpj_snapshot() {
        Some(vec) if !vec.bytes().is_empty() => {
            let raw = vec.bytes();
            crate::boards::validate_dtpj_boards(raw)?;
            Some(body.slice_ref(raw))
        }
        _ => None,
    };
    Ok((msg.convert_dynamic_to_static(), snapshot))
}

fn decode_import_req_bytes(
    body: &Bytes,
) -> Result<(Bytes, bool, Option<String>, Option<String>), ApiError> {
    let bytes = body.as_ref();
    if bytes.is_empty() {
        return Err(ApiError::Invalid("导入请求体不能为空"));
    }
    if bytes.len() > scene::MAX_DTPJ_BYTES {
        return Err(ApiError::Invalid("导入文件体积超出大小上限"));
    }
    if scene::is_dtpj_buffer(bytes) {
        return Ok((body.clone(), true, None, None));
    }
    if !scene::is_dtpc_buffer(bytes) {
        return Err(ApiError::Invalid(
            "导入文件必须为有效的 .dtpj 或 DTPC FlatBuffers 格式",
        ));
    }
    let env = root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), bytes)
        .map_err(|err| ApiError::InvalidDetail(format!("DTPC 请求体格式无效: {err}")))?;
    if env.kind() != CatalogMessageKind::ProjectImportReq {
        return Err(ApiError::Invalid("DTPC 消息类型必须为 ProjectImportReq"));
    }
    let msg = env
        .project_import_req()
        .ok_or(ApiError::Invalid("DTPC 消息缺少 project_import_req 字段"))?;
    let dtpj_vec = msg
        .dtpj_bytes()
        .ok_or(ApiError::Invalid("导入请求缺少 dtpj_bytes 项目文件数据"))?;
    let raw = dtpj_vec.bytes();
    if !scene::is_dtpj_buffer(raw) {
        return Err(ApiError::Invalid(
            "上传的文件不是有效的 .dtpj (DTPJ) 项目文件",
        ));
    }
    let name_override = msg
        .name()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let folder_id = normalize_folder_id(msg.folder_id())?;
    Ok((
        body.slice_ref(raw),
        msg.restore_dynamic_sources(),
        name_override,
        folder_id,
    ))
}

fn is_dynamic_data_source_map(obj: &Map<String, Value>) -> bool {
    if obj.get("dataCategory").and_then(Value::as_str) == Some("dynamic") {
        return true;
    }
    if obj.get("dataCategory").and_then(Value::as_str) == Some("static") {
        return false;
    }
    let kind = obj
        .get("connectorType")
        .and_then(Value::as_str)
        .or_else(|| obj.get("type").and_then(Value::as_str))
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    !kind.is_empty() && !matches!(kind.as_str(), "static" | "json" | "csv" | "excel")
}

fn is_sensitive_config_key(key: &str) -> bool {
    let lower = key.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "password"
            | "token"
            | "secret"
            | "accesskey"
            | "access_key"
            | "secretkey"
            | "secret_key"
            | "apikey"
            | "api_key"
            | "client_secret"
            | "clientsecret"
            | "app_secret"
            | "appsecret"
            | "appkey"
            | "app_key"
            | "consumersecret"
            | "consumer_secret"
            | "tokensecret"
            | "token_secret"
            | "accesstoken"
            | "access_token"
            | "private_key"
            | "privatekey"
            | "signingkey"
            | "signing_key"
            | "pwd"
            | "authorization"
            | "cookie"
    )
}

fn scrub_sensitive_value_tracked(val: &Value) -> (Value, bool) {
    match val {
        Value::Object(map) => {
            let mut out = Map::new();
            let mut scrubbed = false;
            for (k, v) in map {
                if is_sensitive_config_key(k) {
                    scrubbed = true;
                } else {
                    let (clean, child_scrubbed) = scrub_sensitive_value_tracked(v);
                    scrubbed |= child_scrubbed;
                    out.insert(k.clone(), clean);
                }
            }
            (Value::Object(out), scrubbed)
        }
        Value::Array(items) => {
            let mut out = Vec::with_capacity(items.len());
            let mut scrubbed = false;
            for item in items {
                let (clean, child_scrubbed) = scrub_sensitive_value_tracked(item);
                scrubbed |= child_scrubbed;
                out.push(clean);
            }
            (Value::Array(out), scrubbed)
        }
        other => (other.clone(), false),
    }
}

fn scrub_headers_tracked(val: &Value) -> (Value, bool) {
    match val {
        Value::Object(map) => {
            let mut out = Map::new();
            let mut scrubbed = false;
            for (k, v) in map {
                if is_sensitive_config_key(k) {
                    scrubbed = true;
                } else {
                    out.insert(k.clone(), v.clone());
                }
            }
            (Value::Object(out), scrubbed)
        }
        Value::Array(items) => {
            let mut out = Vec::with_capacity(items.len());
            let mut scrubbed = false;
            for item in items {
                if let Some(row) = item.as_object()
                    && let Some(header_key) = row.get("key").and_then(Value::as_str)
                    && is_sensitive_config_key(header_key)
                {
                    scrubbed = true;
                    continue;
                }
                out.push(item.clone());
            }
            (Value::Array(out), scrubbed)
        }
        other => (other.clone(), false),
    }
}

fn is_non_empty_value(val: Option<&Value>) -> bool {
    match val {
        None | Some(Value::Null) => false,
        Some(Value::String(s)) => !s.trim().is_empty(),
        Some(Value::Object(map)) => !map.is_empty(),
        Some(Value::Array(arr)) => !arr.is_empty(),
        Some(_) => true,
    }
}

fn scrub_connection_history(settings: &mut Map<String, Value>) -> bool {
    let Some(Value::Array(history)) = settings.get_mut("connectionHistory") else {
        return false;
    };
    let mut changed = false;
    for entry in history.iter_mut() {
        let Some(obj) = entry.as_object_mut() else {
            continue;
        };
        let keys_to_remove: Vec<String> = obj
            .keys()
            .filter(|k| k.eq_ignore_ascii_case("username") || is_sensitive_config_key(k))
            .cloned()
            .collect();
        for key in keys_to_remove {
            obj.remove(&key);
            changed = true;
        }
    }
    changed
}

fn convert_data_source_to_static(source: &mut Map<String, Value>, keep_backup: bool) {
    if keep_backup && !source.contains_key("_dynamicSourceBackup") {
        let mut backup = Map::new();
        for key in [
            "type",
            "connectorType",
            "endpoint",
            "method",
            "refreshSec",
            "refreshPolicy",
            "bodyMode",
            "rawBodyFormat",
            "parseMode",
            "jsonPath",
            "preScript",
            "postScript",
            "query",
            "body",
        ] {
            if let Some(val) = source.get(key) {
                backup.insert(key.to_owned(), val.clone());
            }
        }
        let mut credentials_scrubbed = false;
        if is_non_empty_value(source.get("auth")) || is_non_empty_value(source.get("signingKey")) {
            credentials_scrubbed = true;
        }
        if let Some(headers_val) = source.get("headers") {
            let (clean_headers, scrubbed) = scrub_headers_tracked(headers_val);
            credentials_scrubbed |= scrubbed;
            if is_non_empty_value(Some(&clean_headers)) {
                backup.insert("headers".to_owned(), clean_headers);
            }
        }
        if let Some(vars_val) = source.get("variables") {
            let (clean_vars, scrubbed) = scrub_sensitive_value_tracked(vars_val);
            credentials_scrubbed |= scrubbed;
            if is_non_empty_value(Some(&clean_vars)) {
                backup.insert("variables".to_owned(), clean_vars);
            }
        }
        if let Some(cfg_val) = source.get("config") {
            let (clean_cfg, scrubbed) = scrub_sensitive_value_tracked(cfg_val);
            credentials_scrubbed |= scrubbed;
            if is_non_empty_value(Some(&clean_cfg)) {
                backup.insert("config".to_owned(), clean_cfg);
            }
        }
        if credentials_scrubbed {
            backup.insert("_credentialsScrubbed".to_owned(), Value::Bool(true));
        }
        source.insert("_dynamicSourceBackup".to_owned(), Value::Object(backup));
    } else if !keep_backup {
        source.remove("_dynamicSourceBackup");
    }

    if let Some(Value::Array(tables)) = source.get_mut("tables") {
        for table in tables.iter_mut() {
            if let Some(table_obj) = table.as_object_mut()
                && let Some(Value::Array(rows)) = table_obj.get_mut("rows")
                && rows.len() > MAX_STATIC_SNAPSHOT_ROWS
            {
                rows.truncate(MAX_STATIC_SNAPSHOT_ROWS);
            }
        }
    }

    source.insert(
        "dataCategory".to_owned(),
        Value::String("static".to_owned()),
    );
    source.insert("type".to_owned(), Value::String("static".to_owned()));
    source.insert(
        "connectorType".to_owned(),
        Value::String("static".to_owned()),
    );
    source.insert("endpoint".to_owned(), Value::String(String::new()));
    source.insert("refreshSec".to_owned(), Value::Number(0.into()));
    for sensitive_field in [
        "auth",
        "config",
        "headers",
        "query",
        "body",
        "signingKey",
        "variables",
        "preScript",
        "postScript",
    ] {
        source.remove(sensitive_field);
    }
}

fn restore_dynamic_data_source(source: &mut Map<String, Value>) {
    let Some(Value::Object(mut backup)) = source.remove("_dynamicSourceBackup") else {
        return;
    };
    let credentials_scrubbed = backup
        .remove("_credentialsScrubbed")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    source.insert(
        "dataCategory".to_owned(),
        Value::String("dynamic".to_owned()),
    );
    for (k, v) in backup {
        source.insert(k, v);
    }
    if credentials_scrubbed {
        source.insert("_needsCredentials".to_owned(), Value::Bool(true));
    }
}

fn mutate_data_sources_list(
    list: &mut [Value],
    convert_to_static: bool,
    restore_dynamic: bool,
    keep_backup: bool,
) -> bool {
    let mut changed = false;
    for entry in list.iter_mut() {
        let Some(obj) = entry.as_object_mut() else {
            continue;
        };
        if convert_to_static {
            if is_dynamic_data_source_map(obj) {
                convert_data_source_to_static(obj, keep_backup);
                changed = true;
            } else {
                if !keep_backup && obj.remove("_dynamicSourceBackup").is_some() {
                    changed = true;
                }
                for sensitive_field in [
                    "auth",
                    "config",
                    "headers",
                    "query",
                    "body",
                    "signingKey",
                    "variables",
                    "preScript",
                    "postScript",
                ] {
                    if obj.remove(sensitive_field).is_some() {
                        changed = true;
                    }
                }
                if keep_backup
                    && let Some(Value::Object(backup)) = obj.get_mut("_dynamicSourceBackup")
                {
                    let mut scrubbed_any = backup
                        .get("_credentialsScrubbed")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    for sensitive_field in ["auth", "signingKey"] {
                        if let Some(removed) = backup.remove(sensitive_field) {
                            changed = true;
                            if is_non_empty_value(Some(&removed)) {
                                scrubbed_any = true;
                            }
                        }
                    }
                    if let Some(headers_val) = backup.get("headers").cloned() {
                        let (clean, scrubbed) = scrub_headers_tracked(&headers_val);
                        if scrubbed {
                            changed = true;
                            scrubbed_any = true;
                            if is_non_empty_value(Some(&clean)) {
                                backup.insert("headers".to_owned(), clean);
                            } else {
                                backup.remove("headers");
                            }
                        }
                    }
                    if let Some(vars_val) = backup.get("variables").cloned() {
                        let (clean, scrubbed) = scrub_sensitive_value_tracked(&vars_val);
                        if scrubbed {
                            changed = true;
                            scrubbed_any = true;
                            if is_non_empty_value(Some(&clean)) {
                                backup.insert("variables".to_owned(), clean);
                            } else {
                                backup.remove("variables");
                            }
                        }
                    }
                    if let Some(cfg_val) = backup.get("config").cloned() {
                        let (clean, scrubbed) = scrub_sensitive_value_tracked(&cfg_val);
                        if scrubbed {
                            changed = true;
                            scrubbed_any = true;
                        }
                        if is_non_empty_value(Some(&clean)) {
                            backup.insert("config".to_owned(), clean);
                        } else {
                            backup.remove("config");
                        }
                    }
                    if scrubbed_any {
                        backup.insert("_credentialsScrubbed".to_owned(), Value::Bool(true));
                    }
                }
            }
        } else if restore_dynamic && obj.contains_key("_dynamicSourceBackup") {
            restore_dynamic_data_source(obj);
            changed = true;
        }
    }
    changed
}

pub(crate) fn transform_dtpj_dynamic_sources(
    dtpj_bytes: &[u8],
    convert_to_static: bool,
    restore_dynamic: bool,
    keep_backup: bool,
    draft_revision_override: &str,
) -> Result<Vec<u8>, ApiError> {
    let (mut rewritten, _) =
        scene::rewrite_dtpj_runtime_json(dtpj_bytes, draft_revision_override, |_, runtimes| {
            let Some(home) = runtimes.first_mut().and_then(Value::as_object_mut) else {
                return Ok(false);
            };
            let mut changed = false;
            if let Some(Value::Array(sources)) = home.get_mut("dataSources")
                && mutate_data_sources_list(
                    sources,
                    convert_to_static,
                    restore_dynamic,
                    keep_backup,
                )
            {
                changed = true;
            }
            if let Some(Value::Object(settings)) = home.get_mut("projectSettings") {
                if let Some(Value::Array(sources)) = settings.get_mut("dataSources")
                    && mutate_data_sources_list(
                        sources,
                        convert_to_static,
                        restore_dynamic,
                        keep_backup,
                    )
                {
                    changed = true;
                }
                if convert_to_static && scrub_connection_history(settings) {
                    changed = true;
                }
            }
            Ok(changed)
        })?;
    if let Ok(parsed) = scene::validate_dtpj(&rewritten)
        && parsed.draft_revision() != Some(draft_revision_override)
    {
        rewritten = scene::rewrite_dtpj(
            &rewritten,
            None,
            None,
            Some(draft_revision_override),
            None,
            None,
            0,
            None,
            false,
            None,
        )?;
    }
    Ok(rewritten)
}

fn sanitize_dtpj_filename(project_name: &str) -> String {
    let safe_stem: String = project_name
        .chars()
        .map(|c| {
            if matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() {
                '-'
            } else {
                c
            }
        })
        .collect();
    let stem = safe_stem.trim();
    if stem.is_empty() {
        "project.dtpj".to_owned()
    } else {
        format!("{stem}.dtpj")
    }
}

pub(crate) async fn create(
    State(state): State<AppState>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let input = decode_upsert_bytes(&body)?;
    let kind = input.kind.unwrap_or(EntryKind::Project);
    let raw_name = input
        .name
        .as_deref()
        .ok_or(ApiError::Invalid("名称须为 1 到 120 个字符"))?;
    let name = validate_label(raw_name, NAME_LIMIT, "名称须为 1 到 120 个字符")?;
    let folder_id = input.folder_id.flatten();
    let tags = encode_tags_db(&input.tags.unwrap_or_default())?;

    let mut template_id = None;
    if let Some(ref tid) = input.template_id {
        if kind == EntryKind::Folder {
            return Err(ApiError::Invalid("文件夹不支持应用项目模板"));
        }
        if !state.templates.iter().any(|t| t.id == *tid) {
            return Err(ApiError::Invalid("所选项目模板不存在"));
        }
        template_id = Some(tid.clone());
    }

    let id = Uuid::new_v4().to_string();
    let (draft_revision, draft_snapshot, dtpj_bytes) = if kind == EntryKind::Project {
        let rev = Uuid::new_v4().to_string();
        let bytes = if let Some(ref incoming) = input.dtpj_snapshot {
            scene::rewrite_dtpj(
                incoming,
                Some(name),
                Some(&id),
                Some(&rev),
                None,
                None,
                0,
                Some(RenderMode::Editor),
                false,
                None,
            )?
        } else if let Some(ref tid) = template_id {
            let tpl = state
                .templates
                .iter()
                .find(|t| t.id == *tid)
                .ok_or(ApiError::Invalid("所选项目模板不存在"))?;
            scene::rewrite_dtpj(
                &tpl.dtpj_snapshot,
                Some(name),
                Some(&id),
                Some(&rev),
                None,
                None,
                0,
                Some(RenderMode::Editor),
                true,
                None,
            )?
        } else {
            scene::build_default_dtpj(&id, name, &rev)
        };
        let bytes = Bytes::from(bytes);
        let hash = state
            .storage
            .put_immutable(
                "drafts",
                "dtpj",
                bytes.clone(),
                scene::FLATBUFFERS_CONTENT_TYPE,
            )
            .await?;
        (Some(rev), Some(hash), Some(bytes))
    } else {
        (None, None, None)
    };

    let mut tx = state.mysql.begin().await?;
    ensure_folder(&mut tx, folder_id.as_deref()).await?;
    let cover_url = input.cover_url.flatten();

    sqlx::query(
        "INSERT INTO projects
         (id, name, kind, folder_id, tags, template_id, draft_revision, draft_snapshot, scene, boards, settings, cover_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)",
    )
    .bind(&id)
    .bind(name)
    .bind(kind.as_db())
    .bind(folder_id)
    .bind(&tags)
    .bind(template_id)
    .bind(&draft_revision)
    .bind(&draft_snapshot)
    .bind(&cover_url)
    .execute(&mut *tx)
    .await?;

    if kind == EntryKind::Project
        && let (Some(rev), Some(hash)) = (draft_revision.as_deref(), draft_snapshot.as_deref())
    {
        insert_project_history_tx(&mut tx, &id, rev, hash, cover_url.as_deref(), "save", None)
            .await?;
    }

    let row = fetch_row_in_tx(&mut tx, &id).await?;
    tx.commit().await?;

    let meta = ProjectMeta::try_from(row)?;
    let resp = scene::fb_response(encode_project_detail_dtpc(&meta, dtpj_bytes.as_deref()));
    Ok((StatusCode::CREATED, resp).into_response())
}

pub(crate) async fn update(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let input = decode_upsert_bytes(&body)?;
    let id = Uuid::parse_str(&id)
        .map(|value| value.to_string())
        .map_err(|_| ApiError::NotFound)?;

    let mut tx = state.mysql.begin().await?;
    let existing = sqlx::query_as::<_, ProjectRow>(&format!(
        "SELECT {PROJECT_COLUMNS} FROM projects WHERE id = ? AND deleted_at IS NULL FOR UPDATE"
    ))
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;

    let existing_kind = EntryKind::from_db(&existing.kind)?;
    let next_name = match input.name {
        Some(ref name) => validate_label(name, NAME_LIMIT, "名称须为 1 到 120 个字符")?.to_owned(),
        None => existing.name.clone(),
    };

    let next_folder = match input.folder_id {
        Some(Some(ref folder)) => {
            if folder == &id {
                return Err(ApiError::Invalid("文件夹不能移动到自身下方"));
            }
            ensure_folder(&mut tx, Some(folder)).await?;
            if existing_kind == EntryKind::Folder {
                ensure_no_folder_cycle(&mut tx, &id, folder).await?;
            }
            Some(folder.clone())
        }
        Some(None) => None,
        None => existing.folder_id.clone(),
    };

    let next_tags = match input.tags {
        Some(ref tags) => encode_tags_db(tags)?,
        None => existing.tags.clone(),
    };

    let mut next_revision = existing.draft_revision.clone();
    let mut next_snapshot = existing.draft_snapshot.clone();
    let mut out_dtpj: Option<Bytes> = None;

    let touches_scene = input.dtpj_snapshot.is_some() || input.clear_scene;
    if touches_scene && existing_kind == EntryKind::Folder {
        return Err(ApiError::Invalid("文件夹不能保存画布场景"));
    }

    if let Some(expected_opt) = input.expected_revision {
        validate_expected_revision(existing.draft_revision.as_deref(), expected_opt.as_deref())?;
    }

    if let Some(ref incoming) = input.dtpj_snapshot {
        let rev = Uuid::new_v4().to_string();
        let canonical = scene::rewrite_dtpj(
            incoming,
            Some(&next_name),
            Some(&id),
            Some(&rev),
            existing.published_slug.as_deref(),
            existing.published_revision.as_deref(),
            publications::now_millis(),
            Some(RenderMode::Editor),
            false,
            None,
        )?;
        let canonical = Bytes::from(canonical);
        let hash = state
            .storage
            .put_immutable(
                "drafts",
                "dtpj",
                canonical.clone(),
                scene::FLATBUFFERS_CONTENT_TYPE,
            )
            .await?;
        next_revision = Some(rev);
        next_snapshot = Some(hash);
        out_dtpj = Some(canonical);
    } else if input.clear_scene {
        let rev = Uuid::new_v4().to_string();
        let fresh = Bytes::from(scene::build_default_dtpj(&id, &next_name, &rev));
        let hash = state
            .storage
            .put_immutable(
                "drafts",
                "dtpj",
                fresh.clone(),
                scene::FLATBUFFERS_CONTENT_TYPE,
            )
            .await?;
        next_revision = Some(rev);
        next_snapshot = Some(hash);
        out_dtpj = Some(fresh);
    }

    let next_pinned_at = match input.pinned {
        Some(true) => Some(Utc::now()),
        Some(false) => None,
        None => existing.pinned_at,
    };
    let next_cover_url = match input.cover_url {
        Some(ref next) => next.clone(),
        None => existing.cover_url.clone(),
    };
    let pure_pin_toggle = input.pinned.is_some()
        && input.name.is_none()
        && input.folder_id.is_none()
        && input.tags.is_none()
        && !touches_scene
        && input.cover_url.is_none();

    if pure_pin_toggle {
        sqlx::query(
            "UPDATE projects
             SET pinned_at = ?
             WHERE id = ? AND deleted_at IS NULL",
        )
        .bind(next_pinned_at)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    } else {
        sqlx::query(
            "UPDATE projects
             SET name = ?, folder_id = ?, tags = ?, draft_revision = ?, draft_snapshot = ?,
                 pinned_at = ?, cover_url = ?, scene = NULL, boards = NULL,
                 updated_at = CURRENT_TIMESTAMP(6)
             WHERE id = ? AND deleted_at IS NULL",
        )
        .bind(&next_name)
        .bind(next_folder)
        .bind(&next_tags)
        .bind(&next_revision)
        .bind(&next_snapshot)
        .bind(next_pinned_at)
        .bind(&next_cover_url)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    }

    if touches_scene
        && let (Some(rev), Some(hash)) = (next_revision.as_deref(), next_snapshot.as_deref())
    {
        let hist_snap = input
            .history_snapshot_url
            .as_deref()
            .or(next_cover_url.as_deref());
        insert_project_history_tx(&mut tx, &id, rev, hash, hist_snap, "save", None).await?;
    }

    let mut updated = fetch_row_in_tx(&mut tx, &id).await?;
    tx.commit().await?;

    if out_dtpj.is_none() && existing_kind == EntryKind::Project {
        let (loaded, rev) = load_or_hydrate_project_dtpj(&state, &updated).await?;
        updated.draft_revision = rev;
        out_dtpj = loaded;
    }

    let meta = ProjectMeta::try_from(updated)?;
    Ok(scene::fb_response(encode_project_detail_dtpc(
        &meta,
        out_dtpj.as_deref(),
    )))
}

async fn soft_delete_ids_tx(
    tx: &mut Transaction<'_, MySql>,
    ids: &[String],
) -> Result<(), ApiError> {
    for chunk in ids.chunks(128) {
        let mut qb = QueryBuilder::new(
            "UPDATE projects SET deleted_at = CURRENT_TIMESTAMP(6), published_slug = NULL WHERE deleted_at IS NULL AND id IN (",
        );
        let mut sep = qb.separated(", ");
        for item in chunk {
            sep.push_bind(item);
        }
        sep.push_unseparated(")");
        qb.build().execute(&mut **tx).await?;
    }
    Ok(())
}

async fn resolve_restore_slug_conflicts_tx(
    tx: &mut Transaction<'_, MySql>,
    ids: &[String],
) -> Result<(), ApiError> {
    for chunk in ids.chunks(128) {
        let mut qb = QueryBuilder::new(
            "SELECT id, published_slug FROM projects WHERE deleted_at IS NOT NULL AND published_slug IS NOT NULL AND id IN (",
        );
        let mut sep = qb.separated(", ");
        for item in chunk {
            sep.push_bind(item);
        }
        sep.push_unseparated(")");
        let slug_rows: Vec<(String, String)> = qb.build_query_as().fetch_all(&mut **tx).await?;
        for (row_id, slug) in slug_rows {
            let conflict: Option<(String,)> = sqlx::query_as(
                "SELECT id FROM projects WHERE published_slug = ? AND id != ? LIMIT 1",
            )
            .bind(&slug)
            .bind(&row_id)
            .fetch_optional(&mut **tx)
            .await?;
            if conflict.is_some() {
                sqlx::query("UPDATE projects SET published_slug = NULL WHERE id = ?")
                    .bind(&row_id)
                    .execute(&mut **tx)
                    .await?;
            }
        }
    }
    Ok(())
}

pub(crate) async fn delete(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let id = Uuid::parse_str(&id)
        .map(|value| value.to_string())
        .map_err(|_| ApiError::NotFound)?;
    let mut tx = state.mysql.begin().await?;

    let exists: Option<(String,)> =
        sqlx::query_as("SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL")
            .bind(&id)
            .fetch_optional(&mut *tx)
            .await?;
    if exists.is_none() {
        return Err(ApiError::NotFound);
    }

    let ids = collect_subtree_ids(&mut tx, &id).await?;
    soft_delete_ids_tx(&mut tx, &ids).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn collect_deleted_subtree_ids(
    tx: &mut Transaction<'_, MySql>,
    root_id: &str,
) -> Result<Vec<String>, ApiError> {
    let mut result = vec![root_id.to_owned()];
    let mut seen = HashSet::from([root_id.to_owned()]);
    let mut idx = 0usize;
    while idx < result.len() {
        let current = result[idx].clone();
        idx += 1;
        let children: Vec<(String,)> = sqlx::query_as(
            "SELECT id FROM projects WHERE folder_id = ? AND deleted_at IS NOT NULL",
        )
        .bind(current)
        .fetch_all(&mut **tx)
        .await?;
        for (child_id,) in children {
            if seen.insert(child_id.clone()) {
                result.push(child_id);
            }
        }
    }
    Ok(result)
}

pub(crate) async fn restore(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let id = Uuid::parse_str(&id)
        .map(|value| value.to_string())
        .map_err(|_| ApiError::NotFound)?;
    let mut tx = state.mysql.begin().await?;

    let existing = sqlx::query_as::<_, ProjectRow>(&format!(
        "SELECT {PROJECT_COLUMNS} FROM projects WHERE id = ? AND deleted_at IS NOT NULL FOR UPDATE"
    ))
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;

    let ids = collect_deleted_subtree_ids(&mut tx, &id).await?;
    let clear_parent = if let Some(ref parent_id) = existing.folder_id {
        let active_parent: Option<(String,)> = sqlx::query_as(
            "SELECT id FROM projects WHERE id = ? AND kind = 'folder' AND deleted_at IS NULL",
        )
        .bind(parent_id)
        .fetch_optional(&mut *tx)
        .await?;
        active_parent.is_none()
    } else {
        false
    };

    if clear_parent {
        sqlx::query("UPDATE projects SET folder_id = NULL WHERE id = ?")
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    }

    resolve_restore_slug_conflicts_tx(&mut tx, &ids).await?;

    for chunk in ids.chunks(128) {
        let mut qb = QueryBuilder::new(
            "UPDATE projects SET deleted_at = NULL, updated_at = CURRENT_TIMESTAMP(6) WHERE deleted_at IS NOT NULL AND id IN (",
        );
        let mut sep = qb.separated(", ");
        for item in chunk {
            sep.push_bind(item);
        }
        sep.push_unseparated(")");
        qb.build().execute(&mut *tx).await?;
    }

    let mut restored = fetch_row_in_tx(&mut tx, &id).await?;
    tx.commit().await?;

    let (dtpj, rev) = load_or_hydrate_project_dtpj(&state, &restored).await?;
    restored.draft_revision = rev;
    let meta = ProjectMeta::try_from(restored)?;
    Ok(scene::fb_response(encode_project_detail_dtpc(
        &meta,
        dtpj.as_deref(),
    )))
}

async fn evict_published_cache_keys(
    redis: &mut redis::aio::ConnectionManager,
    hashes: Vec<String>,
) {
    for hash in hashes {
        let _: redis::RedisResult<usize> = redis.del(publications::cache_key(&hash)).await;
    }
}

pub(crate) async fn purge(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let id = Uuid::parse_str(&id)
        .map(|value| value.to_string())
        .map_err(|_| ApiError::NotFound)?;
    let mut tx = state.mysql.begin().await?;

    let exists: Option<(String,)> = sqlx::query_as(
        "SELECT id FROM projects WHERE id = ? AND deleted_at IS NOT NULL FOR UPDATE",
    )
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?;
    if exists.is_none() {
        return Err(ApiError::NotFound);
    }

    // Collect full subtree referencing this node so self-referencing FK never fails.
    let mut ids = vec![id.clone()];
    let mut seen = HashSet::from([id.clone()]);
    let mut idx = 0usize;
    while idx < ids.len() {
        let current = ids[idx].clone();
        idx += 1;
        let children: Vec<(String,)> =
            sqlx::query_as("SELECT id FROM projects WHERE folder_id = ?")
                .bind(current)
                .fetch_all(&mut *tx)
                .await?;
        for (child_id,) in children {
            if seen.insert(child_id.clone()) {
                ids.push(child_id);
            }
        }
    }

    let mut hashes = Vec::new();
    for chunk in ids.chunks(128) {
        let mut qb = QueryBuilder::new(
            "SELECT published_snapshot FROM projects WHERE published_snapshot IS NOT NULL AND id IN (",
        );
        let mut sep = qb.separated(", ");
        for item in chunk {
            sep.push_bind(item);
        }
        sep.push_unseparated(")");
        let rows: Vec<(String,)> = qb.build_query_as().fetch_all(&mut *tx).await?;
        hashes.extend(rows.into_iter().map(|(h,)| h));
    }

    for chunk in ids.chunks(128) {
        let mut qb = QueryBuilder::new("UPDATE projects SET folder_id = NULL WHERE id IN (");
        let mut sep = qb.separated(", ");
        for item in chunk {
            sep.push_bind(item);
        }
        sep.push_unseparated(")");
        qb.build().execute(&mut *tx).await?;
    }

    for chunk in ids.chunks(128) {
        let mut qb = QueryBuilder::new("DELETE FROM projects WHERE id IN (");
        let mut sep = qb.separated(", ");
        for item in chunk {
            sep.push_bind(item);
        }
        sep.push_unseparated(")");
        qb.build().execute(&mut *tx).await?;
    }

    tx.commit().await?;
    if !hashes.is_empty() {
        let mut redis = state.redis.clone();
        evict_published_cache_keys(&mut redis, hashes).await;
    }
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn empty_trash(
    State(state): State<AppState>,
    body: Bytes,
) -> Result<Response, ApiError> {
    if !body.is_empty() {
        if !scene::is_dtpc_buffer(&body) {
            return Err(ApiError::Invalid("请求缺少 DTPC FlatBuffers 文件头标识"));
        }
        let env =
            root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), &body)
                .map_err(|err| ApiError::InvalidDetail(format!("DTPC 请求体格式无效: {err}")))?;
        if env.kind() != CatalogMessageKind::ProjectTrashActionReq {
            return Err(ApiError::Invalid(
                "DTPC 消息类型必须为 ProjectTrashActionReq",
            ));
        }
        let msg = env.project_trash_action_req().ok_or(ApiError::Invalid(
            "DTPC 消息缺少 project_trash_action_req 字段",
        ))?;
        if msg.action() != ProjectTrashAction::EmptyTrash {
            return Err(ApiError::Invalid("回收站清空操作类型无效"));
        }
    }

    let mut tx = state.mysql.begin().await?;
    let rows: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT id, published_snapshot FROM projects WHERE deleted_at IS NOT NULL FOR UPDATE",
    )
    .fetch_all(&mut *tx)
    .await?;

    let mut ids = Vec::with_capacity(rows.len());
    let mut hashes = Vec::new();
    for (id, hash) in rows {
        ids.push(id);
        if let Some(h) = hash {
            hashes.push(h);
        }
    }

    if !ids.is_empty() {
        for chunk in ids.chunks(128) {
            let mut qb = QueryBuilder::new("UPDATE projects SET folder_id = NULL WHERE id IN (");
            let mut sep = qb.separated(", ");
            for item in chunk {
                sep.push_bind(item);
            }
            sep.push_unseparated(")");
            qb.build().execute(&mut *tx).await?;
        }
        for chunk in ids.chunks(128) {
            let mut qb =
                QueryBuilder::new("UPDATE projects SET folder_id = NULL WHERE folder_id IN (");
            let mut sep = qb.separated(", ");
            for item in chunk {
                sep.push_bind(item);
            }
            sep.push_unseparated(")");
            qb.build().execute(&mut *tx).await?;
        }
        for chunk in ids.chunks(128) {
            let mut qb = QueryBuilder::new("DELETE FROM projects WHERE id IN (");
            let mut sep = qb.separated(", ");
            for item in chunk {
                sep.push_bind(item);
            }
            sep.push_unseparated(")");
            qb.build().execute(&mut *tx).await?;
        }
    }

    tx.commit().await?;
    if !hashes.is_empty() {
        let mut redis = state.redis.clone();
        evict_published_cache_keys(&mut redis, hashes).await;
    }
    Ok(scene::fb_response(encode_dtpc_ok()))
}

fn extract_cover_url_from_dtpj(dtpj_bytes: &[u8]) -> Option<String> {
    let (_, runtimes) = scene::extract_dtpj_runtime_json(dtpj_bytes).ok()?;
    let raw = runtimes
        .first()?
        .get("settings")?
        .get("coverDataUrl")?
        .as_str()?;
    validate_cover_url(raw).ok().flatten()
}

pub(crate) async fn export_dtpj(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let (convert_dynamic_to_static, uploaded_snapshot) = decode_export_req_bytes(&body)?;
    let row = fetch_row(&state, &id).await?;
    if EntryKind::from_db(&row.kind)? != EntryKind::Project {
        return Err(ApiError::Invalid("仅项目支持导出 .dtpj 文件"));
    }

    let (base_bytes, rev) = if let Some(snapshot) = uploaded_snapshot {
        let rev = row
            .draft_revision
            .clone()
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        (snapshot, rev)
    } else {
        let (dtpj_opt, rev_opt) = load_or_hydrate_project_dtpj(&state, &row).await?;
        let rev = rev_opt.unwrap_or_else(|| Uuid::new_v4().to_string());
        let base = dtpj_opt
            .unwrap_or_else(|| Bytes::from(scene::build_default_dtpj(&row.id, &row.name, &rev)));
        (base, rev)
    };
    if !scene::is_dtpj_buffer(&base_bytes) {
        return Err(ApiError::Invalid("项目快照缺少 DTPJ 文件头标识"));
    }

    let mut exported = scene::rewrite_dtpj(
        &base_bytes,
        Some(&row.name),
        Some(&row.id),
        Some(&rev),
        None,
        None,
        publications::now_millis(),
        Some(RenderMode::Editor),
        false,
        None,
    )?;

    if convert_dynamic_to_static {
        exported = transform_dtpj_dynamic_sources(&exported, true, false, true, &rev)?;
    }

    let filename = sanitize_dtpj_filename(&row.name);
    Ok(scene::fb_response(encode_project_export_resp_dtpc(
        &exported, &filename,
    )))
}

fn ensure_import_editable(
    parsed: &crate::published_project_generated::PublishedProject<'_>,
) -> Result<(), ApiError> {
    if parsed.deployment().is_some_and(|d| d.edit_locked()) {
        return Err(ApiError::Invalid(
            "该文件已锁定编辑权限，禁止导入到编辑器修改",
        ));
    }
    Ok(())
}

pub(crate) async fn import_dtpj(
    State(state): State<AppState>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let (raw_dtpj, restore_dynamic_sources, name_override, folder_id) =
        decode_import_req_bytes(&body)?;
    if !scene::is_dtpj_buffer(&raw_dtpj) {
        return Err(ApiError::Invalid("导入文件缺少 DTPJ 文件头标识"));
    }
    let parsed = scene::validate_dtpj(&raw_dtpj)?;
    ensure_import_editable(&parsed)?;
    let raw_name = name_override.unwrap_or_else(|| parsed.name().to_owned());
    let name = validate_label(&raw_name, NAME_LIMIT, "名称须为 1 到 120 个字符")?.to_owned();

    let new_id = Uuid::new_v4().to_string();
    let new_rev = Uuid::new_v4().to_string();

    let transformed = if restore_dynamic_sources {
        transform_dtpj_dynamic_sources(&raw_dtpj, false, true, false, &new_rev)?
    } else {
        transform_dtpj_dynamic_sources(&raw_dtpj, true, false, false, &new_rev)?
    };
    let cover_url = extract_cover_url_from_dtpj(&transformed);

    let canonical = Bytes::from(scene::rewrite_dtpj(
        &transformed,
        Some(&name),
        Some(&new_id),
        Some(&new_rev),
        None,
        None,
        publications::now_millis(),
        Some(RenderMode::Editor),
        true,
        None,
    )?);

    let hash = state
        .storage
        .put_immutable(
            "drafts",
            "dtpj",
            canonical.clone(),
            scene::FLATBUFFERS_CONTENT_TYPE,
        )
        .await?;

    let mut tx = state.mysql.begin().await?;
    ensure_folder(&mut tx, folder_id.as_deref()).await?;
    sqlx::query(
        "INSERT INTO projects
         (id, name, kind, folder_id, tags, template_id, draft_revision, draft_snapshot, scene, boards, settings, pinned_at, cover_url)
         VALUES (?, ?, 'project', ?, '[]', NULL, ?, ?, NULL, NULL, NULL, NULL, ?)",
    )
    .bind(&new_id)
    .bind(&name)
    .bind(&folder_id)
    .bind(&new_rev)
    .bind(&hash)
    .bind(&cover_url)
    .execute(&mut *tx)
    .await?;

    insert_project_history_tx(
        &mut tx,
        &new_id,
        &new_rev,
        &hash,
        cover_url.as_deref(),
        "save",
        None,
    )
    .await?;

    let row = fetch_row_in_tx(&mut tx, &new_id).await?;
    tx.commit().await?;

    let meta = ProjectMeta::try_from(row)?;
    let resp = scene::fb_response(encode_project_detail_dtpc(&meta, Some(&canonical)));
    Ok((StatusCode::CREATED, resp).into_response())
}

pub(crate) async fn duplicate(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let id = Uuid::parse_str(&id)
        .map(|value| value.to_string())
        .map_err(|_| ApiError::NotFound)?;

    let mut tx = state.mysql.begin().await?;
    let source = fetch_row_in_tx(&mut tx, &id).await?;
    let copy_name = copy_label(&source.name)?;

    let target_folder_init = source.folder_id.clone();
    let mut queue = vec![(source, target_folder_init, Some(copy_name))];
    let mut root_id: Option<String> = None;
    let mut root_dtpj: Option<Bytes> = None;

    while let Some((item, target_folder, name_override)) = queue.pop() {
        let new_id = Uuid::new_v4().to_string();
        let new_name = name_override.unwrap_or_else(|| item.name.clone());
        let item_kind = EntryKind::from_db(&item.kind)?;

        let (new_rev, new_hash, cloned_bytes) = if item_kind == EntryKind::Project {
            let (src_bytes, _) = load_or_hydrate_project_dtpj(&state, &item).await?;
            let rev = Uuid::new_v4().to_string();
            let cloned = match src_bytes {
                Some(ref raw) => scene::rewrite_dtpj(
                    raw,
                    Some(&new_name),
                    Some(&new_id),
                    Some(&rev),
                    None,
                    None,
                    publications::now_millis(),
                    Some(RenderMode::Editor),
                    true,
                    None,
                )?,
                None => scene::build_default_dtpj(&new_id, &new_name, &rev),
            };
            let cloned = Bytes::from(cloned);
            let hash = state
                .storage
                .put_immutable(
                    "drafts",
                    "dtpj",
                    cloned.clone(),
                    scene::FLATBUFFERS_CONTENT_TYPE,
                )
                .await?;
            (Some(rev), Some(hash), Some(cloned))
        } else {
            (None, None, None)
        };

        if root_id.is_none() {
            root_id = Some(new_id.clone());
            root_dtpj = cloned_bytes;
        }

        sqlx::query(
            "INSERT INTO projects
             (id, name, kind, folder_id, tags, template_id, draft_revision, draft_snapshot, scene, boards, settings, pinned_at, cover_url)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?)",
        )
        .bind(&new_id)
        .bind(&new_name)
        .bind(&item.kind)
        .bind(target_folder)
        .bind(&item.tags)
        .bind(&item.template_id)
        .bind(new_rev)
        .bind(new_hash)
        .bind(&item.cover_url)
        .execute(&mut *tx)
        .await?;

        if item_kind == EntryKind::Folder {
            let children: Vec<ProjectRow> = sqlx::query_as(&format!(
                "SELECT {PROJECT_COLUMNS} FROM projects WHERE folder_id = ? AND deleted_at IS NULL"
            ))
            .bind(&item.id)
            .fetch_all(&mut *tx)
            .await?;
            for child in children {
                queue.push((child, Some(new_id.clone()), None));
            }
        }
    }

    let created_id = root_id.ok_or(ApiError::NotFound)?;
    let row = fetch_row_in_tx(&mut tx, &created_id).await?;
    tx.commit().await?;

    let meta = ProjectMeta::try_from(row)?;
    let resp = scene::fb_response(encode_project_detail_dtpc(&meta, root_dtpj.as_deref()));
    Ok((StatusCode::CREATED, resp).into_response())
}

pub(crate) async fn save_as(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let input = decode_upsert_bytes(&body)?;
    let src_id = Uuid::parse_str(&id)
        .map(|value| value.to_string())
        .map_err(|_| ApiError::NotFound)?;

    let source = fetch_row(&state, &src_id).await?;
    if EntryKind::from_db(&source.kind)? != EntryKind::Project {
        return Err(ApiError::Invalid("仅项目支持另存为"));
    }

    let new_name = match input.name {
        Some(ref name) => validate_label(name, NAME_LIMIT, "名称须为 1 到 120 个字符")?.to_owned(),
        None => copy_label(&source.name)?,
    };
    let next_folder = match input.folder_id {
        Some(folder) => folder,
        None => source.folder_id.clone(),
    };
    let next_tags = match input.tags {
        Some(ref tags) => encode_tags_db(tags)?,
        None => source.tags.clone(),
    };

    let new_id = Uuid::new_v4().to_string();
    let new_rev = Uuid::new_v4().to_string();
    let source_bytes = if let Some(incoming) = input.dtpj_snapshot {
        incoming
    } else {
        load_or_hydrate_project_dtpj(&state, &source)
            .await?
            .0
            .unwrap_or_else(|| Bytes::from(scene::build_default_dtpj(&new_id, &new_name, &new_rev)))
    };

    let cloned = Bytes::from(scene::rewrite_dtpj(
        &source_bytes,
        Some(&new_name),
        Some(&new_id),
        Some(&new_rev),
        None,
        None,
        publications::now_millis(),
        Some(RenderMode::Editor),
        true,
        None,
    )?);
    let hash = state
        .storage
        .put_immutable(
            "drafts",
            "dtpj",
            cloned.clone(),
            scene::FLATBUFFERS_CONTENT_TYPE,
        )
        .await?;

    let next_cover_url = match input.cover_url {
        Some(next) => next,
        None => source.cover_url.clone(),
    };
    let mut tx = state.mysql.begin().await?;
    ensure_folder(&mut tx, next_folder.as_deref()).await?;
    sqlx::query(
        "INSERT INTO projects
         (id, name, kind, folder_id, tags, template_id, draft_revision, draft_snapshot, scene, boards, settings, pinned_at, cover_url)
         VALUES (?, ?, 'project', ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?)",
    )
    .bind(&new_id)
    .bind(&new_name)
    .bind(next_folder)
    .bind(&next_tags)
    .bind(&source.template_id)
    .bind(&new_rev)
    .bind(&hash)
    .bind(&next_cover_url)
    .execute(&mut *tx)
    .await?;

    insert_project_history_tx(
        &mut tx,
        &new_id,
        &new_rev,
        &hash,
        next_cover_url.as_deref(),
        "save",
        None,
    )
    .await?;

    let created = fetch_row_in_tx(&mut tx, &new_id).await?;
    tx.commit().await?;

    let meta = ProjectMeta::try_from(created)?;
    let resp = scene::fb_response(encode_project_detail_dtpc(&meta, Some(&cloned)));
    Ok((StatusCode::CREATED, resp).into_response())
}

pub(crate) async fn publish(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let expected_hash = expected_published_hash(&headers)?;
    let id = Uuid::parse_str(&id)
        .map(|value| value.to_string())
        .map_err(|_| ApiError::NotFound)?;

    let content_type = headers
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .map(str::trim);
    if content_type != Some(publications::CONTENT_TYPE) || bytes.is_empty() {
        return Err(ApiError::Invalid("发布快照必须使用 DTPJ FlatBuffers 格式"));
    }

    let requested_custom_slug = {
        let parsed = scene::validate_dtpj_for_production(&bytes)?;
        parsed
            .deployment()
            .and_then(|dep| dep.custom_slug())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(scene::validate_custom_slug)
            .transpose()?
    };

    let mut tx = state.mysql.begin().await?;
    let record = sqlx::query_as::<_, ProjectRow>(&format!(
        "SELECT {PROJECT_COLUMNS} FROM projects WHERE id = ? AND deleted_at IS NULL FOR UPDATE"
    ))
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;

    if EntryKind::from_db(&record.kind)? != EntryKind::Project {
        return Err(ApiError::Invalid("文件夹不支持发布"));
    }

    let slug = if let Some(custom) = requested_custom_slug {
        let collision: Option<(String,)> = sqlx::query_as(
            "SELECT id FROM projects WHERE published_slug = ? AND id != ? AND deleted_at IS NULL LIMIT 1",
        )
        .bind(&custom)
        .bind(&id)
        .fetch_optional(&mut *tx)
        .await?;
        if collision.is_some() {
            return Err(ApiError::Conflict("该自定义访问后缀已被其他项目占用"));
        }
        sqlx::query(
            "UPDATE projects SET published_slug = NULL WHERE published_slug = ? AND deleted_at IS NOT NULL AND id != ?",
        )
        .bind(&custom)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
        custom
    } else {
        record
            .published_slug
            .clone()
            .unwrap_or_else(|| Uuid::new_v4().to_string())
    };
    let revision = Uuid::new_v4().to_string();

    let published_at_ms = publications::now_millis();
    let canonical_vault = scene::rewrite_dtpj(
        &bytes,
        Some(&record.name),
        Some(&record.id),
        record.draft_revision.as_deref(),
        Some(&slug),
        Some(&revision),
        published_at_ms,
        Some(RenderMode::Published),
        false,
        None,
    )?;
    let sync_mode = scene::validate_dtpj(&canonical_vault)?
        .deployment()
        .map_or(0, |dep| dep.sync_mode().0);
    let canonical_public = scene::sanitize_dtpj_for_public_viewer(&canonical_vault)?;
    let snapshot_hash = object_store::content_hash(&canonical_public);
    validate_published_hash_conflict(
        record.published_snapshot.as_deref(),
        expected_hash.as_deref(),
        &snapshot_hash,
    )?;

    let canonical_vault = Bytes::from(canonical_vault);
    let canonical_public = Bytes::from(canonical_public);
    let stored_vault_hash = state
        .storage
        .put_immutable(
            "publications_vault",
            "dtpj",
            canonical_vault.clone(),
            publications::CONTENT_TYPE,
        )
        .await?;
    let stored_hash = state
        .storage
        .put_immutable(
            "publications",
            "dtpj",
            canonical_public.clone(),
            publications::CONTENT_TYPE,
        )
        .await?;

    sqlx::query(
        "UPDATE projects
         SET published_slug = ?, published_revision = ?, published_name = ?,
             published_snapshot = ?, published_vault_snapshot = ?, published_scene = NULL,
             published_boards = NULL, published_settings = NULL, updated_at = CURRENT_TIMESTAMP(6)
         WHERE id = ? AND deleted_at IS NULL",
    )
    .bind(&slug)
    .bind(&revision)
    .bind(&record.name)
    .bind(&stored_hash)
    .bind(&stored_vault_hash)
    .bind(&id)
    .execute(&mut *tx)
    .await?;

    let mut updated = fetch_row_in_tx(&mut tx, &id).await?;
    tx.commit().await?;

    let mut redis = state.redis.clone();
    let _: redis::RedisResult<()> = redis
        .set_ex(
            publications::cache_key(&stored_hash),
            canonical_public.as_ref(),
            300,
        )
        .await;
    let etag = format!("\"{stored_hash}\"");
    state.realtime.invalidate_ingest_secrets(&id);
    state.realtime.invalidate_slug_caches(&slug);
    let _ = state
        .realtime
        .register_dtpj_symbol_dict(&slug, &revision, &canonical_vault);
    state
        .realtime
        .publish_revision_updated(&slug, &revision, &etag, sync_mode, published_at_ms)
        .await;

    let (draft_dtpj, rev) = load_or_hydrate_project_dtpj(&state, &updated).await?;
    updated.draft_revision = rev;
    let meta = ProjectMeta::try_from(updated)?;
    Ok(scene::fb_response(encode_project_detail_dtpc(
        &meta,
        draft_dtpj.as_deref(),
    )))
}

async fn fetch_row(state: &AppState, id: &str) -> Result<ProjectRow, ApiError> {
    let id = Uuid::parse_str(id)
        .map(|value| value.to_string())
        .map_err(|_| ApiError::NotFound)?;
    sqlx::query_as::<_, ProjectRow>(&format!(
        "SELECT {PROJECT_COLUMNS} FROM projects WHERE id = ? AND deleted_at IS NULL"
    ))
    .bind(id)
    .fetch_optional(&state.mysql)
    .await?
    .ok_or(ApiError::NotFound)
}

async fn fetch_row_in_tx(
    tx: &mut Transaction<'_, MySql>,
    id: &str,
) -> Result<ProjectRow, ApiError> {
    sqlx::query_as::<_, ProjectRow>(&format!(
        "SELECT {PROJECT_COLUMNS} FROM projects WHERE id = ? AND deleted_at IS NULL"
    ))
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(ApiError::NotFound)
}

async fn ensure_folder(
    tx: &mut Transaction<'_, MySql>,
    folder_id: Option<&str>,
) -> Result<(), ApiError> {
    let Some(folder_id) = folder_id else {
        return Ok(());
    };
    let row: Option<(String,)> = sqlx::query_as(
        "SELECT CAST(kind AS CHAR) FROM projects WHERE id = ? AND deleted_at IS NULL",
    )
    .bind(folder_id)
    .fetch_optional(&mut **tx)
    .await?;
    match row {
        Some((kind,)) if kind == "folder" => Ok(()),
        _ => Err(ApiError::Invalid("目标文件夹不存在")),
    }
}

async fn ensure_no_folder_cycle(
    tx: &mut Transaction<'_, MySql>,
    folder_id: &str,
    target_parent_id: &str,
) -> Result<(), ApiError> {
    let mut cursor = Some(target_parent_id.to_owned());
    let mut visited = HashSet::new();
    while let Some(current) = cursor {
        if current == folder_id {
            return Err(ApiError::Invalid("不能将文件夹移动到其子文件夹内"));
        }
        if !visited.insert(current.clone()) {
            return Err(ApiError::Invalid("检测到循环文件夹层级"));
        }
        let parent: Option<(Option<String>,)> =
            sqlx::query_as("SELECT folder_id FROM projects WHERE id = ? AND deleted_at IS NULL")
                .bind(current)
                .fetch_optional(&mut **tx)
                .await?;
        cursor = parent.and_then(|p| p.0);
    }
    Ok(())
}

async fn collect_subtree_ids(
    tx: &mut Transaction<'_, MySql>,
    root_id: &str,
) -> Result<Vec<String>, ApiError> {
    let mut result = vec![root_id.to_owned()];
    let mut seen = HashSet::from([root_id.to_owned()]);
    let mut idx = 0usize;
    while idx < result.len() {
        let current = result[idx].clone();
        idx += 1;
        let children: Vec<(String,)> =
            sqlx::query_as("SELECT id FROM projects WHERE folder_id = ? AND deleted_at IS NULL")
                .bind(current)
                .fetch_all(&mut **tx)
                .await?;
        for (child_id,) in children {
            if seen.insert(child_id.clone()) {
                result.push(child_id);
            }
        }
    }
    Ok(result)
}

fn copy_label(name: &str) -> Result<String, ApiError> {
    let trimmed = name.trim();
    let suffix = " 副本";
    let max_base = NAME_LIMIT.saturating_sub(suffix.chars().count());
    let base: String = trimmed.chars().take(max_base).collect();
    if base.is_empty() {
        return Err(ApiError::Invalid("名称须为 1 到 120 个字符"));
    }
    Ok(format!("{base}{suffix}"))
}

fn validate_expected_revision(
    current: Option<&str>,
    expected: Option<&str>,
) -> Result<(), ApiError> {
    if let Some(exp) = expected
        && current != Some(exp)
    {
        return Err(ApiError::Conflict(
            "项目内容已被其他窗口修改，请刷新后重试。",
        ));
    }
    Ok(())
}

fn validate_published_hash_conflict(
    record_hash: Option<&str>,
    expected_hash: Option<&str>,
    snapshot_hash: &str,
) -> Result<(), ApiError> {
    if record_hash != expected_hash
        && (expected_hash.is_some() || record_hash != Some(snapshot_hash))
    {
        return Err(ApiError::Conflict(
            "线上发布配置已变化，请刷新项目后再决定是否覆盖。",
        ));
    }
    Ok(())
}

fn expected_published_hash(headers: &HeaderMap) -> Result<Option<String>, ApiError> {
    let value = headers
        .get("x-expected-published-hash")
        .and_then(|value| value.to_str().ok())
        .ok_or(ApiError::Invalid("发布请求缺少预期的远端发布版本"))?;
    if value == "none" {
        return Ok(None);
    }
    if value.len() != 64 || !value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(ApiError::Invalid("远端发布版本哈希无效"));
    }
    Ok(Some(value.to_ascii_lowercase()))
}

fn encode_tags_db(tags: &[String]) -> Result<String, ApiError> {
    if tags.len() > 12 {
        return Err(ApiError::Invalid("项目最多包含 12 个标签"));
    }
    let mut normalized = Vec::with_capacity(tags.len());
    let mut seen = HashSet::with_capacity(tags.len());
    for tag in tags {
        let tag = validate_label(tag, TAG_LIMIT, "标签须为 1 到 24 个字符")?;
        if seen.insert(tag) {
            normalized.push(tag);
        }
    }
    let mut out = String::from("[");
    for (idx, tag) in normalized.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        out.push('"');
        for ch in tag.chars() {
            match ch {
                '\\' => out.push_str("\\\\"),
                '"' => out.push_str("\\\""),
                _ => out.push(ch),
            }
        }
        out.push('"');
    }
    out.push(']');
    Ok(out)
}

fn decode_tags_db(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    if !trimmed.starts_with('[') || !trimmed.ends_with(']') {
        return Vec::new();
    }
    let inner = &trimmed[1..trimmed.len() - 1];
    let mut out = Vec::new();
    let mut chars = inner.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '"' {
            continue;
        }
        let mut item = String::new();
        while let Some(c) = chars.next() {
            match c {
                '\\' => {
                    if let Some(escaped) = chars.next() {
                        item.push(escaped);
                    }
                }
                '"' => break,
                other => item.push(other),
            }
        }
        if !item.is_empty() {
            out.push(item);
        }
    }
    out
}

/// Loads a project's canonical `DTPJ` snapshot for read-only inspection (rejects folders).
pub(crate) async fn load_project_dtpj_snapshot(
    state: &AppState,
    project_id: &str,
) -> Result<(String, Bytes, Option<String>), ApiError> {
    let row = fetch_row(state, project_id).await?;
    if EntryKind::from_db(&row.kind)? == EntryKind::Folder {
        return Err(ApiError::Invalid("文件夹不支持数据条件与状态配置"));
    }
    let canonical_id = row.id.clone();
    let (dtpj_opt, rev) = load_or_hydrate_project_dtpj(state, &row).await?;
    let bytes = dtpj_opt.ok_or(ApiError::Invalid("项目缺少有效画布快照"))?;
    Ok((canonical_id, bytes, rev))
}

/// Atomically mutates the JSON runtime metadata inside a project's canonical `DTPJ` snapshot
/// under a `FOR UPDATE` MySQL row lock with optimistic `expected_revision` concurrency check.
pub(crate) async fn update_project_dtpj_runtime_atomic<T, F>(
    state: &AppState,
    project_id: &str,
    expected_revision: Option<&str>,
    mutate: F,
) -> Result<(String, String, T), ApiError>
where
    F: FnOnce(&[scene::DtpjBoardMeta], &mut Vec<serde_json::Value>) -> Result<T, ApiError>,
{
    let id = Uuid::parse_str(project_id.trim())
        .map(|value| value.to_string())
        .map_err(|_| ApiError::NotFound)?;

    let mut tx = state.mysql.begin().await?;
    let existing = sqlx::query_as::<_, ProjectRow>(&format!(
        "SELECT {PROJECT_COLUMNS} FROM projects WHERE id = ? AND deleted_at IS NULL FOR UPDATE"
    ))
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;

    if EntryKind::from_db(&existing.kind)? == EntryKind::Folder {
        return Err(ApiError::Invalid("文件夹不支持数据条件与状态配置"));
    }

    let expected_opt = expected_revision
        .map(str::trim)
        .filter(|value| !value.is_empty());
    validate_expected_revision(existing.draft_revision.as_deref(), expected_opt)?;

    let current_bytes: Bytes = if let Some(ref hash) = existing.draft_snapshot
        && let Some(bytes) = state.storage.get_immutable("drafts", "dtpj", hash).await?
    {
        bytes
    } else {
        let seed_rev = existing
            .draft_revision
            .clone()
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        Bytes::from(fallback_dtpj_for_seed(
            &state.templates,
            &existing.id,
            &existing.name,
            &seed_rev,
        ))
    };

    let next_revision = Uuid::new_v4().to_string();
    let (rewritten, outcome) =
        scene::rewrite_dtpj_runtime_json(&current_bytes, &next_revision, mutate)?;

    let hash = state
        .storage
        .put_immutable(
            "drafts",
            "dtpj",
            Bytes::from(rewritten),
            scene::FLATBUFFERS_CONTENT_TYPE,
        )
        .await?;

    sqlx::query(
        "UPDATE projects
         SET draft_revision = ?, draft_snapshot = ?, scene = NULL, boards = NULL,
             updated_at = CURRENT_TIMESTAMP(6)
         WHERE id = ? AND deleted_at IS NULL",
    )
    .bind(&next_revision)
    .bind(&hash)
    .bind(&id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok((id, next_revision, outcome))
}

#[cfg(test)]
mod tests {
    use flatbuffers::FlatBufferBuilder;

    use super::{
        EntryKind, ProjectListEntry, ProjectMeta, decode_tags_db, decode_upsert,
        encode_project_detail_dtpc, encode_project_list_dtpc, encode_tags_db,
        validate_expected_revision, validate_published_hash_conflict,
    };
    use crate::error::ApiError;
    use crate::project_catalog_generated::{
        CatalogMessageKind, ProjectCatalogEnvelope, ProjectCatalogEnvelopeArgs, ProjectEntryKind,
        ProjectUpsertMsg, ProjectUpsertMsgArgs, finish_project_catalog_envelope_buffer,
        root_as_project_catalog_envelope_with_opts,
    };
    use crate::scene;

    #[test]
    fn dtpc_upsert_list_and_detail_roundtrip_without_json() {
        let dtpj = scene::build_default_dtpj("p-1", "测试大屏", "rev-1");
        let mut fbb = FlatBufferBuilder::new();
        let name = fbb.create_string("测试大屏");
        let snap = fbb.create_vector(&dtpj);
        let t1 = fbb.create_string("园区");
        let tags = fbb.create_vector(&[t1]);
        let upsert = ProjectUpsertMsg::create(
            &mut fbb,
            &ProjectUpsertMsgArgs {
                name: Some(name),
                kind: ProjectEntryKind::Project,
                has_kind: true,
                folder_id: None,
                clear_folder_id: false,
                tags: Some(tags),
                has_tags: true,
                template_id: None,
                expected_revision: None,
                clear_expected_revision: false,
                dtpj_snapshot: Some(snap),
                clear_scene: false,
                history_snapshot_url: None,
                has_pinned: true,
                pinned: true,
                cover_url: None,
                clear_cover_url: false,
            },
        );
        let env = ProjectCatalogEnvelope::create(
            &mut fbb,
            &ProjectCatalogEnvelopeArgs {
                kind: CatalogMessageKind::ProjectUpsert,
                project_upsert: Some(upsert),
                ..Default::default()
            },
        );
        finish_project_catalog_envelope_buffer(&mut fbb, env);

        let decoded = decode_upsert(fbb.finished_data()).expect("valid DTPC upsert");
        assert_eq!(decoded.name.as_deref(), Some("测试大屏"));
        assert_eq!(decoded.tags, Some(vec!["园区".to_owned()]));
        assert!(decoded.dtpj_snapshot.is_some());
        assert_eq!(decoded.pinned, Some(true));

        let cover = "/api/project-assets/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef/image/webp";
        let meta = ProjectMeta {
            id: "p-1".to_owned(),
            name: "测试大屏".to_owned(),
            kind: EntryKind::Project,
            folder_id: None,
            tags: vec!["园区".to_owned()],
            template_id: None,
            draft_revision: Some("rev-1".to_owned()),
            published_slug: None,
            published_hash: None,
            created_at_ms: 1000,
            updated_at_ms: 2000,
            deleted_at_ms: 0,
            pinned_at_ms: 3000,
            cover_url: Some(cover.to_owned()),
        };
        let detail_bytes = encode_project_detail_dtpc(&meta, Some(&dtpj));
        let detail_env = root_as_project_catalog_envelope_with_opts(
            &scene::dtpc_verifier_options(),
            &detail_bytes,
        )
        .expect("valid detail DTPC");
        assert_eq!(detail_env.kind(), CatalogMessageKind::ProjectDetail);
        let d = detail_env.project_detail().expect("detail payload");
        assert_eq!(d.meta().name(), "测试大屏");
        assert_eq!(d.meta().pinned_at_ms(), 3000);
        assert_eq!(d.meta().cover_url(), Some(cover));
        assert!(d.meta().dtpj_summary().is_none());
        assert!(d.dtpj_snapshot().is_some());

        let summary = scene::build_dtpj_summary(&dtpj).expect("summary");
        let list_bytes = encode_project_list_dtpc(&[ProjectListEntry {
            meta,
            dtpj_summary: Some(summary),
        }]);
        let list_env = root_as_project_catalog_envelope_with_opts(
            &scene::dtpc_verifier_options(),
            &list_bytes,
        )
        .expect("valid list DTPC");
        assert_eq!(list_env.kind(), CatalogMessageKind::ProjectList);
        let item0 = list_env
            .project_list()
            .expect("list")
            .items()
            .expect("items")
            .get(0);
        assert!(item0.dtpj_summary().is_some());
    }

    #[test]
    fn dtpc_project_list_carries_dtpj_summary_for_projects_only() {
        let dtpj = scene::build_default_dtpj("p-proj", "园区项目", "rev-1");
        let summary = scene::build_dtpj_summary(&dtpj).expect("summary");
        let proj_meta = ProjectMeta {
            id: "p-proj".to_owned(),
            name: "园区项目".to_owned(),
            kind: EntryKind::Project,
            folder_id: None,
            tags: vec![],
            template_id: None,
            draft_revision: Some("rev-1".to_owned()),
            published_slug: None,
            published_hash: None,
            created_at_ms: 1000,
            updated_at_ms: 2000,
            deleted_at_ms: 0,
            pinned_at_ms: 0,
            cover_url: None,
        };
        let folder_meta = ProjectMeta {
            id: "p-folder".to_owned(),
            name: "文件夹".to_owned(),
            kind: EntryKind::Folder,
            folder_id: None,
            tags: vec![],
            template_id: None,
            draft_revision: None,
            published_slug: None,
            published_hash: None,
            created_at_ms: 1000,
            updated_at_ms: 2000,
            deleted_at_ms: 0,
            pinned_at_ms: 0,
            cover_url: None,
        };
        let list_bytes = encode_project_list_dtpc(&[
            ProjectListEntry {
                meta: folder_meta,
                dtpj_summary: None,
            },
            ProjectListEntry {
                meta: proj_meta,
                dtpj_summary: Some(summary),
            },
        ]);
        let list_env = root_as_project_catalog_envelope_with_opts(
            &scene::dtpc_verifier_options(),
            &list_bytes,
        )
        .expect("valid list DTPC");
        let items = list_env
            .project_list()
            .expect("list")
            .items()
            .expect("items");
        assert_eq!(items.len(), 2);
        let folder_item = items.get(0);
        assert_eq!(folder_item.kind(), ProjectEntryKind::Folder);
        assert!(folder_item.dtpj_summary().is_none());

        let proj_item = items.get(1);
        assert_eq!(proj_item.kind(), ProjectEntryKind::Project);
        let proj_summary = proj_item.dtpj_summary().expect("project summary");
        let validated = scene::validate_dtpj(proj_summary.bytes()).expect("valid summary DTPJ");
        assert_eq!(validated.boards().len(), 1);
        assert_eq!(validated.name(), "园区项目");
    }

    #[test]
    fn tags_roundtrip_and_conflict_checks_work() {
        let encoded = encode_tags_db(&["园区".to_owned(), "a\"b".to_owned()]).expect("tags");
        assert_eq!(decode_tags_db(&encoded), vec!["园区", "a\"b"]);
        assert_eq!(
            decode_tags_db("[\"园区\",\"可视化\"]"),
            vec!["园区", "可视化"]
        );
        assert_eq!(decode_tags_db("[]"), Vec::<String>::new());

        assert!(matches!(
            validate_expected_revision(Some("rev-2"), Some("rev-1")),
            Err(ApiError::Conflict(_))
        ));
        let live_hash = "a".repeat(64);
        let stale_hash = "0".repeat(64);
        assert!(matches!(
            validate_published_hash_conflict(Some(&live_hash), Some(&stale_hash), &live_hash),
            Err(ApiError::Conflict(_))
        ));
    }

    #[tokio::test]
    async fn tier5_adversarial_optimistic_concurrency_409_and_save_as_clears_publish_metadata() {
        use axum::{
            body::to_bytes,
            http::{StatusCode, header},
            response::IntoResponse,
        };
        use digitaltwin_scene::RenderMode;

        // 1. expected_revision conflict returns 409 Conflict pure-FlatBuffers DTPC Error envelope
        let conflict = validate_expected_revision(Some("rev-live"), Some("rev-stale"))
            .expect_err("stale revision must conflict");
        assert!(matches!(conflict, ApiError::Conflict(_)));
        let resp = conflict.into_response();
        assert_eq!(resp.status(), StatusCode::CONFLICT);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some(scene::FLATBUFFERS_CONTENT_TYPE)
        );
        let body = to_bytes(resp.into_body(), 1024 * 64)
            .await
            .expect("read conflict body");
        let env =
            root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), &body)
                .expect("valid DTPC error");
        assert_eq!(env.kind(), CatalogMessageKind::Error);

        // 2. save_as / duplicate path via rewrite_dtpj clears published_slug and published_revision
        let base_dtpj = scene::build_default_dtpj("orig-id", "Original", "rev-1");
        let published_dtpj = scene::rewrite_dtpj(
            &base_dtpj,
            Some("Original"),
            Some("orig-id"),
            Some("rev-1"),
            Some("live-slug"),
            Some("pub-rev-9"),
            1_700_000_000_000,
            Some(RenderMode::Published),
            false,
            None,
        )
        .expect("published dtpj");
        let pub_parsed = scene::validate_dtpj(&published_dtpj).expect("valid pub");
        assert_eq!(pub_parsed.published_slug(), Some("live-slug"));
        assert_eq!(pub_parsed.published_revision(), Some("pub-rev-9"));

        let cloned_dtpj = scene::rewrite_dtpj(
            &published_dtpj,
            Some("Original 副本"),
            Some("copy-id"),
            Some("rev-copy-1"),
            None,
            None,
            0,
            Some(RenderMode::Editor),
            true,
            None,
        )
        .expect("cloned dtpj");
        let cloned_parsed = scene::validate_dtpj(&cloned_dtpj).expect("valid clone");
        assert_eq!(cloned_parsed.project_id(), Some("copy-id"));
        assert_eq!(cloned_parsed.draft_revision(), Some("rev-copy-1"));
        assert_eq!(cloned_parsed.published_slug(), None);
        assert_eq!(cloned_parsed.published_revision(), None);
    }

    #[test]
    fn decode_upsert_bytes_slices_dtpj_snapshot_without_copying_and_rejects_empty() {
        use axum::body::Bytes;

        let dtpj = scene::build_default_dtpj("p-zc", "零拷贝项目", "rev-zc");
        let build_envelope = |snapshot: Option<&[u8]>| {
            let mut fbb = FlatBufferBuilder::new();
            let name = fbb.create_string("零拷贝项目");
            let snap = snapshot.map(|s| fbb.create_vector(s));
            let upsert = ProjectUpsertMsg::create(
                &mut fbb,
                &ProjectUpsertMsgArgs {
                    name: Some(name),
                    kind: ProjectEntryKind::Project,
                    has_kind: true,
                    dtpj_snapshot: snap,
                    ..Default::default()
                },
            );
            let env = ProjectCatalogEnvelope::create(
                &mut fbb,
                &ProjectCatalogEnvelopeArgs {
                    kind: CatalogMessageKind::ProjectUpsert,
                    project_upsert: Some(upsert),
                    ..Default::default()
                },
            );
            finish_project_catalog_envelope_buffer(&mut fbb, env);
            Bytes::copy_from_slice(fbb.finished_data())
        };

        let body = build_envelope(Some(&dtpj));
        let parsed = super::decode_upsert_bytes(&body).expect("valid DTPC upsert");
        let snap = parsed.dtpj_snapshot.expect("snapshot present");
        assert_eq!(snap.as_ref(), dtpj.as_slice());
        let body_start = body.as_ptr() as usize;
        let body_end = body_start + body.len();
        let snap_start = snap.as_ptr() as usize;
        assert!(
            snap_start >= body_start && snap_start + snap.len() <= body_end,
            "dtpj_snapshot must share the incoming Bytes allocation via slice_ref"
        );
        // Dropping the outer envelope Bytes must keep the sliced snapshot pointer and bytes valid.
        drop(body);
        assert_eq!(snap.as_ptr() as usize, snap_start);
        assert_eq!(snap.as_ref(), dtpj.as_slice());

        // Slicing from an already-sliced Bytes preserves pointer containment without copying.
        let mut padded = vec![0xEE_u8; 16];
        let raw_env = build_envelope(Some(&dtpj));
        padded.extend_from_slice(&raw_env);
        padded.extend_from_slice(&[0xDD_u8; 12]);
        let sub_body = Bytes::from(padded).slice(16..16 + raw_env.len());
        let sub_start = sub_body.as_ptr() as usize;
        let sub_end = sub_start + sub_body.len();
        let sub_snap = super::decode_upsert_bytes(&sub_body)
            .expect("valid sliced DTPC upsert")
            .dtpj_snapshot
            .expect("sliced snapshot present");
        let sub_snap_start = sub_snap.as_ptr() as usize;
        assert!(sub_snap_start >= sub_start && sub_snap_start + sub_snap.len() <= sub_end);
        drop(sub_body);
        assert_eq!(sub_snap.as_ref(), dtpj.as_slice());

        let no_snap_body = build_envelope(None);
        let parsed_none = super::decode_upsert_bytes(&no_snap_body).expect("upsert without snap");
        assert!(parsed_none.dtpj_snapshot.is_none());

        let empty_snap_body = build_envelope(Some(&[]));
        assert!(super::decode_upsert_bytes(&empty_snap_body).is_err());
    }

    #[test]
    fn dtpc_trash_meta_export_and_import_envelopes_roundtrip() {
        use crate::project_catalog_generated::{
            ProjectExportReqMsg, ProjectExportReqMsgArgs, ProjectImportReqMsg,
            ProjectImportReqMsgArgs, ProjectTrashAction, ProjectTrashActionReqMsg,
            ProjectTrashActionReqMsgArgs,
        };
        use axum::body::Bytes;

        // 1. ProjectRecordMeta preserves deleted_at_ms for trash entries
        let trashed_meta = ProjectMeta {
            id: "p-trash".to_owned(),
            name: "已删除项目".to_owned(),
            kind: EntryKind::Project,
            folder_id: None,
            tags: vec![],
            template_id: None,
            draft_revision: Some("rev-t".to_owned()),
            published_slug: None,
            published_hash: None,
            created_at_ms: 1000,
            updated_at_ms: 2000,
            deleted_at_ms: 1_700_000_000_123,
            pinned_at_ms: 0,
            cover_url: None,
        };
        let list_bytes = encode_project_list_dtpc(&[ProjectListEntry {
            meta: trashed_meta,
            dtpj_summary: None,
        }]);
        let list_env = root_as_project_catalog_envelope_with_opts(
            &scene::dtpc_verifier_options(),
            &list_bytes,
        )
        .expect("valid trash list DTPC");
        let item0 = list_env
            .project_list()
            .expect("list")
            .items()
            .expect("items")
            .get(0);
        assert_eq!(item0.deleted_at_ms(), 1_700_000_000_123);

        // 2. ProjectTrashActionReqMsg roundtrip
        let mut fbb = FlatBufferBuilder::new();
        let pid = fbb.create_string("p-trash");
        let trash_req = ProjectTrashActionReqMsg::create(
            &mut fbb,
            &ProjectTrashActionReqMsgArgs {
                action: ProjectTrashAction::Restore,
                project_id: Some(pid),
            },
        );
        let trash_env = ProjectCatalogEnvelope::create(
            &mut fbb,
            &ProjectCatalogEnvelopeArgs {
                kind: CatalogMessageKind::ProjectTrashActionReq,
                project_trash_action_req: Some(trash_req),
                ..Default::default()
            },
        );
        finish_project_catalog_envelope_buffer(&mut fbb, trash_env);
        let parsed_trash = root_as_project_catalog_envelope_with_opts(
            &scene::dtpc_verifier_options(),
            fbb.finished_data(),
        )
        .expect("valid trash req");
        assert_eq!(
            parsed_trash.kind(),
            CatalogMessageKind::ProjectTrashActionReq
        );
        assert_eq!(
            parsed_trash
                .project_trash_action_req()
                .expect("req")
                .action(),
            ProjectTrashAction::Restore
        );

        // 3. ProjectExportReqMsg & ProjectExportRespMsg roundtrip
        let dtpj = scene::build_default_dtpj("p-exp", "导出项目", "rev-1");
        let mut exp_fbb = FlatBufferBuilder::new();
        let exp_pid = exp_fbb.create_string("p-exp");
        let exp_snap = exp_fbb.create_vector(&dtpj);
        let exp_req = ProjectExportReqMsg::create(
            &mut exp_fbb,
            &ProjectExportReqMsgArgs {
                project_id: Some(exp_pid),
                convert_dynamic_to_static: true,
                dtpj_snapshot: Some(exp_snap),
            },
        );
        let exp_env = ProjectCatalogEnvelope::create(
            &mut exp_fbb,
            &ProjectCatalogEnvelopeArgs {
                kind: CatalogMessageKind::ProjectExportReq,
                project_export_req: Some(exp_req),
                ..Default::default()
            },
        );
        finish_project_catalog_envelope_buffer(&mut exp_fbb, exp_env);
        let (convert_flag, snap_opt) =
            super::decode_export_req_bytes(&Bytes::copy_from_slice(exp_fbb.finished_data()))
                .expect("valid export req");
        assert!(convert_flag);
        assert!(snap_opt.is_some());
        let (empty_flag, empty_snap) =
            super::decode_export_req_bytes(&Bytes::new()).expect("empty export req defaults false");
        assert!(!empty_flag);
        assert!(empty_snap.is_none());

        let resp_bytes = super::encode_project_export_resp_dtpc(&dtpj, "导出项目.dtpj");
        let resp_env = root_as_project_catalog_envelope_with_opts(
            &scene::dtpc_verifier_options(),
            &resp_bytes,
        )
        .expect("valid export resp");
        assert_eq!(resp_env.kind(), CatalogMessageKind::ProjectExportResp);
        let resp_msg = resp_env.project_export_resp().expect("resp msg");
        assert_eq!(resp_msg.filename(), Some("导出项目.dtpj"));
        assert!(scene::is_dtpj_buffer(
            resp_msg.dtpj_bytes().expect("bytes").bytes()
        ));

        // 4. ProjectImportReqMsg roundtrip & is_dtpj_buffer validation
        let target_folder = "33333333-3333-4333-8333-333333333333";
        let mut imp_fbb = FlatBufferBuilder::new();
        let imp_bytes_off = imp_fbb.create_vector(&dtpj);
        let imp_name_off = imp_fbb.create_string("导入的新项目");
        let imp_folder_off = imp_fbb.create_string(target_folder);
        let imp_req = ProjectImportReqMsg::create(
            &mut imp_fbb,
            &ProjectImportReqMsgArgs {
                dtpj_bytes: Some(imp_bytes_off),
                restore_dynamic_sources: false,
                name: Some(imp_name_off),
                folder_id: Some(imp_folder_off),
            },
        );
        let imp_env = ProjectCatalogEnvelope::create(
            &mut imp_fbb,
            &ProjectCatalogEnvelopeArgs {
                kind: CatalogMessageKind::ProjectImportReq,
                project_import_req: Some(imp_req),
                ..Default::default()
            },
        );
        finish_project_catalog_envelope_buffer(&mut imp_fbb, imp_env);
        let (decoded_dtpj, restore_dyn, custom_name, folder_id) =
            super::decode_import_req_bytes(&Bytes::copy_from_slice(imp_fbb.finished_data()))
                .expect("valid import req");
        assert!(scene::is_dtpj_buffer(&decoded_dtpj));
        assert!(!restore_dyn);
        assert_eq!(custom_name.as_deref(), Some("导入的新项目"));
        assert_eq!(folder_id.as_deref(), Some(target_folder));

        // Invalid non-DTPJ bytes inside ProjectImportReqMsg must be rejected
        let mut bad_fbb = FlatBufferBuilder::new();
        let bad_off = bad_fbb.create_vector(b"not-a-dtpj-file");
        let bad_req = ProjectImportReqMsg::create(
            &mut bad_fbb,
            &ProjectImportReqMsgArgs {
                dtpj_bytes: Some(bad_off),
                restore_dynamic_sources: true,
                name: None,
                folder_id: None,
            },
        );
        let bad_env = ProjectCatalogEnvelope::create(
            &mut bad_fbb,
            &ProjectCatalogEnvelopeArgs {
                kind: CatalogMessageKind::ProjectImportReq,
                project_import_req: Some(bad_req),
                ..Default::default()
            },
        );
        finish_project_catalog_envelope_buffer(&mut bad_fbb, bad_env);
        assert!(
            super::decode_import_req_bytes(&Bytes::copy_from_slice(bad_fbb.finished_data()))
                .is_err()
        );
    }

    #[test]
    fn dtpj_export_dynamic_to_static_snapshots_100_rows_and_restores_cleanly() {
        use serde_json::json;

        let base = scene::build_default_dtpj("p-dyn", "动态数据源项目", "rev-0");
        let rows: Vec<_> = (0..135)
            .map(|i| json!({ "idx": i, "val": i * 2 }))
            .collect();
        let (with_dyn, _) = scene::rewrite_dtpj_runtime_json(&base, "rev-1", |_, runtimes| {
            let home = runtimes[0].as_object_mut().expect("home obj");
            let ds = json!([
                {
                    "id": "ds-mysql-1",
                    "name": "生产数据库",
                    "type": "mysql",
                    "connectorType": "mysql",
                    "dataCategory": "dynamic",
                    "endpoint": "mysql://db.internal:3306/prod",
                    "refreshSec": 15,
                    "headers": {
                        "Authorization": "Bearer secret-jwt",
                        "X-Tenant": "acme-corp"
                    },
                    "query": { "region": "cn-east" },
                    "body": { "limit": 50 },
                    "signingKey": "sign-789",
                    "variables": { "token": "v-tok", "env": "prod" },
                    "auth": { "type": "bearer", "token": "auth-tok" },
                    "config": {
                        "host": "db.internal",
                        "port": 3306,
                        "database": "prod",
                        "username": "readonly",
                        "password": "secret",
                        "api_key": "ak",
                        "secret_key": "sk",
                        "access_key": "ack",
                        "client_secret": "cs",
                        "app_secret": "as",
                        "appKey": "ak2",
                        "consumerSecret": "cons",
                        "tokenSecret": "ts",
                        "accessToken": "at",
                        "private_key": "pk",
                        "signingKey": "sk2",
                        "pwd": "p2",
                        "Authorization": "auth",
                        "Cookie": "sid=1"
                    },
                    "tables": [
                        {
                            "id": "tbl-1",
                            "name": "指标表",
                            "columns": ["idx", "val"],
                            "rows": rows
                        }
                    ]
                }
            ]);
            home.insert("dataSources".to_owned(), ds.clone());
            home.insert(
                "projectSettings".to_owned(),
                json!({
                    "dataSources": ds,
                    "connectionHistory": [
                        {
                            "id": "hist-1",
                            "connectorType": "mysql",
                            "host": "db.internal",
                            "port": 3306,
                            "username": "root",
                            "password": "db-password",
                            "token": "hist-token"
                        }
                    ]
                }),
            );
            Ok(())
        })
        .expect("inject dynamic source");

        // Export with convert_dynamic_to_static = true -> static + 100-row cap + full credential scrubbing
        let static_dtpj =
            super::transform_dtpj_dynamic_sources(&with_dyn, true, false, true, "rev-exp")
                .expect("convert dynamic to static");
        let (_, static_rt) =
            scene::extract_dtpj_runtime_json(&static_dtpj).expect("extract static");
        let static_ds = &static_rt[0]["dataSources"][0];
        assert_eq!(static_ds["dataCategory"], "static");
        assert_eq!(static_ds["type"], "static");
        assert_eq!(static_ds["endpoint"], "");
        assert_eq!(
            static_ds["tables"][0]["rows"]
                .as_array()
                .expect("rows")
                .len(),
            100
        );
        for stripped_key in [
            "auth",
            "config",
            "headers",
            "query",
            "body",
            "signingKey",
            "variables",
        ] {
            assert!(
                static_ds.get(stripped_key).is_none(),
                "expected {stripped_key} stripped from static source"
            );
        }
        let backup = &static_ds["_dynamicSourceBackup"];
        assert_eq!(backup.get("_credentialsScrubbed"), Some(&json!(true)));
        assert!(backup.get("auth").is_none());
        assert!(backup.get("signingKey").is_none());
        assert_eq!(backup["query"], json!({ "region": "cn-east" }));
        assert_eq!(backup["body"], json!({ "limit": 50 }));
        assert_eq!(backup["headers"], json!({ "X-Tenant": "acme-corp" }));
        assert_eq!(backup["variables"], json!({ "env": "prod" }));
        let backup_cfg = backup["config"].as_object().expect("backup config");
        assert_eq!(
            backup_cfg.get("host").and_then(|v| v.as_str()),
            Some("db.internal")
        );
        assert_eq!(backup_cfg.get("port").and_then(|v| v.as_i64()), Some(3306));
        assert_eq!(
            backup_cfg.get("database").and_then(|v| v.as_str()),
            Some("prod")
        );
        assert_eq!(
            backup_cfg.get("username").and_then(|v| v.as_str()),
            Some("readonly")
        );
        for secret_key in [
            "password",
            "api_key",
            "secret_key",
            "access_key",
            "client_secret",
            "app_secret",
            "appKey",
            "consumerSecret",
            "tokenSecret",
            "accessToken",
            "private_key",
            "signingKey",
            "pwd",
            "Authorization",
            "Cookie",
        ] {
            assert!(
                !backup_cfg.contains_key(secret_key),
                "expected {secret_key} scrubbed from _dynamicSourceBackup.config"
            );
        }
        let hist = &static_rt[0]["projectSettings"]["connectionHistory"][0];
        assert!(hist.get("username").is_none());
        assert!(hist.get("password").is_none());
        assert!(hist.get("token").is_none());
        assert_eq!(
            hist.get("host").and_then(|v| v.as_str()),
            Some("db.internal")
        );

        // Import with restore_dynamic_sources = false -> removes _dynamicSourceBackup cleanly
        let no_restore_dtpj = super::transform_dtpj_dynamic_sources(
            &static_dtpj,
            true,
            false,
            false,
            "rev-imp-static",
        )
        .expect("import without restoring dynamic sources");
        let (_, no_restore_rt) =
            scene::extract_dtpj_runtime_json(&no_restore_dtpj).expect("extract no-restore");
        assert!(
            no_restore_rt[0]["dataSources"][0]
                .get("_dynamicSourceBackup")
                .is_none(),
            "_dynamicSourceBackup must be removed when restore_dynamic_sources = false"
        );
        assert!(
            no_restore_rt[0]["projectSettings"]["dataSources"][0]
                .get("_dynamicSourceBackup")
                .is_none()
        );

        // Import dynamic source directly with restore_dynamic_sources = false -> converts & keeps no backup
        let direct_static_imp =
            super::transform_dtpj_dynamic_sources(&with_dyn, true, false, false, "rev-imp-direct")
                .expect("import dynamic directly with restore_dynamic_sources = false");
        let (_, direct_rt) =
            scene::extract_dtpj_runtime_json(&direct_static_imp).expect("extract direct");
        assert_eq!(direct_rt[0]["dataSources"][0]["dataCategory"], "static");
        assert!(
            direct_rt[0]["dataSources"][0]
                .get("_dynamicSourceBackup")
                .is_none()
        );

        // Import with restore_dynamic_sources = true -> restores dynamic source structure & marks _needsCredentials
        let restored_dtpj =
            super::transform_dtpj_dynamic_sources(&static_dtpj, false, true, false, "rev-imp")
                .expect("restore dynamic sources");
        let (_, restored_rt) =
            scene::extract_dtpj_runtime_json(&restored_dtpj).expect("extract restored");
        let restored_ds = &restored_rt[0]["dataSources"][0];
        assert_eq!(restored_ds["dataCategory"], "dynamic");
        assert_eq!(restored_ds["type"], "mysql");
        assert_eq!(restored_ds["connectorType"], "mysql");
        assert_eq!(restored_ds["endpoint"], "mysql://db.internal:3306/prod");
        assert_eq!(restored_ds["query"], json!({ "region": "cn-east" }));
        assert_eq!(restored_ds["body"], json!({ "limit": 50 }));
        assert_eq!(restored_ds["headers"], json!({ "X-Tenant": "acme-corp" }));
        assert_eq!(restored_ds["variables"], json!({ "env": "prod" }));
        assert_eq!(restored_ds["config"]["host"], json!("db.internal"));
        assert_eq!(restored_ds["_needsCredentials"], json!(true));
        assert!(restored_ds.get("_credentialsScrubbed").is_none());
        assert!(restored_ds.get("_dynamicSourceBackup").is_none());
    }

    #[test]
    fn validate_cover_url_and_scrub_array_headers_work() {
        use serde_json::json;

        assert_eq!(super::validate_cover_url("  ").unwrap(), None);
        let valid = "/api/project-assets/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef/image/webp";
        assert_eq!(
            super::validate_cover_url(valid).unwrap(),
            Some(valid.to_owned())
        );
        assert!(super::validate_cover_url("https://example.com/cover.webp").is_err());
        assert!(super::validate_cover_url("/api/project-assets/has space").is_err());

        let (clean, scrubbed) = super::scrub_headers_tracked(&json!([
            { "key": "Authorization", "value": "Bearer xyz" },
            { "key": "X-Custom-Header", "value": "ok" }
        ]));
        assert!(scrubbed);
        assert_eq!(clean, json!([{ "key": "X-Custom-Header", "value": "ok" }]));
    }

    #[tokio::test]
    async fn mysql_pin_ordering_preserves_updated_at_and_cover_url_roundtrips() {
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

        let p_old = uuid::Uuid::new_v4().to_string();
        let p_new = uuid::Uuid::new_v4().to_string();
        let cover = "/api/project-assets/1111111111111111111111111111111111111111111111111111111111111111/image/webp";
        sqlx::query(
            "INSERT INTO projects (id, name, kind, tags, cover_url, updated_at)
             VALUES (?, 'old-pin', 'project', '[]', ?, '2026-01-01 00:00:00.000000')",
        )
        .bind(&p_old)
        .bind(cover)
        .execute(&pool)
        .await
        .expect("insert old");
        sqlx::query(
            "INSERT INTO projects (id, name, kind, tags, updated_at)
             VALUES (?, 'new-unpin', 'project', '[]', '2026-06-01 00:00:00.000000')",
        )
        .bind(&p_new)
        .execute(&pool)
        .await
        .expect("insert new");

        sqlx::query("UPDATE projects SET pinned_at = CURRENT_TIMESTAMP(6) WHERE id = ?")
            .bind(&p_old)
            .execute(&pool)
            .await
            .expect("pin old");

        let ordered: Vec<(String, Option<String>)> = sqlx::query_as(
            "SELECT id, cover_url FROM projects
             WHERE id IN (?, ?)
             ORDER BY (kind = 'folder') DESC, (pinned_at IS NOT NULL) DESC, pinned_at DESC, updated_at DESC",
        )
        .bind(&p_old)
        .bind(&p_new)
        .fetch_all(&pool)
        .await
        .expect("query ordered");
        assert_eq!(ordered[0].0, p_old);
        assert_eq!(ordered[0].1.as_deref(), Some(cover));
        assert_eq!(ordered[1].0, p_new);

        sqlx::query("DELETE FROM projects WHERE id IN (?, ?)")
            .bind(&p_old)
            .bind(&p_new)
            .execute(&pool)
            .await
            .expect("cleanup");
    }

    #[tokio::test]
    async fn real_mysql_soft_delete_clears_published_slug_for_reuse_and_restore() {
        use sqlx::mysql::MySqlPoolOptions;
        use std::time::Duration;
        use uuid::Uuid;

        let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "mysql://digitaltwin:digitaltwin-local@127.0.0.1:3307/digitaltwin?ssl-mode=DISABLED"
                .to_owned()
        });
        let pool = MySqlPoolOptions::new()
            .max_connections(2)
            .acquire_timeout(Duration::from_secs(5))
            .connect(&db_url)
            .await
            .expect("connect test MySQL");

        let id_a = Uuid::new_v4().to_string();
        let id_b = Uuid::new_v4().to_string();
        let shared_slug = format!("slug-test-{}", &id_a[..8]);

        sqlx::query(
            "INSERT INTO projects (id, name, kind, tags, published_slug) VALUES (?, 'A', 'project', '[]', ?)",
        )
        .bind(&id_a)
        .bind(&shared_slug)
        .execute(&pool)
        .await
        .expect("insert A");

        sqlx::query(
            "INSERT INTO projects (id, name, kind, tags, published_slug) VALUES (?, 'B', 'project', '[]', NULL)",
        )
        .bind(&id_b)
        .execute(&pool)
        .await
        .expect("insert B");

        // Soft-delete A -> published_slug must be cleared so B can claim it without 1062
        let mut tx = pool.begin().await.expect("begin tx");
        super::soft_delete_ids_tx(&mut tx, std::slice::from_ref(&id_a))
            .await
            .expect("soft delete A");
        tx.commit().await.expect("commit soft delete");

        let slug_after_delete: (Option<String>,) =
            sqlx::query_as("SELECT published_slug FROM projects WHERE id = ?")
                .bind(&id_a)
                .fetch_one(&pool)
                .await
                .expect("query A after delete");
        assert_eq!(slug_after_delete.0, None);

        // B reuses the freed slug cleanly
        sqlx::query("UPDATE projects SET published_slug = ? WHERE id = ?")
            .bind(&shared_slug)
            .bind(&id_b)
            .execute(&pool)
            .await
            .expect("assign freed slug to B");

        // Restore A cleanly without MySQL 1062 conflict
        let mut rtx = pool.begin().await.expect("begin restore tx");
        super::resolve_restore_slug_conflicts_tx(&mut rtx, std::slice::from_ref(&id_a))
            .await
            .expect("resolve restore slug conflicts");
        sqlx::query("UPDATE projects SET deleted_at = NULL WHERE id = ?")
            .bind(&id_a)
            .execute(&mut *rtx)
            .await
            .expect("restore A");
        rtx.commit().await.expect("commit restore");

        let restored_a: (Option<String>, Option<chrono::DateTime<chrono::Utc>>) =
            sqlx::query_as("SELECT published_slug, deleted_at FROM projects WHERE id = ?")
                .bind(&id_a)
                .fetch_one(&pool)
                .await
                .expect("query restored A");
        assert_eq!(restored_a.0, None);
        assert_eq!(restored_a.1, None);

        // Cleanup test rows
        sqlx::query("DELETE FROM projects WHERE id IN (?, ?)")
            .bind(&id_a)
            .bind(&id_b)
            .execute(&pool)
            .await
            .expect("cleanup test rows");
    }

    #[test]
    fn rewrite_dtpj_preserves_custom_board_dimensions_and_records_snapshot_timestamp() {
        use digitaltwin_scene::RenderMode;

        let base = scene::build_default_dtpj("proj-size", "4K大屏", "rev-0");
        let parsed_base = scene::validate_dtpj(&base).expect("valid base");
        let mut board_doc = digitaltwin_protocol::decode_canvas_document(
            parsed_base.boards().get(0).canvas_snapshot().bytes(),
        )
        .expect("decode board 0");
        board_doc.document.active_board.settings.width_px = 3840.0;
        board_doc.document.active_board.settings.height_px = 2160.0;
        let updated_dtcd =
            digitaltwin_protocol::encode_canvas_document(&board_doc.document, &[], &[], &[], &[]);
        let resized = scene::rewrite_dtpj_board_snapshots(&base, &[Some(updated_dtcd)])
            .expect("rewrite board snapshots");

        let ts = 1_766_000_000_000_u64;
        let stamped = scene::rewrite_dtpj(
            &resized,
            Some("4K大屏"),
            Some("proj-size"),
            Some("rev-1"),
            None,
            None,
            ts,
            Some(RenderMode::Editor),
            false,
            None,
        )
        .expect("stamp dtpj");

        let parsed_stamped = scene::validate_dtpj(&stamped).expect("valid stamped");
        assert_eq!(parsed_stamped.exported_at_ms(), ts);
        let decoded_board = digitaltwin_protocol::decode_canvas_document(
            parsed_stamped.boards().get(0).canvas_snapshot().bytes(),
        )
        .expect("decode stamped board 0");
        assert_eq!(
            decoded_board.document.active_board.settings.width_px,
            3840.0
        );
        assert_eq!(
            decoded_board.document.active_board.settings.height_px,
            2160.0
        );
    }

    #[test]
    fn validate_history_snapshot_url_accepts_internal_assets_and_rejects_external() {
        assert_eq!(super::validate_history_snapshot_url("   ").unwrap(), None);
        let valid = "/api/project-assets/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef/image/webp";
        assert_eq!(
            super::validate_history_snapshot_url(valid).unwrap(),
            Some(valid.to_owned())
        );
        assert!(super::validate_history_snapshot_url("https://evil.example/snap.png").is_err());
        assert!(super::validate_history_snapshot_url("/api/project-assets/bad url").is_err());
        let too_long = format!("/api/project-assets/{}", "a".repeat(260));
        assert!(super::validate_history_snapshot_url(&too_long).is_err());
    }

    #[test]
    fn decode_upsert_round_trips_history_snapshot_url_and_encodes_history_list() {
        use crate::project_catalog_generated::{
            CatalogMessageKind, ProjectCatalogEnvelope, ProjectCatalogEnvelopeArgs,
            ProjectHistoryAction, ProjectUpsertMsg, ProjectUpsertMsgArgs,
            finish_project_catalog_envelope_buffer, root_as_project_catalog_envelope_with_opts,
        };

        let snap = "/api/project-assets/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/image/webp";
        let mut fbb = flatbuffers::FlatBufferBuilder::new();
        let snap_off = fbb.create_string(snap);
        let upsert = ProjectUpsertMsg::create(
            &mut fbb,
            &ProjectUpsertMsgArgs {
                history_snapshot_url: Some(snap_off),
                ..Default::default()
            },
        );
        let env = ProjectCatalogEnvelope::create(
            &mut fbb,
            &ProjectCatalogEnvelopeArgs {
                kind: CatalogMessageKind::ProjectUpsert,
                project_upsert: Some(upsert),
                ..Default::default()
            },
        );
        finish_project_catalog_envelope_buffer(&mut fbb, env);
        let parsed = super::decode_upsert(fbb.finished_data()).expect("decode upsert");
        assert_eq!(parsed.history_snapshot_url.as_deref(), Some(snap));

        let now = chrono::Utc::now();
        let rows = vec![
            super::ProjectHistoryRow {
                id: "h-2".to_owned(),
                project_id: "p-1".to_owned(),
                revision: "r-2".to_owned(),
                dtpj_snapshot: "b".repeat(64),
                snapshot_url: Some(snap.to_owned()),
                action: "restore".to_owned(),
                restore_target_timestamp_ms: Some(1_700_000_000_000),
                created_at: now,
            },
            super::ProjectHistoryRow {
                id: "h-1".to_owned(),
                project_id: "p-1".to_owned(),
                revision: "r-1".to_owned(),
                dtpj_snapshot: "a".repeat(64),
                snapshot_url: None,
                action: "save".to_owned(),
                restore_target_timestamp_ms: None,
                created_at: now,
            },
        ];
        let encoded = super::encode_project_history_list_dtpc(&rows);
        let decoded =
            root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), &encoded)
                .expect("decode history list");
        assert_eq!(decoded.kind(), CatalogMessageKind::ProjectHistoryList);
        let items = decoded
            .project_history_list()
            .expect("list")
            .items()
            .expect("items");
        assert_eq!(items.len(), 2);
        assert!(items.get(0).is_current());
        assert_eq!(items.get(0).action(), ProjectHistoryAction::Restore);
        assert_eq!(
            items.get(0).restore_target_timestamp_ms(),
            1_700_000_000_000
        );
        assert_eq!(items.get(0).snapshot_url(), Some(snap));
        assert!(!items.get(1).is_current());
        assert_eq!(items.get(1).action(), ProjectHistoryAction::Save);
        assert_eq!(items.get(1).snapshot_url(), None);
    }

    #[tokio::test]
    async fn mysql_project_history_records_restores_and_prunes() {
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

        let proj_id = uuid::Uuid::new_v4().to_string();
        let h_hash = "c".repeat(64);
        sqlx::query(
            "INSERT INTO projects (id, name, kind, tags, draft_revision, draft_snapshot)
             VALUES (?, 'hist-test', 'project', '[]', 'rev-0', ?)",
        )
        .bind(&proj_id)
        .bind(&h_hash)
        .execute(&pool)
        .await
        .expect("insert test project");

        let mut tx = pool.begin().await.expect("begin tx");
        for i in 0..52 {
            if i == 51 {
                tokio::time::sleep(std::time::Duration::from_millis(2)).await;
            }
            let rev = format!("rev-{i}");
            let action = if i == 51 { "restore" } else { "save" };
            let target_ts = if i == 51 {
                Some(1_700_000_000_000_u64)
            } else {
                None
            };
            super::insert_project_history_tx(
                &mut tx,
                &proj_id,
                &rev,
                &h_hash,
                Some("/api/project-assets/cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc/image/webp"),
                action,
                target_ts,
            )
            .await
            .expect("insert history row");
        }
        tx.commit().await.expect("commit history");

        let remaining: (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM project_history_versions WHERE project_id = ?")
                .bind(&proj_id)
                .fetch_one(&pool)
                .await
                .expect("count history rows");
        assert_eq!(remaining.0, 50);

        let latest: (String, Option<u64>) = sqlx::query_as(
            "SELECT action, restore_target_timestamp_ms FROM project_history_versions
             WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
        )
        .bind(&proj_id)
        .fetch_one(&pool)
        .await
        .expect("fetch latest");
        assert_eq!(latest.0, "restore");
        assert_eq!(latest.1, Some(1_700_000_000_000));

        sqlx::query("DELETE FROM project_history_versions WHERE project_id = ?")
            .bind(&proj_id)
            .execute(&pool)
            .await
            .expect("cleanup history rows");
        sqlx::query("DELETE FROM projects WHERE id = ?")
            .bind(&proj_id)
            .execute(&pool)
            .await
            .expect("cleanup project row");
    }

    #[test]
    fn ensure_import_editable_rejects_edit_locked_deployment_package() {
        let base = scene::build_default_dtpj("p-lock", "锁定部署包", "rev-1");
        let editable_parsed = scene::validate_dtpj(&base).expect("valid editable");
        assert!(super::ensure_import_editable(&editable_parsed).is_ok());

        let locked_dep = scene::DeploymentSettingsOwned {
            edit_locked: true,
            ..Default::default()
        };
        let locked_bytes = scene::rewrite_dtpj(
            &base,
            None,
            None,
            None,
            None,
            None,
            0,
            None,
            false,
            Some(&locked_dep),
        )
        .expect("rewrite with edit_locked");
        let locked_parsed = scene::validate_dtpj(&locked_bytes).expect("valid locked");
        assert!(matches!(
            super::ensure_import_editable(&locked_parsed),
            Err(ApiError::Invalid(
                "该文件已锁定编辑权限，禁止导入到编辑器修改"
            ))
        ));
    }
}
